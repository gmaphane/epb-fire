/**
 * The rain part of a block's danger line. `days` = whole days since the last day with 1 mm or more (0 = yesterday),
 * `mm` = yesterday's total from the weather model. Light rain under 1 mm is shown, so "no rain" is never claimed
 * on a day when the model did have some.
 */
export function rainText(days: number, mm: number | string | null | undefined, cap = 60): string {
  const v = mm == null ? 0 : Number(mm);
  const amt = (x: number) => `${x < 10 ? x.toFixed(1) : Math.round(x)} mm`;
  if (days === 0) return v > 0 ? `rain yesterday (${amt(v)})` : 'rain yesterday';
  const n = days >= cap ? `${cap}+` : `${days}`;
  if (v >= 0.1) return `light rain yesterday (${amt(v)}) · last 1 mm+ ${days >= cap ? `${cap}+` : days + 1} d ago`;
  return `no rain ${n} d`;
}
