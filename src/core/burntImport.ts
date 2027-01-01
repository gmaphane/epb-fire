// Read a burnt-area map (satellite burn scars or field mapping made in GIS) so it can be imported into EmberWatch.
// Accepts GeoJSON, KML, KMZ and shapefiles (a .zip with .shp/.dbf/.prj, or the loose files chosen together).
// Pure functions apart from unzipping (uses the browser's DecompressionStream), so the parsing can be tested.
import proj4 from 'proj4';
import area from '@turf/area';
import { haversineM } from './geo';

/** One polygon: outer ring first, then holes; each ring [lon, lat][] closed. */
export type Poly = number[][][];
export interface RawFeature { polys: Poly[]; props: Record<string, unknown> }
export interface RawMap { features: RawFeature[]; crsNote: string | null; skippedNonPolygon: number }

export const ACCEPT = '.geojson,.json,.kml,.kmz,.zip,.shp,.dbf,.prj,.cpg,.shx';

// ---------------------------------------------------------------- zip (KMZ, zipped shapefiles)

const u16 = (v: DataView, o: number) => v.getUint16(o, true);
const u32 = (v: DataView, o: number) => v.getUint32(o, true);

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Files in a zip archive by name (folders dropped). Stored and deflated entries only (what GIS tools write). */
export async function unzip(buf: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const v = new DataView(buf), b = new Uint8Array(buf);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65_557); i--) if (u32(v, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('This zip file could not be read');
  const count = u16(v, eocd + 10);
  let p = u32(v, eocd + 16);
  const out = new Map<string, Uint8Array>();
  const dec = new TextDecoder();
  for (let k = 0; k < count; k++) {
    if (u32(v, p) !== 0x02014b50) throw new Error('This zip file is damaged');
    const method = u16(v, p + 10), csize = u32(v, p + 20), nlen = u16(v, p + 28), elen = u16(v, p + 30), clen = u16(v, p + 32), lho = u32(v, p + 42);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + elen + clen;
    if (name.endsWith('/') || name.startsWith('__MACOSX')) continue;
    const start = lho + 30 + u16(v, lho + 26) + u16(v, lho + 28);
    const raw = b.subarray(start, start + csize);
    if (method === 0) out.set(name, raw.slice());
    else if (method === 8) out.set(name, await inflateRaw(raw));
  }
  return out;
}

// ---------------------------------------------------------------- coordinate systems

const signedArea = (r: number[][]) => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[i][0] - r[j][0]) * (r[i][1] + r[j][1]); return s / 2; }; // > 0 clockwise
const looksLonLat = (pts: number[][]) => pts.every(([x, y]) => Math.abs(x) <= 180 && Math.abs(y) <= 90);

/** proj4 definition for an EPSG code we may meet in Ghana (UTM WGS84 zones, Web Mercator, Ghana National Grid). */
function epsgDef(code: number): string | null {
  if (code === 4326 || code === 4269 || code === 4258) return 'EPSG:4326';
  if (code === 3857 || code === 900913) return 'EPSG:3857';
  if (code >= 32601 && code <= 32660) return `+proj=utm +zone=${code - 32600} +datum=WGS84 +units=m +no_defs`;
  if (code >= 32701 && code <= 32760) return `+proj=utm +zone=${code - 32700} +south +datum=WGS84 +units=m +no_defs`;
  if (code === 2136) return '+proj=tmerc +lat_0=4.666666666666667 +lon_0=-1 +k=0.99975 +x_0=274319.7391633579 +y_0=0 +a=6378300 +b=6356751.689189189 +towgs84=-199,32,322,0,0,0,0 +to_meter=0.3047997101815088 +no_defs';
  if (code === 25000) return '+proj=tmerc +lat_0=4.666666666666667 +lon_0=-1 +k=0.99975 +x_0=274319.51 +y_0=0 +ellps=clrk80 +towgs84=-130,29,364,0,0,0,0 +units=m +no_defs';
  return null;
}

function epsgFrom(s: string): number | null {
  if (/crs84/i.test(s)) return 4326;
  // GeoJSON "urn:ogc:def:crs:EPSG::32630" / "EPSG:32630"; a .prj WKT may end with AUTHORITY["EPSG","32630"]]
  const m = /EPSG(?::+|\/)(\d{4,6})\b/i.exec(s) ?? /AUTHORITY\["EPSG","(\d{4,6})"\]\s*\]\s*$/i.exec(s.trim());
  return m ? Number(m[1]) : null;
}

/**
 * Put every coordinate into longitude/latitude. `src` is what the file says (EPSG name or .prj text); if it says
 * nothing and the numbers are not degrees, the estate's own zone (UTM 30N) is assumed and said so.
 */
function reproject(features: RawFeature[], src: string | null): string | null {
  const pts = features.flatMap((f) => f.polys.flatMap((p) => p[0].slice(0, 5)));
  if (!pts.length) return null;
  let def: string | null = null, note: string | null = null;
  if (src) {
    const code = epsgFrom(src);
    def = code ? epsgDef(code) : null;
    if (!def && /PROJCS|GEOGCS|PROJCRS|GEOGCRS/.test(src)) def = /^\s*GEOG/.test(src) && /WGS[ _]?84|WGS_1984/i.test(src) ? 'EPSG:4326' : src; // .prj WKT: proj4 reads it
    if (code && !def) throw new Error(`The map is in EPSG:${code}, which EmberWatch can't convert. Save it as WGS 84 (EPSG:4326) and try again.`);
    if (def && def !== 'EPSG:4326') note = `Converted from ${code ? `EPSG:${code}` : 'the file\'s coordinate system'}`;
  }
  if (!def || def === 'EPSG:4326') {
    if (looksLonLat(pts)) return null;
    def = epsgDef(32630)!; note = 'No coordinate system in the file: read as UTM zone 30N (WGS 84)';
  }
  let conv: (xy: number[]) => number[];
  try { const p = proj4(def, 'EPSG:4326'); conv = (xy) => p.forward([xy[0], xy[1]]); } catch { throw new Error('The coordinate system of this file could not be read. Save it as WGS 84 (EPSG:4326) and try again.'); }
  for (const f of features) f.polys = f.polys.map((p) => p.map((r) => r.map(conv)));
  return note;
}

// ---------------------------------------------------------------- GeoJSON

function fromGeometry(g: any, out: Poly[], skip: { n: number }) {
  if (!g) return;
  if (g.type === 'Polygon') out.push(g.coordinates);
  else if (g.type === 'MultiPolygon') out.push(...g.coordinates);
  else if (g.type === 'GeometryCollection') for (const x of g.geometries ?? []) fromGeometry(x, out, skip);
  else skip.n++;
}

export function parseGeoJson(text: string): RawMap {
  let j: any;
  try { j = JSON.parse(text); } catch { throw new Error('This file is not valid GeoJSON'); }
  const feats: any[] = j.type === 'FeatureCollection' ? j.features ?? [] : j.type === 'Feature' ? [j] : [{ type: 'Feature', geometry: j, properties: {} }];
  const skip = { n: 0 };
  const features: RawFeature[] = [];
  for (const f of feats) {
    const polys: Poly[] = [];
    fromGeometry(f?.geometry, polys, skip);
    if (polys.length) features.push({ polys: polys.map((p) => p.map((r: number[][]) => r.map((c) => [Number(c[0]), Number(c[1])]))), props: f.properties ?? {} });
  }
  const crs = j.crs?.properties?.name ?? null;
  return { features, crsNote: reproject(features, crs), skippedNonPolygon: skip.n };
}

// ---------------------------------------------------------------- KML / KMZ

const unxml = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
const ringOf = (s: string) => s.trim().split(/\s+/).map((t) => t.split(',').map(Number)).filter((c) => c.length >= 2 && c.every(Number.isFinite)).map((c) => [c[0], c[1]]);

export function parseKml(text: string): RawMap {
  const t = text.replace(/<(\/?)[\w-]+:/g, '<$1'); // drop namespace prefixes (kml:Polygon → Polygon)
  const features: RawFeature[] = [];
  let skipped = 0;
  for (const pm of t.match(/<Placemark[\s>][\s\S]*?<\/Placemark>/g) ?? []) {
    const props: Record<string, unknown> = {};
    const name = /<name>([\s\S]*?)<\/name>/.exec(pm);
    if (name) props.name = unxml(name[1]);
    for (const m of pm.matchAll(/<SimpleData\s+name="([^"]+)"\s*>([\s\S]*?)<\/SimpleData>/g)) props[m[1]] = unxml(m[2]);
    for (const m of pm.matchAll(/<Data\s+name="([^"]+)"\s*>[\s\S]*?<value>([\s\S]*?)<\/value>/g)) props[m[1]] = unxml(m[2]);
    const polys: Poly[] = [];
    for (const pg of pm.match(/<Polygon[\s>][\s\S]*?<\/Polygon>/g) ?? []) {
      const outer = /<outerBoundaryIs>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/.exec(pg);
      if (!outer) continue;
      const rings = [ringOf(outer[1])];
      for (const h of pg.matchAll(/<innerBoundaryIs>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/g)) rings.push(ringOf(h[1]));
      polys.push(rings);
    }
    if (polys.length) features.push({ polys, props });
    else skipped++;
  }
  return { features, crsNote: null, skippedNonPolygon: skipped }; // KML is always longitude/latitude
}

// ---------------------------------------------------------------- shapefile

/** Attribute table (.dbf): one object per record. */
export function parseDbf(buf: Uint8Array, encoding = 'utf-8'): Record<string, unknown>[] {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const n = u32(v, 4), hlen = u16(v, 8), rlen = u16(v, 10);
  const fields: { name: string; type: string; len: number }[] = [];
  let dec: TextDecoder;
  try { dec = new TextDecoder(encoding); } catch { dec = new TextDecoder(); }
  for (let o = 32; o + 32 <= hlen && buf[o] !== 0x0d; o += 32) {
    const nb = buf.subarray(o, o + 11);
    const z = nb.indexOf(0);
    fields.push({ name: new TextDecoder().decode(nb.subarray(0, z < 0 ? 11 : z)), type: String.fromCharCode(buf[o + 11]), len: buf[o + 16] });
  }
  const rows: Record<string, unknown>[] = [];
  for (let r = 0; r < n; r++) {
    let o = hlen + r * rlen;
    if (o + rlen > buf.length) break;
    const row: Record<string, unknown> = {};
    o += 1; // deletion flag
    for (const f of fields) {
      const s = dec.decode(buf.subarray(o, o + f.len)).trim();
      o += f.len;
      row[f.name] = f.type === 'N' || f.type === 'F' ? (s === '' ? null : Number(s)) : f.type === 'L' ? /^[YyTt]/.test(s) : s;
    }
    rows.push(row);
  }
  return rows;
}

/** Geometry (.shp): polygons only (types 5, 15, 25). Rings are grouped by orientation: clockwise = outer, the rest holes. */
export function parseShp(buf: Uint8Array): { polys: Poly[] | null }[] {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (v.getInt32(0, false) !== 9994) throw new Error('The .shp file could not be read');
  const type = v.getInt32(32, true);
  if (![5, 15, 25, 0].includes(type)) throw new Error('The shapefile has points or lines, not burnt-area shapes (polygons)');
  const out: { polys: Poly[] | null }[] = [];
  let o = 100;
  while (o + 8 <= buf.length) {
    const len = v.getInt32(o + 4, false) * 2;
    const c = o + 8;
    o = c + len;
    if (o > buf.length) break;
    const st = v.getInt32(c, true);
    if (st === 0) { out.push({ polys: null }); continue; }
    const np = v.getInt32(c + 36, true), nv = v.getInt32(c + 40, true);
    const parts: number[] = [];
    for (let i = 0; i < np; i++) parts.push(v.getInt32(c + 44 + i * 4, true));
    const pts = c + 44 + np * 4;
    const rings: number[][][] = [];
    for (let i = 0; i < np; i++) {
      const a = parts[i], b = i + 1 < np ? parts[i + 1] : nv, ring: number[][] = [];
      for (let k = a; k < b; k++) ring.push([v.getFloat64(pts + k * 16, true), v.getFloat64(pts + k * 16 + 8, true)]);
      rings.push(ring);
    }
    const polys: Poly[] = [];
    for (const r of rings) {
      if (signedArea(r) > 0 || !polys.length) polys.push([r]);
      else (polys.find((p) => ringHas(p[0], r[0])) ?? polys[polys.length - 1]).push(r);
    }
    out.push({ polys });
  }
  return out;
}

function ringHas(ring: number[][], [x, y]: number[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function parseShapefile(files: Map<string, Uint8Array>): RawMap {
  const lower = new Map([...files].map(([k, b]) => [k.toLowerCase(), b]));
  const shpName = [...lower.keys()].find((k) => k.endsWith('.shp'));
  if (!shpName) throw new Error('No .shp file found. Choose the .zip, or the .shp, .dbf and .prj files together.');
  const stem = shpName.slice(0, -4);
  const shapes = parseShp(lower.get(shpName)!);
  const cpg = lower.get(stem + '.cpg');
  const enc = cpg ? new TextDecoder().decode(cpg).trim() || 'utf-8' : 'utf-8';
  const dbf = lower.get(stem + '.dbf');
  const rows = dbf ? parseDbf(dbf, /1252|latin/i.test(enc) ? 'windows-1252' : enc) : [];
  const prj = lower.get(stem + '.prj');
  const features: RawFeature[] = [];
  shapes.forEach((s, i) => { if (s.polys?.length) features.push({ polys: s.polys, props: rows[i] ?? {} }); });
  return { features, crsNote: reproject(features, prj ? new TextDecoder().decode(prj) : null), skippedNonPolygon: 0 };
}

// ---------------------------------------------------------------- any file

/** Read the chosen file(s): one GeoJSON / KML / KMZ / zip, or the loose parts of a shapefile. */
export async function readMapFiles(files: { name: string; bytes: ArrayBuffer }[]): Promise<RawMap> {
  if (!files.length) throw new Error('Choose a file');
  const ext = (n: string) => n.toLowerCase().split('.').pop() ?? '';
  if (files.some((f) => ext(f.name) === 'shp')) return parseShapefile(new Map(files.map((f) => [f.name, new Uint8Array(f.bytes)])));
  const f = files[0], e = ext(f.name);
  if (e === 'geojson' || e === 'json') return parseGeoJson(new TextDecoder().decode(f.bytes));
  if (e === 'kml') return parseKml(new TextDecoder().decode(f.bytes));
  if (e === 'kmz' || e === 'zip') {
    const z = await unzip(f.bytes);
    const names = [...z.keys()];
    const kml = names.find((n) => n.toLowerCase().endsWith('.kml'));
    if (names.some((n) => n.toLowerCase().endsWith('.shp'))) return parseShapefile(z);
    if (kml) return parseKml(new TextDecoder().decode(z.get(kml)!));
    const gj = names.find((n) => /\.(geo)?json$/i.test(n));
    if (gj) return parseGeoJson(new TextDecoder().decode(z.get(gj)!));
    throw new Error('The zip has no shapefile, KML or GeoJSON in it');
  }
  if (e === 'gpkg') throw new Error('GeoPackage is not supported yet. In QGIS, export the layer as GeoJSON or a zipped shapefile.');
  throw new Error('Use a GeoJSON, KML, KMZ or shapefile (.zip)');
}

// ---------------------------------------------------------------- choosing and cleaning the shapes

/** Attribute columns that look like a class (few distinct values), e.g. DN 0/1 from a raster made into shapes. */
export function classFields(raw: RawMap): { field: string; values: string[]; guess: string[] | null }[] {
  const out: { field: string; values: string[]; guess: string[] | null }[] = [];
  const keys = new Set(raw.features.flatMap((f) => Object.keys(f.props)));
  for (const k of keys) {
    const vals = new Set(raw.features.map((f) => String(f.props[k] ?? '')));
    if (vals.size < 2 || vals.size > 12) continue;
    const values = [...vals].sort();
    // "burnt" / 1 / the non-zero value of a 0/1 field is the usual way a classification marks burnt pixels
    let guess: string[] | null = null;
    const named = values.filter((x) => /^(burn(t|ed)?|yes|true|fire|scar)$/i.test(x));
    if (named.length) guess = named;
    else if (/^(dn|class|value|gridcode|burn(t|ed)?|label|code|band_?1)$/i.test(k) && values.includes('0')) guess = values.filter((x) => x !== '0' && x !== '');
    out.push({ field: k, values, guess });
  }
  return out.sort((a, b) => Number(!!b.guess) - Number(!!a.guess));
}

/** A date in the file name or the attributes (image or burn date), e.g. burnt_2026-12-20.geojson or S2_20261220. */
export function guessDate(name: string, raw: RawMap): string | null {
  const iso = (y: string, m: string, d: string) => (+m >= 1 && +m <= 12 && +d >= 1 && +d <= 31 ? `${y}-${m}-${d}` : null);
  const fromText = (s: string) => {
    const a = /(20\d\d)[-_.]?(0[1-9]|1[0-2])[-_.]?([0-2]\d|3[01])/.exec(s);
    return a ? iso(a[1], a[2], a[3]) : null;
  };
  let best: string | null = null;
  for (const f of raw.features.slice(0, 500)) for (const [k, val] of Object.entries(f.props)) {
    if (!/date|acq|burn|time|day/i.test(k)) continue;
    const d = fromText(String(val));
    if (d && (!best || d > best)) best = d;
  }
  return best ?? fromText(name);
}

export interface Prepared {
  geojson: GeoJSON.MultiPolygon;
  areaHa: number;
  parts: number;
  vertices: number;
  dropped: { filtered: number; small: number; far: number };
}

export const MIN_HA = 0.1; // ten Sentinel-2 pixels: smaller specks are usually noise
export const NEAR_ESTATE_M = 3000;
export const MAX_VERTICES = 80_000;

/** Douglas–Peucker on a ring, tolerance in metres (local flat approximation; fine at estate scale). */
function simplify(ring: number[][], tolM: number): number[][] {
  if (ring.length <= 5) return ring;
  const lat0 = ring[0][1], kx = 111_320 * Math.cos((lat0 * Math.PI) / 180), ky = 110_574;
  const keep = new Uint8Array(ring.length);
  keep[0] = keep[ring.length - 1] = 1;
  const stack: [number, number][] = [[0, ring.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = ring[a][0] * kx, ay = ring[a][1] * ky, bx = ring[b][0] * kx, by = ring[b][1] * ky;
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    let md = -1, mi = -1;
    for (let i = a + 1; i < b; i++) {
      const px = ring[i][0] * kx - ax, py = ring[i][1] * ky - ay;
      const t = L2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / L2)) : 0;
      const d = Math.hypot(px - t * dx, py - t * dy);
      if (d > md) { md = d; mi = i; }
    }
    if (md > tolM) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  const out = ring.filter((_, i) => keep[i]);
  return out.length >= 4 ? out : ring;
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const close = (r: number[][]) => (r.length && (r[0][0] !== r[r.length - 1][0] || r[0][1] !== r[r.length - 1][1]) ? [...r, r[0]] : r);

/**
 * Keep the burnt shapes near the estate: apply the class choice, drop specks and shapes far away, simplify a little
 * (3 m) so the map stays light for phones, and merge everything into one MultiPolygon.
 */
export function prepare(raw: RawMap, opts: { filter?: { field: string; values: string[] } | null; estate: [number, number, number, number] | null; minHa?: number }): Prepared {
  const minHa = opts.minHa ?? MIN_HA;
  const dropped = { filtered: 0, small: 0, far: 0 };
  const polys: Poly[] = [];
  const e = opts.estate;
  const padLat = NEAR_ESTATE_M / 110_574;
  const padLon = e ? NEAR_ESTATE_M / (111_320 * Math.cos((((e[1] + e[3]) / 2) * Math.PI) / 180)) : 0;
  for (const f of raw.features) {
    if (opts.filter && !opts.filter.values.includes(String(f.props[opts.filter.field] ?? ''))) { dropped.filtered += f.polys.length; continue; }
    for (const p0 of f.polys) {
      const rings = p0.map((r) => close(r.filter((c) => Number.isFinite(c[0]) && Number.isFinite(c[1])))).filter((r) => r.length >= 4);
      if (!rings.length) continue;
      if (e) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const [x, y] of rings[0]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        if (x1 < e[0] - padLon || x0 > e[2] + padLon || y1 < e[1] - padLat || y0 > e[3] + padLat) { dropped.far++; continue; }
      }
      const ha = area({ type: 'Polygon', coordinates: rings } as any) / 10_000;
      if (ha < minHa) { dropped.small++; continue; }
      polys.push(rings.map((r) => simplify(r, 3).map(([x, y]) => [round6(x), round6(y)])));
    }
  }
  const geojson: GeoJSON.MultiPolygon = { type: 'MultiPolygon', coordinates: polys };
  const vertices = polys.reduce((s, p) => s + p.reduce((t, r) => t + r.length, 0), 0);
  return { geojson, areaHa: Math.round((area(geojson as any) / 10_000) * 10) / 10, parts: polys.length, vertices, dropped };
}

/** The estate's extent [west, south, east, north] from the compartments. */
export function estateBox(comps: { geojson: GeoJSON.Polygon | GeoJSON.MultiPolygon }[]): [number, number, number, number] | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const c of comps) {
    const polys = c.geojson.type === 'Polygon' ? [c.geojson.coordinates] : c.geojson.coordinates;
    for (const p of polys) for (const [x, y] of p[0]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  return Number.isFinite(x0) ? [x0, y0, x1, y1] : null;
}

/** km from the estate to the nearest shape in the file (to explain "nothing near the estate"). */
export function distanceFromEstateKm(raw: RawMap, e: [number, number, number, number]): number | null {
  let best = Infinity;
  const cx = (e[0] + e[2]) / 2, cy = (e[1] + e[3]) / 2;
  for (const f of raw.features) for (const p of f.polys) { const [x, y] = p[0][0] ?? []; if (Number.isFinite(x)) best = Math.min(best, haversineM(cy, cx, y, x)); }
  return Number.isFinite(best) ? Math.round(best / 100) / 10 : null;
}
