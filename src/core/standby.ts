// Standby deployment: which shift it is, where the groups are, which compartments need protecting, and whether the
// groups cover them. Pure functions (no store, no DOM) so the advice can be tested.
import { BURNT_SHARE, pct, type BurnStat } from './burnt';
import { bearingDeg, haversineM, pointInPolygon } from './geo';
import { nearestEdge, YOUNG_MAX_AGE } from './spread';
import type { Compartment, CompartmentStatus, CrewPosition, Shift, StandbyPost } from './types';

/** A standby group covers a compartment when it is this close to it (about 20 minutes on foot). */
export const COVER_M = 1500;
/** The water tractor should reach any compartment that needs protecting within about 30 minutes on tracks. */
export const TRACTOR_REACH_M = 8000;
/** Day shift 06:00–18:00, night shift 18:00–06:00 (Ghana is on UTC all year). */
export const DAY_START_H = 6, NIGHT_START_H = 18;

export const EQUIPMENT: { key: string; label: string; one: string; many: string }[] = [
  { key: 'knapsack', label: 'Knapsack sprayer', one: 'knapsack', many: 'knapsacks' },
  { key: 'beater', label: 'Fire beater', one: 'beater', many: 'beaters' },
  { key: 'rake', label: 'Rake', one: 'rake', many: 'rakes' },
  { key: 'cutlass', label: 'Cutlass', one: 'cutlass', many: 'cutlasses' },
  { key: 'torch', label: 'Torch', one: 'torch', many: 'torches' },
  { key: 'radio', label: 'Radio', one: 'radio', many: 'radios' },
];

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** The shift running at `now`: a night shift that began yesterday evening is still yesterday's. */
export function currentShift(now = Date.now()): { date: string; shift: Shift } {
  const d = new Date(now), h = d.getUTCHours();
  if (h >= DAY_START_H && h < NIGHT_START_H) return { date: ymd(d), shift: 'day' };
  if (h >= NIGHT_START_H) return { date: ymd(d), shift: 'night' };
  return { date: ymd(new Date(now - 864e5)), shift: 'night' };
}

/** The shift before the given one (day → last night, night → this morning's day shift). */
export function previousShift(s: { date: string; shift: Shift }): { date: string; shift: Shift } {
  if (s.shift === 'night') return { date: s.date, shift: 'day' };
  return { date: ymd(new Date(Date.parse(s.date) - 864e5)), shift: 'night' };
}

export const shiftLabel = (s: { date: string; shift: Shift }) =>
  `${s.shift === 'day' ? 'Day' : 'Night'} shift · ${new Date(`${s.date}T12:00:00Z`).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}`;

/** Fire season key, July to June: January 2027 is in "2026-27". */
export function seasonOf(now = Date.now()): string {
  const d = new Date(now), y = d.getUTCFullYear(), start = d.getUTCMonth() >= 6 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

export const postsFor = (posts: StandbyPost[], s: { date: string; shift: Shift }) =>
  posts.filter((p) => p.shift_date === s.date && p.shift === s.shift && !p.ended_at);

// ---------------------------------------------------------------- what needs protecting

export type Need = 'protect' | 'burnt' | 'normal';
export interface CompNeed {
  c: Compartment;
  need: Need;
  young: boolean;
  burntInside: boolean;
  burntOutside: boolean;
  /** protect + land around not burnt = fire can still come in: the most important to cover */
  urgent: boolean;
  why: string;
  /** who decided burnt / not burnt: control's own mark, the burnt-area maps, or nothing known */
  source: 'control' | 'map' | null;
  /** what the burnt-area maps show (null = no burnt shape near it) */
  burn: BurnStat | null;
}

const yopOf = (c: Compartment) => { const v = Number(c.props?.yop_youngest); return Number.isFinite(v) && v > 0 ? v : null; };

/**
 * Young bamboo (planted within YOUNG_MAX_AGE years) that has not burnt this season needs protecting. If the land
 * around it has burnt, fire is less likely to reach it (less fuel outside), so it is less urgent.
 * A compartment that already burnt needs no standby.
 *
 * Burnt or not comes from control's own mark or from the imported burnt-area maps (half or more burnt), whichever is
 * newer: control can correct a map, and a newer map replaces an older mark.
 */
export function compartmentNeeds(comps: Compartment[], statuses: CompartmentStatus[], season: string, year = new Date().getUTCFullYear(), burn?: Map<string, BurnStat>): CompNeed[] {
  const st = new Map(statuses.filter((s) => s.season === season).map((s) => [s.compartment, s]));
  return comps.filter((c) => c.geojson).map((c) => {
    const s = st.get(c.code), yop = yopOf(c), b = burn?.get(c.code) ?? null;
    const young = yop != null && year - yop <= YOUNG_MAX_AGE;
    const useMark = !!s && (!b || Date.parse(s.client_updated_at) >= b.at);
    const source: CompNeed['source'] = useMark ? 'control' : b ? 'map' : null;
    const burntInside = useMark ? !!s!.burnt_inside : !!b && b.inside >= BURNT_SHARE;
    const burntOutside = useMark ? !!s!.burnt_outside : !!b && b.around >= BURNT_SHARE;
    const need: Need = burntInside ? 'burnt' : young ? 'protect' : 'normal';
    const urgent = need === 'protect' && !burntOutside;
    const onMap = source === 'map' && b ? ` (map: ${pct(b.inside)} burnt${b.around > 0.05 ? `, ${pct(b.around)} of the land around` : ''})` : '';
    const why = (burntInside ? 'burnt this season' : young
      ? `young bamboo (planted ${yop})${burntOutside ? ', land around already burnt' : ', land around not burnt'}`
      : yop != null ? `older bamboo (planted ${yop})` : 'no planting record') + onMap;
    return { c, need, young, burntInside, burntOutside, urgent, why, source, burn: b };
  });
}

/** One line of guidance for a compartment, in the same words as the GIS team's check sheet. */
export function guidance(n: CompNeed): string {
  if (n.burntInside) return n.burntOutside ? 'No standby needed (compartment and surroundings burnt)' : 'No standby needed (compartment burnt, surroundings not)';
  if (n.need === 'protect') return n.urgent ? 'Protect: young bamboo, surroundings not burnt' : 'Protect: young bamboo (surroundings already burnt)';
  return 'Keep standby as planned';
}

/** Metres from a point to a compartment (0 inside). */
export function distToComp(lat: number, lon: number, c: Compartment): number {
  return pointInPolygon(lat, lon, c.geojson) ? 0 : nearestEdge(lat, lon, c.geojson).distM;
}

/** Centre of a compartment (average of its outer ring; good enough for placing a suggestion pin). */
export function centreOf(c: Compartment): { lat: number; lon: number } {
  const g = c.geojson;
  const ring = g.type === 'Polygon' ? g.coordinates[0] : g.coordinates.reduce((a, p) => (p[0].length > a.length ? p[0] : a), [] as number[][]);
  let la = 0, lo = 0;
  for (const [x, y] of ring) { la += y; lo += x; }
  return { lat: la / ring.length, lon: lo / ring.length };
}

// ---------------------------------------------------------------- the advice

export interface Advice {
  protect: CompNeed[]; // every compartment that needs protecting
  covered: { n: CompNeed; by: StandbyPost; m: number }[];
  uncovered: CompNeed[]; // urgent first
  /** where to put groups to cover the rest: up to 3 spots, each with what it would cover */
  suggest: { code: string; block: string; lat: number; lon: number; covers: string[] }[];
  idle: StandbyPost[]; // crew groups near no compartment that needs protecting
  thin: { p: StandbyPost; why: string }[]; // groups of one, or with no equipment
  tractor: { post: StandbyPost | null; far: { code: string; m: number }[]; centre: { lat: number; lon: number; code: string } | null; moveKm: number | null };
  blocksMissing: string[]; // blocks with no group logged this shift
  people: number;
  ok: boolean;
}

export function advise(needs: CompNeed[], posts: StandbyPost[], blocks: string[]): Advice {
  const crews = posts.filter((p) => p.kind === 'crew');
  const tractorPost = posts.find((p) => p.kind === 'tractor') ?? null;
  const protect = needs.filter((n) => n.need === 'protect');
  const covered: Advice['covered'] = [];
  const uncovered: CompNeed[] = [];
  const dist = new Map<string, number>(); // `${post}|${code}` → m
  const d = (p: { id: string; lat: number; lon: number }, n: CompNeed) => {
    const k = `${p.id}|${n.c.code}`;
    let v = dist.get(k);
    if (v == null) dist.set(k, (v = distToComp(p.lat, p.lon, n.c)));
    return v;
  };
  for (const n of protect) {
    let best: StandbyPost | null = null, bm = Infinity;
    for (const p of crews) { const m = d(p, n); if (m < bm) { bm = m; best = p; } }
    if (best && bm <= COVER_M) covered.push({ n, by: best, m: bm });
    else uncovered.push(n);
  }
  uncovered.sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.c.code.localeCompare(b.c.code));

  // greedy: the spot (a compartment centre) that would cover the most uncovered compartments, urgent ones counting double
  const suggest: Advice['suggest'] = [];
  let left = [...uncovered];
  const centres = new Map(protect.map((n) => [n.c.code, { ...centreOf(n.c), n }]));
  for (let k = 0; k < 3 && left.length; k++) {
    let best: { code: string; block: string; lat: number; lon: number; covers: CompNeed[]; score: number } | null = null;
    for (const cand of left) {
      const at = centres.get(cand.c.code)!;
      const covers = left.filter((n) => d({ id: `s:${cand.c.code}`, ...at }, n) <= COVER_M);
      const score = covers.reduce((s, n) => s + (n.urgent ? 2 : 1), 0);
      if (!best || score > best.score) best = { code: cand.c.code, block: cand.c.block, lat: at.lat, lon: at.lon, covers, score };
    }
    if (!best) break;
    suggest.push({ code: best.code, block: best.block, lat: best.lat, lon: best.lon, covers: best.covers.map((n) => n.c.code) });
    left = left.filter((n) => !best!.covers.includes(n));
  }

  const idle = crews.filter((p) => !protect.some((n) => d(p, n) <= COVER_M));
  const thin: Advice['thin'] = [];
  for (const p of crews) {
    const kit = Object.values(p.equipment ?? {}).reduce((s, v) => s + (Number(v) || 0), 0);
    if (p.people < 2) thin.push({ p, why: p.people < 1 ? 'no people recorded' : 'only 1 person: send at least 2 together' });
    else if (!kit) thin.push({ p, why: 'no equipment recorded' });
  }

  // tractor: how far is the furthest compartment it should protect, and is there a more central spot?
  const targets = protect.length ? protect : needs.filter((n) => n.need !== 'burnt');
  const tc = targets.map((n) => ({ code: n.c.code, ...centreOf(n.c) }));
  const maxFrom = (lat: number, lon: number) => tc.reduce((m, t) => Math.max(m, haversineM(lat, lon, t.lat, t.lon)), 0);
  let centre: Advice['tractor']['centre'] = null;
  if (tc.length) {
    let bm = Infinity;
    for (const t of tc) { const m = maxFrom(t.lat, t.lon); if (m < bm) { bm = m; centre = { lat: t.lat, lon: t.lon, code: t.code }; } }
  }
  const far = tractorPost ? tc.map((t) => ({ code: t.code, m: haversineM(tractorPost.lat, tractorPost.lon, t.lat, t.lon) })).filter((x) => x.m > TRACTOR_REACH_M).sort((a, b) => b.m - a.m) : [];
  const gain = tractorPost && centre ? maxFrom(tractorPost.lat, tractorPost.lon) - maxFrom(centre.lat, centre.lon) : null;
  const moveKm = gain != null && gain > 1000 ? Math.round(gain / 100) / 10 : null;

  const blocksMissing = blocks.filter((b) => !crews.some((p) => p.block === b));
  const people = crews.reduce((s, p) => s + (p.people || 0), 0);
  const ok = !uncovered.length && !blocksMissing.length && !!tractorPost && !far.length;
  return { protect, covered, uncovered, suggest, idle, thin, tractor: { post: tractorPost, far, centre, moveKm }, blocksMissing, people, ok };
}

// ---------------------------------------------------------------- is this a good spot for a group?

export type Verdict = 'good' | 'ok' | 'poor';
export interface SpotCheck {
  verdict: Verdict;
  /** young compartments within reach, nearest first. `alone` = no other group reaches it; `mine` = this is the
   *  nearest group to it (each compartment is credited to its nearest group, so overlapping groups aren't all "extra") */
  covers: { code: string; m: number; urgent: boolean; alone: boolean; mine: boolean }[];
  headline: string; // one sentence for control
  better: { code: string; block: string; lat: number; lon: number; covers: string[] } | null;
  notes: string[]; // people / equipment remarks
}

/**
 * How good a spot is for a standby group, given the other groups this shift (not counting the one being placed).
 * Each young compartment counts for the group nearest to it:
 * good = it is the nearest group for some young bamboo (about as much as the best free spot would cover);
 * ok = it helps but a nearby spot would do more, or everything is already covered;
 * poor = no young bamboo within reach while some is left uncovered.
 */
export function checkSpot(needs: CompNeed[], others: StandbyPost[], spot: { lat: number; lon: number; people?: number; equipment?: Record<string, number>; id?: string }): SpotCheck {
  const crews = others.filter((p) => p.kind === 'crew' && p.id !== spot.id);
  const protect = needs.filter((n) => n.need === 'protect');
  const coveredBy = (n: CompNeed) => crews.some((p) => distToComp(p.lat, p.lon, n.c) <= COVER_M);
  // nearest other group to a compartment; a tie goes to the group already logged (a new spot has no id yet)
  const otherBest = (n: CompNeed) => crews.reduce((b, p) => {
    const m = distToComp(p.lat, p.lon, n.c);
    return m < b.m || (m === b.m && (!spot.id || p.id < spot.id)) ? { m, id: p.id } : b;
  }, { m: Infinity, id: '' });
  const covers = protect
    .map((n) => ({ n, m: distToComp(spot.lat, spot.lon, n.c) }))
    .filter((x) => x.m <= COVER_M)
    .sort((a, b) => a.m - b.m)
    .map(({ n, m }) => {
      const o = otherBest(n);
      const mine = m < o.m || (m === o.m && !!spot.id && spot.id < o.id);
      return { code: n.c.code, m, urgent: n.urgent, alone: o.m > COVER_M, mine };
    });
  const fresh = covers.filter((c) => c.mine);
  const uncoveredElsewhere = protect.filter((n) => !coveredBy(n) && !covers.some((c) => c.code === n.c.code));
  const best = advise(needs, crews, []).suggest[0] ?? null;
  const bestN = best ? best.covers.length : 0;
  const list = (cs: string[]) => (cs.length > 3 ? `${cs.slice(0, 3).join(', ')} and ${cs.length - 3} more` : cs.join(', '));
  let verdict: Verdict, headline: string, better: SpotCheck['better'] = null;
  const notes: string[] = [];
  if (!protect.length) {
    verdict = 'ok'; headline = 'No young bamboo needs protecting this season. Keep people where fires usually start.';
  } else if (fresh.length) {
    // "could be better" only when moving clearly pays: at least 2 more young compartments, or half as many again.
    // One more is a tip, not a warning (the best spot is a compartment's middle, which a real post rarely is).
    const gain = best ? bestN - fresh.length : 0;
    const away = !!best && gain > 0 && (gain >= 2 || bestN >= fresh.length * 1.5);
    verdict = away ? 'ok' : 'good';
    headline = `Covers ${list(fresh.map((c) => c.code))}: ${fresh.every((c) => c.alone) ? 'young bamboo nobody else covers' : 'nobody is closer'}.`;
    if (best && gain > 0) {
      const adds = best.covers.filter((c) => !fresh.some((f) => f.code === c));
      const move = `${moveText(spot, best)}, in the middle of ${best.code}, people would cover ${bestN} young compartments${adds.length ? ` (adding ${list(adds)})` : ''}`;
      if (away) { better = best; headline = `Covers ${fresh.length} young ${fresh.length === 1 ? 'compartment' : 'compartments'} (${list(fresh.map((c) => c.code))}). ${move.replace(/^./, (c) => c.toUpperCase())}.`; }
      else notes.push(`Tip: ${move}.`);
    }
  } else if (covers.length) {
    const has = covers.length === 1 ? 'already has people closer' : 'already have people closer';
    if (uncoveredElsewhere.length && best) {
      verdict = 'poor'; better = best;
      headline = `${list(covers.map((c) => c.code))} ${has}. ${uncoveredElsewhere.length} young ${uncoveredElsewhere.length === 1 ? 'compartment has' : 'compartments have'} nobody: better ${moveText(spot, best)}, in the middle of ${best.code}.`;
    } else {
      verdict = 'ok'; headline = `Extra cover: ${list(covers.map((c) => c.code))} ${has}. All young bamboo is covered.`;
    }
  } else {
    const here = needs.find((n) => distToComp(spot.lat, spot.lon, n.c) === 0);
    const why = here?.need === 'burnt' ? `${here.c.code} has already burnt and no` : 'No';
    if (best) { verdict = 'poor'; better = best; headline = `${why} young bamboo within ${COVER_M / 1000} km. Better ${moveText(spot, best)}, in the middle of ${best.code}.`; }
    else { verdict = 'ok'; headline = `${why} young bamboo within ${COVER_M / 1000} km, but all young bamboo is already covered.`; }
  }
  if (spot.people != null && spot.people < 2) notes.push('Only 1 person: send at least 2 together.');
  if (spot.equipment && !Object.values(spot.equipment).some((v) => Number(v) > 0)) notes.push('No equipment recorded: ask what they have.');
  return { verdict, covers, headline, better, notes };
}

const DIR8 = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
/** "about 600 m north-east" from a spot to a suggested spot (words that are easy to say on the radio). */
function moveText(from: { lat: number; lon: number }, to: { lat: number; lon: number }) {
  const m = haversineM(from.lat, from.lon, to.lat, to.lon);
  const b = bearingDeg(from.lat, from.lon, to.lat, to.lon);
  const dist = m < 1000 ? `${Math.max(100, Math.round(m / 100) * 100)} m` : `${(m / 1000).toFixed(1)} km`;
  return `about ${dist} ${DIR8[Math.round((((b % 360) + 360) % 360) / 45) % 8]}`;
}

/** Compartments matching what control heard on the radio: "22", "C22", "c022", "block C 22", "DEMO-C06". */
export function findCompartments(q: string, comps: Compartment[]): Compartment[] {
  const t = q.trim().toUpperCase().replace(/BLOCK\s*/g, '').replace(/COMPARTMENT|COMP\.?/g, '').replace(/\s+/g, '');
  if (!t) return [];
  const m = /^([A-Z]?)0*(\d+)$/.exec(t);
  const out = comps.filter((c) => {
    const k = /([A-Z])0*(\d+)$/.exec(c.code.toUpperCase());
    if (m && k) return k[2] === m[2] && (!m[1] || m[1] === k[1]);
    return c.code.toUpperCase().includes(t);
  });
  return out.sort((a, b) => a.code.localeCompare(b.code)).slice(0, 8);
}

// ---------------------------------------------------------------- who is closest to a fire

export interface Closest { id: string; kind: 'standby' | 'tractor' | 'live'; title: string; sub: string; contact: string; m: number }

/** Standby groups, the tractor and crew members sharing their location, nearest first. */
export function closestTo(lat: number, lon: number, posts: StandbyPost[], live: CrewPosition[], nowMs = Date.now()): Closest[] {
  const out: Closest[] = posts.map((p) => ({
    id: p.id, kind: p.kind === 'tractor' ? 'tractor' : 'standby',
    title: p.kind === 'tractor' ? 'Water tractor' : `${p.people} ${p.people === 1 ? 'person' : 'people'}${p.compartment ? ` at ${p.compartment}` : p.block ? ` in ${p.block}` : ''}`,
    sub: p.kind === 'tractor' ? [p.leader && `driver ${p.leader}`, p.compartment && `at ${p.compartment}`].filter(Boolean).join(' · ') : [p.leader, kitText(p.equipment)].filter(Boolean).join(' · '),
    contact: p.contact, m: haversineM(lat, lon, p.lat, p.lon),
  }));
  for (const c of live) {
    if (c.status === 'off' || nowMs - Date.parse(c.fix_at) > 30 * 60_000) continue;
    out.push({ id: c.id, kind: 'live', title: c.name, sub: c.status === 'standby' ? 'sharing location' : c.status.replace('_', ' '), contact: '', m: haversineM(lat, lon, c.lat, c.lon) });
  }
  return out.sort((a, b) => a.m - b.m);
}

export function kitText(eq: Record<string, number> | null | undefined): string {
  return EQUIPMENT.filter((e) => (eq?.[e.key] ?? 0) > 0).map((e) => `${eq![e.key]} ${eq![e.key] > 1 ? e.many : e.one}`).join(', ');
}
