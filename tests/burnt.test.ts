import { describe, expect, it } from 'vitest';
import proj4 from 'proj4';
import { burnStats, scarsOf } from '../src/core/burnt';
import { classFields, estateBox, guessDate, parseKml, prepare, readMapFiles } from '../src/core/burntImport';
import { compartmentNeeds } from '../src/core/standby';
import type { BurntArea, Compartment, CompartmentStatus } from '../src/core/types';

const D = 0.009; // ≈ 1 km
const sq = (x: number, y: number, w: number): number[][] => [[x, y], [x + w, y], [x + w, y + w], [x, y + w], [x, y]];
const comp = (code: string, x: number, yop = 2025): Compartment => ({
  id: code, code, block: 'Block A', risk_class: 'moderate', risk_score: null, treatment_status: '', props: { yop_youngest: yop },
  geojson: { type: 'Polygon', coordinates: [sq(x, 0, D / 2)] },
});
const comps = [comp('A1', 0), comp('A2', 2 * D), comp('A3', 4 * D)];
const estate = estateBox(comps);
const area = (coords: number[][][][], p: Partial<BurntArea> = {}): BurntArea => ({
  id: 'b1', name: 'Scars', season: '2026-27', source: 'satellite', burnt_on: '2026-12-20', geojson: { type: 'MultiPolygon', coordinates: coords },
  area_ha: 0, parts: coords.length, file_name: 'x.geojson', note: '', imported_by: '', imported_by_name: '', deleted_at: null, client_updated_at: '2026-12-21T00:00:00Z', ...p,
});
const fc = (features: { ring: number[][]; props?: Record<string, unknown> }[], crs?: string) => JSON.stringify({
  type: 'FeatureCollection', ...(crs ? { crs: { type: 'name', properties: { name: crs } } } : {}),
  features: features.map((f) => ({ type: 'Feature', properties: f.props ?? {}, geometry: { type: 'Polygon', coordinates: [f.ring] } })),
});
const enc = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

describe('reading burnt-area files', () => {
  it('GeoJSON: keeps burnt shapes near the estate, drops specks and far shapes, picks the burnt class', async () => {
    const raw = await readMapFiles([{ name: 'burnt_2026-12-20.geojson', bytes: enc(fc([
      { ring: sq(0, 0, D / 4), props: { DN: 1 } }, // 6 ha over A1
      { ring: sq(D, 0, D / 4), props: { DN: 0 } }, // unburnt class
      { ring: sq(2 * D, 0, 0.0001), props: { DN: 1 } }, // speck (~0.01 ha)
      { ring: sq(1, 1, D / 4), props: { DN: 1 } }, // ~150 km away
    ])) }]);
    expect(raw.features).toHaveLength(4);
    const cf = classFields(raw);
    expect(cf[0]).toMatchObject({ field: 'DN', values: ['0', '1'], guess: ['1'] });
    const p = prepare(raw, { filter: { field: 'DN', values: ['1'] }, estate });
    expect(p.parts).toBe(1);
    expect(p.dropped).toEqual({ filtered: 1, small: 1, far: 1 });
    expect(p.areaHa).toBeGreaterThan(5); expect(p.areaHa).toBeLessThan(7);
    expect(guessDate('burnt_2026-12-20.geojson', raw)).toBe('2026-12-20');
  });

  it('GeoJSON in UTM 30N is converted to longitude/latitude', async () => {
    const to = proj4('EPSG:4326', '+proj=utm +zone=30 +datum=WGS84 +units=m +no_defs');
    const [e, n] = to.forward([-0.82, 6.81]);
    const ring = [[e, n], [e + 200, n], [e + 200, n + 200], [e, n + 200], [e, n]];
    const raw = await readMapFiles([{ name: 'scars.geojson', bytes: enc(fc([{ ring }], 'urn:ogc:def:crs:EPSG::32630')) }]);
    const [lon, lat] = raw.features[0].polys[0][0][0];
    expect(lon).toBeCloseTo(-0.82, 5); expect(lat).toBeCloseTo(6.81, 5);
    expect(raw.crsNote).toMatch(/EPSG:32630/);
    // no crs and metre numbers: read as the estate's zone, and said so
    const raw2 = await readMapFiles([{ name: 'scars.geojson', bytes: enc(fc([{ ring }])) }]);
    expect(raw2.features[0].polys[0][0][0][0]).toBeCloseTo(-0.82, 5);
    expect(raw2.crsNote).toMatch(/UTM zone 30N/);
  });

  it('KML with namespace prefixes, holes and extended data', () => {
    const kml = `<?xml version="1.0"?><kml:kml xmlns:kml="http://www.opengis.net/kml/2.2"><kml:Document><kml:Placemark><kml:name>Scar 1</kml:name>
      <kml:ExtendedData><kml:SchemaData><kml:SimpleData name="date">2026-12-18</kml:SimpleData></kml:SchemaData></kml:ExtendedData>
      <kml:Polygon><kml:outerBoundaryIs><kml:LinearRing><kml:coordinates>0,0,0 0.01,0,0 0.01,0.01,0 0,0.01,0 0,0,0</kml:coordinates></kml:LinearRing></kml:outerBoundaryIs>
      <kml:innerBoundaryIs><kml:LinearRing><kml:coordinates>0.004,0.004 0.006,0.004 0.006,0.006 0.004,0.004</kml:coordinates></kml:LinearRing></kml:innerBoundaryIs></kml:Polygon>
      </kml:Placemark><kml:Placemark><kml:name>A point</kml:name><kml:Point><kml:coordinates>0,0</kml:coordinates></kml:Point></kml:Placemark></kml:Document></kml:kml>`;
    const raw = parseKml(kml);
    expect(raw.features).toHaveLength(1);
    expect(raw.skippedNonPolygon).toBe(1);
    expect(raw.features[0].props).toMatchObject({ name: 'Scar 1', date: '2026-12-18' });
    expect(raw.features[0].polys[0]).toHaveLength(2);
    expect(guessDate('x.kml', raw)).toBe('2026-12-18');
  });

  it('zipped shapefile (stored and deflated) with attributes', async () => {
    const outer = sq(0, 0, D / 4).reverse(); // shapefile outer rings run clockwise
    const hole = sq(D / 16, D / 16, D / 16); // holes anticlockwise
    const shp = makeShp([[outer, hole]]);
    const dbf = makeDbf([{ DN: 1 }]);
    const prj = 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
    for (const deflate of [false, true]) {
      const zip = await makeZip([['scars/burnt.shp', shp], ['scars/burnt.dbf', dbf], ['scars/burnt.prj', new TextEncoder().encode(prj)]], deflate);
      const raw = await readMapFiles([{ name: 'burnt.zip', bytes: zip.buffer as ArrayBuffer }]);
      expect(raw.features).toHaveLength(1);
      expect(raw.features[0].props).toEqual({ DN: 1 });
      expect(raw.features[0].polys).toHaveLength(1);
      expect(raw.features[0].polys[0]).toHaveLength(2); // outer + hole
      expect(raw.crsNote).toBeNull();
    }
    // the loose files chosen together work too
    const raw = await readMapFiles([{ name: 'burnt.shp', bytes: shp.buffer as ArrayBuffer }, { name: 'burnt.dbf', bytes: dbf.buffer as ArrayBuffer }]);
    expect(raw.features[0].props).toEqual({ DN: 1 });
  });

  it('explains files it cannot use', async () => {
    await expect(readMapFiles([{ name: 'a.gpkg', bytes: new ArrayBuffer(4) }])).rejects.toThrow(/GeoJSON/);
    await expect(readMapFiles([{ name: 'a.geojson', bytes: enc('{oops') }])).rejects.toThrow(/not valid/);
  });
});

describe('which compartments the maps show as burnt', () => {
  it('shares inside and around', () => {
    const s = burnStats(comps, scarsOf([area([
      [sq(-D, -D, 3 * D / 2 + D / 2)], // covers A1 and all the land around it
      [[[2 * D, 0], [2 * D + D / 4, 0], [2 * D + D / 4, D / 2], [2 * D, D / 2], [2 * D, 0]]], // left half of A2
    ])], '2026-27'));
    expect(s.get('A1')!.inside).toBeCloseTo(1, 1);
    expect(s.get('A1')!.around).toBeGreaterThan(0.9);
    expect(s.get('A2')!.inside).toBeGreaterThan(0.4); expect(s.get('A2')!.inside).toBeLessThan(0.6);
    expect(s.has('A3')).toBe(false);
  });

  it('other seasons and removed maps do not count', () => {
    expect(scarsOf([area([[sq(0, 0, D)]], { season: '2025-26' }), area([[sq(0, 0, D)]], { deleted_at: '2026-12-22T00:00:00Z' })], '2026-27')).toHaveLength(0);
  });

  it('the newer of the map and control\'s own mark decides', () => {
    const burn = burnStats(comps, scarsOf([area([[sq(-D / 10, -D / 10, D)]])], '2026-27')); // A1 fully burnt, map of 21 Dec
    const mark = (at: string): CompartmentStatus => ({ id: '2026-27|A1', season: '2026-27', compartment: 'A1', burnt_inside: false, burnt_outside: false, note: '', set_by: '', set_by_name: '', client_updated_at: at });
    const a1 = (st: CompartmentStatus[]) => compartmentNeeds(comps, st, '2026-27', 2027, burn).find((n) => n.c.code === 'A1')!;
    expect(a1([])).toMatchObject({ need: 'burnt', source: 'map' });
    expect(a1([mark('2026-12-25T00:00:00Z')])).toMatchObject({ need: 'protect', source: 'control' }); // control corrected it later
    expect(a1([mark('2026-12-01T00:00:00Z')])).toMatchObject({ need: 'burnt', source: 'map' }); // the map is newer
  });
});

// ---------------------------------------------------------------- tiny shapefile / zip writers for the tests

function makeShp(polys: number[][][][]): Uint8Array {
  const recs = polys.map((rings) => {
    const pts = rings.flat();
    const len = 44 + rings.length * 4 + pts.length * 16;
    const b = new DataView(new ArrayBuffer(len));
    b.setInt32(0, 5, true);
    b.setInt32(36, rings.length, true); b.setInt32(40, pts.length, true);
    let k = 0;
    rings.forEach((r, i) => { b.setInt32(44 + i * 4, k, true); k += r.length; });
    pts.forEach(([x, y], i) => { b.setFloat64(44 + rings.length * 4 + i * 16, x, true); b.setFloat64(44 + rings.length * 4 + i * 16 + 8, y, true); });
    return new Uint8Array(b.buffer);
  });
  const total = 100 + recs.reduce((s, r) => s + 8 + r.length, 0);
  const out = new Uint8Array(total), v = new DataView(out.buffer);
  v.setInt32(0, 9994, false); v.setInt32(24, total / 2, false); v.setInt32(28, 1000, true); v.setInt32(32, 5, true);
  let o = 100;
  recs.forEach((r, i) => { v.setInt32(o, i + 1, false); v.setInt32(o + 4, r.length / 2, false); out.set(r, o + 8); o += 8 + r.length; });
  return out;
}

function makeDbf(rows: Record<string, number>[]): Uint8Array {
  const fields = Object.keys(rows[0]);
  const hlen = 32 + fields.length * 32 + 1, rlen = 1 + fields.length * 10;
  const out = new Uint8Array(hlen + rows.length * rlen + 1), v = new DataView(out.buffer);
  out[0] = 3; v.setUint32(4, rows.length, true); v.setUint16(8, hlen, true); v.setUint16(10, rlen, true);
  fields.forEach((f, i) => { out.set(new TextEncoder().encode(f), 32 + i * 32); out[32 + i * 32 + 11] = 'N'.charCodeAt(0); out[32 + i * 32 + 16] = 10; });
  out[hlen - 1] = 0x0d;
  rows.forEach((r, j) => {
    const o = hlen + j * rlen;
    out[o] = 0x20;
    fields.forEach((f, i) => out.set(new TextEncoder().encode(String(r[f]).padStart(10)), o + 1 + i * 10));
  });
  out[out.length - 1] = 0x1a;
  return out;
}

async function makeZip(files: [string, Uint8Array][], deflate: boolean): Promise<Uint8Array> {
  const parts: Uint8Array[] = [], central: Uint8Array[] = [];
  let off = 0;
  for (const [name, raw] of files) {
    const data = deflate ? new Uint8Array(await new Response(new Blob([raw as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()) : raw;
    const nb = new TextEncoder().encode(name);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(8, deflate ? 8 : 0, true); lh.setUint32(18, data.length, true); lh.setUint32(22, raw.length, true); lh.setUint16(26, nb.length, true);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(10, deflate ? 8 : 0, true); ch.setUint32(20, data.length, true); ch.setUint32(24, raw.length, true); ch.setUint16(28, nb.length, true); ch.setUint32(42, off, true);
    parts.push(new Uint8Array(lh.buffer), nb, data);
    central.push(new Uint8Array(ch.buffer), nb);
    off += 30 + nb.length + data.length;
  }
  const cdSize = central.reduce((s, c) => s + c.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true); eocd.setUint16(8, files.length, true); eocd.setUint16(10, files.length, true); eocd.setUint32(12, cdSize, true); eocd.setUint32(16, off, true);
  const all = [...parts, ...central, new Uint8Array(eocd.buffer)];
  const out = new Uint8Array(all.reduce((s, a) => s + a.length, 0));
  let o = 0;
  for (const a of all) { out.set(a, o); o += a.length; }
  return out;
}
