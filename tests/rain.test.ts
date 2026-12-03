import { describe, expect, it } from 'vitest';
import { rainText } from '../src/core/rain';
import { RAIN_DAY_MM } from '../supabase/functions/_shared/danger';

describe('rain line', () => {
  it('counts 1 mm as a rain day', () => expect(RAIN_DAY_MM).toBe(1));
  it('says rain yesterday with the amount', () => expect(rainText(0, '4.2')).toBe('rain yesterday (4.2 mm)'));
  it('shows light rain instead of claiming none', () => expect(rainText(4, 0.4)).toBe('light rain yesterday (0.4 mm) · last 1 mm+ 5 d ago'));
  it('says no rain when the model had none', () => {
    expect(rainText(4, 0)).toBe('no rain 4 d');
    expect(rainText(70, null)).toBe('no rain 60+ d');
  });
});
