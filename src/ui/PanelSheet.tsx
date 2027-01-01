import { useEffect, useState } from 'preact/hooks';

const WIDE = '(min-width: 1024px)';
/** Desktop-size screen (the control room): forms open in the side panel instead of over it. */
export function useWide(): boolean {
  const [w, setW] = useState(() => typeof matchMedia === 'function' && matchMedia(WIDE).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const m = matchMedia(WIDE);
    const f = () => setW(m.matches);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, []);
  return w;
}

/**
 * A form next to the map. Desktop: it takes the whole side panel (nothing behind it to scroll, the map stays free
 * to click and drag on). Phone: a sheet over the lower part of the screen, the map above it still usable.
 * Put the buttons in <SheetFooter> so they stay visible while the form scrolls.
 */
export function PanelSheet({ wide, label, testid, children }: { wide: boolean; label: string; testid?: string; children: any }) {
  if (wide) return <div class="min-h-full bg-card px-5 pt-5 flex flex-col" role="dialog" aria-label={label} data-testid={testid}>{children}</div>;
  return (
    <div class="fixed inset-x-0 bottom-0 z-[1300] flex justify-center pointer-events-none">
      <div class="pointer-events-auto bg-card w-full max-h-[58vh] overflow-y-auto overscroll-contain rounded-t-[26px] shadow-l3 px-5 pt-5 pop-in flex flex-col" role="dialog" aria-label={label} data-testid={testid}>{children}</div>
    </div>
  );
}

export const SheetFooter = ({ children }: { children: any }) => (
  <div class="sticky bottom-0 mt-auto -mx-5 px-5 pt-3 pb-5 bg-card border-t border-line flex gap-2">{children}</div>
);
