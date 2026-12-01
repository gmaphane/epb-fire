import type { Compartment } from './types';
import { pointInPolygon } from './geo';

/**
 * Indicative fire-spread threat to compartments from one fire, given the wind.
 *
 * NOT a fire behaviour model — a transparent ranking aid for the incident commander, based on
 * the wind only (direction and speed), as agreed:
 *  - head-fire rate of spread grows with wind speed;
 *  - spread is elliptical (Anderson 1983 length-to-breadth from wind speed), fastest downwind,
 *    slowest upwind — the fire sits at the rear focus of the ellipse;
 *  - time to reach a compartment = distance to its nearest edge ÷ rate of spread in that direction.
 * Tune ROS_* below once real fire observations are available.
 */

export interface Wind { kmh: number; from: number }
export type ThreatLevel = 'burning' | 'very_high' | 'high' | 'moderate' | 'low';
export interface Threat {
  id: string;
  code: string;
  block: string;
  distM: number; // fire → nearest edge (0 = fire inside)
  bearing: number; // fire → nearest edge, deg
  downwind: boolean; // within ±45° of downwind
  etaMin: number | null; // indicative arrival, minutes
  level: ThreatLevel;
  yop: number | null; // youngest planting year in the compartment (null = no planting record)
  young: boolean; // bamboo planted within YOUNG_MAX_AGE years
  plantedHa: number | null;
}

/** Bamboo this young (years since planting) is treated as young/vulnerable (fire risk config: age 0–3). */
export const YOUNG_MAX_AGE = 3;

const ROS_BASE = 2; // m/min, calm-air grass/understory head fire
const ROS_PER_KMH = 1.2; // m/min added per km/h of 10 m wind

const R = 6371008.8, RAD = Math.PI / 180;
const kx = (lat: number) => R * RAD * Math.cos(lat * RAD);
const KY = R * RAD;


/** Anderson (1983) length-to-breadth ratio from wind speed (mph), capped at 8. */
function lengthToBreadth(kmh: number) {
  const u = kmh * 0.621 * 0.4; // 10 m wind → mid-flame wind (open bamboo/grass, ~0.4)
  return Math.min(8, Math.max(1, 0.936 * Math.exp(0.2566 * u) + 0.461 * Math.exp(-0.1548 * u) - 0.397));
}

/** Head ROS (m/min) and ellipse eccentricity for a wind. */
export function spreadParams(w: Wind) {
  const head = ROS_BASE + ROS_PER_KMH * Math.max(0, w.kmh);
  const lb = lengthToBreadth(w.kmh);
  const e = Math.sqrt(1 - 1 / (lb * lb));
  return { head, e, downwind: (w.from + 180) % 360 };
}
/** Rate of spread (m/min) in direction `bearing` (deg) from the ignition point. */
export function rosAt(bearing: number, p: ReturnType<typeof spreadParams>) {
  const th = ((bearing - p.downwind) * RAD);
  return (p.head * (1 - p.e)) / (1 - p.e * Math.cos(th));
}

/** Nearest point on the polygon boundary to (lat, lon): distance (m) and bearing (deg). */
export function nearestEdge(lat: number, lon: number, g: Compartment['geojson']) {
  const sx = kx(lat);
  let best = Infinity, bx = 0, by = 0;
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  for (const poly of polys)
    for (const ring of poly)
      for (let i = 1; i < ring.length; i++) {
        const ax = (ring[i - 1][0] - lon) * sx, ay = (ring[i - 1][1] - lat) * KY;
        const cx = (ring[i][0] - lon) * sx, cy = (ring[i][1] - lat) * KY;
        const vx = cx - ax, vy = cy - ay, L2 = vx * vx + vy * vy;
        const t = L2 ? Math.max(0, Math.min(1, -(ax * vx + ay * vy) / L2)) : 0;
        const px = ax + t * vx, py = ay + t * vy, d = Math.hypot(px, py);
        if (d < best) { best = d; bx = px; by = py; }
      }
  return { distM: best, bearing: ((Math.atan2(bx, by) / RAD) + 360) % 360 };
}

const num = (v: unknown) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const levelOf = (eta: number | null): ThreatLevel => (eta == null ? 'low' : eta <= 30 ? 'very_high' : eta <= 60 ? 'high' : eta <= 180 ? 'moderate' : 'low');

/**
 * Threat to every compartment within `maxKm` of the fire, most urgent first.
 * Without wind data, ETA uses calm-air spread (direction-free) and is flagged by `wind === null`.
 */
export function threats(fire: { lat: number; lon: number }, comps: Compartment[], wind: Wind | null, maxKm = 6, year = new Date().getFullYear()): Threat[] {
  const w: Wind = wind ?? { kmh: 0, from: 0 };
  const out: Threat[] = [];
  for (const c of comps) {
    const inside = pointInPolygon(fire.lat, fire.lon, c.geojson);
    const { distM, bearing } = inside ? { distM: 0, bearing: 0 } : nearestEdge(fire.lat, fire.lon, c.geojson);
    if (distM > maxKm * 1000) continue;
    const p = spreadParams(w);
    const ros = rosAt(bearing, p);
    const etaMin = inside ? 0 : distM / ros;
    const off = Math.abs(((bearing - p.downwind + 540) % 360) - 180);
    out.push({
      id: c.id, code: c.code, block: c.block, distM, bearing, downwind: !!wind && w.kmh >= 3 && off <= 45,
      etaMin, level: inside ? 'burning' : levelOf(etaMin),
      yop: num(c.props?.yop_youngest), young: num(c.props?.yop_youngest) != null && year - num(c.props?.yop_youngest)! <= YOUNG_MAX_AGE,
      plantedHa: num(c.props?.planted_ha),
    });
  }
  return out.sort((a, b) => (a.etaMin ?? 1e9) - (b.etaMin ?? 1e9));
}

/** Polygon [lat, lon][] reached after `minutes` (for drawing the likely spread area). */
export function spreadEllipse(fire: { lat: number; lon: number }, wind: Wind, minutes = 60, steps = 48): [number, number][] {
  const p = spreadParams(wind);
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const b = (i / steps) * 360;
    const r = rosAt(b, p) * minutes;
    pts.push([fire.lat + (r * Math.cos(b * RAD)) / KY, fire.lon + (r * Math.sin(b * RAD)) / kx(fire.lat)]);
  }
  return pts;
}

/**
 * Where the fire could be over time, if nobody stops it, with the wind changing hour by hour.
 * Same spread rule as above, applied in small time steps with Huygens' principle (as fire-growth models such as
 * FARSITE do): every point on the fire edge spreads like a small fire of its own, shaped by the wind at that
 * moment, and the new edge is the outline of all of them. So a wind shift turns the head towards the new downwind
 * direction. It ignores crews, terrain, fuel differences and firebreaks: a "worst plausible" guide for where to
 * look and who is in the way, not a prediction.
 *
 * windAt(ms) gives the wind at a moment (null = unknown: spreads at calm-air speed). Returns one shape per
 * stepMin from `from` to `to`, each with the time it stands for.
 */
export interface SpreadFrame { t: number; poly: [number, number][]; headM: number }
export function simulateSpread(fire: { lat: number; lon: number }, from: number, to: number, windAt: (ms: number) => Wind | null,
  opts: { stepMin?: number; points?: number } = {}): SpreadFrame[] {
  const stepMin = opts.stepMin ?? 10, n = opts.points ?? 72;
  // fire edge in local metres (x east, y north), counter-clockwise, starting as a 1 m circle
  let xs = Array.from({ length: n }, (_, i) => Math.cos((2 * Math.PI * i) / n));
  let ys = Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * i) / n));
  const DIRS = 72;
  const frames: SpreadFrame[] = [];
  const shape = (t: number): SpreadFrame => {
    const poly: [number, number][] = [];
    let headM = 0;
    for (let i = 0; i <= n; i++) {
      const k = i % n;
      headM = Math.max(headM, Math.hypot(xs[k], ys[k]));
      poly.push([fire.lat + ys[k] / KY, fire.lon + xs[k] / kx(fire.lat)]);
    }
    return { t, poly, headM };
  };
  frames.push(shape(from));
  for (let t = from; t < to; t += stepMin * 60_000) {
    const dt = Math.min(stepMin, (to - t) / 60_000);
    const p = spreadParams(windAt(t + (dt * 60_000) / 2) ?? { kmh: 0, from: 0 });
    // the small fire's shape: how far it gets in each compass direction in dt (x east, y north)
    const vx: number[] = [], vy: number[] = [];
    for (let j = 0; j < DIRS; j++) { const b = (j / DIRS) * 360, d = rosAt(b, p) * dt; vx.push(d * Math.sin(b * RAD)); vy.push(d * Math.cos(b * RAD)); }
    const nx: number[] = [], ny: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = (i + n - 1) % n, c = (i + 1) % n;
      const tx = xs[c] - xs[a], ty = ys[c] - ys[a];
      const L = Math.hypot(tx, ty) || 1;
      const ox = ty / L, oy = -tx / L; // outward normal of a counter-clockwise edge
      // the point of the small fire furthest out along this normal
      let best = 0, bv = -Infinity;
      for (let j = 0; j < DIRS; j++) { const v = vx[j] * ox + vy[j] * oy; if (v > bv) { bv = v; best = j; } }
      nx.push(xs[i] + vx[best]); ny.push(ys[i] + vy[best]);
    }
    // re-space the points evenly along the new edge so the outline stays smooth
    const seg: number[] = [0];
    for (let i = 1; i <= n; i++) seg.push(seg[i - 1] + Math.hypot(nx[i % n] - nx[i - 1], ny[i % n] - ny[i - 1]));
    const total = seg[n];
    const rx: number[] = [], ry: number[] = [];
    for (let k = 0, i = 0; k < n; k++) {
      const s = (k / n) * total;
      while (i < n - 1 && seg[i + 1] < s) i++;
      const f = seg[i + 1] > seg[i] ? (s - seg[i]) / (seg[i + 1] - seg[i]) : 0;
      rx.push(nx[i] + f * (nx[(i + 1) % n] - nx[i])); ry.push(ny[i] + f * (ny[(i + 1) % n] - ny[i]));
    }
    xs = rx; ys = ry;
    frames.push(shape(t + dt * 60_000));
  }
  return frames;
}

/** Wind at a moment from an hourly forecast (nearest hour; direction and speed held between hours). */
export function windFromHourly(hours: { t: number; kmh: number; from: number }[]): (ms: number) => Wind | null {
  if (!hours.length) return () => null;
  return (ms) => {
    let best = hours[0];
    for (const h of hours) if (Math.abs(h.t - ms) < Math.abs(best.t - ms)) best = h;
    return Math.abs(best.t - ms) <= 3 * 3600e3 ? { kmh: best.kmh, from: best.from } : null;
  };
}

/** Over this long (either side of the reading), the latest current wind gives way to the hourly forecast. */
export const BLEND_MS = 60 * 60_000;

/**
 * Wind for the simulation: the latest current reading at its time, easing into the hourly forecast over BLEND_MS.
 * The forecast is model output updated every few hours; the current reading is refreshed every 10–15 min, so a
 * shift the forecast hasn't caught yet still turns the simulated fire straight away. Direction is blended the short
 * way round the compass (350° → 10° passes through north), speed linearly.
 */
export function blendWind(cur: (Wind & { at: number }) | null, forecast: (ms: number) => Wind | null, blendMs = BLEND_MS): (ms: number) => Wind | null {
  if (!cur) return forecast;
  return (ms) => {
    const f = forecast(ms);
    if (!f) return { kmh: cur.kmh, from: cur.from };
    const w = Math.max(0, 1 - Math.abs(ms - cur.at) / blendMs); // weight of the current reading
    if (w === 0) return f;
    const d = ((f.from - cur.from + 540) % 360) - 180;
    return { kmh: w * cur.kmh + (1 - w) * f.kmh, from: (((cur.from + d * (1 - w)) % 360) + 360) % 360 };
  };
}

export const THREAT_LABEL: Record<ThreatLevel, string> = { burning: 'Burning', very_high: 'Very high', high: 'High', moderate: 'Moderate', low: 'Low' };
