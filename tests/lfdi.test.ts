import { describe, expect, it } from 'vitest';
import { burningIndex, fdi, levelOfFdi, rainCorrection, windFactor } from '../supabase/functions/_shared/lfdi';

// Worked values from Notice 1099 of 2013 as reproduced in Steyn (2020), Tables 5.10, 5.11, 5.13 and 5.14.
describe('Lowveld Fire Danger Index', () => {
  it('burning index: 15 °C and 30 % gives about 35', () => {
    expect(burningIndex(15, 30)).toBeCloseTo(35.2, 0);
    expect(burningIndex(35, 20)).toBeGreaterThan(burningIndex(30, 40));
  });
  it('wind factor table', () => {
    expect([0, 2, 5, 12, 20, 30, 35, 40, 44, 60].map(windFactor)).toEqual([0, 0, 5, 10, 15, 20, 25, 30, 35, 40]);
  });
  it('rain correction table', () => {
    expect(rainCorrection(4, 1)).toBe(1);
    expect(rainCorrection(1, 3.5)).toBe(0.6);
    expect(rainCorrection(3, 3.5)).toBe(0.9);
    expect(rainCorrection(1, 100)).toBe(0.1);
    expect(rainCorrection(25, 100)).toBe(1);
    expect(rainCorrection(null, 0)).toBe(1);
  });
  it('classes Blue 0–20, Green 21–45, Yellow 46–60, Orange 61–75, Red 76+', () => {
    expect([20, 21, 45, 46, 60, 61, 75, 76, 120].map(levelOfFdi)).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4]);
  });
  it('a dry Harmattan afternoon versus the day after heavy rain', () => {
    const dry = fdi(35, 25, 20, 10, 5);
    expect(dry.wf).toBe(15); expect(dry.rcf).toBe(1); expect(dry.level).toBe(3);
    const wet = fdi(35, 25, 20, 1, 30);
    expect(wet.rcf).toBe(0.1); expect(wet.level).toBe(0);
  });
});
