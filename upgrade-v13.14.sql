-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.14.2 delta (0011): own Market candles
-- ============================================================================
-- Run AFTER v13.5.0 schema. Additive/idempotent. Creates shared (not
-- per-user financial) market_candles built by market-prices from IG live
-- snapshots only. Normal chart path never calls IG historical /prices,
-- so IG weekly historical allowance is not consumed.
-- Approved users may read; only service_role (Edge Function) may write.
-- ============================================================================

create table if not exists public.market_candles (
  environment text not null default 'demo' check (environment in ('demo','live')),
  symbol text not null check (symbol in ('XAUUSD','BTCUSD','EURUSD','GBPUSD','US30','NAS100')),
  timeframe text not null check (timeframe in ('M1','M5','M15','H1','H4','D1')),
  bucket_start timestamptz not null,
  open numeric(20,8) not null check (open > 0),
  high numeric(20,8) not null check (high > 0),
  low numeric(20,8) not null check (low > 0),
  close numeric(20,8) not null check (close > 0),
  bid numeric(20,8),
  ask numeric(20,8),
  spread numeric(20,8),
  ticks bigint not null default 1 check (ticks > 0),
  source text not null default 'ig_snapshot',
  first_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (environment, symbol, timeframe, bucket_start),
  check (high >= greatest(open, close) and low <= least(open, close) and high >= low)
);
create index if not exists market_candles_lookup_idx
  on public.market_candles (environment, symbol, timeframe, bucket_start desc);
comment on table public.market_candles is
  'Shared read-only Market OHLC built from live IG snapshots (v13.14.2); no IG historical allowance used.';

alter table public.market_candles enable row level security;
drop policy if exists market_candles_approved_read on public.market_candles;
-- No direct client policy/grant: approved-user Edge Function is sole reader.
revoke all on public.market_candles from public, anon, authenticated;
grant all on public.market_candles to service_role;

-- Atomically merge one snapshot batch into every timeframe. Input:
-- [{"symbol":"XAUUSD","mid":3679.72,"bid":3679.5,"ask":3679.94,
--   "observed_at":"2026-12-21T01:00:07Z"}]
-- Buckets are UTC epoch-aligned (D1 = UTC midnight). Open is preserved;
-- high/low expand; close/bid/ask only move forward in time.
create or replace function public.record_market_quotes(p_environment text, p_quotes jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  q jsonb;
  tf record;
  observed timestamptz;
  bucket timestamptz;
  price numeric;
  changed integer := 0;
begin
  if p_environment not in ('demo','live') or jsonb_typeof(p_quotes) <> 'array' then return 0; end if;
  for q in select value from jsonb_array_elements(p_quotes) loop
    if coalesce(q->>'symbol','') not in ('XAUUSD','BTCUSD','EURUSD','GBPUSD','US30','NAS100') then
      continue;
    end if;
    price := nullif(q->>'mid','')::numeric;
    if price is null or price <= 0 then continue; end if;
    observed := coalesce(nullif(q->>'observed_at','')::timestamptz, now());
    for tf in select * from (values
      ('M1',60),('M5',300),('M15',900),('H1',3600),('H4',14400),('D1',86400)
    ) as t(timeframe, seconds) loop
      bucket := to_timestamp(floor(extract(epoch from observed) / tf.seconds) * tf.seconds);
      insert into public.market_candles as c
        (environment,symbol,timeframe,bucket_start,open,high,low,close,bid,ask,spread,ticks,source,first_seen_at,updated_at)
      values (
        p_environment, q->>'symbol', tf.timeframe, bucket, price, price, price, price,
        nullif(q->>'bid','')::numeric, nullif(q->>'ask','')::numeric,
        case when nullif(q->>'bid','') is not null and nullif(q->>'ask','') is not null
          then (q->>'ask')::numeric - (q->>'bid')::numeric end,
        1, 'ig_snapshot', observed, observed)
      on conflict (environment,symbol,timeframe,bucket_start) do update set
        high = greatest(c.high, excluded.high),
        low = least(c.low, excluded.low),
        close = case when excluded.updated_at >= c.updated_at then excluded.close else c.close end,
        bid = case when excluded.updated_at >= c.updated_at then excluded.bid else c.bid end,
        ask = case when excluded.updated_at >= c.updated_at then excluded.ask else c.ask end,
        spread = case when excluded.updated_at >= c.updated_at then excluded.spread else c.spread end,
        ticks = c.ticks + 1,
        source = case when c.source = 'seed' then 'seed+ig_snapshot' else c.source end,
        updated_at = greatest(c.updated_at, excluded.updated_at);
      changed := changed + 1;
    end loop;
  end loop;
  return changed;
end;
$$;
revoke all on function public.record_market_quotes(text, jsonb) from public, anon, authenticated;
grant execute on function public.record_market_quotes(text, jsonb) to service_role;

insert into public.app_meta (key, value)
values ('schema_version','13.14.2'), ('app_version','13.14.2')
on conflict (key) do update set value=excluded.value, updated_at=now();
