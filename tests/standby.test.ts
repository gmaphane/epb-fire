import { describe, expect, it } from 'vitest';
import { advise, checkSpot, closestTo, compartmentNeeds, COVER_M, currentShift, findCompartments, kitText, previousShift, seasonOf } from '../src/core/standby';
import type { Compartment, CompartmentStatus, StandbyPost } from '../src/core/types';

const D = 0.009; // ≈ 1 km at the equator
const box = (code: string, block: string, x: number, yop: number): Compartment => ({
  id: code, code, block, risk_class: 'moderate', risk_score: null, treatment_status: '', props: { yop_youngest: yop },
  geojson: { type: 'Polygon', coordinates: [[[x, 0], [x + D / 2, 0], [x + D / 2, D / 2], [x, D / 2], [x, 0]]] },
});
// five compartments in a row, 1 km apart (x = 0, 1, 2, 3, 6 km); planted 2025 = young in 2026/27, 2015 = old
const comps = [box('A1', 'Block A', 0, 2025), box('A2', 'Block A', D, 2025), box('B1', 'Block B', 2 * D, 2015), box('B2', 'Block B', 3 * D, 2025), box('C1', 'Block C', 6 * D, 2025)];
const post = (id: string, x: number, p: Partial<StandbyPost> = {}): StandbyPost => ({
  id, kind: 'crew', shift_date: '2027-01-01', shift: 'day', block: 'Block A', compartment: null, lat: D / 4, lon: x, people: 2, equipment: { beater: 2 },
  leader: '', contact: '', note: '', logged_by: 'u', logged_by_name: '', ended_at: null, client_updated_at: '', ...p,
});
const status = (code: string, inside: boolean, outside: boolean): CompartmentStatus => ({ id: `2026-27|${code}`, season: '2026-27', compartment: code, burnt_inside: inside, burnt_outside: outside, note: '', set_by: '', set_by_name: '', client_updated_at: '' });

describe('shifts and seasons', () => {
  it('day 06–18, night 18–06 belongs to the evening it started', () => {
    expect(currentShift(Date.parse('2027-01-01T10:00:00Z'))).toEqual({ date: '2027-01-01', shift: 'day' });
    expect(currentShift(Date.parse('2027-01-01T19:00:00Z'))).toEqual({ date: '2027-01-01', shift: 'night' });
    expect(currentShift(Date.parse('2027-01-02T03:00:00Z'))).toEqual({ date: '2027-01-01', shift: 'night' });
    expect(previousShift({ date: '2027-01-02', shift: 'day' })).toEqual({ date: '2027-01-01', shift: 'night' });
    expect(previousShift({ date: '2027-01-02', shift: 'night' })).toEqual({ date: '2027-01-02', shift: 'day' });
  });
  it('fire season runs July to June', () => {
    expect(seasonOf(Date.parse('2027-01-01T00:00:00Z'))).toBe('2026-27');
    expect(seasonOf(Date.parse('2026-08-01T00:00:00Z'))).toBe('2026-27');
  });
});

describe('what needs protecting', () => {
  it('young and not burnt needs protecting; burnt needs nothing; burnt surroundings make it less urgent', () => {
    const n = compartmentNeeds(comps, [status('A2', true, false), status('B2', false, true)], '2026-27', 2027);
    const by = Object.fromEntries(n.map((x) => [x.c.code, x]));
    expect(by.A1.need).toBe('protect'); expect(by.A1.urgent).toBe(true);
    expect(by.A2.need).toBe('burnt');
    expect(by.B1.need).toBe('normal');
    expect(by.B2.need).toBe('protect'); expect(by.B2.urgent).toBe(false);
  });
});

describe('advice', () => {
  const needs = compartmentNeeds(comps, [], '2026-27', 2027);
  it('a group covers young bamboo within 1.5 km and the rest is listed with a suggested spot', () => {
    const a = advise(needs, [post('g1', 0)], ['Block A', 'Block B', 'Block C']);
    expect(a.covered.map((c) => c.n.c.code).sort()).toEqual(['A1', 'A2']);
    expect(a.uncovered.map((n) => n.c.code).sort()).toEqual(['B2', 'C1']);
    expect(a.suggest.length).toBe(2); // B2 and C1 are 3 km apart: two spots
    expect(a.blocksMissing).toEqual(['Block B', 'Block C']);
    expect(a.ok).toBe(false);
  });
  it('flags groups near no young bamboo, groups of one, and the tractor', () => {
    const a = advise(needs, [post('g1', 0), post('g2', 20 * D, { people: 1, block: 'Block C' }), post('t', 3 * D, { kind: 'tractor', block: 'Block B' })], ['Block A', 'Block C']);
    expect(a.idle.map((p) => p.id)).toEqual(['g2']);
    expect(a.thin.map((t) => t.p.id)).toEqual(['g2']);
    expect(a.tractor.post?.id).toBe('t');
    expect(a.tractor.far).toEqual([]); // every young compartment within 8 km
  });
  it('all covered with a tractor and every block called is OK', () => {
    const a = advise(needs, [post('g1', 0), post('g2', 3 * D, { block: 'Block B' }), post('g3', 6 * D, { block: 'Block C' }), post('t', 3 * D, { kind: 'tractor' })], ['Block A', 'Block B', 'Block C']);
    expect(a.uncovered).toEqual([]);
    expect(a.ok).toBe(true);
    expect(COVER_M).toBe(1500);
  });
});

describe('closest to a fire', () => {
  it('sorts standby groups and the tractor by distance and describes them', () => {
    const l = closestTo(0, 3 * D, [post('g1', 0, { people: 3, compartment: 'A1', leader: 'Yaw', contact: '024' }), post('t', 3.2 * D, { kind: 'tractor' })], []);
    expect(l.map((x) => x.id)).toEqual(['t', 'g1']);
    expect(l[1].title).toBe('3 people at A1');
    expect(l[1].sub).toBe('Yaw · 2 beaters');
    expect(kitText({ cutlass: 1, knapsack: 2 })).toBe('2 knapsacks, 1 cutlass');
  });
});

describe('is this a good spot? (checked while control places a group)', () => {
  const needs = compartmentNeeds(comps, [], '2026-27', 2027);
  const at = (x: number) => ({ lat: D / 4, lon: x, people: 2, equipment: { beater: 1 } });
  it('covers young bamboo nobody else covers, as much as the best free spot: good', () => {
    const c = checkSpot(needs, [], at(D / 4));
    expect(c.verdict).toBe('good');
    expect(c.covers.map((x) => x.code)).toEqual(['A1', 'A2']);
    expect(c.headline).toMatch(/^Covers A1, A2: young bamboo nobody else covers/);
  });
  it('only adds to cover that is already there while other young bamboo has none: poor, with a better spot', () => {
    // just west of the group in A1: A1 and A2 are both nearer to that group
    const c = checkSpot(needs, [post('p1', 0)], at(-D / 10));
    expect(c.verdict).toBe('poor');
    expect(c.better && ['B2', 'C1']).toContain(c.better!.code);
    expect(c.headline).toMatch(/already have people closer/);
  });
  it('overlapping groups: each compartment counts for its nearest group, so both can be good', () => {
    const a1 = post('p1', 0), a2 = post('p2', D + D / 4);
    expect(checkSpot(needs, [a1, a2], a1)).toMatchObject({ verdict: 'good' });
    expect(checkSpot(needs, [a1, a2], a1).covers.map((x) => [x.code, x.mine])).toEqual([['A1', true], ['A2', false]]);
    expect(checkSpot(needs, [a1, a2], a2).covers.find((x) => x.code === 'A2')!.mine).toBe(true);
  });
  it('no young bamboo within reach: poor; and far from everything', () => {
    const c = checkSpot(needs, [], at(10 * D));
    expect(c.verdict).toBe('poor');
    expect(c.covers).toEqual([]);
    expect(c.headline).toMatch(/No young bamboo within 1.5 km/);
  });
  it('the last uncovered compartment: good; everything already covered: ok', () => {
    expect(checkSpot(needs, [post('p1', 0), post('p2', 3 * D)], at(6 * D + D / 4)).verdict).toBe('good');
    const all = [post('p1', 0), post('p2', 3 * D), post('p3', 6 * D)];
    expect(checkSpot(needs, all, at(-D / 10)).verdict).toBe('ok'); // next to the A1 group: extra cover only
  });
  it('the group being moved is not counted as covering its own spot', () => {
    expect(checkSpot(needs, [post('me', 6 * D)], { ...at(6 * D + D / 4), id: 'me' }).covers[0]).toMatchObject({ code: 'C1', alone: true });
  });
  it('one compartment more elsewhere is a tip, not "could be better"; two more is', () => {
    // four young compartments 0.8 km apart: the middle of X2 covers all four
    const row = [0, 0.8, 1.6, 2.4].map((k, i) => box(`X${i + 1}`, 'Block X', k * D, 2025));
    const nx = compartmentNeeds(row, [], '2026-27', 2027);
    const three = checkSpot(nx, [], { lat: D / 4, lon: 0.25 * D, people: 2, equipment: { beater: 1 } });
    expect(three.covers.map((c) => c.code)).toEqual(['X1', 'X2', 'X3']);
    expect(three.verdict).toBe('good');
    expect(three.better).toBeNull();
    expect(three.notes[0]).toMatch(/^Tip: about \d+ m east, in the middle of X2, people would cover 4 young compartments \(adding X4\)/);
    const two = checkSpot(nx, [], { lat: D / 4, lon: -0.5 * D, people: 2, equipment: { beater: 1 } });
    expect(two.verdict).toBe('ok');
    expect(two.better!.code).toBe('X2');
    expect(two.headline).toMatch(/^Covers 2 young compartments \(X1, X2\)\. About 1\.\d km east, in the middle of X2/);
  });
  it('notes one person and no equipment', () => {
    expect(checkSpot(needs, [], { lat: D / 4, lon: D / 4, people: 1, equipment: {} }).notes).toEqual(['Only 1 person: send at least 2 together.', 'No equipment recorded: ask what they have.']);
  });
});

describe('finding the compartment the field names on the radio', () => {
  const cs = ['C022', 'B022', 'C002', 'C122', 'DEMO-C06'].map((code) => box(code, 'Block ' + code.replace('DEMO-', '')[0], 0, 2020));
  const f = (q: string) => findCompartments(q, cs).map((c) => c.code);
  it('matches by number and block letter', () => {
    expect(f('22')).toEqual(['B022', 'C022']);
    expect(f('c22')).toEqual(['C022']);
    expect(f('C022')).toEqual(['C022']);
    expect(f('block C 22')).toEqual(['C022']);
    expect(f('compartment 2')).toEqual(['C002']);
    expect(f('C06')).toEqual(['DEMO-C06']);
    expect(f('')).toEqual([]);
  });
});
