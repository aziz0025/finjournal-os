-- FinJournal OS (Supabase Edition) -- v14.3.0 delta (0036):
-- one shared Market price for everybody.
--
-- market_snapshots holds the last IG price snapshot (one row per IG
-- environment: demo / live) and when it may be renewed. The
-- market-prices Edge Function is the only reader and writer
-- (service role), so IG is asked once for all users together.
-- Public market prices only: no user data, no IG login or token.
--
-- Additive only: no existing record or policy is changed.
-- Safe to run again. Run AFTER v13.21.0.

create table if not exists public.market_snapshots (
  id text primary key check (id in ('demo', 'live')),
  body jsonb,
  next_at timestamptz not null default 'epoch',
  lease_until timestamptz not null default 'epoch',
  failures integer not null default 0 check (failures >= 0),
  error jsonb,
  updated_at timestamptz not null default now()
);

-- No policy on purpose: nobody reaches this table from the app.
alter table public.market_snapshots enable row level security;
revoke all on public.market_snapshots from public, anon, authenticated;
grant select, insert, update on public.market_snapshots to service_role;

insert into public.market_snapshots (id) values ('demo'), ('live')
on conflict (id) do nothing;

insert into public.app_meta (key, value)
values ('schema_version','14.3.0'), ('app_version','14.3.0')
on conflict (key) do update set value=excluded.value, updated_at=now();

notify pgrst, 'reload schema';

-- Verify:
--   select value from public.app_meta where key = 'schema_version';  -- 14.3.0
