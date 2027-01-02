import { CONFIG } from '../config';
import {
  applyRemote,
  applyRemoteBatch,
  countRows,
  getBlob,
  getRow,
  markFailed,
  markPushed,
  metaGet,
  metaSet,
  onDbChange,
  outboxAll,
  outboxCounts,
  pruneMissing,
  putLocalOnly,
  retryParked,
  requeueMissingTable,
  type OutboxItem,
} from './db';
import { RemoteError, type Remote } from './remote';
import { TABLES, type PhotoRow, type TableName } from './types';

export interface SyncState {
  running: boolean;
  /** true = last request succeeded, false = failed, null = unknown yet */
  reachable: boolean | null;
  pending: number;
  errors: number;
  lastOkAt: number | null;
  lastError: string | null;
  needsAuth: boolean;
  nextRetryAt: number | null;
  clockSkewMs: number | null;
  simulateOffline: boolean;
  /** failed rounds in a row (0 after a success) */
  failStreak: number;
}

/**
 * What to tell the user. One failed request is not "Offline": right after the phone wakes, the first request often
 * fails before mobile data is back. Say Offline only when the phone itself has no network, or after 3 failures in a
 * row; until then the app is "Connecting…" (and retries within seconds).
 */
export function isOffline(s: SyncState | null | undefined): boolean {
  if (!s) return false;
  if (s.simulateOffline) return true;
  if (s.reachable !== false) return false;
  const noNet = typeof navigator !== 'undefined' && navigator.onLine === false;
  return noNet || s.failStreak >= 3;
}
/** Pull this many tables at once (each is a round trip to the server; one at a time took 15-30 s on mobile data). */
const PULL_PARALLEL = 4;

const OVERLAP_MS = 5000;
/** A sync round that takes longer than this is abandoned so the next one can start (it never blocks syncing again). */
const CYCLE_LIMIT_MS = 90_000;
/** Reference tables are edited/deleted on the server (by admins or loaders); phones must mirror deletions. */
const REFERENCE: TableName[] = ['compartments', 'roads', 'assets', 'map_layers', 'crews', 'detections', 'fire_danger', 'fuel_dryness', 'feed_status', 'risk_config'];
const PRUNE_EVERY_MS = 5 * 60_000; // re-read a little behind the cursor so late-committing rows are not missed

export class SyncEngine {
  state: SyncState = {
    running: false,
    reachable: null,
    pending: 0,
    errors: 0,
    lastOkAt: null,
    lastError: null,
    needsAuth: false,
    nextRetryAt: null,
    clockSkewMs: null,
    simulateOffline: (() => { try { return sessionStorage.getItem('epb.simOffline') === '1'; } catch { return false; } })(),
    failStreak: 0,
  };
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private failStreak = 0;
  private generation = 0;
  private again = false;
  private timers: ReturnType<typeof setInterval>[] = [];
  private lastPull = 0;
  private lastPrune = 0;
  private unsub: (() => void) | null = null;
  private listeners = new Set<(s: SyncState) => void>();

  constructor(public remote: Remote) {}

  onState(fn: (s: SyncState) => void) {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }
  private set(patch: Partial<SyncState>) {
    if ((Object.keys(patch) as (keyof SyncState)[]).every((k) => Object.is(this.state[k], patch[k]))) return; // nothing changed
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l(this.state));
  }

  private requeued = false;

  start() {
    this.timers.push(setInterval(() => void this.tick(), CONFIG.sync.tickMs));
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.onOnline);
      window.addEventListener('offline', this.onOffline);
      document.addEventListener('visibilitychange', this.onVisible);
    }
    void this.refreshCounts();
    void this.kick(true);
    this.unsub = this.remote.subscribe((t, row) => void applyRemote(t, row));
    // send new records straight away (a fire report must not wait for the next 10 s tick)
    let soon: ReturnType<typeof setTimeout> | null = null;
    this.unsubOutbox = onDbChange((t) => {
      if (t !== 'outbox' || this.state.simulateOffline) return;
      if (soon) clearTimeout(soon);
      soon = setTimeout(() => { soon = null; void outboxCounts().then((c) => { if (c.pending > 0 && !this.state.running) void this.kick(false); }); }, 250);
    });
  }
  private unsubOutbox: (() => void) | null = null;
  stop() {
    this.unsubOutbox?.(); this.unsubOutbox = null;
    this.timers.forEach(clearInterval);
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    this.timers = [];
    this.unsub?.();
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.onOnline);
      window.removeEventListener('offline', this.onOffline);
      document.removeEventListener('visibilitychange', this.onVisible);
    }
  }
  private onOnline = () => { this.remote.reconnect?.(); void this.kick(true); };
  private onOffline = () => this.set({ reachable: false });
  private hiddenAt = 0;
  private onVisible = () => {
    if (document.visibilityState === 'hidden') { this.hiddenAt = Date.now(); return; }
    // away for more than 30 s: the live connection may have died silently while the phone slept
    this.remote.reconnect?.(this.hiddenAt > 0 && Date.now() - this.hiddenAt > 30_000);
    this.hiddenAt = 0;
    void this.kick(true);
  };

  async refreshCounts() {
    const c = await outboxCounts();
    this.set({ pending: c.pending, errors: c.errors });
  }

  private async tick() {
    await this.refreshCounts();
    const now = Date.now();
    const due = !this.state.nextRetryAt || now >= this.state.nextRetryAt;
    const needPull = now - this.lastPull > CONFIG.sync.pullMs;
    if (due && (this.state.pending > 0 || needPull)) await this.kick(false);
  }

  /** Run a sync now. `force` ignores back-off (manual sync, regained signal). */
  async kick(force: boolean) {
    if (force) {
      this.failStreak = 0;
      this.set({ nextRetryAt: null, failStreak: 0 });
      if (this.state.errors > 0 && this.state.needsAuth === false) {
        /* parked items are retried only by an explicit user action */
      }
    }
    if (this.state.running) {
      this.again = true;
      return;
    }
    if (this.state.simulateOffline) {
      this.set({ reachable: false });
      await this.refreshCounts();
      return;
    }
    this.set({ running: true });
    const gen = ++this.generation;
    try {
      do {
        this.again = false;
        // watchdog: a round that hangs is abandoned (its requests time out on their own) and counted as a failure
        let timer: ReturnType<typeof setTimeout> | null = null;
        const limit = new Promise<'timeout'>((res) => { timer = setTimeout(() => res('timeout'), CYCLE_LIMIT_MS); });
        const run = this.cycle().then(() => 'done' as const);
        run.catch(() => {}); // a round given up on must not raise an unhandled error later
        const r = await Promise.race([run, limit]);
        if (timer) clearTimeout(timer);
        if (r === 'timeout') {
          this.fail(new RemoteError('network', 'Sync took too long'));
          // every request has its own time limit, so the round normally ends soon: let it finish before another
          // starts (two at once would fight over the signal and the sync cursors); give up only if it truly hangs
          await Promise.race([run.catch(() => {}), new Promise((res) => setTimeout(res, CYCLE_LIMIT_MS))]);
          break;
        }
      } while (this.again && this.failStreak === 0 && gen === this.generation);
    } finally {
      if (gen === this.generation) {
        await this.refreshCounts();
        this.set({ running: false });
      }
    }
  }

  async retryErrors() {
    await retryParked();
    await this.kick(true);
  }

  setSimulateOffline(v: boolean) {
    try { sessionStorage.setItem('epb.simOffline', v ? '1' : '0'); } catch { /* tests / private mode */ }
    this.set({ simulateOffline: v, reachable: v ? false : this.state.reachable });
    if (!v) void this.kick(true);
  }

  private fail(e: unknown) {
    const err = e instanceof RemoteError ? e : new RemoteError('network', String((e as Error)?.message ?? e));
    if (err.kind === 'auth') {
      this.set({ needsAuth: true, lastError: 'Sign in again to sync', reachable: true });
      return;
    }
    this.failStreak++;
    const delay = Math.min(1000 * 2 ** (this.failStreak - 1), CONFIG.sync.backoffMaxMs);
    // retry exactly when due (1 s, 2 s, 4 s …), not at the next 10 s tick
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.timers.length) this.retryTimer = setTimeout(() => { this.retryTimer = null; void this.kick(false); }, delay + 50);
    this.set({
      failStreak: this.failStreak,
      reachable: err.kind === 'network' ? false : true,
      lastError: err.kind === 'network' ? 'No connection — data is safe on this phone' : `Server problem (${err.status || err.message})`,
      nextRetryAt: Date.now() + delay,
    });
  }

  private ok() {
    this.failStreak = 0;
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    this.set({ failStreak: 0, reachable: true, lastError: null, needsAuth: false, nextRetryAt: null, lastOkAt: Date.now() });
  }

  private async cycle() {
    if (!(await this.remote.ready())) {
      this.set({ needsAuth: true });
      return;
    }
    // rows refused earlier only because their table did not exist yet go back in the queue (once per app start)
    if (!this.requeued) { this.requeued = true; if (await requeueMissingTable().catch(() => 0)) await this.refreshCounts(); }
    const pushed = await this.push();
    if (pushed === 'stop') return;
    await this.pull();
  }

  // ---------- push ----------
  private async push(): Promise<'done' | 'stop'> {
    const skipped = new Set<string>();
    for (let guard = 0; guard < 10_000; guard++) {
      const items = (await outboxAll()).filter((i) => i.status === 'pending' && !skipped.has(i.key));
      if (!items.length) return 'done';
      const first = items[0];
      const group: OutboxItem[] = [first];
      if (first.table !== 'photos') {
        for (const it of items.slice(1)) {
          if (it.table !== first.table || group.length >= CONFIG.sync.batch) break;
          group.push(it);
        }
      }
      try {
        if (first.table === 'photos') await this.pushPhoto(first);
        else await this.remote.upsert(first.table, group.map((g) => g.payload));
        for (const g of group) await markPushed(g);
        this.ok();
        await this.refreshCounts();
      } catch (e) {
        const err = e instanceof RemoteError ? e : new RemoteError('network', String((e as Error)?.message ?? e));
        if (err.kind === 'dependency') {
          // parent row not on the server yet; try again later, keep going with others
          for (const g of group) {
            await markFailed(g, err.message, false);
            skipped.add(g.key);
          }
          continue;
        }
        if (err.kind === 'rejected') {
          if (group.length > 1) {
            // isolate the poison row: retry singly
            for (const g of group) {
              try {
                await this.remote.upsert(g.table, [g.payload]);
                await markPushed(g);
              } catch (e2) {
                const er2 = e2 instanceof RemoteError ? e2 : new RemoteError('network', String((e2 as Error)?.message ?? e2));
                if (er2.kind !== 'rejected' && er2.kind !== 'dependency') { this.fail(er2); return 'stop'; } // signal lost: retry later, don't park
                await markFailed(g, er2.message, er2.kind === 'rejected');
              }
            }
            await this.refreshCounts();
            continue;
          }
          await markFailed(first, err.message, true);
          await this.refreshCounts();
          continue;
        }
        this.fail(err);
        return 'stop';
      }
    }
    return 'done';
  }

  private async pushPhoto(item: OutboxItem) {
    const row = await getRow<PhotoRow>('photos', item.id);
    if (row && !row.uploaded) {
      const blob = await getBlob(row.id);
      if (blob) {
        await this.remote.uploadPhoto(row.storage_path, blob);
        await putLocalOnly('photos', { ...row, uploaded: true });
        item.payload = { ...item.payload, uploaded: true };
      }
    } else if (row) {
      item.payload = { ...item.payload, uploaded: true };
    }
    await this.remote.upsert('photos', [item.payload]);
  }

  // ---------- pull ----------
  private async pull() {
    try {
      // several tables at once: each table keeps its own cursor, so the order between tables doesn't matter
      const queue = [...TABLES];
      const worker = async () => { for (let t = queue.shift(); t; t = queue.shift()) await this.pullTable(t); };
      await Promise.all(Array.from({ length: PULL_PARALLEL }, worker));
      this.lastPull = Date.now();
      this.ok(); // "Synced" now; checking for server-side deletions below can take a little longer
      // Mirror server-side deletions of reference data (cheap: ids only), every few minutes.
      if (Date.now() - this.lastPrune > PRUNE_EVERY_MS) {
        for (const t of REFERENCE) {
          try { await pruneMissing(t, await this.remote.listIds(t)); }
          catch (e) { if (!(e instanceof RemoteError && (e.status === 404 || /does not exist|schema cache/i.test(e.message)))) throw e; }
        }
        this.lastPrune = Date.now();
      }
    } catch (e) {
      this.fail(e);
    }
  }

  private async pullTable(t: (typeof TABLES)[number]) {
    const key = `cursor:${t}`;
    let cursor = (await metaGet<string>(key)) ?? null;
    // reference data missing on this phone (first run, cleared, or a stale cursor) → fetch it all again
    if (cursor && REFERENCE.includes(t as TableName) && (await countRows(t as TableName)) === 0) cursor = null;
    for (let page = 0; page < 200; page++) {
      const since = cursor ? new Date(new Date(cursor).getTime() - OVERLAP_MS).toISOString() : null;
      let rows: Record<string, any>[];
      try {
        rows = await this.remote.pull(t as TableName, since, 500);
      } catch (e) {
        // a table the server doesn't have yet (app newer than the database) must not stop the others
        if (e instanceof RemoteError && (e.status === 404 || /does not exist|schema cache/i.test(e.message))) return;
        throw e;
      }
      await applyRemoteBatch(t as TableName, rows);
      const max = rows.reduce<string | null>((m, r) => (r.updated_at && (!m || r.updated_at > m) ? r.updated_at : m), cursor);
      const advanced = max !== cursor;
      cursor = max;
      if (cursor) await metaSet(key, cursor);
      if (rows.length < 500 || !advanced) return;
    }
  }
}
