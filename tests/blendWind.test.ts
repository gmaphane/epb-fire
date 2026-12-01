import { describe, expect, it } from 'vitest';
import { blendWind, BLEND_MS, simulateSpread, windFromHourly } from '../src/core/spread';
import { bearingDeg, haversineM } from '../src/core/geo';

const T = Date.UTC(2026, 11, 1, 12);
const H = 3600e3;
// the forecast still says NE (from 45°) for the whole day
const fc = windFromHourly(Array.from({ length: 13 }, (_, k) => ({ t: T + (k - 6) * H, kmh: 15, from: 45 })));

describe('latest wind reading eases into the forecast', () => {
  it('no reading: the forecast as it is', () => {
    expect(blendWind(null, fc)(T)).toEqual({ kmh: 15, from: 45 });
  });
  it('at the reading time the reading wins; after the blend time the forecast does', () => {
    const w = blendWind({ kmh: 25, from: 135, at: T }, fc);
    expect(w(T)).toEqual({ kmh: 25, from: 135 });
    expect(w(T + BLEND_MS)).toEqual({ kmh: 15, from: 45 });
    const mid = w(T + BLEND_MS / 2)!;
    expect(mid.kmh).toBeCloseTo(20, 5);
    expect(mid.from).toBeCloseTo(90, 5);
  });
  it('turns the short way round the compass (350° → 10° passes through north)', () => {
    const f = windFromHourly([{ t: T, kmh: 10, from: 10 }]);
    const mid = blendWind({ kmh: 10, from: 350, at: T - BLEND_MS / 2 }, f)(T)!;
    expect(Math.min(mid.from, 360 - mid.from)).toBeCloseTo(0, 5);
  });
  it('a wind shift the forecast missed turns the simulated fire straight away', () => {
    const fire = { lat: 6.8, lon: -0.8 };
    const head = (windAt: (ms: number) => { kmh: number; from: number } | null) => {
      const last = simulateSpread(fire, T, T + H, windAt).at(-1)!;
      let best = last.poly[0], d = 0;
      for (const p of last.poly) { const m = haversineM(fire.lat, fire.lon, p[0], p[1]); if (m > d) { d = m; best = p; } }
      return bearingDeg(fire.lat, fire.lon, best[0], best[1]);
    };
    // forecast only: wind from NE pushes the fire SW (~225°)
    expect(Math.abs(head(fc) - 225)).toBeLessThan(30);
    // the latest reading says the wind is now from the SE: the first hour heads NW-ish (well away from SW)
    const turned = head(blendWind({ kmh: 15, from: 135, at: T }, fc));
    expect(Math.abs(turned - 225)).toBeGreaterThan(30);
  });
});
