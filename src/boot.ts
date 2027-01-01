import { IS_DEMO } from './config';
import { dropOutbox, metaGet, metaSet, outboxCounts, requestPersistence } from './core/db';
import { gps, type FixedPlace } from './core/gps';
import { MemoryRemote } from './core/memoryRemote';
import { SupabaseRemote, type Remote } from './core/remote';
import { getState, hydrate, setState, startStoreSync } from './core/store';
import { SyncEngine } from './core/sync';
import { setPresence, startPresence } from './core/presence';
import type { Me } from './core/types';
import { refreshPush } from './core/push';
import { loadBuiltinBurnt } from './core/builtinBurnt';

export const remote: Remote = IS_DEMO ? new MemoryRemote({ latencyMs: 150 }) : new SupabaseRemote();
export const engine = new SyncEngine(remote);
let started = false;

function begin() {
  if (started) return;
  started = true;
  // a computer set to a fixed place (the control room at HQ) uses that, not the browser's guess: read it before the
  // browser's position can arrive, then warm the GNSS fix
  void metaGet<FixedPlace>('fixed_place').then((p) => { if (p) gps.setFixed(p); }).catch(() => {}).finally(() => gps.start());
  engine.start();
  void startPresence();
  // a push reached this phone while the app is open: fetch the new record now rather than waiting for the next poll;
  // the browser renewed this phone's push address: register the new one with the server straight away
  try {
    navigator.serviceWorker?.addEventListener('message', (e) => {
      if (e.data?.type === 'ew-push') void engine.kick(true);
      if (e.data?.type === 'ew-resubscribe') void refreshPush(true);
    });
  } catch { /* no SW */ }
  // keep alerts registered (silent; no prompt): now, and whenever the app comes back on screen
  void refreshPush(true);
  try { document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void refreshPush(); }); } catch { /* tests */ }
}

export async function startApp() {
  engine.onState((s) => setState({ sync: s }));
  startStoreSync();
  void requestPersistence();
  await hydrate();
  void loadBuiltinBurnt().catch((e) => console.warn('Built-in burnt areas not loaded', e));
  const me = await metaGet<Me>('me');
  if (me) begin();
}

export async function signIn(email: string, password: string) {
  const me = await remote.signIn(email, password);
  const owner = await metaGet<string>('ownerId');
  if (owner && owner !== me.id) await dropOutbox('crew_positions');
  const { pending } = await outboxCounts();
  if (owner && owner !== me.id && pending > 0) {
    await remote.signOut();
    throw new Error('This phone still has unsent records from another user. Sign in as that user first so they can send.');
  }
  await metaSet('ownerId', me.id);
  await metaSet('me', me);
  setState({ me });
  begin();
  void engine.kick(true);
}

export async function signOut() {
  if (getState().presence && getState().presence!.status !== 'off') {
    await setPresence('off').catch(() => {});
    await engine.kick(true).catch(() => {}); // try to send the check-out before leaving
  }
  await remote.signOut();
  await metaSet('me', null);
  setState({ me: null });
}
