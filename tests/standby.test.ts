import { describe, expect, it } from 'vitest';
import { advise, closestTo, compartmentNeeds, COVER_M, currentShift, kitText, previousShift, seasonOf } from '../src/core/standby';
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
