// How much of each compartment, and of the land around it, the burnt-area maps show as burnt this season.
// Sampled on a grid of points (about 400 per compartment): quick, needs no polygon clipping library, and accurate
// to a few percent, which is plenty for "has it burnt?".
import { pointInPolygon } from './geo';
import { nearestEdge } from './spread';
import type { BurntArea, Compartment, Perimeter } from './types';

/** The land "around" a compartment: the band up to this far outside its edge. */
export const AROUND_M = 500;
/** A compartment (or the land around it) counts as burnt when at least this share is burnt on the maps. */
export const BURNT_SHARE = 0.5;

export interface BurnStat {
  inside: number; // 0–1 share of the compartment burnt
  around: number; // 0–1 share of the land within AROUND_M outside it burnt
  at: number; // ms: newest map that touches it (so a later manual mark by control wins, and a newer map wins over that)
  names: string[]; // maps that touch it
}

interface Scar { box: [number, number, number, number]; poly: GeoJSON.Polygon; at: number; name: string }

const KY = 110_574;
const kx = (lat: number) => 111_320 * Math.cos((lat * Math.PI) / 180);

function boxOf(rings: number[][][]): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of rings[0]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return [x0, y0, x1, y1];
}

/** Burnt shapes that count this season: imported maps, and walked fire perimeters that were closed. */
export function scarsOf(areas: BurntArea[], season: string, perimeters: Perimeter[] = []): Scar[] {
  const out: Scar[] = [];
  const start = Date.parse(`${season.slice(0, 4)}-07-01T00:00:00Z`), end = Date.parse(`${Number(season.slice(0, 4)) + 1}-07-01T00:00:00Z`);
  for (const a of areas) {
    if (a.deleted_at || a.season !== season || a.geojson?.type !== 'MultiPolygon') continue;
    const at = Date.parse(a.client_updated_at) || 0;
    for (const p of a.geojson.coordinates) if (p[0]?.length >= 4) out.push({ box: boxOf(p), poly: { type: 'Polygon', coordinates: p }, at, name: a.name });
  }
  for (const p of perimeters) {
    if (p.state !== 'closed' || p.vertices.length < 3) continue;
    const t = Date.parse(p.closed_at ?? p.started_at);
    if (!(t >= start && t < end)) continue;
    const ring = p.vertices.map((v) => [v.lon, v.lat]);
    ring.push(ring[0]);
    out.push({ box: boxOf([ring]), poly: { type: 'Polygon', coordinates: [ring] }, at: t, name: 'Walked fire edge' });
  }
  return out;
}

/** Burnt shares for every compartment that any burnt shape comes near. Compartments far from all of them are left out. */
export function burnStats(comps: Compartment[], scars: Scar[]): Map<string, BurnStat> {
  const out = new Map<string, BurnStat>();
  if (!scars.length) return out;
  for (const c of comps) {
    if (!c.geojson) continue;
    const polys = c.geojson.type === 'Polygon' ? [c.geojson.coordinates] : c.geojson.coordinates;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of polys) { const b = boxOf(p); x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[2]); y1 = Math.max(y1, b[3]); }
    const lat = (y0 + y1) / 2, sx = kx(lat);
    const pl = AROUND_M / KY, px = AROUND_M / sx;
    const X0 = x0 - px, X1 = x1 + px, Y0 = y0 - pl, Y1 = y1 + pl;
    const near = scars.filter((s) => s.box[2] >= X0 && s.box[0] <= X1 && s.box[3] >= Y0 && s.box[1] <= Y1);
    if (!near.length) continue;
    // grid step so the compartment gets ~400 points (at least 10 m apart)
    const step = Math.max(10, Math.sqrt(((x1 - x0) * sx * (y1 - y0) * KY) / 400));
    const dx = step / sx, dy = step / KY;
    let nIn = 0, bIn = 0, nOut = 0, bOut = 0;
    const touched = new Set<Scar>();
    for (let y = Y0 + dy / 2; y < Y1; y += dy) for (let x = X0 + dx / 2; x < X1; x += dx) {
      const inside = pointInPolygon(y, x, c.geojson);
      if (!inside && nearestEdge(y, x, c.geojson).distM > AROUND_M) continue;
      const hit = near.find((s) => x >= s.box[0] && x <= s.box[2] && y >= s.box[1] && y <= s.box[3] && pointInPolygon(y, x, s.poly));
      if (hit) touched.add(hit);
      if (inside) { nIn++; if (hit) bIn++; } else { nOut++; if (hit) bOut++; }
    }
    if (!touched.size) continue;
    const ts = [...touched];
    out.set(c.code, {
      inside: nIn ? bIn / nIn : 0, around: nOut ? bOut / nOut : 0,
      at: Math.max(...ts.map((s) => s.at)), names: [...new Set(ts.map((s) => s.name))],
    });
  }
  return out;
}

export const pct = (v: number) => `${Math.round(v * 100)}%`;
