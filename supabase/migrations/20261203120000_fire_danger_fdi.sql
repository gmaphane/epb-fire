-- Fire danger switches to the Lowveld Fire Danger Index (FDI, South Africa). The level column keeps its keys
-- (low … extreme = Blue … Red); the FDI value itself is stored here. The FWI columns stay as a check.
alter table public.fire_danger add column if not exists fdi numeric;
comment on column public.fire_danger.fdi is 'Lowveld Fire Danger Index: (burning index + wind factor) × rain correction. Blue 0–20, Green 21–45, Yellow 46–60, Orange 61–75, Red 76+';
