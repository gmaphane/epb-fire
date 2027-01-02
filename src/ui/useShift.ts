import { useEffect, useState } from 'preact/hooks';
import { currentShift } from '../core/standby';
import type { Shift } from '../core/types';

/**
 * The shift running now (day 06:00-18:00, night 18:00-06:00). Checked every 30 s and when the app comes back to the
 * front, so a screen left open moves to the new shift by itself instead of showing the last shift's people.
 */
export function useShift(): { date: string; shift: Shift } {
  const [s, set] = useState(() => currentShift());
  useEffect(() => {
    const f = () => { const n = currentShift(); set((o) => (o.date === n.date && o.shift === n.shift ? o : n)); };
    const t = setInterval(f, 30_000);
    document.addEventListener('visibilitychange', f);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', f); };
  }, []);
  return s;
}
