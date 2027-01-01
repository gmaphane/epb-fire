import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import L from 'leaflet';
import { ChevronLeft, ChevronRight, CircleCheck, Copy, Eye, EyeOff, FileUp, Flame, MapPin, Search, Minus, Moon, Phone, Plus, Sun, Tractor, Trash2, TriangleAlert, Users, X } from 'lucide-preact';
import { copyShift, endStandbyPost, removeBurntArea, restoreStandbyPost, saveStandbyPost, setCompartmentStatus, locate } from '../core/actions';
import { AROUND_M, burnStats, pct, scarsOf } from '../core/burnt';
import { isBuiltinCopy, mergeBurnt, setBuiltinHidden } from '../core/builtinBurnt';
import { can } from '../core/flow';
import { fmtNear, nearestCompartment } from '../core/place';
import {
  advise, centreOf, checkSpot, COVER_M, compartmentNeeds, currentShift, EQUIPMENT, findCompartments, guidance, kitText, postsFor, previousShift, seasonOf, shiftLabel, TRACTOR_REACH_M,
  type Advice, type CompNeed, type SpotCheck, type Verdict,
} from '../core/standby';
import { toast, useStore } from '../core/store';
import type { BurntArea, Compartment, Shift, StandbyPost } from '../core/types';
import { BurntImport } from './BurntImport';
import { PanelSheet, SheetFooter, useWide } from './PanelSheet';
import { Button, cx } from './kit';
import { BURNT_STYLE, MapController } from './mapview';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
type ShiftKey = { date: string; shift: Shift };
type Draft = { id?: string; kind: StandbyPost['kind']; lat: number; lon: number; people: number; equipment: Record<string, number>; leader: string; contact: string; note: string };

/**
 * Control room: log where the standby groups and the water tractor are for each day and night shift (from the
 * shift-start call to each block), mark burnt compartments, and see whether the young bamboo is covered.
 */
export function StandbyScreen() {
  const s = useStore((x) => ({
    compartments: x.compartments, standbyPosts: x.standbyPosts, compartmentStatus: x.compartmentStatus, incidents: x.incidents, me: x.me,
    assets: x.assets, roads: x.roads, detections: x.detections, hazards: x.hazards, perimeters: x.perimeters, mapLayers: x.mapLayers,
    layers: x.layers, crewPositions: x.crewPositions, crews: x.crews, basemap: x.basemap, burntAreas: x.burntAreas, builtinBurnt: x.builtinBurnt, hiddenBurnt: x.hiddenBurnt,
  }));
  const canEdit = can(s.me?.role, 'dispatch');
  const wide = useWide();
  const [sh, setSh] = useState<ShiftKey>(() => currentShift());
  const now = currentShift();
  const isNow = sh.date === now.date && sh.shift === now.shift;
  const season = seasonOf();
  const posts = useMemo(() => postsFor(s.standbyPosts, sh), [s.standbyPosts, sh.date, sh.shift]);
  const prevKey = previousShift(sh);
  const prevPosts = useMemo(() => postsFor(s.standbyPosts, prevKey), [s.standbyPosts, prevKey.date, prevKey.shift]);
  const blocks = useMemo(() => [...new Set(s.compartments.map((c) => c.block).filter(Boolean))].sort(), [s.compartments]);
  // what the imported burnt-area maps (and closed walked fire edges) show for each compartment this season
  const allBurnt = useMemo(() => mergeBurnt(s.burntAreas, s.builtinBurnt, s.hiddenBurnt), [s.burntAreas, s.builtinBurnt, s.hiddenBurnt]);
  const burn = useMemo(() => burnStats(s.compartments, scarsOf(allBurnt, season, s.perimeters)), [s.compartments, allBurnt, s.perimeters, season]);
  const needs = useMemo(() => compartmentNeeds(s.compartments, s.compartmentStatus, season, undefined, burn), [s.compartments, s.compartmentStatus, season, burn]);
  const maps = useMemo(() => [...s.builtinBurnt, ...s.burntAreas.filter((a) => !a.deleted_at)].sort((a, b) => (b.burnt_on ?? '').localeCompare(a.burnt_on ?? '') || b.client_updated_at.localeCompare(a.client_updated_at)), [s.burntAreas, s.builtinBurnt]);
  const adv = useMemo(() => advise(needs, posts, blocks), [needs, posts, blocks]);
  // how good each group's spot is (judged against the other groups this shift)
  const checks = useMemo(() => new Map(posts.filter((p) => p.kind === 'crew').map((p) => [p.id, checkSpot(needs, posts, p)])), [needs, posts]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const draftCheck = useMemo(() => (draft && draft.kind === 'crew' ? checkSpot(needs, posts, draft) : null), [needs, posts, draft?.id, draft?.lat, draft?.lon, draft?.kind, draft?.people, draft?.equipment]);

  const [placing, setPlacing] = useState<null | { kind: StandbyPost['kind']; id?: string }>(null);
  const [comp, setComp] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [preview, setPreview] = useState<GeoJSON.MultiPolygon | null>(null);

  // ---------------------------------------------------------------- map
  const el = useRef<HTMLDivElement>(null);
  const ctl = useRef<MapController | null>(null);
  const layers = useMemo(() => ({ ...s.layers, risk_rating: false, dryness: false, crews: true, detections: false, standby_post: false, compartments: true, burnt_area: true }), [s.layers]);
  useEffect(() => {
    const c = new MapController(el.current!);
    ctl.current = c;
    const ro = new ResizeObserver(() => c.map.invalidateSize());
    ro.observe(el.current!);
    return () => { ro.disconnect(); c.destroy(); ctl.current = null; };
  }, []);
  useEffect(() => { ctl.current?.setBasemap(s.basemap); }, [s.basemap]);
  // show the whole estate once the compartments are there (on a first sign-in they arrive a moment after the page opens)
  const fitted = useRef(false);
  useEffect(() => {
    const c = ctl.current;
    if (!c || fitted.current || !s.compartments.length) return;
    const pts: [number, number][] = [];
    for (const cp of s.compartments) { const g = cp.geojson; const r = g.type === 'Polygon' ? g.coordinates[0] : g.coordinates[0][0]; for (const [x, y] of r) pts.push([y, x]); }
    if (pts.length) { c.map.fitBounds(L.latLngBounds(pts), { padding: [30, 30] }); fitted.current = true; }
  }, [s.compartments]);
  // control can place a group with one click anywhere (handled by the map click below); others see the compartment
  const compClick = useRef<(code: string) => void>(() => {});
  compClick.current = (code) => { if (!placing && !canEdit) setComp(code); };
  const onCompartment = useMemo(() => (code: string) => compClick.current(code), []);
  useEffect(() => {
    ctl.current?.render({ ...s, burntAreas: allBurnt, incidents: s.incidents.filter((i) => !i.deleted_at && i.status !== 'out' && i.status !== 'dismissed'), layers, fuelDryness: [], fireDanger: [], feedStatus: [], riskConfig: [] } as any, { onCompartment });
  }, [s.compartments, s.incidents, s.assets, s.roads, s.mapLayers, s.crewPositions, allBurnt, s.perimeters, layers]);
  // the radio call: "2 people along compartment 22" → control clicks there and the group form opens at that point.
  // With a form open, a click moves the group; after "Add group" / "Move tractor" the click places that.
  useEffect(() => {
    const c = ctl.current;
    if (!c) return;
    c.setPick(canEdit || !!placing);
    c.onClick(canEdit || placing ? (lat, lon) => {
      setComp(null);
      if (placing) {
        const old = placing.id ? posts.find((p) => p.id === placing.id) : undefined;
        setDraft(old ? { ...toDraft(old), lat, lon } : newDraft(placing.kind, lat, lon));
        setPlacing(null);
        return;
      }
      setDraft((d) => (d ? { ...d, lat, lon } : newDraft('crew', lat, lon)));
    } : null);
    el.current?.classList.toggle('cursor-crosshair', canEdit || !!placing);
  }, [placing, posts, canEdit]);
  // coverage colours, groups, tractor and suggestions
  useEffect(() => {
    const c = ctl.current;
    if (!c) return;
    const g = c.extra();
    g.clearLayers();
    const coveredCodes = new Set(adv.covered.map((x) => x.n.c.code));
    for (const n of needs) {
      const st = needStyle(n, coveredCodes.has(n.c.code));
      if (st) L.geoJSON(n.c.geojson as any, { style: st, interactive: false } as any).addTo(g);
    }
    for (const p of posts) {
      if (p.kind === 'crew') L.circle([p.lat, p.lon], { radius: COVER_M, color: '#1E3A8A', weight: 1, dashArray: '4 6', fillColor: '#1E3A8A', fillOpacity: 0.05, interactive: false }).addTo(g);
      else L.circle([p.lat, p.lon], { radius: TRACTOR_REACH_M, color: '#C2410C', weight: 1, dashArray: '2 8', fill: false, interactive: false }).addTo(g);
      if (draft?.id === p.id) continue; // being moved: drawn at the new spot below
      const ck = checks.get(p.id);
      // control can drag a group to where it really is: the form opens at the new spot with its check
      const m = L.marker([p.lat, p.lon], { zIndexOffset: 1500, icon: postIcon(p, ck?.verdict), keyboard: false, draggable: canEdit });
      m.on('dragend', () => { const ll = m.getLatLng(); setComp(null); setDraft({ ...toDraft(p), lat: ll.lat, lon: ll.lng }); });
      m.bindTooltip(esc(p.kind === 'tractor' ? `Water tractor${p.leader ? ` · ${p.leader}` : ''}` : `${p.people} ${p.people === 1 ? 'person' : 'people'}${p.leader ? ` · ${p.leader}` : ''}${p.compartment ? ` · ${p.compartment}` : ''}${ck ? ` · ${ck.headline}` : ''}`) + (canEdit ? (!L.Browser.mobile ? '<div style="opacity:.7;font-size:11px;margin-top:2px">Click to edit, right-click to remove</div>' : '') : ''), { direction: 'top', offset: [0, -20] });
      m.on('click', () => { if (canEdit) setDraft(toDraft(p)); });
      // right-click removes (mouse only: on a phone a long press could do it while dragging the pin)
      if (canEdit && !L.Browser.mobile) m.on('contextmenu', (e: L.LeafletMouseEvent) => { L.DomEvent.preventDefault(e.originalEvent); removePost(p); });
      m.addTo(g);
    }
    // the group being placed: where control clicked, with its reach
    if (draft) {
      if (draft.kind === 'crew') L.circle([draft.lat, draft.lon], { radius: COVER_M, color: '#1E3A8A', weight: 1.5, dashArray: '4 6', fillColor: '#1E3A8A', fillOpacity: 0.08, interactive: false }).addTo(g);
      const pin = L.marker([draft.lat, draft.lon], { zIndexOffset: 1600, draggable: true, keyboard: false, icon: postIcon({ kind: draft.kind, people: draft.people } as StandbyPost, draftCheck?.verdict, true) });
      pin.bindTooltip('Drag to move', { direction: 'top', offset: [0, -20] });
      pin.on('dragend', () => { const ll = pin.getLatLng(); setDraft((d) => (d ? { ...d, lat: ll.lat, lon: ll.lng } : d)); });
      pin.addTo(g);
    }
    // the map being imported: a warm fill, no outline, so it can be checked against the compartments before importing
    if (preview) L.geoJSON(preview as any, { style: { stroke: false, fillColor: '#EA580C', fillOpacity: 0.45 }, interactive: false } as any).addTo(g);
  }, [needs, posts, adv, canEdit, preview, checks, draft?.id, draft?.lat, draft?.lon, draft?.kind, draft?.people, draftCheck?.verdict]);
  // show the whole map being imported (once per file)
  useEffect(() => {
    if (!preview || !ctl.current) return;
    const b = L.geoJSON(preview as any).getBounds();
    if (b.isValid()) ctl.current.map.fitBounds(b, { padding: [40, 40], maxZoom: 15 });
  }, [preview && preview.coordinates.length, preview?.coordinates[0]?.[0]?.[0]?.[0]]);

  const show = (lat: number, lon: number, z = 15) => ctl.current?.glide(lat, lon, z);
  const startPlace = (kind: StandbyPost['kind'], id?: string) => { setComp(null); setDraft(null); setPlacing({ kind, id }); };
  const addAt = (lat: number, lon: number, kind: StandbyPost['kind'] = 'crew') => { setComp(null); setDraft(newDraft(kind, lat, lon)); show(lat, lon); };
  const goTo = (code: string) => {
    const c = s.compartments.find((x) => x.code === code);
    if (!c) return;
    const b = L.geoJSON(c.geojson as any).getBounds();
    ctl.current?.map.fitBounds(b, { padding: [60, 60], maxZoom: 16 });
    ctl.current?.flash?.(c.geojson);
  };

  // one form at a time; on a desktop it takes the side panel, on a phone it is a sheet under the map
  const sheet = draft
    ? <PostForm d={draft} sh={sh} check={draftCheck} wide={wide} onChange={(d) => setDraft(d)} onClose={() => setDraft(null)} existing={posts.find((p) => p.id === draft.id)}
        onCompartment={(code) => { setDraft(null); setComp(code); }} onBetter={(b) => { setDraft({ ...draft, lat: b.lat, lon: b.lon }); show(b.lat, b.lon, 14); }} />
    : importing ? <BurntImport wide={wide} onClose={() => setImporting(false)} onPreview={setPreview} />
    : comp ? <CompartmentStatusSheet code={comp} needs={needs} season={season} canEdit={canEdit} wide={wide} onClose={() => setComp(null)} onAddHere={(lat, lon) => addAt(lat, lon)} />
    : null;
  // the panel shows the form from the top, and goes back to where the list was when it closes
  const aside = useRef<HTMLElement>(null);
  const listScroll = useRef(0);
  const open = !!sheet && wide;
  useEffect(() => {
    const a = aside.current;
    if (!a) return;
    if (open) { listScroll.current = a.scrollTop; a.scrollTop = 0; } else a.scrollTop = listScroll.current;
  }, [open]);

  return (
    <div class="h-full flex flex-col lg:flex-row bg-surface" data-testid="standby-screen">
      <div class="relative h-[42vh] shrink-0 lg:shrink lg:h-full lg:flex-1 min-w-0">
        <div ref={el} class="absolute inset-0" data-testid="standby-map" />
        {placing && (
          <div class="absolute top-3 left-1/2 -translate-x-1/2 z-[500] bg-ink text-white rounded-2xl shadow-l3 px-5 py-3 flex items-center gap-4 text-[16px] font-semibold" data-testid="place-banner">
            <MapPin size={20} />Click on the map where {placing.kind === 'tractor' ? 'the tractor is' : 'the people are'}
            <button class="press h-9 px-4 rounded-pill bg-white/15 text-[14px]" onClick={() => setPlacing(null)}>Cancel</button>
          </div>
        )}
        {!placing && <FindCompartment comps={s.compartments} onGo={goTo} canEdit={canEdit} />}
        <Legend />
      </div>

      <aside ref={aside} class="flex-1 min-h-0 lg:flex-none lg:w-[440px] xl:w-[480px] lg:h-full overflow-y-auto overscroll-contain border-l border-line bg-surface" data-testid="standby-panel">
        {open ? sheet : (
        <div class="p-4 lg:p-5 space-y-4">
          <header>
            <h1 class="font-display text-[26px] leading-tight">Standby deployment</h1>
            <div class="mt-3 flex items-center gap-2">
              <button aria-label="Earlier shift" class="press w-11 h-11 rounded-full bg-card border border-line flex items-center justify-center" onClick={() => setSh(previousShift(sh))}><ChevronLeft size={20} /></button>
              <div class="flex-1 text-center">
                <div class="text-[17px] font-semibold flex items-center justify-center gap-2" data-testid="shift-label">{sh.shift === 'day' ? <Sun size={18} class="text-amber" /> : <Moon size={18} class="text-cobalt" />}{shiftLabel(sh)}</div>
                <div class="text-[13px] text-muted">{isNow ? 'Now' : <button class="underline" onClick={() => setSh(currentShift())}>Go to the current shift</button>}</div>
              </div>
              <button aria-label="Later shift" class="press w-11 h-11 rounded-full bg-card border border-line flex items-center justify-center" onClick={() => setSh(nextShift(sh))}><ChevronRight size={20} /></button>
            </div>
          </header>

          <Summary adv={adv} spots={posts.filter((p) => p.kind === 'crew').length} />

          {canEdit && (
            <div class="grid grid-cols-2 gap-2">
              <Button kind="primary" size="lg" icon={<Plus size={20} />} testid="add-group" onClick={() => startPlace('crew')}>Add people</Button>
              <Button kind="secondary" size="lg" icon={<Tractor size={20} />} testid="place-tractor" onClick={() => (adv.tractor.post ? startPlace('tractor', adv.tractor.post.id) : startPlace('tractor'))}>{adv.tractor.post ? 'Move tractor' : 'Place tractor'}</Button>
              {!posts.length && prevPosts.length > 0 && (
                <Button kind="tonal" class="col-span-2" icon={<Copy size={18} />} testid="copy-shift"
                  onClick={() => void copyShift(prevPosts, sh).then(() => toast(`Copied ${prevPosts.length} from the ${prevKey.shift === 'day' ? 'day' : 'night'} shift. Change what is different.`)).catch((e) => toast((e as Error).message, 'err'))}>
                  Same as {prevKey.shift === 'day' ? 'the day shift' : 'last night'} ({prevPosts.length})
                </Button>
              )}
            </div>
          )}

          <Section title="1. Call each block" testid="blocks">
            {blocks.map((b) => {
              const ps = posts.filter((p) => p.kind === 'crew' && p.block === b);
              const ppl = ps.reduce((a, p) => a + p.people, 0);
              return (
                <div key={b} class="flex items-center gap-3 py-2.5" data-testid="block-row">
                  <span class={cx('w-9 h-9 rounded-full flex items-center justify-center shrink-0', ps.length ? 'bg-moss text-on-moss' : 'bg-amber-bg text-amber')}>{ps.length ? <CircleCheck size={19} /> : <Phone size={17} />}</span>
                  <div class="flex-1 min-w-0">
                    <div class="text-[16px] font-semibold">{b}</div>
                    <div class="text-[14px] text-muted">{ps.length ? `${ppl} ${ppl === 1 ? 'person' : 'people'}${ps.length > 1 ? ` at ${ps.length} spots` : ''}` : 'Not logged yet: call them'}</div>
                  </div>
                </div>
              );
            })}
          </Section>

          <Section title="2. What to do" testid="advice">
            <AdviceList adv={adv} canEdit={canEdit} show={show} addAt={addAt} onEdit={(p) => setDraft(toDraft(p))} />
          </Section>

          <Section title={`3. On standby this shift (${posts.length})`} testid="groups">
            {!posts.length && <p class="text-[15px] text-muted py-2">None logged yet. Click the map where people are (or press <b>Add people</b>).</p>}
            {posts.map((p) => (
              <div key={p.id} class="flex items-start gap-1" data-testid="group-row">
              <button class="flex-1 min-w-0 text-left py-3 flex items-start gap-3 active:bg-surface-low" onClick={() => { show(p.lat, p.lon); if (canEdit) setDraft(toDraft(p)); }}>
                <span class={cx('w-10 h-10 rounded-full flex items-center justify-center shrink-0 text-white font-bold text-[15px]', p.kind === 'tractor' ? 'bg-[#C2410C]' : 'bg-[#1E3A8A]')}>{p.kind === 'tractor' ? <Tractor size={19} /> : p.people}</span>
                <div class="flex-1 min-w-0">
                  <div class="text-[16px] font-semibold">{p.kind === 'tractor' ? 'Water tractor' : `${p.people} ${p.people === 1 ? 'person' : 'people'}`}{p.compartment ? ` · ${p.compartment}` : ''}<span class="text-muted font-normal">{p.block ? ` · ${p.block}` : ''}</span></div>
                  <div class="text-[14px] text-muted">{[p.leader, p.contact, kitText(p.equipment)].filter(Boolean).join(' · ') || 'No details'}</div>
                  {checks.get(p.id) && (() => { const ck = checks.get(p.id)!; return (
                    <div class="mt-1 flex items-start gap-1.5 text-[13.5px] leading-snug" data-testid="group-verdict" data-verdict={ck.verdict}>
                      <span class="mt-[5px] w-2.5 h-2.5 rounded-full shrink-0" style={`background:${VERDICT[ck.verdict].c}`} /><span>{ck.headline}</span>
                    </div>); })()}
                </div>
              </button>
              {canEdit && <button aria-label={`Remove ${postName(p)}`} title="Remove from the map" data-testid="post-delete" class="press mt-2 w-10 h-10 rounded-full flex items-center justify-center text-muted hover:text-fire-dark hover:bg-fire-bg shrink-0" onClick={() => removePost(p)}><Trash2 size={18} /></button>}
              </div>
            ))}
          </Section>

          <Section title={`4. Burnt-area maps (${season})`} testid="burnt-maps">
            <BurntMaps maps={maps} builtin={s.builtinBurnt} hidden={s.hiddenBurnt} season={season} canEdit={canEdit} onImport={() => { setComp(null); setDraft(null); setImporting(true); }}
              onShow={(a) => { const b = L.geoJSON(a.geojson as any).getBounds(); if (b.isValid()) ctl.current?.map.fitBounds(b, { padding: [40, 40], maxZoom: 15 }); }} />
          </Section>

          <p class="lg:hidden text-[13px] text-muted leading-snug">Map: <b class="text-[#B91C1C]">red</b> = young bamboo not covered, <b class="text-[#15803D]">green</b> = covered, soft brown = mapped burnt area, grey = compartment counted as burnt, blue icons = people on standby (number = how many), orange = water tractor.</p>
          <p class="text-[13px] text-faint leading-snug">
            People on standby cover young bamboo within {COVER_M / 1000} km (about 20 minutes on foot). Young bamboo = planted in the last 3 years.
            A compartment counts as burnt when half or more of it is burnt on the burnt-area maps; the land around it is the {AROUND_M} m outside its edge.
            To log people on standby, click the map where the field says they are and type the number of people. To mark a compartment burnt, use "burnt?" in that form.
          </p>
        </div>
        )}
      </aside>

      {!wide && sheet}
    </div>
  );
}

const nextShift = (s: ShiftKey): ShiftKey => (s.shift === 'day' ? { date: s.date, shift: 'night' } : { date: new Date(Date.parse(s.date) + 864e5).toISOString().slice(0, 10), shift: 'day' });
const toDraft = (p: StandbyPost): Draft => ({ id: p.id, kind: p.kind, lat: p.lat, lon: p.lon, people: p.people, equipment: { ...(p.equipment ?? {}) }, leader: p.leader, contact: p.contact, note: p.note });

function needStyle(n: CompNeed, covered: boolean): L.PathOptions | null {
  // burnt: a light grey veil and a fine line, so the soft burnt-area shapes underneath stay visible
  if (n.need === 'burnt') return { color: '#374151', weight: 1, opacity: 0.5, fillColor: '#4B5563', fillOpacity: 0.18 };
  if (n.need === 'protect') return covered
    ? { color: '#15803D', weight: 2.5, fillColor: '#22C55E', fillOpacity: 0.35 }
    : { color: '#B91C1C', weight: 3, fillColor: '#EF4444', fillOpacity: n.urgent ? 0.5 : 0.3 };
  if (n.burntOutside) return { color: '#4B5563', weight: 2, dashArray: '6 5', fill: false };
  return null;
}

const VERDICT: Record<Verdict, { c: string; bg: string; label: string }> = {
  good: { c: '#15803D', bg: 'bg-moss text-on-moss', label: 'Good spot' },
  ok: { c: '#B45309', bg: 'bg-amber-bg text-amber', label: 'Could be better' },
  poor: { c: '#B91C1C', bg: 'bg-fire-bg text-on-fire-bg', label: 'Poor spot' },
};
const PERSON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7" r="4"/><path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/><path d="M21 21v-2a4 4 0 0 0-3-3.85"/></svg>';

/** A group: people icon and how many, ringed in the colour of its spot check (green good, amber could be better, red poor). */
function postIcon(p: StandbyPost, verdict?: Verdict, pending = false) {
  const tractor = p.kind === 'tractor';
  const ring = verdict ? VERDICT[verdict].c : '#fff';
  const glow = pending ? ';outline:3px dashed #fff;outline-offset:3px' : '';
  if (tractor) {
    const svg = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m10 11 11 .9a1 1 0 0 1 .8 1.1l-.665 4.158a1 1 0 0 1-.988.842H20"/><path d="M16 18h-5"/><path d="M18 5a1 1 0 0 0-1 1v5.573"/><path d="M3 4h8.129a1 1 0 0 1 .99.863L13 11.246"/><path d="M4 11V4"/><path d="M7 15h.01"/><path d="M8 10.1V4"/><circle cx="18" cy="18" r="2"/><circle cx="7" cy="15" r="5"/></svg>';
    return L.divIcon({ className: '', iconSize: [38, 38], iconAnchor: [19, 19], html: `<div data-post="tractor" style="width:38px;height:38px;border-radius:10px;background:#C2410C;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;cursor:pointer${glow}">${svg}</div>` });
  }
  const n = Math.max(0, p.people || 0);
  return L.divIcon({ className: '', iconSize: [58, 34], iconAnchor: [29, 17],
    html: `<div data-post="crew" data-people="${n}" data-verdict="${verdict ?? ''}" style="height:34px;min-width:52px;padding:0 10px 0 8px;border-radius:17px;background:#1E3A8A;border:3px solid ${ring};box-shadow:0 2px 8px rgba(0,0,0,.45);display:inline-flex;align-items:center;justify-content:center;gap:5px;cursor:pointer;white-space:nowrap${glow}">${PERSON}<span style="font:800 16px/1 system-ui,sans-serif;color:#fff">${n}</span></div>` });
}

const postName = (p: StandbyPost) => (p.kind === 'tractor' ? 'water tractor' : `${p.people} ${p.people === 1 ? 'person' : 'people'}${p.compartment ? ` at ${p.compartment}` : ''}`);
/** Take people (or the tractor) off the map in one go, with Undo in case it was the wrong one. */
function removePost(p: StandbyPost) {
  void endStandbyPost(p)
    .then(() => toast(`Removed ${postName(p)}`, 'ok', { label: 'Undo', run: () => void restoreStandbyPost(p).catch((e) => toast((e as Error).message, 'err')) }))
    .catch((e) => toast((e as Error).message, 'err'));
}

const newDraft = (kind: StandbyPost['kind'], lat: number, lon: number): Draft => ({ kind, lat, lon, people: kind === 'crew' ? 2 : 1, equipment: {}, leader: '', contact: '', note: '' });

/** "Which compartment?" box on the map: type what the field said (22, C22, C022) and the map goes there. */
function FindCompartment({ comps, onGo, canEdit }: { comps: Compartment[]; onGo: (code: string) => void; canEdit: boolean }) {
  const [q, setQ] = useState('');
  const hits = useMemo(() => findCompartments(q, comps), [q, comps]);
  const go = (code: string) => { onGo(code); setQ(''); };
  return (
    <div class="absolute z-[450] top-3 right-3 w-[min(340px,calc(100%-24px))]" data-testid="find-comp">
      <div class="flex items-center gap-2 bg-card rounded-pill shadow-l2 px-4 h-12">
        <Search size={18} class="text-muted shrink-0" />
        <input class="flex-1 min-w-0 bg-transparent text-[16px] outline-none" placeholder="Go to compartment, e.g. C22" value={q}
          onInput={(e) => setQ((e.target as HTMLInputElement).value)} onKeyDown={(e) => { if (e.key === 'Enter' && hits[0]) go(hits[0].code); if (e.key === 'Escape') setQ(''); }} data-testid="find-comp-input" />
      </div>
      {q.trim() && (
        <div class="mt-1.5 bg-card rounded-2xl shadow-l2 overflow-hidden" data-testid="find-comp-hits">
          {hits.length ? hits.map((c) => (
            <button key={c.id} class="w-full text-left px-4 py-2.5 text-[15px] hover:bg-surface-low flex justify-between" onClick={() => go(c.code)} data-testid="find-comp-hit">
              <b>{c.code}</b><span class="text-muted">{c.block}</span>
            </button>
          )) : <div class="px-4 py-2.5 text-[14px] text-muted">No compartment like "{q}"</div>}
        </div>
      )}
      {!q.trim() && canEdit && <div class="mt-1.5 hidden lg:block text-center text-[13px] font-semibold text-white [text-shadow:0_1px_3px_rgba(0,0,0,.8)]">Then click the map where the people are</div>}
    </div>
  );
}

const Section = ({ title, children, testid }: { title: string; children: any; testid?: string }) => (
  <section class="bg-card rounded-2xl border border-line px-4 py-3" data-testid={testid}>
    <h2 class="text-[13px] font-bold uppercase tracking-wide text-muted mb-1">{title}</h2>
    <div class="divide-y divide-line">{children}</div>
  </section>
);

function Summary({ adv, spots }: { adv: Advice; spots: number }) {
  const n = adv.protect.length, un = adv.uncovered.length;
  const good = adv.ok;
  return (
    <div class={cx('rounded-2xl px-4 py-4 flex items-start gap-3', good ? 'bg-moss text-on-moss' : un ? 'bg-fire-bg text-on-fire-bg' : 'bg-amber-bg text-amber')} data-testid="standby-summary">
      {good ? <CircleCheck size={28} class="shrink-0" /> : <TriangleAlert size={28} class="shrink-0" />}
      <div>
        <div class="text-[19px] font-bold leading-snug">
          {!n ? 'No young bamboo to protect' : un ? `${un} of ${n} young compartments not covered` : `All ${n} young compartments covered`}
        </div>
        <div class="text-[15px] mt-0.5 opacity-90">{adv.people} {adv.people === 1 ? 'person' : 'people'} on standby{spots > 1 ? ` at ${spots} spots` : ''} · {adv.tractor.post ? 'tractor placed' : 'tractor not placed'}</div>
      </div>
    </div>
  );
}

function AdviceList({ adv, canEdit, show, addAt, onEdit }: { adv: Advice; canEdit: boolean; show: (lat: number, lon: number, z?: number) => void; addAt: (lat: number, lon: number, kind?: StandbyPost['kind']) => void; onEdit: (p: StandbyPost) => void }) {
  const items: { tone: 'fire' | 'amber' | 'ok'; text: any; act?: any }[] = [];
  for (const b of adv.blocksMissing) items.push({ tone: 'amber', text: <>Call <b>{b}</b>: no standby logged yet.</> });
  for (const sg of adv.suggest) {
    items.push({
      tone: 'fire',
      text: <>Nobody near <b>{sg.code}</b> ({sg.block}). People there would cover {sg.covers.join(', ')}.</>,
      act: <>{canEdit && <SmallBtn testid="add-here" onClick={() => addAt(sg.lat, sg.lon)}>Add people here</SmallBtn>}<SmallBtn onClick={() => show(sg.lat, sg.lon, 14)}>Show</SmallBtn></>,
    });
  }
  for (const p of adv.idle) {
    items.push({ tone: 'amber', text: <>The {p.people === 1 ? 'person' : `${p.people} people`} {p.compartment ? <>at <b>{p.compartment}</b></> : <>in {p.block ?? 'the estate'}</>} {p.people === 1 ? 'is' : 'are'} not near young bamboo.{adv.suggest[0] ? <> Could move to <b>{adv.suggest[0].code}</b>.</> : ''}</>, act: <SmallBtn onClick={() => { show(p.lat, p.lon); if (canEdit) onEdit(p); }}>Open</SmallBtn> });
  }
  for (const t of adv.thin) items.push({ tone: 'amber', text: <>{t.p.compartment ? <>At <b>{t.p.compartment}</b></> : 'Standby'}: {t.why}.</>, act: <SmallBtn onClick={() => { show(t.p.lat, t.p.lon); if (canEdit) onEdit(t.p); }}>Open</SmallBtn> });
  const tr = adv.tractor;
  if (!tr.post) items.push({ tone: 'fire', text: <>Place the <b>water tractor</b>.{tr.centre ? <> The most central spot is near <b>{tr.centre.code}</b>.</> : ''}</>, act: tr.centre && canEdit ? <SmallBtn testid="tractor-here" onClick={() => addAt(tr.centre!.lat, tr.centre!.lon, 'tractor')}>Place it there</SmallBtn> : undefined });
  else {
    if (tr.far.length) items.push({ tone: 'amber', text: <>The tractor is more than {TRACTOR_REACH_M / 1000} km from {tr.far.slice(0, 4).map((f) => f.code).join(', ')}{tr.far.length > 4 ? ` and ${tr.far.length - 4} more` : ''}.</> });
    if (tr.moveKm && tr.centre) items.push({ tone: 'amber', text: <>Moving the tractor near <b>{tr.centre.code}</b> would bring it {tr.moveKm} km closer to the furthest young bamboo.</>, act: <SmallBtn onClick={() => show(tr.centre!.lat, tr.centre!.lon, 14)}>Show</SmallBtn> });
  }
  if (!items.length) items.push({ tone: 'ok', text: <>Deployment looks good: every young compartment has people within {COVER_M / 1000} km and the tractor is central.</> });
  return (
    <>
      {items.map((it, i) => (
        <div key={i} class="py-3 flex items-start gap-3" data-testid="advice-item">
          <span class={cx('mt-1.5 w-3 h-3 rounded-full shrink-0', it.tone === 'fire' ? 'bg-fire' : it.tone === 'amber' ? 'bg-amber' : 'bg-moss')} />
          <div class="flex-1 min-w-0">
            <div class="text-[15.5px] leading-snug">{it.text}</div>
            {it.act && <div class="mt-2 flex flex-wrap gap-2">{it.act}</div>}
          </div>
        </div>
      ))}
    </>
  );
}

const SmallBtn = ({ children, onClick, testid }: { children: any; onClick: () => void; testid?: string }) => (
  <button data-testid={testid} class="press h-9 px-4 rounded-pill bg-sc text-ink text-[14px] font-semibold" onClick={onClick}>{children}</button>
);

function Legend() {
  const row = (sw: string, t: string) => <div class="flex items-center gap-2"><span class="w-4 h-4 rounded-[4px] shrink-0" style={sw} />{t}</div>;
  return (
    <div class="hidden lg:block absolute left-3 top-3 z-[400] bg-card/95 rounded-2xl shadow-l2 px-3.5 py-3 text-[13px] space-y-1.5" data-testid="standby-legend">
      {row('background:rgba(239,68,68,.55);border:2px solid #B91C1C', 'Young bamboo, not covered')}
      {row('background:rgba(34,197,94,.4);border:2px solid #15803D', 'Young bamboo, covered')}
      {row(`background:${BURNT_STYLE.fillColor};opacity:${BURNT_STYLE.fillOpacity! + 0.25}`, 'Mapped burnt area')}
      {row('background:rgba(75,85,99,.3);border:1px solid rgba(55,65,81,.5)', 'Compartment counted as burnt')}
      {row('border:2px dashed #4B5563', 'Land around burnt')}
      <div class="flex items-center gap-2"><span class="w-4 h-4 rounded-full bg-[#1E3A8A] border-2 border-white shadow shrink-0" />People on standby (number = how many)</div>
      <div class="flex items-center gap-2"><span class="w-4 h-4 rounded-[4px] bg-[#C2410C] border-2 border-white shadow shrink-0" />Water tractor</div>
    </div>
  );
}

// ---------------------------------------------------------------- burnt-area maps

const SOURCE_LABEL: Record<BurntArea['source'], string> = { satellite: 'satellite', field: 'field mapping', other: 'other' };
const fmtDay = (d: string | null) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) : 'no date');

function BurntMaps({ maps, builtin, hidden, season, canEdit, onImport, onShow }: { maps: BurntArea[]; builtin: BurntArea[]; hidden: string[]; season: string; canEdit: boolean; onImport: () => void; onShow: (a: BurntArea) => void }) {
  const [older, setOlder] = useState(false);
  const now = maps.filter((a) => a.season === season), past = maps.filter((a) => a.season !== season);
  const row = (a: BurntArea, dim = false) => {
    const off = !!a.builtin && hidden.includes(a.id);
    const copy = !a.builtin && isBuiltinCopy(a, builtin);
    return (
      <div key={a.id} class={cx('py-2.5 flex items-center gap-3', (dim || off || copy) && 'opacity-60')} data-testid="burnt-row">
        <span class="w-9 h-9 rounded-xl shrink-0" style={`background:${BURNT_STYLE.fillColor};opacity:${off ? 0.15 : 0.55}`} />
        <button class="flex-1 min-w-0 text-left" onClick={() => onShow(a)}>
          <div class="text-[15.5px] font-semibold truncate">
            {a.builtin && <span class="mr-1.5 align-[2px] inline-block px-1.5 py-[1px] rounded-md bg-sc text-[11px] font-bold uppercase tracking-wide text-muted" data-testid="builtin-badge">Built-in</span>}
            {a.name || a.file_name}
          </div>
          <div class="text-[13.5px] text-muted">
            {fmtDay(a.burnt_on)} · {a.area_ha} ha · {SOURCE_LABEL[a.source]}{dim ? ` · ${a.season}` : ''}{off ? ' · hidden on this device' : ''}{copy ? ' · same file as a built-in map, not counted twice' : ''}
          </div>
        </button>
        {a.builtin ? (
          <button aria-label={`${off ? 'Show' : 'Hide'} ${a.name}`} class="press h-9 px-3 rounded-pill bg-sc text-[13px] font-semibold flex items-center gap-1.5 shrink-0" data-testid="burnt-hide"
            onClick={() => void setBuiltinHidden(a.id, !off)}>
            {off ? <><Eye size={15} />Show</> : <><EyeOff size={15} />Hide</>}
          </button>
        ) : canEdit && (
          <button aria-label={`Remove ${a.name}`} class="press w-10 h-10 rounded-full flex items-center justify-center text-muted hover:text-fire" data-testid="burnt-remove"
            onClick={() => { if (confirm(`Remove the burnt-area map "${a.name || a.file_name}"? It disappears from every phone.`)) void removeBurntArea(a).then(() => toast('Map removed')).catch((e) => toast((e as Error).message, 'err')); }}>
            <Trash2 size={17} />
          </button>
        )}
      </div>
    );
  };
  return (
    <>
      {!now.length && <p class="text-[15px] text-muted py-2">No burnt-area map for this season yet.{canEdit ? ' Import the latest burn-scar map from GIS.' : ''}</p>}
      {now.map((a) => row(a))}
      {past.length > 0 && (
        <div class="py-2">
          <button class="text-[14px] text-cobalt font-semibold" onClick={() => setOlder(!older)}>{older ? 'Hide' : 'Show'} earlier seasons ({past.length})</button>
          {older && <div class="divide-y divide-line">{past.map((a) => row(a, true))}</div>}
        </div>
      )}
      {canEdit && (
        <div class="pt-3 pb-1">
          <Button kind="secondary" full icon={<FileUp size={18} />} testid="burnt-import-open" onClick={onImport}>Import a burnt-area map</Button>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- the group / tractor form

function Stepper({ value, set, min = 0, max = 50, label, testid, compact }: { value: number; set: (v: number) => void; min?: number; max?: number; label: string; testid?: string; compact?: boolean }) {
  return (
    <div class={cx('flex items-center justify-between gap-2', compact ? 'py-1' : 'py-2')}>
      <span class={compact ? 'text-[15px] leading-tight' : 'text-[16px]'}>{label}</span>
      <div class="flex items-center gap-1">
        <button aria-label={`Fewer: ${label}`} class="press w-11 h-11 rounded-full bg-sc flex items-center justify-center disabled:opacity-40" disabled={value <= min} onClick={() => set(Math.max(min, value - 1))}><Minus size={18} /></button>
        <span class="w-10 text-center text-[20px] font-bold num" data-testid={testid}>{value}</span>
        <button aria-label={`More: ${label}`} class="press w-11 h-11 rounded-full bg-sc flex items-center justify-center disabled:opacity-40" disabled={value >= max} onClick={() => set(Math.min(max, value + 1))}><Plus size={18} /></button>
      </div>
    </div>
  );
}

function PostForm({ d, sh, check, wide, onChange, onClose, existing, onCompartment, onBetter }: {
  d: Draft; sh: ShiftKey; check: SpotCheck | null; wide: boolean; onChange: (d: Draft) => void; onClose: () => void; existing?: StandbyPost;
  onCompartment: (code: string) => void; onBetter: (b: { lat: number; lon: number }) => void;
}) {
  const setD = onChange;
  const [busy, setBusy] = useState(false);
  const comps = useStore((x) => x.compartments);
  const where = locate(d.lat, d.lon);
  const near = !where.compartment ? nearestCompartment(d.lat, d.lon, comps) : null;
  const place = where.compartment ? `In ${where.compartment} (${where.block})` : near ? `${fmtNear(near.distM)} from ${near.code} (${near.block})` : 'Outside the estate';
  const code = where.compartment ?? (near && near.distM <= 2000 ? near.code : null);
  const tractor = d.kind === 'tractor';
  const people = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!existing && !tractor) setTimeout(() => { people.current?.focus(); people.current?.select(); }, 50); }, []);
  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await saveStandbyPost({ ...d, shift_date: sh.date, shift: sh.shift });
      toast(tractor ? 'Tractor position saved' : `${d.people} ${d.people === 1 ? 'person' : 'people'} saved${check ? ` · ${VERDICT[check.verdict].label}` : ''}`);
      onClose();
    } catch (e) { toast((e as Error).message, 'err'); }
    setBusy(false);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') onClose();
    if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement) && !(e.target instanceof HTMLElement && e.target.closest('summary'))) { e.preventDefault(); void save(); }
  };
  // Delete key (outside a text box) takes an existing entry off the map, wherever the focus is
  useEffect(() => {
    if (!existing) return;
    const f = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== 'Delete' || (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable))) return;
      e.preventDefault(); removePost(existing); onClose();
    };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [existing?.id]);
  const kit = Object.values(d.equipment).reduce((a, v) => a + (Number(v) || 0), 0);
  const input = 'mt-1 w-full h-11 px-4 rounded-xl border border-line bg-surface text-[16px]';
  return (
    <PanelSheet wide={wide} label={tractor ? 'Water tractor' : 'People on standby'} testid="post-form">
      <div onKeyDown={onKey} class="flex-1">
        <div class="flex items-start gap-3">
          <span class={cx('w-11 h-11 rounded-full flex items-center justify-center text-white shrink-0', tractor ? 'bg-[#C2410C]' : 'bg-[#1E3A8A]')}>{tractor ? <Tractor size={21} /> : <Users size={21} />}</span>
          <div class="flex-1 min-w-0">
            <h2 class="font-display text-[22px] leading-tight">{tractor ? 'Water tractor' : existing ? 'People on standby' : 'Add people on standby'}</h2>
            <div class="text-[15px] text-muted" data-testid="post-place">{place}</div>
          </div>
          <button aria-label="Close" class="press w-10 h-10 rounded-full flex items-center justify-center text-muted" onClick={onClose}><X size={20} /></button>
        </div>
        <p class="mt-2 text-[13.5px] text-muted flex items-center gap-1.5"><MapPin size={14} class="shrink-0" />Wrong place? Drag the pin on the map.</p>

        {!tractor && (
          <div class="mt-4 flex items-center justify-between gap-3">
            <label for="people-input" class="text-[18px] font-semibold">People</label>
            <div class="flex items-center gap-1.5">
              <button aria-label="Fewer people" class="press w-12 h-12 rounded-full bg-sc flex items-center justify-center disabled:opacity-40" disabled={d.people <= 1} onClick={() => setD({ ...d, people: Math.max(1, d.people - 1) })}><Minus size={20} /></button>
              <input id="people-input" ref={people} type="text" inputMode="numeric" class="w-16 h-12 rounded-xl border-2 border-line bg-surface text-center text-[24px] font-bold num" value={String(d.people)}
                onFocus={(e) => (e.target as HTMLInputElement).select()}
                onInput={(e) => { const v = parseInt((e.target as HTMLInputElement).value.replace(/\D/g, ''), 10); setD({ ...d, people: Number.isFinite(v) ? Math.min(50, v) : 0 }); }}
                data-testid="people-count" />
              <button aria-label="More people" class="press w-12 h-12 rounded-full bg-sc flex items-center justify-center disabled:opacity-40" disabled={d.people >= 50} onClick={() => setD({ ...d, people: Math.min(50, d.people + 1) })}><Plus size={20} /></button>
            </div>
          </div>
        )}

        {check && (
          <div class={cx('mt-4 rounded-2xl px-4 py-3', VERDICT[check.verdict].bg)} data-testid="spot-check" data-verdict={check.verdict}>
            <div class="flex items-center gap-2 text-[15px] font-bold"><span class="w-3 h-3 rounded-full shrink-0" style={`background:${VERDICT[check.verdict].c}`} />{VERDICT[check.verdict].label}</div>
            <div class="text-[15px] leading-snug mt-1" data-testid="spot-headline">{check.headline}</div>
            {check.better && <button class="press mt-2.5 h-10 px-4 rounded-pill bg-white text-ink text-[14.5px] font-semibold shadow-l1" onClick={() => onBetter(check.better!)} data-testid="spot-better">Move it near {check.better.code}</button>}
          </div>
        )}
        {!!check?.notes.length && <div class="mt-2 text-[14px] text-muted">{check.notes.join(' ')}</div>}

        <details class="mt-4 border-t border-line pt-3" open={!!existing && (kit > 0 || !!d.leader || !!d.contact)}>
          <summary class="cursor-pointer text-[15px] font-semibold text-muted">{tractor ? 'Driver and phone' : 'Equipment, leader, phone'} <span class="font-normal">(optional)</span></summary>
          {!tractor && (
            <div class="mt-1 grid grid-cols-1 gap-x-4 divide-y divide-line">
              {EQUIPMENT.map((e) => <Stepper key={e.key} label={e.label} value={d.equipment[e.key] ?? 0} set={(v) => setD({ ...d, equipment: { ...d.equipment, [e.key]: v } })} max={20} testid={`eq-${e.key}`} compact />)}
            </div>
          )}
          <label class="block mt-3 text-[14px] font-semibold text-muted">{tractor ? 'Driver' : 'Leader'}</label>
          <input class={input} value={d.leader} onInput={(e) => setD({ ...d, leader: (e.target as HTMLInputElement).value })} placeholder="Name" data-testid="post-leader" />
          <label class="block mt-3 text-[14px] font-semibold text-muted">Phone or radio</label>
          <input class={input} value={d.contact} onInput={(e) => setD({ ...d, contact: (e.target as HTMLInputElement).value })} placeholder="e.g. 024 123 4567 or Radio 3" inputMode="tel" data-testid="post-contact" />
        </details>
        {code && <button class="mt-3 mb-1 text-[13.5px] text-cobalt font-semibold flex items-center gap-1" onClick={() => onCompartment(code)} data-testid="post-comp-link"><Flame size={14} />Has {code} burnt? Mark it</button>}
      </div>

      <SheetFooter>
        <Button kind="primary" size="lg" class="flex-1" disabled={busy || (!tractor && d.people < 1)} testid="post-save" onClick={() => void save()}>Save</Button>
        {existing && <Button kind="secondary" size="lg" class="!text-fire-dark" icon={<Trash2 size={18} />} testid="post-remove" onClick={() => { removePost(existing); onClose(); }}>Remove</Button>}
      </SheetFooter>
    </PanelSheet>
  );
}

// ---------------------------------------------------------------- burnt this season

function CompartmentStatusSheet({ code, needs, season, canEdit, wide, onClose, onAddHere }: { code: string; needs: CompNeed[]; season: string; canEdit: boolean; wide: boolean; onClose: () => void; onAddHere: (lat: number, lon: number) => void }) {
  const n = needs.find((x) => x.c.code === code);
  const incidents = useStore((x) => x.incidents);
  const [busy, setBusy] = useState(false);
  if (!n) return null;
  const seasonStart = Date.parse(`${season.slice(0, 4)}-07-01T00:00:00Z`);
  const fires = incidents.filter((i) => !i.deleted_at && i.status !== 'dismissed' && i.compartment === code && Date.parse(i.reported_at) >= seasonStart);
  const set = async (f: { burnt_inside: boolean; burnt_outside: boolean }) => {
    setBusy(true);
    try { await setCompartmentStatus(code, season, f); toast(`${code} updated`); } catch (e) { toast((e as Error).message, 'err'); }
    setBusy(false);
  };
  const Toggle = ({ on, label, sub, onClick, testid }: { on: boolean; label: string; sub: string; onClick: () => void; testid: string }) => (
    <button disabled={!canEdit || busy} data-testid={testid} aria-pressed={on} onClick={onClick}
      class={cx('press w-full text-left rounded-2xl border-2 px-4 py-3 flex items-center gap-3', on ? 'border-ink bg-ink text-white' : 'border-line bg-surface')}>
      <span class={cx('w-6 h-6 rounded-md border-2 flex items-center justify-center shrink-0', on ? 'border-white bg-white text-ink' : 'border-outline-v')}>{on && <CircleCheck size={16} />}</span>
      <span><span class="block text-[16px] font-semibold">{label}</span><span class={cx('block text-[13.5px]', on ? 'text-white/80' : 'text-muted')}>{sub}</span></span>
    </button>
  );
  const c = n.c;
  return (
    <PanelSheet wide={wide} label={`Compartment ${code}`} testid="comp-status">
      <div class="pb-5">
        <div class="flex items-start gap-3">
          <div class="flex-1">
            <h2 class="font-display text-[24px] leading-tight">{code}</h2>
            <div class="text-[14px] text-muted">{c.block} · {n.why}</div>
            <div class={cx('mt-1.5 text-[15px] font-semibold', n.need === 'protect' ? 'text-fire' : n.burntInside ? 'text-ink' : 'text-muted')} data-testid="comp-guidance">{guidance(n)}</div>
          </div>
          <button aria-label="Close" class="press w-10 h-10 rounded-full flex items-center justify-center text-muted" onClick={onClose}><X size={20} /></button>
        </div>
        {n.burn && (
          <div class="mt-3 rounded-xl bg-surface-low px-3.5 py-2.5 text-[14px]" data-testid="map-burn">
            <div><b>Burnt-area maps:</b> {pct(n.burn.inside)} of the compartment burnt, {pct(n.burn.around)} of the land within {AROUND_M} m around it.</div>
            <div class="text-[13px] text-muted mt-0.5">
              {n.burn.names.join(', ')} · {n.source === 'control' ? 'Your own mark below is newer, so it is used.' : 'Used for the advice. Tick below if it is wrong.'}
            </div>
          </div>
        )}
        {fires.length > 0 && !n.burntInside && !n.burn && (
          <div class="mt-3 rounded-xl bg-amber-bg text-amber px-3.5 py-2.5 text-[14px]" data-testid="fire-hint">
            {fires.length === 1 ? 'A fire was' : `${fires.length} fires were`} recorded here this season ({fires.map((f) => f.code ?? f.label).join(', ')}). Did it burn?
          </div>
        )}
        <div class="mt-4 space-y-2">
          <Toggle testid="burnt-inside" on={n.burntInside} label="Burnt this season" sub="The compartment itself has burnt: no standby needed here" onClick={() => void set({ burnt_inside: !n.burntInside, burnt_outside: n.burntOutside })} />
          <Toggle testid="burnt-outside" on={n.burntOutside} label="Land around it has burnt" sub="Less fuel outside, so fire is less likely to come in" onClick={() => void set({ burnt_inside: n.burntInside, burnt_outside: !n.burntOutside })} />
        </div>
        {!canEdit && <p class="mt-3 text-[13px] text-muted">Only control (coordinators) can change this.</p>}
        {canEdit && n.need === 'protect' && (
          <Button kind="secondary" full class="mt-4" icon={<Plus size={18} />} onClick={() => { const at = centreOf(c); onAddHere(at.lat, at.lon); }}>Add people on standby here</Button>
        )}
      </div>
    </PanelSheet>
  );
}

