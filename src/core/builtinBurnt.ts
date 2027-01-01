// Burnt-area maps that ship with the app (the GIS team's December 2026 package for the 2026-27 season).
// They go through the same reader as an imported file (burntImport.ts) and feed the same burnt shares (burnt.ts),
// so the standby advice treats them exactly like an imported map. They are not synced rows: every device has them,
// nobody can delete them, and each device can hide them (hidden = not drawn and not counted on that device).
// The two HOLD files of the package are deliberately not included (awaiting field / satellite confirmation).
import { metaGet, metaSet } from './db';
import { parseGeoJson, prepare } from './burntImport';
import { getState, setState } from './store';
import type { BurntArea, BurntSource } from './types';

export const BUILTIN_SEASON = '2026-27';

export interface BuiltinDef { key: string; file: string; name: string; date: string; source: BurntSource }

/** Names and dates from the package's file_list.csv (06 is not listed there: name and date from the file itself). */
export const BUILTIN_BURNT: BuiltinDef[] = [
  { key: '01', file: '01_burnt_2026-12-01_late_Nov_to_1_Dec_2026.geojson', name: 'Burnt late Nov to 1 Dec 2026', date: '2026-12-01', source: 'satellite' },
  { key: '02', file: '02_burnt_2026-12-08_2-8_Dec_2026.geojson', name: 'Burnt 2-8 Dec 2026', date: '2026-12-08', source: 'satellite' },
  { key: '03', file: '03_burnt_2026-12-18_9-18_Dec_2026.geojson', name: 'Burnt 9-18 Dec 2026 (main fires)', date: '2026-12-18', source: 'satellite' },
  { key: '04', file: '04_burnt_2026-12-18_by_18_Dec_2026_date_not_resolved.geojson', name: 'Burnt by 18 Dec 2026, date not resolved', date: '2026-12-18', source: 'satellite' },
  { key: '05', file: '05_burnt_2026-12-27_21-27_Dec_2026.geojson', name: 'Burnt 21-27 Dec 2026 (confirmed by Landsat 8)', date: '2026-12-27', source: 'satellite' },
  { key: '06', file: '06_burnt_2026-12-31_field_tracked_not_in_satellite.geojson', name: 'Field-tracked burns not seen by satellite (GPS, 31 Dec 2026)', date: '2026-12-31', source: 'field' },
];

export const builtinId = (key: string) => `builtin-${BUILTIN_SEASON}-${key}`;

/** One bundled file as a burnt-area map, read and cleaned the same way as an imported file. */
export function builtinArea(def: BuiltinDef, text: string): BurntArea {
  // the package is already clipped to 2 km of the estate, simplified and cleaned of specks: keep every shape
  const p = prepare(parseGeoJson(text), { filter: null, estate: null, minHa: 0 });
  return {
    id: builtinId(def.key), name: def.name, season: BUILTIN_SEASON, source: def.source, burnt_on: def.date,
    geojson: p.geojson, area_ha: p.areaHa, parts: p.parts, file_name: def.file, note: 'Built-in (GIS package, Dec 2026)',
    imported_by: '', imported_by_name: 'Built-in', deleted_at: null, client_updated_at: `${def.date}T18:00:00Z`, builtin: true,
  };
}

/**
 * The maps to draw and count: built-ins not hidden on this device, plus imported ones. An imported copy of a built-in
 * file (someone imported it by hand before it was built in) is left out, so nothing counts twice.
 */
export function mergeBurnt(synced: BurntArea[], builtin: BurntArea[], hidden: string[]): BurntArea[] {
  const files = new Set(builtin.map((b) => `${b.season}|${b.file_name.toLowerCase()}`));
  return [
    ...builtin.filter((b) => !hidden.includes(b.id)),
    ...synced.filter((a) => !files.has(`${a.season}|${a.file_name.toLowerCase()}`)),
  ];
}

/** Synced imports that are copies of a built-in file (shown as such in the list). */
export const isBuiltinCopy = (a: BurntArea, builtin: BurntArea[]) =>
  builtin.some((b) => b.season === a.season && b.file_name.toLowerCase() === a.file_name.toLowerCase());

// bundled as separate chunks, fetched when the app starts (and cached by the service worker for offline use)
const files = import.meta.glob('../data/burnt/2026-27/*.geojson', { query: '?raw', import: 'default' }) as Record<string, () => Promise<string>>;

let once: Promise<BurntArea[]> | null = null;

/** Read the bundled maps once per app start and put them in the store (same ids every time, so never twice). */
export function loadBuiltinBurnt(): Promise<BurntArea[]> {
  if (!once) once = (async () => {
    const out: BurntArea[] = [];
    for (const def of BUILTIN_BURNT) {
      const load = Object.entries(files).find(([path]) => path.endsWith('/' + def.file))?.[1];
      if (!load) { console.warn('Built-in burnt-area file missing:', def.file); continue; }
      try { out.push(builtinArea(def, await load())); } catch (e) { console.warn('Built-in burnt-area file could not be read:', def.file, e); }
    }
    const hidden = (await metaGet<string[]>('burnt_hidden').catch(() => undefined)) ?? [];
    setState({ builtinBurnt: out, hiddenBurnt: hidden });
    return out;
  })().catch((e) => { once = null; throw e; });
  return once;
}

/** Hide or show a built-in map on this device. */
export async function setBuiltinHidden(id: string, hide: boolean) {
  const cur = getState().hiddenBurnt;
  const next = hide ? [...new Set([...cur, id])] : cur.filter((x) => x !== id);
  setState({ hiddenBurnt: next });
  await metaSet('burnt_hidden', next);
}
