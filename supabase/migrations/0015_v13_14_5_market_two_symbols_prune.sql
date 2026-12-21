-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.14.5 delta (0015):
-- Market keeps XAUUSD + EURUSD only; prune heavy imported history
-- ============================================================================
-- Run AFTER v13.14.4 (or any earlier Market schema). Idempotent.
-- WHY: six Market symbols plus a heavy MetaTrader M1 import grew
-- market_candles past 100 MB and Market stopped opening
-- (edge_function_error). Market is now XAUUSD + EURUSD only.
-- WHAT THIS DELETES (shared Market candles only -- never user
-- financial records, trades, or journal symbols):
--   * every market_candles row whose symbol is not XAUUSD/EURUSD;
--   * M1 candles older than 30 days;
--   * M5/M15 candles older than 180 days;
--   * H1/H4/D1 history is kept in full.
-- Back up first (Settings -> Personal backup, plus a database
-- backup if you have one), then run this whole file once in the
-- Supabase SQL Editor. Expect "Success. No rows returned".
-- AFTER this file, reclaim the freed disk space by running, as a
-- SEPARATE query (VACUUM cannot run inside a transaction block):
--   VACUUM ANALYZE public.market_candles;
-- Plain VACUUM makes the space reusable inside the database; the
-- reported database size may not drop until autovacuum catches up.
-- Only if you must shrink the file on disk immediately, run
-- VACUUM FULL public.market_candles; instead -- it locks the table
-- while it rewrites it, so do it at a quiet moment.
-- ============================================================================

-- 1. Market is XAUUSD + EURUSD only.
delete from public.market_candles
where symbol not in ('XAUUSD', 'EURUSD');

-- 2. Retention prune for the two remaining symbols.
delete from public.market_candles
where timeframe = 'M1'
  and bucket_start < now() - interval '30 days';
delete from public.market_candles
where timeframe in ('M5', 'M15')
  and bucket_start < now() - interval '180 days';
-- H1, H4 and D1: keep all history (no delete).

-- 3. Latest-N candle reads stay indexed: chart/SMC queries order by
-- bucket_start desc with a hard limit (max 500), never a full scan.
create index if not exists market_candles_lookup_idx
  on public.market_candles (environment, symbol, timeframe, bucket_start desc);

-- 4. Tighten the symbol check so no other Market symbol can be
-- stored again (trading-journal symbols are a different table and
-- are untouched).
alter table public.market_candles
  drop constraint if exists market_candles_symbol_check;
alter table public.market_candles
  add constraint market_candles_symbol_check
  check (symbol in ('XAUUSD', 'EURUSD'));
comment on table public.market_candles is
  'Shared read-only Market OHLC for XAUUSD/EURUSD only (v13.14.5): live IG snapshots + user-imported MetaTrader history (source metatrader_import), retention M1 30d / M5+M15 180d / H1+H4+D1 all; no IG historical allowance used.';

-- 5. Snapshot collector RPC: XAUUSD/EURUSD only.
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
    if coalesce(q->>'symbol','') not in ('XAUUSD','EURUSD') then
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


-- 6. History-import RPC: XAUUSD/EURUSD only, max 5000 candles per
-- batch, same retention windows enforced in the database.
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
    ('XAUUSD',100,20000),
    ('EURUSD',0.2,5)
  ) as r(symbol, lo, hi) where r.symbol = p_symbol;
  if lo is null then raise exception 'invalid symbol'; end if;
  select t.seconds into seconds from (values
    ('M1',60),('M5',300),('M15',900),('H1',3600),('H4',14400),('D1',86400)
  ) as t(timeframe, seconds) where t.timeframe = p_timeframe;
  if seconds is null then raise exception 'invalid timeframe'; end if;
  if jsonb_typeof(p_candles) <> 'array'
     or jsonb_array_length(p_candles) = 0
     or jsonb_array_length(p_candles) > 5000 then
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
    -- Retention (v13.14.5): M1 last 30 days, M5/M15 last 180 days,
    -- H1/H4/D1 keep all; older rows are skipped, never stored.
    select distinct on (bucket_start) *
    from checked
    where case p_timeframe
            when 'M1' then bucket_start >= now() - interval '30 days'
            when 'M5' then bucket_start >= now() - interval '180 days'
            when 'M15' then bucket_start >= now() - interval '180 days'
            else true
          end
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
values ('schema_version','13.14.5'), ('app_version','13.14.5')
on conflict (key) do update set value=excluded.value, updated_at=now();

-- Reminder (run separately, NOT inside this file/transaction):
--   VACUUM ANALYZE public.market_candles;
