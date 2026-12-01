import { pointInPolygon } from './geo';
import { nearestEdge } from './spread';
import type { Compartment } from './types';

/** Beyond this, "x km from C078" stops being useful: say the fire is outside the estate. */
export const NEAR_MAX_M = 10_000;

export interface Near { code: string; block: string; distM: number } // distM 0 = inside

const cache = new WeakMap<Compartment[], Map<string, Near | null>>();

/** The compartment a point is in, or the nearest one and how far its edge is (cached per compartment list). */
export function nearestCompartment(lat: number, lon: number, comps: Compartment[]): Near | null {
  let m = cache.get(comps);
  if (!m) cache.set(comps, (m = new Map()));
  const k = `${lat.toFixed(6)},${lon.toFixed(6)}`;
  if (m.has(k)) return m.get(k)!;
  let best: Near | null = null;
  for (const c of comps) {
    if (!c.geojson) continue;
    if (pointInPolygon(lat, lon, c.geojson)) { best = { code: c.code, block: c.block, distM: 0 }; break; }
    const d = nearestEdge(lat, lon, c.geojson).distM;
    if (!best || d < best.distM) best = { code: c.code, block: c.block, distM: d };
  }
  m.set(k, best);
  return best;
}

export const fmtNear = (m: number) => (m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`);

/**
 * Where a fire is, in words everyone on the estate understands: "B108" when inside a compartment, otherwise
 * "200 m from B108" (nearest compartment edge), and only far away "Outside the estate".
 */
export function placeOf(inc: { compartment?: string | null; block?: string | null; lat: number; lon: number }, comps: Compartment[]): string {
  if (inc.compartment) return inc.compartment;
  const n = comps.length ? nearestCompartment(inc.lat, inc.lon, comps) : null;
  if (n && n.distM === 0) return n.code;
  if (n && n.distM <= NEAR_MAX_M) return `${fmtNear(n.distM)} from ${n.code}`;
  return inc.block ?? 'Outside the estate';
}
