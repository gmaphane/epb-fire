import type { BarrierSummary } from '../../supabase/functions/_shared/barriers';
import type { DrynessClass } from '../../supabase/functions/_shared/dryness';
export type Role = 'reporter' | 'responder' | 'coordinator' | 'manager' | 'admin';

export type IncidentStatus =
  | 'reported'
  | 'confirmed'
  | 'responding'
  | 'on_scene'
  | 'contained'
  | 'controlled'
  | 'out'
  | 'dismissed';

export type SyncState = 'pending' | 'synced' | 'error';

/** Local-only bookkeeping, stripped before sending to the server. */
export interface Local {
  _sync?: SyncState;
}

export interface Me {
  id: string;
  name: string;
  role: Role;
  crew_id: string | null;
}

export interface Incident extends Local {
  id: string;
  code: string | null; // server-assigned, e.g. F-2026-0001
  label: string; // device-provisional label, e.g. "F-4K2A"
  status: IncidentStatus;
  source: 'tower' | 'camera' | 'satellite' | 'patrol' | 'community' | 'other';
  size_class: 'unknown' | 'small' | 'medium' | 'large';
  /** SOP 4.1 fire category 1–5 (null = not assessed yet). */
  category?: 1 | 2 | 3 | 4 | 5 | null;
  /** When the fire was declared Out: starts the Fire Watch Patrol and the report deadlines. */
  out_at?: string | null;
  /** When the Incident Report was submitted to the GM and VP of Forestry. */
  report_submitted_at?: string | null;
  notes: string;
  lat: number;
  lon: number;
  accuracy_m: number | null;
  location_estimated: boolean;
  block: string | null;
  compartment: string | null;
  reported_by: string;
  reported_by_name: string;
  reported_at: string;
  client_updated_at: string;
  updated_at?: string;
  cause: string | null;
  area_ha: number | null;
  dismiss_reason: string | null;
  detection_id: string | null;
  deleted_at: string | null;
  /** gps = device fix, map = pin dropped, manual = typed (e.g. read out over radio), satellite = hotspot */
  location_source: 'gps' | 'map' | 'manual' | 'satellite';
  observer_name: string | null;
  relayed_via: 'radio' | 'phone' | null;
  observed_at: string | null;
}

export type EventKind =
  | 'reported'
  | 'status'
  | 'note'
  | 'dispatch'
  | 'ack'
  | 'en_route'
  | 'on_scene'
  | 'need_support'
  | 'photo'
  | 'perimeter'
  | 'hazard';

export interface IncidentEvent extends Local {
  id: string;
  incident_id: string;
  kind: EventKind;
  payload: Record<string, unknown>;
  lat: number | null;
  lon: number | null;
  accuracy_m: number | null;
  by: string;
  by_name: string;
  client_ts: string;
  received_at?: string;
  updated_at?: string;
}

export type AssignmentState = 'dispatched' | 'acknowledged' | 'en_route' | 'on_scene' | 'released';

export interface Assignment extends Local {
  id: string;
  incident_id: string;
  crew_id: string | null;
  user_id: string | null;
  state: AssignmentState;
  instruction: string;
  need_support: boolean;
  dispatched_by: string;
  dispatched_at: string;
  acked_at: string | null;
  acked_by: string | null;
  en_route_at: string | null;
  on_scene_at: string | null;
  client_updated_at: string;
  updated_at?: string;
}

export interface Vertex {
  lat: number;
  lon: number;
  acc: number | null;
  ts: string;
  manual?: boolean;
}

export interface Perimeter extends Local {
  id: string;
  incident_id: string;
  state: 'recording' | 'paused' | 'closed';
  vertices: Vertex[];
  rejected_fixes: number;
  area_ha: number | null;
  length_km: number | null;
  walk_seconds: number;
  started_at: string;
  closed_at: string | null;
  by: string;
  client_updated_at: string;
  updated_at?: string;
}

export interface PhotoRow extends Local {
  id: string;
  incident_id: string;
  storage_path: string;
  lat: number | null;
  lon: number | null;
  accuracy_m: number | null;
  heading: number | null;
  taken_at: string;
  by: string;
  uploaded: boolean;
  client_updated_at: string;
  updated_at?: string;
}

export interface Hazard extends Local {
  id: string;
  kind: 'road_blocked' | 'tree_down' | 'bridge' | 'other';
  note: string;
  lat: number;
  lon: number;
  by: string;
  created_at: string;
  resolved_at: string | null;
  client_updated_at: string;
  updated_at?: string;
}

export interface Detection {
  id: string;
  source: string; // e.g. VIIRS_SNPP
  acq_time: string;
  confidence: string;
  frp: number | null;
  lat: number;
  lon: number;
  promoted_incident_id: string | null;
  compartment?: string | null; // nearest compartment (server-computed)
  distance_m?: number | null; // 0 = inside
  block?: string | null; // block of the nearest compartment (server-computed)
  notified_at?: string | null;
  barriers?: BarrierSummary | null; // what lies between it and the compartment (server-computed, within 2 km)
  client_updated_at: string;
  updated_at?: string;
}

export type AssetKind = 'water' | 'camera' | 'tower' | 'camp' | 'assembly' | 'standby_post' | 'parking' | 'community';
export interface Asset {
  id: string;
  kind: AssetKind;
  name: string;
  lat: number;
  lon: number;
  props: Record<string, unknown>;
  updated_at?: string;
}

export interface Compartment {
  id: string;
  code: string;
  block: string;
  geojson: GeoJSON.Polygon | GeoJSON.MultiPolygon;
  risk_class: 'low' | 'moderate' | 'high' | 'very_high' | 'extreme';
  risk_score: number | null;
  treatment_status: string;
  props?: Record<string, unknown>;
  // estate edge (server-computed by refresh_fire_risk_layers): share of its edge with a checked barrier / only
  // unverified barriers / no mapped barrier along the outward 2 km
  edge?: boolean;
  edge_length_m?: number | null;
  edge_protected_pct?: number | null;
  edge_uncertain_pct?: number | null;
  edge_gap_pct?: number | null;
  edge_checked_at?: string | null;
  updated_at?: string;
}

export interface Road {
  id: string;
  name: string;
  geojson: GeoJSON.LineString;
  passable: boolean;
  props?: Record<string, unknown>;
  updated_at?: string;
}

/** Reference overlays: firebreaks, high-risk zones, camera views, patrol routes, burnt-area history, waterways,
 *  plantain farms, and the server-computed estate edge, its 2 km zones and its gaps (no / only unverified barriers). */
export type MapLayerKind = 'firebreak' | 'high_risk_zone' | 'camera_coverage' | 'standby_route' | 'burnt_area' | 'waterway'
  | 'plantain_farm' | 'estate_boundary' | 'edge_zone' | 'edge_gap';
export interface MapLayer {
  id: string;
  layer: MapLayerKind;
  name: string;
  geojson: GeoJSON.Geometry;
  props: Record<string, unknown>;
  updated_at?: string;
}

export interface Crew {
  id: string;
  name: string;
  block: string;
  shift: 'day' | 'night' | 'support';
  updated_at?: string;
}

export interface Readiness {
  id: string; // singleton "site"
  level: 'green' | 'amber' | 'red';
  note: string;
  set_by: string;
  client_updated_at: string;
  updated_at?: string;
}

/** Live location shared by a crew member (one row per user, id = user id). */
export type CrewPosStatus = 'standby' | 'en_route' | 'on_scene' | 'off';
export interface CrewPosition extends Local {
  id: string;
  user_id: string;
  name: string;
  crew_id: string | null;
  status: CrewPosStatus;
  incident_id: string | null;
  lat: number;
  lon: number;
  acc: number | null;
  heading: number | null;
  speed: number | null;
  fix_at: string;
  client_updated_at: string;
  updated_at?: string;
}

/** Daily fire danger rating per block (server-computed 05:45, updated 11:45). */
export type DangerLevel = 'low' | 'moderate' | 'high' | 'very_high' | 'extreme';
export interface FireDanger {
  id: string; // YYYY-MM-DD (estate = worst block) or YYYY-MM-DD|A (one block)
  day: string;
  block?: string | null; // 'Block A' … ; null/absent = estate row
  level: DangerLevel;
  fdi?: number | null; // Lowveld Fire Danger Index (sets the level: Blue … Red)
  fwi?: number | null; // Canadian Fire Weather Index and its fuel moisture codes
  ffmc?: number | null;
  dmc?: number | null;
  dc?: number | null;
  isi?: number | null;
  bui?: number | null;
  ffwi: number | null;
  temp_max_c: number | null;
  rh_min_pct: number | null;
  wind_max_kmh: number | null;
  wind_from_deg: number | null;
  days_since_rain: number | null;
  rain_24h_mm: number | null;
  basis: string;
  client_updated_at: string;
  updated_at?: string;
}

/** A field check of a potential fire barrier (road, firebreak, stream, plantain farm). Append-only: each check is kept.
 *  The server applies the newest check to the barrier and redraws the estate-edge gaps near it. */
export interface BarrierCheck {
  id: string;
  barrier_id: string; // road or map layer row id
  barrier_name: string;
  checked_at: string;
  by: string;
  by_name: string;
  width_m: number | null; // measured; null = not measured
  continuity: 'continuous' | 'broken' | 'unknown';
  condition: 'good' | 'fair' | 'poor' | 'unknown';
  note: string;
  lat: number | null;
  lon: number | null;
  accuracy_m: number | null;
  client_updated_at: string;
  updated_at?: string;
  _sync?: SyncState;
}

/** Weekly fuel dryness (Sentinel-2 NDMI) for a compartment or its 2 km edge zone (server-computed). */
export interface FuelDryness {
  id: string; // 'compartment|A016' | 'edge_zone|A016'
  zone_kind: 'compartment' | 'edge_zone';
  compartment: string;
  block: string | null;
  ndmi_p25: number | null;
  ndmi_p50: number | null;
  ndmi_p75: number | null;
  usable_pct: number | null; // share of the zone with a clear view in the window
  class: DrynessClass;
  class_basis: string;
  window_from: string | null;
  window_to: string | null;
  cadence: 'weekly' | 'fortnightly' | 'monthly' | 'none';
  images: { date: string; cloud_pct: number | null }[];
  fuel_load_t_ha: number | null; // only where data exist; never guessed
  fuel_load_source: string | null;
  computed_at: string;
  updated_at?: string;
}

/** When each server data feed last ran and last succeeded (so the app can show "data last updated" and stale warnings). */
export interface FeedStatus {
  id: 'firms' | 'dryness' | string;
  last_attempt: string | null;
  last_ok: string | null;
  detail: string;
  updated_at?: string;
}
/** Settings for the fire-risk analysis (one row, id 'site'); the app reads params.risk and params.dryness. */
export interface RiskConfig {
  id: string;
  params: Record<string, unknown>;
  updated_at?: string;
}

/**
 * A standby group (or the water tractor) as control logs it after calling the field at the start of a shift:
 * "in Block C we have 2 people in compartment 22". Most standby crews have no phone, so control places them.
 * A row belongs to one shift; "ended_at" takes it off the map early (moved or stood down).
 */
export type StandbyKind = 'crew' | 'tractor';
export type Shift = 'day' | 'night';
export interface StandbyPost extends Local {
  id: string;
  kind: StandbyKind;
  shift_date: string; // YYYY-MM-DD the shift started (a night shift belongs to the evening it began)
  shift: Shift;
  block: string | null;
  compartment: string | null;
  lat: number;
  lon: number;
  people: number;
  equipment: Record<string, number>; // knapsack, beater, rake, cutlass, torch, radio: how many
  leader: string;
  contact: string; // phone or radio call sign
  note: string;
  logged_by: string;
  logged_by_name: string;
  ended_at: string | null;
  client_updated_at: string;
  updated_at?: string;
}

/** What control knows about a compartment this fire season: burnt inside, and whether the land around it has burnt. */
export interface CompartmentStatus extends Local {
  id: string; // `${season}|${compartment code}`
  season: string; // "2026-27" (July to June)
  compartment: string;
  burnt_inside: boolean;
  burnt_outside: boolean;
  note: string;
  set_by: string;
  set_by_name: string;
  client_updated_at: string;
  updated_at?: string;
}

/**
 * A burnt-area map imported by control: burn scars mapped from satellite images or in the field, made in GIS and
 * imported as a file. All shapes of one import are one MultiPolygon. Removing an import sets deleted_at.
 */
export type BurntSource = 'satellite' | 'field' | 'other';
export interface BurntArea extends Local {
  id: string;
  name: string;
  season: string; // "2026-27": the fire season it counts for
  source: BurntSource;
  burnt_on: string | null; // YYYY-MM-DD: the image date or when it burnt (latest, if a range)
  geojson: GeoJSON.MultiPolygon;
  area_ha: number;
  parts: number;
  file_name: string;
  note: string;
  imported_by: string;
  imported_by_name: string;
  deleted_at: string | null;
  client_updated_at: string;
  updated_at?: string;
  /** shipped with the app (never synced, can't be removed; each device can hide it) */
  builtin?: boolean;
}

/** Tables replicated between device and server. */
export const TABLES = [
  'incidents',
  'incident_events',
  'assignments',
  'perimeters',
  'photos',
  'hazards',
  'detections',
  'assets',
  'compartments',
  'roads',
  'crews',
  'readiness',
  'map_layers',
  'crew_positions',
  'fire_danger',
  'barrier_checks',
  'fuel_dryness',
  'feed_status',
  'risk_config',
  'standby_posts',
  'compartment_status',
  'burnt_areas',
] as const;
export type TableName = (typeof TABLES)[number];

/** Tables the device writes (the rest are reference data pulled only). */
export const WRITABLE: TableName[] = [
  'incidents',
  'incident_events',
  'assignments',
  'perimeters',
  'photos',
  'hazards',
  'detections',
  'readiness',
  'crew_positions',
  'barrier_checks',
  'standby_posts',
  'compartment_status',
  'burnt_areas',
];
/** Insert-only tables: replays must never overwrite. */
export const APPEND_ONLY: TableName[] = ['incident_events', 'barrier_checks'];

export interface GpsFix {
  lat: number;
  lon: number;
  acc: number;
  alt: number | null;
  speed: number | null;
  heading: number | null;
  ts: number; // device ms
}
