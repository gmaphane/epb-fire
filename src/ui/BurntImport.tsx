import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { FileUp, Flame, TriangleAlert, X } from 'lucide-preact';
import { saveBurntArea } from '../core/actions';
import { BURNT_SHARE, burnStats, pct, scarsOf } from '../core/burnt';
import { ACCEPT, MAX_VERTICES, classFields, distanceFromEstateKm, estateBox, guessDate, prepare, readMapFiles, type RawMap } from '../core/burntImport';
import { seasonOf } from '../core/standby';
import { toast, useStore } from '../core/store';
import type { BurntArea, BurntSource } from '../core/types';
import { Button, cx } from './kit';

const SOURCES: { k: BurntSource; label: string }[] = [
  { k: 'satellite', label: 'Satellite' },
  { k: 'field', label: 'Field mapping' },
  { k: 'other', label: 'Other' },
];

/**
 * Import a burnt-area map made in GIS (burn scars from satellite images, or mapped in the field).
 * Step 1: choose the file. Step 2: check what it shows (which shapes are burnt, how much, which compartments it marks),
 * give it a name and date, and import. The shapes are shown on the map while the dialog is open.
 */
export function BurntImport({ onClose, onPreview }: { onClose: () => void; onPreview: (g: GeoJSON.MultiPolygon | null) => void }) {
  const comps = useStore((x) => x.compartments);
  const estate = useMemo(() => estateBox(comps), [comps]);
  const [raw, setRaw] = useState<RawMap | null>(null);
  const [fileName, setFileName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [name, setName] = useState('');
  const [source, setSource] = useState<BurntSource>('satellite');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [filter, setFilter] = useState<{ field: string; values: string[] } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const read = async (list: FileList | File[]) => {
    const files = [...list];
    if (!files.length) return;
    setErr(null); setReading(true); setRaw(null);
    try {
      const r = await readMapFiles(await Promise.all(files.map(async (f) => ({ name: f.name, bytes: await f.arrayBuffer() }))));
      if (!r.features.length) throw new Error(r.skippedNonPolygon ? 'This file has only points or lines. A burnt-area map needs shapes (polygons).' : 'No shapes found in this file');
      const main = files.find((f) => /\.(shp|zip|kmz|kml|geojson|json)$/i.test(f.name)) ?? files[0];
      const base = main.name.replace(/\.[^.]+$/, '');
      setRaw(r);
      setFileName(main.name);
      setName(base.replace(/[_-]+/g, ' ').trim());
      const d = guessDate(main.name, r);
      if (d) setDate(d);
      const cf = classFields(r).find((f) => f.guess);
      setFilter(cf ? { field: cf.field, values: cf.guess! } : null);
    } catch (e) { setErr((e as Error).message); }
    setReading(false);
  };

  const fields = useMemo(() => (raw ? classFields(raw) : []), [raw]);
  const prep = useMemo(() => (raw ? prepare(raw, { filter, estate }) : null), [raw, filter, estate]);
  const season = seasonOf(Date.parse(`${date}T12:00:00Z`) || Date.now());
  // what it would change: compartments it shows as burnt, and where the land around has burnt
  const impact = useMemo(() => {
    if (!prep?.parts) return null;
    const fake = { id: 'preview', name, season, geojson: prep.geojson, deleted_at: null, client_updated_at: new Date().toISOString() } as BurntArea;
    const st = burnStats(comps, scarsOf([fake], season));
    const inside = [...st].filter(([, b]) => b.inside >= BURNT_SHARE).map(([c, b]) => `${c} (${pct(b.inside)})`);
    const around = [...st].filter(([, b]) => b.inside < BURNT_SHARE && b.around >= BURNT_SHARE).map(([c]) => c);
    const partly = [...st].filter(([, b]) => b.inside > 0.05 && b.inside < BURNT_SHARE).map(([c, b]) => `${c} (${pct(b.inside)})`);
    return { inside, around, partly };
  }, [prep, comps, season]);
  useEffect(() => { onPreview(prep?.parts ? prep.geojson : null); }, [prep]);
  useEffect(() => () => onPreview(null), []);

  const tooBig = !!prep && prep.vertices > MAX_VERTICES;
  const far = raw && prep && !prep.parts && prep.dropped.far && estate ? distanceFromEstateKm(raw, estate) : null;
  const save = async () => {
    if (!prep) return;
    setBusy(true);
    try {
      await saveBurntArea({ name, season, source, burnt_on: date, geojson: prep.geojson, area_ha: prep.areaHa, parts: prep.parts, file_name: fileName, note: '' });
      toast(`Burnt-area map imported: ${prep.areaHa} ha`);
      onClose();
    } catch (e) { toast((e as Error).message, 'err'); }
    setBusy(false);
  };

  const label = 'block mt-4 text-[14px] font-semibold text-muted';
  return (
    <div class="fixed inset-0 z-[1300] bg-black/20 lg:bg-transparent flex items-end lg:items-center lg:justify-end lg:pr-3 xl:pr-5 justify-center pointer-events-none">
      <div class="pointer-events-auto bg-card w-full lg:w-[420px] xl:w-[460px] max-h-[58vh] lg:max-h-[92vh] overflow-y-auto rounded-t-[26px] lg:rounded-[26px] shadow-l3 p-5 pop-in" data-testid="burnt-import" role="dialog" aria-label="Import a burnt-area map">
        <div class="flex items-start gap-3">
          <span class="w-11 h-11 rounded-full flex items-center justify-center bg-[#3A2A22] text-white shrink-0"><Flame size={21} /></span>
          <div class="flex-1 min-w-0">
            <h2 class="font-display text-[22px] leading-tight">Import a burnt-area map</h2>
            <div class="text-[14px] text-muted">Burn scars from satellite images or field mapping</div>
          </div>
          <button aria-label="Close" class="press w-10 h-10 rounded-full flex items-center justify-center text-muted" onClick={onClose}><X size={20} /></button>
        </div>

        <input ref={input} type="file" multiple accept={ACCEPT} class="hidden" data-testid="burnt-file" onChange={(e) => { const f = (e.target as HTMLInputElement).files; if (f) void read(f); (e.target as HTMLInputElement).value = ''; }} />
        <button
          class={cx('press mt-4 w-full rounded-2xl border-2 border-dashed px-4 py-5 flex flex-col items-center gap-1.5 text-center', drag ? 'border-cobalt bg-cobalt/5' : 'border-line bg-surface')}
          onClick={() => input.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); if (e.dataTransfer?.files) void read(e.dataTransfer.files); }}>
          <FileUp size={24} class="text-muted" />
          <span class="text-[16px] font-semibold">{reading ? 'Reading…' : fileName ? fileName : 'Choose the file'}</span>
          <span class="text-[13px] text-muted">{fileName ? 'Click to choose a different file' : 'GeoJSON, KML, KMZ, or a shapefile (.zip, or the .shp, .dbf and .prj together). You can also drop it here.'}</span>
        </button>
        {err && <div class="mt-3 rounded-xl bg-fire-bg text-on-fire-bg px-3.5 py-2.5 text-[14px] flex gap-2" data-testid="burnt-error"><TriangleAlert size={18} class="shrink-0 mt-0.5" />{err}</div>}

        {raw && prep && (
          <>
            {raw.crsNote && <p class="mt-2 text-[13px] text-muted">{raw.crsNote}.</p>}
            {fields.length > 0 && (
              <>
                <label class={label}>Which shapes are burnt?</label>
                <select class="mt-1 w-full h-12 px-3 rounded-xl border border-line bg-surface text-[15px]" data-testid="burnt-filter"
                  value={filter ? `${filter.field}\u0000${filter.values.join('\u0001')}` : ''}
                  onChange={(e) => { const v = (e.target as HTMLSelectElement).value; if (!v) setFilter(null); else { const [f, vs] = v.split('\u0000'); setFilter({ field: f, values: vs.split('\u0001') }); } }}>
                  <option value="">All shapes in the file</option>
                  {fields.map((f) => (
                    <optgroup key={f.field} label={`By “${f.field}”`}>
                      {f.guess && f.guess.length > 1 && <option value={`${f.field}\u0000${f.guess.join('\u0001')}`}>{f.field} = {f.guess.join(' or ')}</option>}
                      {f.values.map((v) => <option key={v} value={`${f.field}\u0000${v}`}>{f.field} = {v || '(empty)'}</option>)}
                    </optgroup>
                  ))}
                </select>
                <p class="mt-1 text-[12.5px] text-faint">A map made from an image often has a value for burnt (e.g. 1) and one for not burnt (0). Only the burnt shapes should be imported.</p>
              </>
            )}

            <div class={cx('mt-4 rounded-xl px-3.5 py-3 text-[14.5px]', prep.parts ? 'bg-surface-low' : 'bg-amber-bg text-amber')} data-testid="burnt-summary">
              {prep.parts
                ? <><b>{prep.areaHa} ha</b> burnt in {prep.parts} {prep.parts === 1 ? 'shape' : 'shapes'} near the estate (shown on the map).</>
                : far != null ? <>Nothing near the estate: the shapes are about {far} km away. Check the coordinate system the map was saved in.</> : <>No burnt shapes left to import. Choose other shapes above.</>}
              {(prep.dropped.small > 0 || prep.dropped.far > 0) && prep.parts > 0 && (
                <div class="text-[13px] text-muted mt-1">
                  Left out: {[prep.dropped.small && `${prep.dropped.small} specks under 0.1 ha`, prep.dropped.far && `${prep.dropped.far} more than 3 km from the estate`].filter(Boolean).join(', ')}.
                </div>
              )}
            </div>
            {tooBig && <div class="mt-2 rounded-xl bg-fire-bg text-on-fire-bg px-3.5 py-2.5 text-[14px]">This map is too detailed to send to phones ({prep.vertices.toLocaleString()} points). Simplify it in QGIS (Vector › Geometry › Simplify, 5 m) and try again.</div>}
            {impact && (
              <div class="mt-2 text-[14px] space-y-1" data-testid="burnt-impact">
                {impact.inside.length > 0 && <div><b>Marks as burnt:</b> {impact.inside.join(', ')}</div>}
                {impact.around.length > 0 && <div><b>Land around burnt:</b> {impact.around.join(', ')}</div>}
                {impact.partly.length > 0 && <div class="text-muted">Partly burnt (still needs protecting): {impact.partly.join(', ')}</div>}
                {!impact.inside.length && !impact.around.length && !impact.partly.length && <div class="text-muted">No compartment is touched by these shapes.</div>}
              </div>
            )}

            <label class={label}>Name</label>
            <input class="mt-1 w-full h-12 px-4 rounded-xl border border-line bg-surface text-[16px]" value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} data-testid="burnt-name" />
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class={label}>Image date or burnt on</label>
                <input type="date" class="mt-1 w-full h-12 px-3 rounded-xl border border-line bg-surface text-[15px]" value={date} max={new Date().toISOString().slice(0, 10)} onInput={(e) => setDate((e.target as HTMLInputElement).value)} data-testid="burnt-date" />
              </div>
              <div>
                <label class={label}>Fire season</label>
                <div class="mt-1 h-12 px-3 rounded-xl bg-surface-low flex items-center text-[15px]">{season}</div>
              </div>
            </div>
            <label class={label}>Mapped from</label>
            <div class="mt-1 flex gap-1 p-1 bg-sc rounded-pill">
              {SOURCES.map((x) => <button key={x.k} class={cx('press flex-1 h-10 rounded-pill text-[14px] font-medium', source === x.k ? 'bg-card text-ink shadow-l1' : 'text-muted')} onClick={() => setSource(x.k)}>{x.label}</button>)}
            </div>
          </>
        )}

        <div class="sticky -bottom-5 -mx-5 px-5 pt-3 pb-5 -mb-5 mt-4 bg-card border-t border-line flex gap-2">
          <Button kind="primary" size="lg" class="flex-1" disabled={busy || !prep?.parts || tooBig} testid="burnt-save" onClick={() => void save()}>Import</Button>
          <Button kind="secondary" size="lg" onClick={onClose}>Cancel</Button>
        </div>
      </div>
    </div>
  );
}
