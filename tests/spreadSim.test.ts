import { describe, expect, it } from 'vitest';
import { rosAt, simulateSpread, spreadEllipse, spreadParams, windFromHourly } from '../src/core/spread';
import { bearingDeg, haversineM } from '../src/core/geo';

const fire = { lat: 6.8, lon: -0.9 };
const T0 = Date.parse('2026-11-30T12:00:00Z');
const H = 3600e3;
// furthest point of a shape from the fire, and its bearing
const head = (poly: [number, number][]) => poly.reduce((b, p) => { const d = haversineM(fire.lat, fire.lon, p[0], p[1]); return d > b.d ? { d, brg: bearingDeg(fire.lat, fire.lon, p[0], p[1]) } : b; }, { d: 0, brg: 0 });

describe('fire spread over time', () => {
  it('steady wind: matches the one-shape rule (same speed and direction)', () => {
    const w = { kmh: 15, from: 45 }; // from NE → head goes SW (225°)
    const frames = simulateSpread(fire, T0, T0 + H, () => w);
    const sim = head(frames[frames.length - 1].poly);
    const one = head(spreadEllipse(fire, w, 60));
    expect(sim.d).toBeCloseTo(one.d, -1); // within ~10 m
    expect(sim.brg).toBeCloseTo(225, -1);
    expect(sim.d).toBeCloseTo(rosAt(225, spreadParams(w)) * 60, -1);
  });
  it('a frame every 10 minutes, each with its time; the area only grows', () => {
    const frames = simulateSpread(fire, T0, T0 + 2 * H, () => ({ kmh: 10, from: 90 }));
    expect(frames).toHaveLength(13);
    expect(frames[0].t).toBe(T0);
    expect(frames[12].t).toBe(T0 + 2 * H);
    for (let i = 1; i < frames.length; i++) expect(frames[i].headM).toBeGreaterThan(frames[i - 1].headM);
  });
  it('a wind shift bends the shape: the head ends up between the two downwind directions', () => {
    // first hour from N (head goes S, 180°), second hour from E (head goes W, 270°)
    const windAt = (ms: number) => (ms < T0 + H ? { kmh: 20, from: 0 } : { kmh: 20, from: 90 });
    const h = head(simulateSpread(fire, T0, T0 + 2 * H, windAt).at(-1)!.poly);
    expect(h.brg).toBeGreaterThan(180);
    expect(h.brg).toBeLessThan(270);
  });
  it('no wind data: spreads slowly in every direction (calm-air speed), never "no spread"', () => {
    const f = simulateSpread(fire, T0, T0 + H, () => null).at(-1)!;
    const ds = f.poly.map((p) => haversineM(fire.lat, fire.lon, p[0], p[1]));
    expect(Math.min(...ds)).toBeGreaterThan(100); // 2 m/min × 60 min = 120 m
    expect(Math.max(...ds) - Math.min(...ds)).toBeLessThan(5);
  });
  it('hourly forecast lookup: nearest hour; unknown far from any forecast hour', () => {
    const w = windFromHourly([{ t: T0, kmh: 5, from: 10 }, { t: T0 + H, kmh: 25, from: 200 }]);
    expect(w(T0 + 20 * 60e3)).toEqual({ kmh: 5, from: 10 });
    expect(w(T0 + 40 * 60e3)).toEqual({ kmh: 25, from: 200 });
    expect(w(T0 + 10 * H)).toBeNull();
    expect(windFromHourly([])(T0)).toBeNull();
  });
});
