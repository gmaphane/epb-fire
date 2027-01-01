import { describe, expect, it } from 'vitest';
import { mapUsable, roughText } from '../src/core/gps';

const fix = (lat: number, lon: number, acc: number) => ({ lat, lon, acc, alt: null, speed: null, heading: null, ts: Date.now() });

describe('which positions the map may centre on', () => {
  it('a GPS fix at HQ is used', () => {
    expect(mapUsable(fix(6.8288, -0.9214, 12))).toEqual({ ok: true, why: null });
  });
  it("a computer's network guess (kilometres off) is not", () => {
    expect(mapUsable(fix(6.84, -0.93, 3500))).toEqual({ ok: false, why: 'rough' });
    expect(roughText(fix(6.84, -0.93, 3500))).toBe('±4 km');
  });
  it('a precise position far from the estate (e.g. Accra) is not', () => {
    expect(mapUsable(fix(5.6037, -0.187, 20))).toEqual({ ok: false, why: 'far' });
  });
  it('no position', () => expect(mapUsable(null).ok).toBe(false));
});
