import { useEffect, useState } from 'preact/hooks';
import { CONFIG, IS_DEMO } from '../config';
import { metaGet, metaSet } from './db';

/**
 * Current weather at a point (Open-Meteo, no key needed for evaluation).
 * Cached on the phone so the last reading still shows offline, with its age.
 * Wind direction is where the wind blows FROM (meteorological), degrees from north.
 */
export interface Weather {
  tempC: number;
  rh: number; // %
  windKmh: number;
  gustKmh: number | null;
  windFrom: number; // deg
  at: string; // observation time (ISO)
  fetched: number; // device ms
  lat: number;
  lon: number;
}

const REFRESH_MS = 15 * 60_000;
/** While a fire is open the wind decides where it goes: check it this often (current reading and forecast). */
export const FIRE_REFRESH_MS = 10 * 60_000;
/** Run `f` when the app comes back on screen (a phone left in a pocket misses its timers). */
function onVisible(f: () => void) {
  const h = () => { if (document.visibilityState === 'visible') f(); };
  document.addEventListener('visibilitychange', h);
  return () => document.removeEventListener('visibilitychange', h);
}
const GRID = 0.05; // ≈ 5.5 km: one reading covers a fire and its surroundings
const keyOf = (lat: number, lon: number) => `wx:${(Math.round(lat / GRID) * GRID).toFixed(2)},${(Math.round(lon / GRID) * GRID).toFixed(2)}`;
const mem = new Map<string, Weather>();
const inflight = new Map<string, Promise<Weather | null>>();
const subs = new Set<() => void>();

/** Demo builds use a fixed dry-season reading so nothing calls the internet. */
const demo = (lat: number, lon: number): Weather => ({ tempC: 33, rh: 32, windKmh: 16, gustKmh: 28, windFrom: 45, at: new Date().toISOString(), fetched: Date.now(), lat, lon });

async function fetchWx(lat: number, lon: number): Promise<Weather | null> {
  if (IS_DEMO) return demo(lat, lon);
  const q = `latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&current=temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=kmh&timezone=UTC`;
  const url = CONFIG.weather.apiKey ? `${CONFIG.weather.paidUrl}?${q}&apikey=${encodeURIComponent(CONFIG.weather.apiKey)}` : `${CONFIG.weather.url}?${q}`;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 10_000);
    const res = await fetch(url, { signal: ctl.signal });
    clearTimeout(t);
    if (!res.ok) return null;
    const j = await res.json();
    const c = j.current;
    if (!c || c.wind_speed_10m == null) return null;
    return {
      tempC: c.temperature_2m, rh: c.relative_humidity_2m, windKmh: c.wind_speed_10m, gustKmh: c.wind_gusts_10m ?? null,
      windFrom: c.wind_direction_10m, at: new Date(c.time + 'Z').toISOString(), fetched: Date.now(), lat, lon,
    };
  } catch {
    return null; // offline: keep the cached reading
  }
}

export async function getWeather(lat: number, lon: number, force = false, maxAge = REFRESH_MS): Promise<Weather | null> {
  const k = keyOf(lat, lon);
  let cur = mem.get(k) ?? (await metaGet<Weather>(k)) ?? null;
  if (cur) mem.set(k, cur);
  if (!force && cur && Date.now() - cur.fetched < maxAge) return cur;
  if (!inflight.has(k))
    inflight.set(k, fetchWx(lat, lon).then(async (w) => {
      inflight.delete(k);
      if (w) { mem.set(k, w); await metaSet(k, w); subs.forEach((f) => f()); }
      return w;
    }));
  const w = await inflight.get(k)!;
  return w ?? cur;
}

/** Weather for a point, refreshed every 15 min while shown (10 min with `fire`: a fire is open). Null until the first reading. */
export function useWeather(lat: number | null | undefined, lon: number | null | undefined, fire = false): Weather | null {
  const [w, setW] = useState<Weather | null>(null);
  useEffect(() => {
    if (lat == null || lon == null) { setW(null); return; }
    let live = true;
    const every = fire ? FIRE_REFRESH_MS : REFRESH_MS;
    const load = () => void getWeather(lat, lon, false, every).then((x) => live && setW(x));
    load();
    const t = setInterval(load, every);
    const off = onVisible(load);
    const sub = () => { const x = mem.get(keyOf(lat, lon)); if (x && live) setW(x); };
    subs.add(sub);
    return () => { live = false; clearInterval(t); off(); subs.delete(sub); };
  }, [lat == null ? null : keyOf(lat, lon ?? 0), fire]);
  return w;
}

/**
 * Hourly wind for the spread simulation: the last 12 h and the next 24 h at a point (Open-Meteo), cached on the
 * phone like the current reading (offline it keeps using the last forecast it has, with its age).
 */
export interface WindHour { t: number; kmh: number; from: number }
export interface WindForecast { hours: WindHour[]; fetched: number }
const fcMem = new Map<string, WindForecast>();
const FC_REFRESH_MS = 30 * 60_000;
const demoForecast = (): WindForecast => {
  const t0 = Math.floor(Date.now() / 3600e3) * 3600e3;
  // dry-season afternoon: north-easterly Harmattan, picking up after midday and veering east in the evening
  return { fetched: Date.now(), hours: Array.from({ length: 37 }, (_, k) => { const t = t0 + (k - 12) * 3600e3; const h = new Date(t).getUTCHours(); return { t, kmh: 8 + (h >= 11 && h <= 17 ? 10 : 2), from: 45 + Math.max(0, k - 14) * 3 }; }) };
};
async function fetchForecast(lat: number, lon: number): Promise<WindForecast | null> {
  if (IS_DEMO) return demoForecast();
  const q = `latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&hourly=wind_speed_10m,wind_direction_10m&past_hours=12&forecast_hours=24&wind_speed_unit=kmh&timezone=UTC`;
  const url = CONFIG.weather.apiKey ? `${CONFIG.weather.paidUrl}?${q}&apikey=${encodeURIComponent(CONFIG.weather.apiKey)}` : `${CONFIG.weather.url}?${q}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout?.(10_000) });
    if (!res.ok) return null;
    const h = (await res.json()).hourly;
    if (!h?.time?.length) return null;
    const hours: WindHour[] = h.time.map((t: string, i: number) => ({ t: Date.parse(t + 'Z'), kmh: h.wind_speed_10m[i], from: h.wind_direction_10m[i] }))
      .filter((x: WindHour) => x.kmh != null && x.from != null);
    return { hours, fetched: Date.now() };
  } catch {
    return null;
  }
}
/** Hourly wind around a point, refreshed every 30 min while shown (10 min with `fire`). Null until the first forecast. */
export function useWindForecast(lat: number | null | undefined, lon: number | null | undefined, fire = false): WindForecast | null {
  const [f, setF] = useState<WindForecast | null>(null);
  useEffect(() => {
    if (lat == null || lon == null) { setF(null); return; }
    const k = 'fc:' + keyOf(lat, lon);
    let live = true;
    const every = fire ? FIRE_REFRESH_MS : FC_REFRESH_MS;
    const load = async () => {
      let cur = fcMem.get(k) ?? (await metaGet<WindForecast>(k)) ?? null;
      if (cur && live) setF(cur);
      if (cur && Date.now() - cur.fetched < every) return;
      const n = await fetchForecast(lat, lon);
      if (n) { fcMem.set(k, n); await metaSet(k, n); cur = n; }
      if (live && cur) setF(cur);
    };
    void load();
    const t = setInterval(() => void load(), every);
    const off = onVisible(() => void load());
    return () => { live = false; clearInterval(t); off(); };
  }, [lat == null ? null : keyOf(lat, lon ?? 0), fire]);
  return f;
}

const CARD = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export const compass8 = (deg: number) => CARD[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
export const wxAge = (w: Weather) => Math.round((Date.now() - w.fetched) / 60_000);
