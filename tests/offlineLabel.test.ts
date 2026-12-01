import { afterEach, describe, expect, it, vi } from 'vitest';
import { isOffline, type SyncState } from '../src/core/sync';

const st = (over: Partial<SyncState>): SyncState => ({
  running: false, reachable: null, pending: 0, errors: 0, lastOkAt: null, lastError: null, needsAuth: false,
  nextRetryAt: null, clockSkewMs: null, simulateOffline: false, failStreak: 0, ...over,
});
afterEach(() => vi.unstubAllGlobals());

describe('when the app says "Offline"', () => {
  it('not at start-up, and not after one or two failed requests while the phone has network', () => {
    vi.stubGlobal('navigator', { onLine: true });
    expect(isOffline(st({ reachable: null }))).toBe(false);
    expect(isOffline(st({ reachable: false, failStreak: 1 }))).toBe(false);
    expect(isOffline(st({ reachable: false, failStreak: 2 }))).toBe(false);
  });
  it('after 3 failures in a row, or straight away when the phone has no network', () => {
    vi.stubGlobal('navigator', { onLine: true });
    expect(isOffline(st({ reachable: false, failStreak: 3 }))).toBe(true);
    vi.stubGlobal('navigator', { onLine: false });
    expect(isOffline(st({ reachable: false, failStreak: 1 }))).toBe(true);
  });
  it('a success clears it; the offline test switch always shows it', () => {
    vi.stubGlobal('navigator', { onLine: false });
    expect(isOffline(st({ reachable: true }))).toBe(false);
    expect(isOffline(st({ simulateOffline: true, reachable: true }))).toBe(true);
  });
});
