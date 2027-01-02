import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { CONFIG } from '../config';
import type { Me, Role, TableName } from './types';
import { APPEND_ONLY } from './types';

export class RemoteError extends Error {
  constructor(
    public kind: 'network' | 'auth' | 'dependency' | 'rejected' | 'server',
    message: string,
    public status = 0,
  ) {
    super(message);
  }
}

export interface Remote {
  readonly demo: boolean;
  /** Is there a usable signed-in session? */
  ready(): Promise<boolean>;
  signIn(email: string, password: string): Promise<Me>;
  signOut(): Promise<void>;
  upsert(table: TableName, rows: Record<string, unknown>[]): Promise<void>;
  pull(table: TableName, since: string | null, limit: number): Promise<Record<string, any>[]>;
  uploadPhoto(path: string, blob: Blob): Promise<void>;
  /** All ids currently on the server (reference tables only), to drop rows deleted there. */
  listIds(table: TableName): Promise<string[]>;
  subscribe(onRow: (table: TableName, row: Record<string, any>) => void): () => void;
  /** Re-open the live-update channel if it dropped (phone slept, signal lost). Optional. */
  reconnect?(hard?: boolean): void;
}

/**
 * Every request to the server gets a time limit, including the ones the Supabase client makes on its own
 * (sign-in refresh, functions). Without it, a request that never answers (weak signal, phone waking up) left the
 * sync engine waiting for ever, so nothing synced until the app was reopened.
 */
export const REQUEST_TIMEOUT_MS = 20_000;
/** Photo uploads are big: on a weak signal they need minutes, not seconds. */
export const UPLOAD_TIMEOUT_MS = 180_000;
export function fetchWithTimeout(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const timeout = AbortSignal.timeout?.(url.includes('/storage/v1/object') ? UPLOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
  if (!timeout) return fetch(input, init);
  const any = (AbortSignal as unknown as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  const signal = init.signal ? (any ? any([init.signal, timeout]) : init.signal) : timeout;
  return fetch(input, { ...init, signal });
}

const TIMEOUT_MS = 15_000;
const REALTIME: TableName[] = ['incidents', 'incident_events', 'assignments', 'perimeters', 'hazards', 'detections', 'readiness', 'crew_positions', 'fire_danger', 'standby_posts', 'compartment_status', 'burnt_areas'];

function classify(err: { message?: string; code?: string; details?: string } | null, status: number): RemoteError {
  const msg = err?.message || `HTTP ${status}`;
  if (!status || /failed to fetch|networkerror|load failed|aborted|timeout/i.test(msg)) return new RemoteError('network', msg, 0);
  if (status === 401 || /jwt/i.test(msg)) return new RemoteError('auth', msg, status);
  if (status === 409 && err?.code === '23503') return new RemoteError('dependency', msg, status);
  // the table is not on the server yet (a new feature whose SQL has not been run): keep the rows and try again later,
  // never park them as refused, so nothing logged in the meantime is lost
  if (err?.code === 'PGRST205' || err?.code === '42P01' || /schema cache|does not exist/i.test(msg)) return new RemoteError('dependency', msg, status);
  if (status === 408 || status === 429 || status >= 500) return new RemoteError('server', msg, status);
  return new RemoteError('rejected', msg, status);
}

export class SupabaseRemote implements Remote {
  readonly demo = false;
  client: SupabaseClient;
  constructor(client?: SupabaseClient) {
    if (client) { this.client = client; return; }
    this.client = createClient(CONFIG.supabaseUrl, CONFIG.supabaseAnonKey, {
      auth: { persistSession: true, autoRefreshToken: true },
      realtime: { params: { eventsPerSecond: 10 } },
      global: { fetch: fetchWithTimeout },
    });
  }

  private signal() {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), TIMEOUT_MS);
    return { signal: c.signal, done: () => clearTimeout(t) };
  }

  async ready() {
    try {
      const { data } = await this.client.auth.getSession();
      return !!data.session;
    } catch {
      return false;
    }
  }

  async signIn(email: string, password: string): Promise<Me> {
    const { data, error } = await this.client.auth.signInWithPassword({ email, password });
    if (error || !data.user) throw new Error(error?.message ?? 'Sign-in failed');
    const { data: p, error: pe } = await this.client.from('profiles').select('*').eq('id', data.user.id).single();
    if (pe || !p) throw new Error('No profile for this user. Ask an admin to create one.');
    return { id: p.id, name: p.full_name, role: p.role as Role, crew_id: p.crew_id ?? null };
  }

  async signOut() {
    await this.client.auth.signOut().catch(() => {});
  }

  async upsert(table: TableName, rows: Record<string, unknown>[]) {
    const s = this.signal();
    try {
      const ignore = APPEND_ONLY.includes(table);
      const { error, status } = await this.client
        .from(table)
        .upsert(rows, { onConflict: 'id', ignoreDuplicates: ignore })
        .abortSignal(s.signal);
      if (error) throw classify(error, status);
    } catch (e) {
      if (e instanceof RemoteError) throw e;
      throw classify({ message: String((e as Error)?.message ?? e) }, 0);
    } finally {
      s.done();
    }
  }

  async pull(table: TableName, since: string | null, limit: number) {
    const s = this.signal();
    try {
      let q = this.client.from(table).select('*').order('updated_at', { ascending: true }).limit(limit);
      if (since) q = q.gt('updated_at', since);
      const { data, error, status } = await q.abortSignal(s.signal);
      if (error) throw classify(error, status);
      return (data ?? []) as Record<string, any>[];
    } catch (e) {
      if (e instanceof RemoteError) throw e;
      throw classify({ message: String((e as Error)?.message ?? e) }, 0);
    } finally {
      s.done();
    }
  }

  async listIds(table: TableName) {
    const ids: string[] = [];
    for (let from = 0; from < 100_000; from += 1000) {
      const s = this.signal();
      try {
        const { data, error, status } = await this.client.from(table).select('id').order('id').range(from, from + 999).abortSignal(s.signal);
        if (error) throw classify(error, status);
        ids.push(...((data ?? []) as { id: string }[]).map((r) => r.id));
        if (!data || data.length < 1000) break;
      } catch (e) {
        if (e instanceof RemoteError) throw e;
        throw classify({ message: String((e as Error)?.message ?? e) }, 0);
      } finally {
        s.done();
      }
    }
    return ids;
  }

  async uploadPhoto(path: string, blob: Blob) {
    const { error } = await this.client.storage
      .from('incident-photos')
      .upload(path, blob, { upsert: true, contentType: blob.type || 'image/jpeg' });
    if (error) {
      const status = Number((error as any).statusCode ?? (error as any).status ?? 0);
      throw classify({ message: error.message }, status);
    }
  }

  /**
   * Live updates. The channel is re-opened when it errors, times out or closes (phone asleep, signal lost),
   * with a growing delay, and on reconnect() (app back on screen, network back). Rows missed while it was down
   * are fetched by the normal pull that runs at the same moments.
   */
  private live: { onRow: (table: TableName, row: Record<string, any>) => void; ch: ReturnType<SupabaseClient['channel']> | null; ok: boolean; tries: number; timer: ReturnType<typeof setTimeout> | null; stopped: boolean } | null = null;
  private open() {
    const L = this.live;
    if (!L || L.stopped) return;
    if (L.ch) void this.client.removeChannel(L.ch);
    let ch = this.client.channel('epb-live-' + Date.now());
    for (const t of REALTIME) {
      ch = ch.on('postgres_changes', { event: '*', schema: 'public', table: t }, (p: any) => {
        if (p.new && p.new.id) L.onRow(t, p.new);
      });
    }
    L.ch = ch;
    L.ok = false;
    ch.subscribe((status: string) => {
      if (L.ch !== ch || L.stopped) return;
      if (status === 'SUBSCRIBED') { L.ok = true; L.tries = 0; return; }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        L.ok = false;
        if (L.timer) return;
        const wait = Math.min(60_000, 2_000 * 2 ** L.tries++);
        L.timer = setTimeout(() => { L.timer = null; this.open(); }, wait);
      }
    });
  }
  subscribe(onRow: (table: TableName, row: Record<string, any>) => void) {
    this.live = { onRow, ch: null, ok: false, tries: 0, timer: null, stopped: false };
    this.open();
    return () => {
      const L = this.live;
      if (!L) return;
      L.stopped = true;
      if (L.timer) clearTimeout(L.timer);
      if (L.ch) void this.client.removeChannel(L.ch);
      this.live = null;
    };
  }
  /** `hard`: re-open even if the channel looks fine (after the phone slept, the socket may be dead without knowing it). */
  reconnect(hard = false) {
    const L = this.live;
    if (!L || L.stopped || (L.ok && !hard)) return;
    if (L.timer) { clearTimeout(L.timer); L.timer = null; }
    L.tries = 0;
    this.open();
  }
}
