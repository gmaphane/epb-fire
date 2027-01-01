import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { BUILTIN_BURNT, BUILTIN_SEASON, builtinArea, builtinId, loadBuiltinBurnt, mergeBurnt, setBuiltinHidden } from '../src/core/builtinBurnt';
import { burnStats, scarsOf } from '../src/core/burnt';
import { compartmentNeeds, guidance } from '../src/core/standby';
import { getState, setState } from '../src/core/store';
import type { BurntArea, Compartment } from '../src/core/types';

const DIR = 'src/data/burnt/2026-27/';
const read = (f: string) => readFileSync(DIR + f, 'utf8');
// area_ha from the package's file_list.csv (06 is the sum of its features)
const AREA: Record<string, number> = { '01': 720.1, '02': 576.6, '03': 1820.6, '04': 424.6, '05': 55.5, '06': 12.2 };
const areas = BUILTIN_BURNT.map((d) => builtinArea(d, read(d.file)));
const comps: Compartment[] = JSON.parse(readFileSync('supabase/seed/estate_layers.json', 'utf8')).compartments;

describe('built-in burnt-area maps (Dec 2026 package)', () => {
  it('all six load through the import pipeline, with the right source, date and area', () => {
    expect(areas).toHaveLength(6);
    for (const [i, a] of areas.entries()) {
      const d = BUILTIN_BURNT[i];
      expect(a.id).toBe(builtinId(d.key));
      expect(a.season).toBe(BUILTIN_SEASON);
      expect(a.source).toBe(d.key === '06' ? 'field' : 'satellite');
      expect(a.burnt_on).toBe(d.date);
      expect(a.builtin).toBe(true);
      expect(a.parts).toBeGreaterThan(0);
      expect(Math.abs(a.area_ha - AREA[d.key]) / AREA[d.key]).toBeLessThan(0.03);
    }
  });

  it('the HOLD files are not bundled or listed', () => {
    const bundled = readdirSync(DIR);
    expect(bundled.sort()).toEqual(BUILTIN_BURNT.map((d) => d.file).sort());
    expect(bundled.some((f) => /HOLD/i.test(f))).toBe(false);
    expect(BUILTIN_BURNT.some((d) => /HOLD/i.test(d.file + d.name))).toBe(false);
  });

  it('C011 and C012: no standby needed (compartment and surroundings burnt)', () => {
    const burn = burnStats(comps, scarsOf(areas, BUILTIN_SEASON));
    const needs = compartmentNeeds(comps, [], BUILTIN_SEASON, 2027, burn);
    for (const code of ['C011', 'C012']) {
      const n = needs.find((x) => x.c.code === code)!;
      expect(n, code).toBeTruthy();
      expect(n.need).toBe('burnt');
      expect(n.burntOutside).toBe(true);
      expect(n.source).toBe('map');
      expect(guidance(n)).toBe('No standby needed (compartment and surroundings burnt)');
    }
  });

  it('loads once into the store, no duplicates; hiding takes a map out; an imported copy is not counted twice', async () => {
    setState({ builtinBurnt: [], hiddenBurnt: [] });
    const [a, b] = await Promise.all([loadBuiltinBurnt(), loadBuiltinBurnt()]);
    expect(a).toBe(b);
    await loadBuiltinBurnt();
    expect(getState().builtinBurnt.map((x) => x.id)).toEqual(BUILTIN_BURNT.map((d) => builtinId(d.key)));
    const copy: BurntArea = { ...areas[0], id: 'imported-by-hand', builtin: undefined };
    const other: BurntArea = { ...areas[0], id: 'other', file_name: 'my_own_map.geojson', builtin: undefined };
    expect(mergeBurnt([copy, other], getState().builtinBurnt, []).map((x) => x.id)).toEqual([...BUILTIN_BURNT.map((d) => builtinId(d.key)), 'other']);
    await setBuiltinHidden(builtinId('03'), true);
    expect(mergeBurnt([], getState().builtinBurnt, getState().hiddenBurnt)).toHaveLength(5);
    await setBuiltinHidden(builtinId('03'), false);
    expect(mergeBurnt([], getState().builtinBurnt, getState().hiddenBurnt)).toHaveLength(6);
  });
});

