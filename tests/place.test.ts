import { describe, expect, it } from 'vitest';
import { nearestCompartment, placeOf } from '../src/core/place';
import type { Compartment } from '../src/core/types';

// a ~220 m square compartment around (6.80, -0.80)
const sq = (code: string, lat: number, lon: number, h = 0.001): Compartment => ({
  id: code, code, block: 'Block B', risk_class: 'low', risk_score: null, treatment_status: '',
  geojson: { type: 'Polygon', coordinates: [[[lon - h, lat - h], [lon + h, lat - h], [lon + h, lat + h], [lon - h, lat + h], [lon - h, lat - h]]] },
});
const comps = [sq('B108', 6.8, -0.8), sq('B200', 6.9, -0.9)];

describe('where a fire is, in words', () => {
  it('uses the recorded compartment', () => {
    expect(placeOf({ compartment: 'A001', lat: 6.8, lon: -0.8 }, comps)).toBe('A001');
  });
  it('names the compartment it is inside', () => {
    expect(placeOf({ compartment: null, lat: 6.8, lon: -0.8 }, comps)).toBe('B108');
  });
  it('says how far it is from the nearest compartment edge: "200 m from B108"', () => {
    // ~0.0018° east of the east edge ≈ 200 m
    const s = placeOf({ compartment: null, lat: 6.8, lon: -0.8 + 0.001 + 0.0018 }, comps);
    expect(s).toMatch(/^(19|20|21)0 m from B108$/);
    expect(nearestCompartment(6.8, -0.8 + 0.001 + 0.0018, comps)!.code).toBe('B108');
  });
  it('uses km further out, and "Outside the estate" far away', () => {
    expect(placeOf({ compartment: null, lat: 6.8, lon: -0.8 + 0.001 + 0.03 }, comps)).toMatch(/^3\.\d km from B108$/);
    expect(placeOf({ compartment: null, lat: 7.5, lon: -0.8 }, comps)).toBe('Outside the estate');
    expect(placeOf({ compartment: null, block: 'Block C', lat: 7.5, lon: -0.8 }, [])).toBe('Block C');
  });
});
