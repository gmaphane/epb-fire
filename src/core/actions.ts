import { CONFIG } from '../config';
import { getBlob, getRow, metaSet, putBlob, putLocal } from './db';
import { allowedNext, can, CATEGORY, sizeFromCategory, type Category } from './flow';
import { haversineM, pointInPolygon, polygonStats, shortLabel, uuid } from './geo';
import { gps, keepAwake } from './gps';
import { getState } from './store';
import { setPresence, stopResponding } from './presence';
import { nowIso } from './time';
import { nearestCompartment } from './place';
import type {
  Assignment, AssignmentState, BarrierCheck, BurntArea, CompartmentStatus, EventKind, StandbyPost, Hazard, Incident, IncidentEvent, IncidentStatus, Perimeter, PhotoRow, Vertex,
} from './types';

const me = () => {
  const m = getState().me;
  if (!m) throw new Error('Not signed in');
  return m;
};

export function locate(lat: number, lon: number): { block: string | null; compartment: string | null } {
  for (const c of getState().compartments) if (pointInPolygon(lat, lon, c.geojson)) return { block: c.block, compartment: c.code };
  return { block: null, compartment: null };
}

async function logEvent(incident_id: string, kind: EventKind, payload: Record<string, unknown> = {}, at?: { lat: number; lon: number; acc: number | null }) {
  const m = me();
  let pos = at;
  if (!pos) {
    const { fix } = gps.forRecord();
    if (fix) pos = { lat: fix.lat, lon: fix.lon, acc: fix.acc };
  }
  const ev: IncidentEvent = {
    id: uuid(), incident_id, kind, payload,
    lat: pos?.lat ?? null, lon: pos?.lon ?? null, accuracy_m: pos?.acc ?? null,
    by: m.id, by_name: m.name, client_ts: nowIso(),
  };
  await putLocal('incident_events', ev);
  return ev;
}

export function nearbyOpenIncidents(lat: number, lon: number, radiusM = CONFIG.duplicateRadiusM): Incident[] {
  return getState().incidents.filter(
    (i) => i.status !== 'out' && i.status !== 'dismissed' && !i.deleted_at && haversineM(lat, lon, i.lat, i.lon) <= radiusM,
  );
}

export interface ReportInput {
  source: Incident['source'];
  size_class: Incident['size_class'];
  category?: Incident['category'];
  notes: string;
  lat: number;
  lon: number;
  accuracy_m: number | null;
  estimated: boolean;
  photo?: Blob | null;
  detection_id?: string | null;
  location_source?: Incident['location_source'];
  observer_name?: string | null;
  relayed_via?: Incident['relayed_via'];
  observed_at?: string | null;
}

/** FR-REP-03: one local transaction per row; no network involved. */
export async function reportFire(inp: ReportInput): Promise<Incident> {
  const m = me();
  const now = nowIso();
  const loc = locate(inp.lat, inp.lon);
  const inc: Incident = {
    id: uuid(), code: null, label: shortLabel(), status: 'reported', source: inp.source, size_class: inp.size_class, category: inp.category ?? null, out_at: null, report_submitted_at: null,
    notes: inp.notes, lat: inp.lat, lon: inp.lon, accuracy_m: inp.accuracy_m, location_estimated: inp.estimated,
    block: loc.block, compartment: loc.compartment, reported_by: m.id, reported_by_name: m.name, reported_at: now,
    client_updated_at: now, cause: null, area_ha: null, dismiss_reason: null, detection_id: inp.detection_id ?? null, deleted_at: null,
    location_source: inp.location_source ?? (inp.detection_id ? 'satellite' : inp.estimated ? 'map' : 'gps'),
    observer_name: inp.observer_name?.trim() || null, relayed_via: inp.relayed_via ?? null, observed_at: inp.observed_at ?? null,
  };
  await putLocal('incidents', inc);
  await logEvent(inc.id, 'reported', { source: inp.source, size_class: inp.size_class, category: inp.category ?? null, notes: inp.notes, location_source: inc.location_source, observer_name: inc.observer_name, relayed_via: inc.relayed_via, observed_at: inc.observed_at }, { lat: inp.lat, lon: inp.lon, acc: inp.accuracy_m });
  if (inp.detection_id) {
    const d = await getRow<any>('detections', inp.detection_id);
    if (d) await putLocal('detections', { ...d, promoted_incident_id: inc.id, client_updated_at: now });
  }
  if (inp.photo) await addPhoto(inc.id, inp.photo);
  return inc;
}

export async function setStatus(id: string, to: IncidentStatus, extra: Partial<Pick<Incident, 'cause' | 'area_ha' | 'dismiss_reason'>> = {}) {
  const m = me();
  const cur = await getRow<Incident>('incidents', id);
  if (!cur) throw new Error('Incident not found');
  if (!allowedNext(cur.status, m.role).includes(to)) throw new Error(`Not allowed: ${cur.status} → ${to}`);
  if (to === 'out' && !(extra.cause ?? cur.cause)) throw new Error('Cause is required to close an incident');
  if (to === 'dismissed' && !(extra.dismiss_reason ?? '').trim()) throw new Error('A reason is required for a false alarm');
  const now = nowIso();
  // Out starts the SOP clock (patrol, report); the server keeps the same rule
  const out_at = to === 'out' ? (cur.status === 'out' ? cur.out_at ?? now : now) : null;
  await putLocal('incidents', { ...cur, ...extra, status: to, out_at, client_updated_at: now });
  await logEvent(id, 'status', { from: cur.status, to, ...extra });
}

/** Set or change the SOP category (fires grow and shrink). Responders, coordinators, admins. */
export async function setCategory(id: string, category: Category) {
  const m = me();
  if (!can(m.role, 'status')) throw new Error('Only responders and coordinators can change the category');
  const cur = await getRow<Incident>('incidents', id);
  if (!cur) throw new Error('Incident not found');
  if (cur.category === category) return;
  const now = nowIso();
  await putLocal('incidents', { ...cur, category, size_class: sizeFromCategory(category), client_updated_at: now });
  await logEvent(id, 'note', { text: `Category ${cur.category ?? '?'} → ${category} (${CATEGORY[category].name})` });
}

/** Incident Manager: record that the Incident Report went to the GM and VP of Forestry (or undo). */
export async function setReportSubmitted(id: string, done: boolean) {
  const m = me();
  if (m.role !== 'coordinator' && m.role !== 'admin') throw new Error('Only a coordinator or admin can record the report');
  const cur = await getRow<Incident>('incidents', id);
  if (!cur) throw new Error('Incident not found');
  const now = nowIso();
  await putLocal('incidents', { ...cur, report_submitted_at: done ? now : null, client_updated_at: now });
  await logEvent(id, 'note', { text: done ? 'Incident report submitted to GM & VP Forestry' : 'Report submission undone' });
}

/** Remove a fire report entirely (duplicate, test or wrong). Coordinators and admins; kept on the server, hidden everywhere. */
export async function deleteIncident(id: string, reason: string) {
  const m = me();
  if (m.role !== 'coordinator' && m.role !== 'admin') throw new Error('Only a coordinator or admin can delete a fire');
  if (!reason.trim()) throw new Error('Give a reason');
  const cur = await getRow<Incident>('incidents', id);
  if (!cur) throw new Error('Incident not found');
  const now = nowIso();
  await putLocal('incidents', { ...cur, deleted_at: now, client_updated_at: now });
  await logEvent(id, 'note', { text: `Deleted by ${m.name}: ${reason.trim()}` });
}

/** Correct a fire's position (pin was in the wrong place). Responders, coordinators, admins. */
export async function moveIncident(id: string, lat: number, lon: number) {
  const m = me();
  if (m.role === 'reporter' || m.role === 'manager') throw new Error('Ask a coordinator to correct the location');
  const cur = await getRow<Incident>('incidents', id);
  if (!cur) throw new Error('Incident not found');
  const loc = locate(lat, lon);
  const moved = Math.round(haversineM(cur.lat, cur.lon, lat, lon));
  await putLocal('incidents', { ...cur, lat, lon, block: loc.block, compartment: loc.compartment, location_source: 'map', location_estimated: true, accuracy_m: null, client_updated_at: nowIso() });
  await logEvent(id, 'note', { text: `Location corrected by ${m.name} (moved ${moved} m)` }, { lat, lon, acc: null });
}

export async function addNote(id: string, text: string) {
  if (!text.trim()) return;
  await logEvent(id, 'note', { text: text.trim() });
}

export async function dispatchCrews(incidentId: string, crewIds: string[], instruction: string) {
  const m = me();
  const inc = await getRow<Incident>('incidents', incidentId);
  if (!inc) throw new Error('Incident not found');
  const now = nowIso();
  for (const crew_id of crewIds) {
    const existing = getState().assignments.find((a) => a.incident_id === incidentId && a.crew_id === crew_id && a.state !== 'released');
    if (existing) continue;
    const a: Assignment = {
      id: uuid(), incident_id: incidentId, crew_id, user_id: null, state: 'dispatched', instruction, need_support: false,
      dispatched_by: m.id, dispatched_at: now, acked_at: null, acked_by: null, en_route_at: null, on_scene_at: null, client_updated_at: now,
    };
    await putLocal('assignments', a);
    const crew = getState().crews.find((c) => c.id === crew_id);
    await logEvent(incidentId, 'dispatch', { crew: crew?.name ?? crew_id, instruction });
  }
  if (inc.status === 'reported' || inc.status === 'confirmed') await setStatus(incidentId, 'responding').catch(() => {});
}

export async function assignmentAction(a: Assignment, action: 'ack' | 'en_route' | 'on_scene' | 'need_support' | 'released') {
  const m = me();
  const now = nowIso();
  const next: Assignment = { ...a, client_updated_at: now };
  let kind: EventKind;
  switch (action) {
    case 'ack': next.state = 'acknowledged'; next.acked_at = a.acked_at ?? now; next.acked_by = a.acked_by ?? m.id; kind = 'ack'; break;
    case 'en_route': next.state = 'en_route'; next.acked_at = a.acked_at ?? now; next.acked_by = a.acked_by ?? m.id; next.en_route_at = now; kind = 'en_route'; break;
    case 'on_scene': next.state = 'on_scene'; next.on_scene_at = now; next.acked_at = a.acked_at ?? now; next.acked_by = a.acked_by ?? m.id; kind = 'on_scene'; break;
    case 'need_support': next.need_support = true; kind = 'need_support'; break;
    case 'released': next.state = 'released'; kind = 'status'; break;
  }
  await putLocal('assignments', next);
  const crew = getState().crews.find((c) => c.id === a.crew_id);
  await logEvent(a.incident_id, kind, { crew: crew?.name ?? null, by: m.name });
  // live location follows the call-out: en route / on scene share automatically; release returns to standby
  if (action === 'ack' || action === 'en_route') await setPresence('en_route', a.incident_id);
  else if (action === 'on_scene') await setPresence('on_scene', a.incident_id);
  else if (action === 'released') await stopResponding();
}

export async function reportHazard(kind: Hazard['kind'], note: string) {
  const { fix } = gps.forRecord();
  if (!fix) throw new Error('No GPS fix yet');
  const now = nowIso();
  const h: Hazard = { id: uuid(), kind, note, lat: fix.lat, lon: fix.lon, by: me().id, created_at: now, resolved_at: null, client_updated_at: now };
  await putLocal('hazards', h);
}
export async function resolveHazard(h: Hazard) {
  await putLocal('hazards', { ...h, resolved_at: nowIso(), client_updated_at: nowIso() });
}

/** Field check of a potential fire barrier. Saved on the phone first (works with no signal); the server applies the
 *  newest check to the barrier and redraws the estate-edge gaps near it. GPS is stamped when available, not required. */
export async function recordBarrierCheck(b: { id: string; name: string }, f: { width_m: number | null; continuity: BarrierCheck['continuity']; condition: BarrierCheck['condition']; note: string }) {
  const m = me();
  if (!can(m.role, 'respond')) throw new Error('Only crew, coordinators and admins can record barrier checks');
  if (f.width_m != null && !(f.width_m > 0 && f.width_m < 500)) throw new Error('Width must be between 0 and 500 m');
  const { fix } = gps.forRecord();
  const now = nowIso();
  const row: BarrierCheck = {
    id: uuid(), barrier_id: b.id, barrier_name: b.name, checked_at: now, by: m.id, by_name: m.name ?? '',
    width_m: f.width_m, continuity: f.continuity, condition: f.condition, note: f.note.trim(),
    lat: fix?.lat ?? null, lon: fix?.lon ?? null, accuracy_m: fix ? Math.round(fix.acc) : null, client_updated_at: now,
  };
  await putLocal('barrier_checks', row);
  return row;
}

export async function setReadiness(level: 'green' | 'amber' | 'red', note: string) {
  await putLocal('readiness', { id: 'site', level, note, set_by: me().id, client_updated_at: nowIso() });
}

// ---------- photos ----------
async function compress(file: Blob, maxEdge = 1600, q = 0.75): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
    const out = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', q));
    return out ?? file;
  } catch {
    return file;
  }
}

export async function addPhoto(incidentId: string, file: Blob) {
  const blob = await compress(file);
  const { fix } = gps.forRecord();
  const id = uuid();
  const now = nowIso();
  await putBlob(id, blob);
  const row: PhotoRow = {
    id, incident_id: incidentId, storage_path: `${incidentId}/${id}.jpg`, lat: fix?.lat ?? null, lon: fix?.lon ?? null,
    accuracy_m: fix?.acc ?? null, heading: fix?.heading ?? null, taken_at: now, by: me().id, uploaded: false, client_updated_at: now,
  };
  await putLocal('photos', row);
  await logEvent(incidentId, 'photo', { photo_id: id });
}
export const photoBlob = (id: string) => getBlob(id);

// ---------- perimeter walk ----------
export async function startPerimeter(incidentId: string): Promise<Perimeter> {
  const existing = getState().perimeters.find((p) => p.incident_id === incidentId && p.state !== 'closed');
  if (existing) return existing;
  const now = nowIso();
  const p: Perimeter = {
    id: uuid(), incident_id: incidentId, state: 'recording', vertices: [], rejected_fixes: 0, area_ha: null, length_km: null,
    walk_seconds: 0, started_at: now, closed_at: null, by: me().id, client_updated_at: now,
  };
  await putLocal('perimeters', p);
  return p;
}

function withStats(p: Perimeter): Perimeter {
  const s = polygonStats(p.vertices);
  return { ...p, area_ha: s?.areaHa ?? null, length_km: s?.lengthKm ?? null, client_updated_at: nowIso() };
}

export async function updatePerimeter(id: string, fn: (p: Perimeter) => Perimeter) {
  const cur = await getRow<Perimeter>('perimeters', id);
  if (!cur) return;
  await putLocal('perimeters', withStats(fn(cur)));
}

/** Auto-capture rule (FR-PER-02): moved ≥ 5 m or 5 s, and accuracy ≤ 15 m; otherwise count as rejected. */
export function shouldCapture(prev: Vertex | undefined, fix: { lat: number; lon: number; acc: number }, nowMs: number): 'add' | 'reject' | 'skip' {
  if (fix.acc > CONFIG.gps.perimeterMaxAccuracyM) return 'reject';
  if (!prev) return 'add';
  const dt = (nowMs - new Date(prev.ts).getTime()) / 1000;
  const d = haversineM(prev.lat, prev.lon, fix.lat, fix.lon);
  if (d >= CONFIG.gps.perimeterMinDistanceM && dt >= 1) return 'add';
  if (dt >= CONFIG.gps.perimeterMinSeconds && d >= 1.5) return 'add'; // time-based, ignoring pure GPS jitter
  return 'skip';
}

export async function finishPerimeter(id: string) {
  const cur = await getRow<Perimeter>('perimeters', id);
  if (!cur) return;
  if (cur.vertices.length < 3) throw new Error('Need at least 3 points to close a perimeter');
  const closed = withStats({ ...cur, state: 'closed', closed_at: nowIso() });
  await putLocal('perimeters', closed);
  // keep the incident's area in step with the walked perimeter
  const inc = await getRow<Incident>('incidents', cur.incident_id);
  if (inc && closed.area_ha != null) await putLocal('incidents', { ...inc, area_ha: Math.round(closed.area_ha * 100) / 100, client_updated_at: nowIso() });
  await logEvent(cur.incident_id, 'perimeter', { area_ha: closed.area_ha, length_km: closed.length_km, vertices: closed.vertices.length });
  await keepAwake(false);
}

export async function saveTheme(t: 'auto' | 'day' | 'night') {
  await metaSet('theme', t);
}

// ---------- standby deployment (control logs it from the shift-start radio / phone call) ----------

export type StandbyInput = Pick<StandbyPost, 'kind' | 'shift_date' | 'shift' | 'lat' | 'lon' | 'people' | 'equipment' | 'leader' | 'contact' | 'note'> & { id?: string };

/** Save a standby group or the tractor. Block and compartment come from where it was placed on the map. */
export async function saveStandbyPost(inp: StandbyInput): Promise<StandbyPost> {
  const m = me();
  if (!can(m.role, 'dispatch')) throw new Error('Only control (coordinators) can log the standby deployment');
  if (inp.kind === 'crew' && !(inp.people >= 1 && inp.people <= 50)) throw new Error('Enter how many people are at this spot (1–50)');
  const prev = inp.id ? await getRow<StandbyPost>('standby_posts', inp.id) : undefined;
  const where = locate(inp.lat, inp.lon);
  const near = !where.compartment ? nearestCompartment(inp.lat, inp.lon, getState().compartments) : null;
  const now = nowIso();
  const row: StandbyPost = {
    id: inp.id ?? uuid(), kind: inp.kind, shift_date: inp.shift_date, shift: inp.shift,
    block: where.block ?? (near && near.distM <= 5000 ? near.block : null), compartment: where.compartment ?? (near && near.distM <= 2000 ? near.code : null),
    lat: inp.lat, lon: inp.lon, people: inp.kind === 'tractor' ? Math.max(0, inp.people || 0) : Math.round(inp.people),
    equipment: Object.fromEntries(Object.entries(inp.equipment ?? {}).filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, Math.round(Number(v))])),
    leader: inp.leader.trim(), contact: inp.contact.trim(), note: inp.note.trim(),
    logged_by: prev?.logged_by ?? m.id, logged_by_name: prev?.logged_by_name ?? m.name ?? '', ended_at: null, client_updated_at: now,
  };
  await putLocal('standby_posts', row);
  return row;
}

/** Take a group off the map (moved or stood down). Kept in the record. */
export async function endStandbyPost(p: StandbyPost) {
  if (!can(me().role, 'dispatch')) throw new Error('Only control can change the standby deployment');
  await putLocal('standby_posts', { ...p, ended_at: nowIso(), client_updated_at: nowIso() });
}

/** Put back a group that was just taken off the map (Undo). */
export async function restoreStandbyPost(p: StandbyPost) {
  if (!can(me().role, 'dispatch')) throw new Error('Only control can change the standby deployment');
  await putLocal('standby_posts', { ...p, ended_at: null, client_updated_at: nowIso() });
}

/** Start a shift from the last one: same spots, people and equipment. Control then adjusts what changed. */
export async function copyShift(from: StandbyPost[], to: { date: string; shift: StandbyPost['shift'] }) {
  if (!can(me().role, 'dispatch')) throw new Error('Only control can log the standby deployment');
  const m = me(), now = nowIso();
  for (const p of from) {
    await putLocal('standby_posts', { ...p, id: uuid(), shift_date: to.date, shift: to.shift, ended_at: null, logged_by: m.id, logged_by_name: m.name ?? '', client_updated_at: now, _sync: undefined });
  }
}

/** Mark a compartment burnt this season (inside) and/or the land around it burnt. */
export async function setCompartmentStatus(code: string, season: string, f: { burnt_inside: boolean; burnt_outside: boolean; note?: string }) {
  const m = me();
  if (!can(m.role, 'dispatch')) throw new Error('Only control (coordinators) can mark burnt areas');
  const row: CompartmentStatus = {
    id: `${season}|${code}`, season, compartment: code, burnt_inside: f.burnt_inside, burnt_outside: f.burnt_outside,
    note: (f.note ?? '').trim(), set_by: m.id, set_by_name: m.name ?? '', client_updated_at: nowIso(),
  };
  await putLocal('compartment_status', row);
  return row;
}

// ---------- burnt-area maps (burn scars from satellite images or field mapping, imported as files) ----------

export type BurntInput = Pick<BurntArea, 'name' | 'season' | 'source' | 'burnt_on' | 'geojson' | 'area_ha' | 'parts' | 'file_name' | 'note'>;

export async function saveBurntArea(inp: BurntInput): Promise<BurntArea> {
  const m = me();
  if (!can(m.role, 'dispatch')) throw new Error('Only control (coordinators) can import burnt-area maps');
  if (!inp.geojson?.coordinates?.length) throw new Error('No burnt shapes to import');
  const row: BurntArea = {
    id: uuid(), name: inp.name.trim() || inp.file_name, season: inp.season, source: inp.source, burnt_on: inp.burnt_on || null,
    geojson: inp.geojson, area_ha: inp.area_ha, parts: inp.parts, file_name: inp.file_name, note: (inp.note ?? '').trim(),
    imported_by: m.id, imported_by_name: m.name ?? '', deleted_at: null, client_updated_at: nowIso(),
  };
  await putLocal('burnt_areas', row);
  return row;
}

/** Take an imported map away (wrong file, or replaced by a better one). */
export async function removeBurntArea(a: BurntArea) {
  if (!can(me().role, 'dispatch')) throw new Error('Only control can remove burnt-area maps');
  await putLocal('burnt_areas', { ...a, deleted_at: nowIso(), client_updated_at: nowIso() });
}
