import { useEffect, useState } from 'preact/hooks';
import { getAll, metaGet, metaSet, onDbChange } from './db';
import type {
  Asset, Assignment, BarrierCheck, BurntArea, Compartment, CompartmentStatus, StandbyPost, FeedStatus, FuelDryness, RiskConfig, Crew, CrewPosition, FireDanger, Detection, Hazard, Incident, IncidentEvent, MapLayer, Me, Perimeter, PhotoRow, Readiness, Road, TableName,
} from './types';
import type { SyncState } from './sync';
import type { Presence } from './presence';

export interface AppState {
  booted: boolean;
  me: Me | null;
  incidents: Incident[];
  events: IncidentEvent[];
  assignments: Assignment[];
  perimeters: Perimeter[];
  photos: PhotoRow[];
  hazards: Hazard[];
  detections: Detection[];
  assets: Asset[];
  compartments: Compartment[];
  roads: Road[];
  crews: Crew[];
  crewPositions: CrewPosition[];
  fireDanger: FireDanger[];
  readiness: Readiness | null;
  mapLayers: MapLayer[];
  burntAreas: BurntArea[];
  /** burnt-area maps shipped with the app (builtinBurnt.ts) and the ones hidden on this device */
  builtinBurnt: BurntArea[];
  hiddenBurnt: string[];
  barrierChecks: BarrierCheck[];
  fuelDryness: FuelDryness[];
  feedStatus: FeedStatus[];
  riskConfig: RiskConfig[];
  standbyPosts: StandbyPost[];
  compartmentStatus: CompartmentStatus[];
  sync: SyncState | null;
  toast: { text: string; kind: 'ok' | 'warn' | 'err'; id: number; action?: ToastAction } | null;
  theme: 'auto' | 'day' | 'night';
  basemap: 'street' | 'satellite';
  layers: Record<string, boolean>;
  updateReady: (() => void) | null;
  overlay: 'search' | 'info' | null;
  mapFocus: { lat: number; lon: number; zoom: number; t: number } | null;
  /** Map in full-screen mode: no search bar, bottom panel or tab bar; only the rail and the conditions chip. */
  mapFull: boolean;
  presence: Presence | null;
}

const initial: AppState = {
  booted: false,
  me: null,
  incidents: [], events: [], assignments: [], perimeters: [], photos: [], hazards: [], detections: [],
  assets: [], compartments: [], roads: [], crews: [], crewPositions: [], fireDanger: [], readiness: null, mapLayers: [], barrierChecks: [], fuelDryness: [], feedStatus: [], riskConfig: [], standbyPosts: [], compartmentStatus: [], burntAreas: [], builtinBurnt: [], hiddenBurnt: [],
  sync: null,
  toast: null,
  theme: 'auto',
  basemap: 'street',
  layers: {
    compartments: true, roads: true, firebreak: true, water: true, camp: true, crews: true,
    hazards: true, // always on (not a toggle)
    camera: false, tower: false, assembly: false, parking: false, high_risk_zone: false, camera_coverage: false, standby_route: false, burnt_area: false, detections: false, closed_fires: false, standby_post: false, waterway: false, community: false,
  },
  updateReady: null,
  overlay: null,
  mapFocus: null,
  mapFull: false,
  presence: null,
};

let state: AppState = initial;
const subs = new Set<() => void>();
export const getState = () => state;
export function setState(p: Partial<AppState>) {
  state = { ...state, ...p };
  subs.forEach((s) => s());
}

/** Shallow equality: same value, or plain objects/arrays whose top-level entries are identical. */
function same(a: unknown, b: unknown) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const ka = Object.keys(a as object), kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!Object.is((a as any)[k], (b as any)[k])) return false;
  return true;
}

/** Subscribe to a slice of the store; re-renders only when that slice changes (shallow). */
export function useStore<T>(sel: (s: AppState) => T): T {
  const [v, setV] = useState(() => sel(state));
  useEffect(() => {
    let last = sel(state);
    const f = () => { const next = sel(state); if (!same(next, last)) { last = next; setV(() => next); } };
    setV(() => last);
    subs.add(f);
    return () => void subs.delete(f);
  }, []);
  return v;
}

const KEY: Record<TableName, keyof AppState> = {
  incidents: 'incidents', incident_events: 'events', assignments: 'assignments', perimeters: 'perimeters',
  photos: 'photos', hazards: 'hazards', detections: 'detections', assets: 'assets', compartments: 'compartments',
  roads: 'roads', crews: 'crews', readiness: 'readiness', map_layers: 'mapLayers', crew_positions: 'crewPositions', fire_danger: 'fireDanger', barrier_checks: 'barrierChecks', fuel_dryness: 'fuelDryness', feed_status: 'feedStatus', risk_config: 'riskConfig', standby_posts: 'standbyPosts', compartment_status: 'compartmentStatus', burnt_areas: 'burntAreas',
};

async function load(t: TableName) {
  const rows = await getAll<any>(t);
  setState({ [KEY[t]]: t === 'readiness' ? (rows[0] ?? null) : rows } as Partial<AppState>);
}

const dirty = new Set<TableName>();
let scheduled = false;
export function startStoreSync() {
  return onDbChange((t) => {
    if (t === 'outbox' || t === 'meta') return;
    dirty.add(t);
    if (scheduled) return;
    scheduled = true;
    // short debounce: a sync batch of 50 rows reloads each table once, not 50 times
    setTimeout(async () => {
      scheduled = false;
      const ts = [...dirty];
      dirty.clear();
      await Promise.all(ts.map(load));
    }, 80);
  });
}

export async function hydrate() {
  const tables = Object.keys(KEY) as TableName[];
  await Promise.all(tables.map(load));
  const me = (await metaGet<Me>('me')) ?? null;
  const theme = ((await metaGet<AppState['theme']>('theme')) ?? 'auto') as AppState['theme'];
  // every start opens on the street map (burnt areas and overlays read best on it); satellite is one tap away
  const basemap: AppState['basemap'] = 'street';
  const saved = (await metaGet<Record<string, boolean>>('layers')) ?? {};
  // Jan 2027: old fire alerts start hidden (turn them on in Layers when needed); the old standby-post markers are
  // gone (standby is logged on the Standby page now). Applied once to layer choices saved before that.
  if (!(await metaGet<boolean>('layers_2027_01'))) { saved.detections = false; await metaSet('layers', saved); await metaSet('layers_2027_01', true); }
  const layers = { ...initial.layers, ...saved, hazards: true, standby_post: false };
  const mapFull = (await metaGet<boolean>('mapFull')) ?? false;
  setState({ me, theme, basemap, layers, mapFull, booted: true });
}

let toastId = 0;
export interface ToastAction { label: string; run: () => void }
/** A short message at the bottom. With an action (e.g. Undo) it stays a little longer and has a button. */
export function toast(text: string, kind: 'ok' | 'warn' | 'err' = 'ok', action?: ToastAction) {
  const id = ++toastId;
  setState({ toast: { text, kind, id, action } });
  setTimeout(() => {
    if (getState().toast?.id === id) setState({ toast: null });
  }, action ? 7000 : 3500);
}
