-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.14.3 delta (0013):
-- MetaTrader history import into shared Market candles
-- ============================================================================
-- Run AFTER v13.14.2 schema (upgrade-v13.14.2.sql). Idempotent.
-- Adds market_candles.volume and the service-role-only
-- import_market_candles RPC used by the market-prices Edge Function
-- action import_history (authenticated, approved users only; the
-- function re-validates every candle before calling this).
-- Imported rows carry source 'metatrader_import'. They are shared
-- market data, never per-user financial records, and importing can
-- never place, change or close a trade.
-- Merge rule: an imported candle replaces an older seed/imported
-- bucket (a corrected re-export wins, re-import is idempotent) and
-- replaces a snapshot-built historical bucket (imported OHLC is the
-- complete history); it never overwrites the current live bucket
-- while that bucket holds a live IG/public snapshot candle.
-- ============================================================================

alter table public.market_candles
  add column if not exists volume numeric(20,8)
  check (volume is null or volume >= 0);
comment on table public.market_candles is
  'Shared read-only Market OHLC: live IG snapshots + user-imported MetaTrader history (source metatrader_import, v13.14.3); no IG historical allowance used.';

-- Upsert one validated import batch. Input candles:
-- [{"time":"2026-12-18T08:00:00.000Z","open":3650.1,"high":3652,
--   "low":3649.5,"close":3651.25,"volume":1234}]
-- Returns {"inserted":n,"updated":n,"skipped":n,"candles":n} where
-- skipped counts buckets protected by the live-bucket rule above.
-- Any invalid candle raises, so a bad batch writes nothing.
create or replace function public.import_market_candles(
  p_environment text, p_symbol text, p_timeframe text, p_candles jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  lo numeric;
  hi numeric;
  seconds integer;
  total integer;
  inserted integer := 0;
  updated integer := 0;
  invalid integer := 0;
begin
  if p_environment not in ('demo','live') then
    raise exception 'invalid environment';
  end if;
  select r.lo, r.hi into lo, hi from (values
    ('XAUUSD',100,20000),('BTCUSD',1000,1000000),
    ('EURUSD',0.2,5),('GBPUSD',0.2,5),
    ('US30',1000,200000),('NAS100',1000,200000)
  ) as r(symbol, lo, hi) where r.symbol = p_symbol;
  if lo is null then raise exception 'invalid symbol'; end if;
  select t.seconds into seconds from (values
    ('M1',60),('M5',300),('M15',900),('H1',3600),('H4',14400),('D1',86400)
  ) as t(timeframe, seconds) where t.timeframe = p_timeframe;
  if seconds is null then raise exception 'invalid timeframe'; end if;
  if jsonb_typeof(p_candles) <> 'array'
     or jsonb_array_length(p_candles) = 0
     or jsonb_array_length(p_candles) > 10000 then
    raise exception 'invalid candle batch size';
  end if;

  -- Reject the whole batch if any candle is invalid (nothing is
  -- silently dropped or guessed). Bad casts raise here too.
  select count(*) into invalid
  from jsonb_array_elements(p_candles) as e(c)
  where coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start','')) is null
     or coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start',''))::timestamptz
          < timestamptz '2000-01-01 00:00:00+00'
     or coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start',''))::timestamptz
          > now() + interval '1 day'
     or extract(epoch from
          coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start',''))::timestamptz
        )::bigint % seconds <> 0
     or nullif(c->>'open','')::numeric is null
     or nullif(c->>'high','')::numeric is null
     or nullif(c->>'low','')::numeric is null
     or nullif(c->>'close','')::numeric is null
     or nullif(c->>'open','')::numeric not between lo and hi
     or nullif(c->>'high','')::numeric not between lo and hi
     or nullif(c->>'low','')::numeric not between lo and hi
     or nullif(c->>'close','')::numeric not between lo and hi
     or nullif(c->>'high','')::numeric
          < greatest(nullif(c->>'open','')::numeric,
                     nullif(c->>'close','')::numeric)
     or nullif(c->>'low','')::numeric
          > least(nullif(c->>'open','')::numeric,
                  nullif(c->>'close','')::numeric)
     or (nullif(c->>'volume','')::numeric is not null
         and (nullif(c->>'volume','')::numeric < 0
              or nullif(c->>'volume','')::numeric > 1e15));
  if invalid > 0 then
    raise exception 'invalid candle in import batch';
  end if;

  with raw as (
    select ord, value as c
    from jsonb_array_elements(p_candles) with ordinality as e(value, ord)
  ),
  parsed as (
    select
      ord,
      coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start',''))::timestamptz
        as bucket_start,
      nullif(c->>'open','')::numeric as open,
      nullif(c->>'high','')::numeric as high,
      nullif(c->>'low','')::numeric as low,
      nullif(c->>'close','')::numeric as close,
      nullif(c->>'volume','')::numeric as volume
    from raw
  ),
  checked as (
    select * from parsed
    where bucket_start is not null
      and bucket_start >= timestamptz '2000-01-01 00:00:00+00'
      and bucket_start <= now() + interval '1 day'
      and extract(epoch from bucket_start)::bigint % seconds = 0
      and open between lo and hi and high between lo and hi
      and low between lo and hi and close between lo and hi
      and high >= greatest(open, close)
      and low <= least(open, close)
      and (volume is null or (volume >= 0 and volume <= 1e15))
  ),
  deduped as (
    -- Last row for a bucket wins, matching the client/Edge parse.
    select distinct on (bucket_start) *
    from checked
    order by bucket_start, ord desc
  ),
  upserted as (
    insert into public.market_candles as c
      (environment,symbol,timeframe,bucket_start,open,high,low,close,
       bid,ask,spread,ticks,volume,source,first_seen_at,updated_at)
    select p_environment, p_symbol, p_timeframe, bucket_start,
           open, high, low, close,
           null, null, null, 1, volume, 'metatrader_import',
           bucket_start, now()
    from deduped
    on conflict (environment,symbol,timeframe,bucket_start) do update set
      open = excluded.open,
      high = excluded.high,
      low = excluded.low,
      close = excluded.close,
      bid = null,
      ask = null,
      spread = null,
      ticks = 1,
      volume = excluded.volume,
      source = 'metatrader_import',
      first_seen_at = least(c.first_seen_at, excluded.first_seen_at),
      updated_at = now()
    where not (
      -- Protect the current live bucket: a stale import must not
      -- overwrite the candle live snapshots are still building.
      c.bucket_start >= to_timestamp(
        floor(extract(epoch from now()) / seconds) * seconds)
      and (c.source like 'ig_snapshot%' or c.source like 'public_fallback%'
           or c.source like 'seed+%')
    )
    returning (xmax = 0) as was_insert
  )
  select
    (select count(*) from deduped),
    (select count(*) from upserted where was_insert),
    (select count(*) from upserted where not was_insert)
  into total, inserted, updated;

  return jsonb_build_object(
    'inserted', inserted,
    'updated', updated,
    'skipped', total - inserted - updated,
    'candles', total);
end;
$$;
revoke all on function public.import_market_candles(text, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.import_market_candles(text, text, text, jsonb)
  to service_role;

insert into public.app_meta (key, value)
values ('schema_version','13.14.3'), ('app_version','13.14.3')
on conflict (key) do update set value=excluded.value, updated_at=now();
