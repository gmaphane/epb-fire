import { Phone, Radio, Tractor, Users } from 'lucide-preact';
import { fmtDistance } from '../core/geo';
import { closestTo, currentShift, postsFor } from '../core/standby';
import { useStore } from '../core/store';
import { cx } from './kit';

/** Who to call to check a fire: this shift's standby groups, the water tractor and crew sharing their location, nearest first. */
export function NearestCrews({ lat, lon, max = 4 }: { lat: number; lon: number; max?: number }) {
  const { posts, live } = useStore((x) => ({ posts: x.standbyPosts, live: x.crewPositions }));
  const list = closestTo(lat, lon, postsFor(posts, currentShift()), live).slice(0, max);
  return (
    <section class="rounded-2xl bg-surface-low px-4 py-3" data-testid="nearest-crews">
      <h3 class="text-[13px] font-bold uppercase tracking-wide text-muted">Closest to call</h3>
      {!list.length && <p class="text-[14px] text-muted mt-1">No standby logged for this shift. Control logs it on the Standby page.</p>}
      {list.map((c, i) => (
        <div key={c.id} class="flex items-center gap-3 py-2" data-testid="nearest-row">
          <span class={cx('w-9 h-9 rounded-full flex items-center justify-center text-white shrink-0', c.kind === 'tractor' ? 'bg-[#C2410C]' : c.kind === 'live' ? 'bg-cobalt' : 'bg-[#1E3A8A]')}>
            {c.kind === 'tractor' ? <Tractor size={17} /> : c.kind === 'live' ? <Radio size={16} /> : <Users size={16} />}
          </span>
          <div class="flex-1 min-w-0">
            <div class={cx('text-[15px] truncate', i === 0 && 'font-semibold')}>{c.title}</div>
            <div class="text-[13px] text-muted truncate">{c.sub || ' '}</div>
          </div>
          <div class="text-right shrink-0">
            <div class="text-[15px] font-semibold num">{fmtDistance(c.m)}</div>
            {c.contact && (/^[+\d][\d\s-]{5,}$/.test(c.contact)
              ? <a href={`tel:${c.contact.replace(/[\s-]/g, '')}`} class="text-[13px] text-cobalt font-semibold inline-flex items-center gap-1"><Phone size={12} />{c.contact}</a>
              : <div class="text-[13px] text-muted">{c.contact}</div>)}
          </div>
        </div>
      ))}
    </section>
  );
}
