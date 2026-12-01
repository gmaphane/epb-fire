import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Maximize2, Pause, Play, X } from 'lucide-preact';
import { bearingDeg, cardinal, haversineM } from '../core/geo';
import { blendWind, simulateSpread, windFromHourly, type SpreadFrame, type Wind } from '../core/spread';
import type { WindForecast } from '../core/weather';
import type { Incident } from '../core/types';
import { cx } from './kit';

/** Fires still free to spread (not contained, controlled, out or dismissed). */
const SPREADING = new Set(['reported', 'confirmed', 'responding', 'on_scene']);
export const HORIZON_MIN = 360; // the slider reaches 6 hours ahead
const FROM_REPORT_MAX_MS = 6 * 3600e3; // older reports: simulate from the report point now (we don't know what it did since)

export interface SimView {
  minutes: number; // chosen time, minutes from now
  setMinutes: (m: number) => void;
  label: string; // "In 2 h 30 · 15:40"
  headText: string; // "1.8 km SW of the report point"
  windSource: 'blend' | 'forecast' | 'current' | 'none';
  fromReport: boolean;
  reportedAt: number;
  /** the shape at +6 h (to fit the map so the whole animation stays in view) */
  extent: [number, number][];
  map: { rings: { poly: [number, number][]; label: string }[]; now: { poly: [number, number][]; label: string; head: [number, number] } | null } | null;
}

const hhmm = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const fmtIn = (m: number) => (m === 0 ? 'Now' : m < 60 ? `In ${m} min` : `In ${Math.floor(m / 60)} h${m % 60 ? ` ${String(m % 60).padStart(2, '0')}` : ''}`);
const dist = (m: number) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);

/** Where the selected fire could be over the next hours, from its report time and the hourly wind. */
export function useSpreadSim(fire: Incident | undefined, wind: (Wind & { at?: number }) | null, fc: WindForecast | null): SimView | null {
  const [minutes, setMinutes] = useState(60);
  // time moves on: recompute every 5 minutes
  const [tick, setTick] = useState(() => Math.floor(Date.now() / 300_000));
  useEffect(() => { const t = setInterval(() => setTick(Math.floor(Date.now() / 300_000)), 30_000); return () => clearInterval(t); }, []);
  useEffect(() => setMinutes(60), [fire?.id]);
  const active = !!fire && !fire.deleted_at && SPREADING.has(fire.status);
  const sim = useMemo(() => {
    if (!active || !fire) return null;
    const now = tick * 300_000;
    const reported = Date.parse(fire.observed_at ?? fire.reported_at);
    const fromReport = now - reported <= FROM_REPORT_MAX_MS && now >= reported;
    const t0 = fromReport ? reported : now;
    const hasFc = !!fc?.hours.length;
    const windSource: SimView['windSource'] = hasFc && wind?.at != null ? 'blend' : hasFc ? 'forecast' : wind ? 'current' : 'none';
    // latest reading first, easing into the hourly forecast within the hour (see blendWind)
    const windAt = hasFc ? blendWind(wind && wind.at != null ? { kmh: wind.kmh, from: wind.from, at: wind.at } : null, windFromHourly(fc!.hours)) : () => wind;
    const frames = simulateSpread(fire, t0, now + HORIZON_MIN * 60_000, (ms) => windAt(ms) ?? wind);
    return { now, reported, fromReport, windSource, frames };
  }, [active, fire?.id, fire?.lat, fire?.lon, fire?.reported_at, fire?.observed_at, tick, fc?.fetched, wind?.kmh, wind?.from, wind?.at]);
  if (!sim || !fire) return null;
  const at = (t: number): SpreadFrame => sim.frames.reduce((b, f) => (Math.abs(f.t - t) < Math.abs(b.t - t) ? f : b), sim.frames[0]);
  const target = sim.now + minutes * 60_000;
  const cur = at(target);
  // head = the point of the shape furthest from the report point
  let head: [number, number] = [fire.lat, fire.lon], headM = 0;
  for (const p of cur.poly) { const d = haversineM(fire.lat, fire.lon, p[0], p[1]); if (d > headM) { headM = d; head = p; } }
  const rings: { poly: [number, number][]; label: string }[] = [];
  if (sim.fromReport && minutes > 0) rings.push({ poly: at(sim.now).poly, label: 'now' });
  for (let h = 1; h * 60 < minutes; h++) rings.push({ poly: at(sim.now + h * 3600e3).poly, label: `+${h} h` });
  const label = minutes === 0 ? (sim.fromReport ? `Now (estimate) · since ${hhmm(sim.reported)}` : 'Now') : `${fmtIn(minutes)} · ${hhmm(target)}`;
  return {
    minutes, setMinutes, label, windSource: sim.windSource, fromReport: sim.fromReport, reportedAt: sim.reported,
    extent: at(sim.now + HORIZON_MIN * 60_000).poly,
    headText: headM < 5 ? 'at the report point' : `up to ${dist(headM)} ${cardinal(bearingDeg(fire.lat, fire.lon, head[0], head[1]))} of the report point`,
    map: { rings, now: headM < 5 ? null : { poly: cur.poly, label: minutes === 0 ? 'Now (est.)' : `+${fmtIn(minutes).replace('In ', '')} · ${hhmm(target)}`, head } },
  };
}

/**
 * Playback pace: slow enough to watch the front move and read the time. 10 minutes of fire per STEP_MS, and a
 * pause on every full hour (the "+1 h" ring appears there) so people can see how far it got. 6 h ≈ 25 s.
 */
export const STEP_MS = 450;
export const HOUR_HOLD_MS = 1500;

function usePlayback(v: SimView) {
  const [playing, setPlaying] = useState(false);
  const mins = useRef(v.minutes);
  mins.current = v.minutes;
  useEffect(() => {
    if (!playing) return;
    if (mins.current >= HORIZON_MIN) { mins.current = 0; v.setMinutes(0); }
    let t: ReturnType<typeof setTimeout>;
    const step = () => {
      const next = Math.min(HORIZON_MIN, mins.current + 10);
      mins.current = next;
      v.setMinutes(next);
      if (next >= HORIZON_MIN) { setPlaying(false); return; }
      t = setTimeout(step, next % 60 === 0 ? HOUR_HOLD_MS : STEP_MS);
    };
    t = setTimeout(step, STEP_MS);
    return () => clearTimeout(t);
  }, [playing]);
  return [playing, setPlaying] as const;
}

const PlayButton = ({ playing, onClick }: { playing: boolean; onClick: () => void }) => (
  <button aria-label={playing ? 'Pause' : 'Play spread'} data-testid="spread-play" onClick={onClick}
    class={cx('press w-10 h-10 rounded-full flex items-center justify-center shrink-0 transition-colors', playing ? 'bg-fire text-on-fire' : 'bg-card text-fire shadow-l1')}>
    {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" class="ml-0.5" />}
  </button>
);

/** Slider + play: "Where could it be?" from now to 6 h ahead. */
export function SpreadSimControl({ v, onShowMap }: { v: SimView; onShowMap?: () => void }) {
  const [playing, setPlaying] = usePlayback(v);
  return (
    <section class="rounded-2xl bg-surface-low px-4 py-3" data-testid="spread-sim">
      <div class="flex items-center gap-3">
        <PlayButton playing={playing} onClick={() => setPlaying((p) => !p)} />
        <div class="flex-1 min-w-0">
          <div class="flex items-baseline justify-between gap-2">
            <span class="text-[15px] font-semibold num" data-testid="spread-time">{v.label}</span>
            <span class="text-[12px] text-muted shrink-0">where could it be?</span>
          </div>
          <input type="range" min={0} max={HORIZON_MIN} step={10} value={v.minutes} aria-label="Time ahead"
            data-testid="spread-slider" class="spread-range w-full mt-1"
            onInput={(e) => { setPlaying(false); v.setMinutes(Number((e.target as HTMLInputElement).value)); }} />
          <div class="flex justify-between text-[11px] text-faint num -mt-0.5"><span>now</span><span>+2 h</span><span>+4 h</span><span>+6 h</span></div>
        </div>
      </div>
      <div class="mt-2 flex items-center justify-between gap-2">
        <p class="text-[13px] num" data-testid="spread-head">Fire front {v.headText}.</p>
        {onShowMap && <button data-testid="spread-show-map" onClick={onShowMap} class="press h-8 px-3 rounded-pill bg-fire text-on-fire text-[12.5px] font-semibold flex items-center gap-1.5 shrink-0"><Maximize2 size={14} />Show on map</button>}
      </div>
      <p class="mt-1 text-[12px] text-faint leading-snug">
        If nobody stops it{v.windSource === 'blend' ? ', with the latest wind reading easing into the hourly forecast' : v.windSource === 'forecast' ? ', with the hourly wind forecast' : v.windSource === 'current' ? ' and today’s wind holds (no forecast)' : ' (no wind data: calm-air speed)'}
        {v.fromReport ? `, starting from the report at ${hhmm(v.reportedAt)}` : ', starting now from the report point'}. Ignores crews, terrain and firebreaks: a guide to where to look, not a prediction.
      </p>
    </section>
  );
}

/** Slim floating bar over the map while watching the spread: the map stays almost fully visible. */
export function SimBar({ v, title, onClose }: { v: SimView; title: string; onClose: () => void }) {
  const [playing, setPlaying] = usePlayback(v);
  return (
    <div class="mx-2 mb-2 rounded-[22px] bg-card shadow-l3 px-3 py-2.5 sheet-enter" data-testid="sim-bar">
      <div class="flex items-center gap-2.5">
        <PlayButton playing={playing} onClick={() => setPlaying((p) => !p)} />
        <div class="flex-1 min-w-0">
          <div class="flex items-baseline justify-between gap-2">
            <span class="text-[14px] font-semibold num truncate" data-testid="spread-time">{v.label}</span>
            <span class="text-[11.5px] text-muted truncate">{title}</span>
          </div>
          <input type="range" min={0} max={HORIZON_MIN} step={10} value={v.minutes} aria-label="Time ahead" data-testid="spread-slider" class="spread-range w-full"
            onInput={(e) => { setPlaying(false); v.setMinutes(Number((e.target as HTMLInputElement).value)); }} />
          <p class="text-[12px] text-muted num -mt-0.5 truncate" data-testid="spread-head">Front {v.headText}</p>
        </div>
        <button aria-label="Back to the fire card" data-testid="sim-bar-close" onClick={onClose} class="press w-9 h-9 rounded-full flex items-center justify-center text-muted shrink-0"><X size={19} /></button>
      </div>
    </div>
  );
}
