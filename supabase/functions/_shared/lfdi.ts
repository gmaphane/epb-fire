// Lowveld Fire Danger Index (FDI), as used in South Africa's National Fire Danger Rating System (Notice 1099 of 2013,
// after Laing 1978). Tables as reproduced in Steyn (2020, UFS thesis, Tables 5.10, 5.11 and 5.14).
//
//   FDI = (BI + WF) × RCF
//   BI  = burning index from the day's maximum temperature (°C) and minimum relative humidity (%)
//   WF  = wind factor from the afternoon wind speed (km/h)
//   RCF = rain correction from the days since the last rain and how much fell then (1 = no correction)
//
// Classes: Blue 0–20, Green 21–45, Yellow 46–60, Orange 61–75, Red 76+.

/** Burning index (the Notice formula; ≈ 30.83 + 1.033·T − 0.37·RH). */
export const burningIndex = (tMaxC: number, rhMinPct: number) =>
  (tMaxC - 35) - (35 - tMaxC) / 30 + (100 - Math.min(100, Math.max(0, rhMinPct))) * 0.37 + 30;

/** Wind factor (Table 5.10), wind in km/h. */
export function windFactor(kmh: number): number {
  const w = Math.round(Math.max(0, kmh));
  return w <= 2 ? 0 : w <= 8 ? 5 : w <= 16 ? 10 : w <= 25 ? 15 : w <= 32 ? 20 : w <= 36 ? 25 : w <= 41 ? 30 : w <= 45 ? 35 : 40;
}

// Rain correction factor (Table 5.11, original). Rows: rain of the last event (mm, upper bound of the band).
// Columns: days since that rain 1, 2, 3, 4, 5, 6, 7–8, 9–10, 11–12, 13–15, 16–20, 21+.
const RCF_MM = [2.6, 5.2, 7.6, 10.2, 12.8, 15.3, 20.5, 25.5, 38.4, 51.1, 63.8, 76.5, Infinity];
const RCF_DAYS = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, Infinity];
const RCF = [
  [0.7, 0.9, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  [0.6, 0.8, 0.9, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  [0.5, 0.7, 0.9, 0.9, 1, 1, 1, 1, 1, 1, 1, 1],
  [0.4, 0.6, 0.8, 0.9, 0.9, 1, 1, 1, 1, 1, 1, 1],
  [0.4, 0.6, 0.7, 0.8, 0.9, 0.9, 1, 1, 1, 1, 1, 1],
  [0.3, 0.5, 0.7, 0.8, 0.8, 0.9, 1, 1, 1, 1, 1, 1],
  [0.2, 0.5, 0.6, 0.7, 0.8, 0.8, 0.9, 1, 1, 1, 1, 1],
  [0.2, 0.4, 0.5, 0.7, 0.7, 0.8, 0.9, 1, 1, 1, 1, 1],
  [0.1, 0.3, 0.4, 0.6, 0.6, 0.7, 0.8, 0.9, 1, 1, 1, 1],
  [0.1, 0.2, 0.4, 0.5, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1, 1],
  [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.7, 0.8, 0.9, 1, 1],
  [0.1, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.8, 0.9, 1],
  [0.1, 0.1, 0.1, 0.2, 0.4, 0.5, 0.6, 0.6, 0.7, 0.8, 0.9, 1],
];

/** Rain correction factor: `days` since the last rain (yesterday = 1), `mm` that fell in that rain event. */
export function rainCorrection(days: number | null, mm: number): number {
  if (days == null || mm <= 0) return 1;
  const r = RCF_MM.findIndex((x) => mm <= x);
  const c = RCF_DAYS.findIndex((x) => Math.max(1, days) <= x);
  return RCF[r][c];
}

export const FDI_LEVELS = ['low', 'moderate', 'high', 'very_high', 'extreme'] as const; // stored keys: Blue … Red
export const FDI_COLOUR = ['Blue', 'Green', 'Yellow', 'Orange', 'Red'] as const;
export const levelOfFdi = (fdi: number) => {
  const v = Math.round(fdi);
  return v <= 20 ? 0 : v <= 45 ? 1 : v <= 60 ? 2 : v <= 75 ? 3 : 4;
};

export function fdi(tMaxC: number, rhMinPct: number, windKmh: number, daysSinceRain: number | null, rainMm: number) {
  const bi = burningIndex(tMaxC, rhMinPct), wf = windFactor(windKmh), rcf = rainCorrection(daysSinceRain, rainMm);
  const v = Math.max(0, (bi + wf) * rcf);
  return { fdi: v, bi, wf, rcf, level: levelOfFdi(v) };
}
