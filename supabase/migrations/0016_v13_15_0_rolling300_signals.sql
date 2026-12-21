-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.15.0 delta (0016):
-- Market rolling latest-300 candles + SMC signal history/notifications
-- ============================================================================
-- Run AFTER v13.14.5 (or any earlier Market schema). Idempotent.
-- WHAT THIS DELETES (shared Market candles only -- never user
-- financial records, trades, or journal symbols):
--   * every market_candles row whose symbol is not XAUUSD/EURUSD;
--   * every market_candles row beyond the latest 300 per
--     (environment, symbol, timeframe) -- M1/M5/M15/H1/H4/D1 all
--     keep exactly the newest 300 candles, nothing older.
-- From now on the snapshot collector and the MetaTrader history
-- import prune to the same rolling latest 300 after every write,
-- so the table can never grow past 2 symbols x 6 timeframes x 300
-- candles per environment again.
-- NEW TABLES: market_signals (shared SMC signal history, written
-- only by the market-prices Edge Function via service-role RPCs;
-- no direct client access, mirroring market_candles),
-- market_notification_prefs and market_push_subscriptions
-- (per-user, own-row RLS only). Signals are analysis records
-- only: nothing here can place, change or close a trade.
-- Back up first (Settings -> Personal backup, plus a database
-- backup if you have one), then run this whole file once in the
-- Supabase SQL Editor. Expect "Success. No rows returned".
-- AFTER this file, reclaim the freed disk space by running, as a
-- SEPARATE query (VACUUM cannot run inside a transaction block):
--   VACUUM ANALYZE public.market_candles;
-- ============================================================================

-- 1. Market is XAUUSD + EURUSD only (again, harmless if already).
delete from public.market_candles
where symbol not in ('XAUUSD', 'EURUSD');

-- 2. Rolling retention: keep exactly the latest 300 candles per
-- (environment, symbol, timeframe); delete everything older.
delete from public.market_candles c
using (
  select environment, symbol, timeframe, bucket_start,
         row_number() over (
           partition by environment, symbol, timeframe
           order by bucket_start desc
         ) as rn
  from public.market_candles
) ranked
where c.environment = ranked.environment
  and c.symbol = ranked.symbol
  and c.timeframe = ranked.timeframe
  and c.bucket_start = ranked.bucket_start
  and ranked.rn > 300;

create index if not exists market_candles_lookup_idx
  on public.market_candles (environment, symbol, timeframe, bucket_start desc);

alter table public.market_candles
  drop constraint if exists market_candles_symbol_check;
alter table public.market_candles
  add constraint market_candles_symbol_check
  check (symbol in ('XAUUSD', 'EURUSD'));
comment on table public.market_candles is
  'Shared read-only Market OHLC for XAUUSD/EURUSD only (v13.15.0): live IG snapshots + user-imported MetaTrader history (source metatrader_import), rolling latest 300 candles per environment/symbol/timeframe; no IG historical allowance used.';

-- 3. Prune helper used by both write RPCs (service-role only).
create or replace function public.prune_market_candles(
  p_environment text, p_symbol text, p_timeframe text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  pruned integer := 0;
begin
  delete from public.market_candles c
  using (
    select bucket_start,
           row_number() over (order by bucket_start desc) as rn
    from public.market_candles
    where environment = p_environment
      and symbol = p_symbol
      and timeframe = p_timeframe
  ) ranked
  where c.environment = p_environment
    and c.symbol = p_symbol
    and c.timeframe = p_timeframe
    and c.bucket_start = ranked.bucket_start
    and ranked.rn > 300;
  get diagnostics pruned = row_count;
  return pruned;
end;
$$;
revoke all on function public.prune_market_candles(text, text, text)
  from public, anon, authenticated;
grant execute on function public.prune_market_candles(text, text, text)
  to service_role;

-- 4. Snapshot collector RPC: XAUUSD/EURUSD only, then prune every
-- affected symbol/timeframe back to the rolling latest 300.
create or replace function public.record_market_quotes(p_environment text, p_quotes jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  q jsonb;
  tf record;
  sym text;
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
  -- Rolling latest 300 for every symbol this batch touched.
  for sym in
    select distinct value->>'symbol'
    from jsonb_array_elements(p_quotes)
    where coalesce(value->>'symbol','') in ('XAUUSD','EURUSD')
  loop
    for tf in select * from (values
      ('M1'),('M5'),('M15'),('H1'),('H4'),('D1')
    ) as t(timeframe) loop
      perform public.prune_market_candles(p_environment, sym, tf.timeframe);
    end loop;
  end loop;
  return changed;
end;
$$;
revoke all on function public.record_market_quotes(text, jsonb) from public, anon, authenticated;
grant execute on function public.record_market_quotes(text, jsonb) to service_role;


-- 5. History-import RPC: XAUUSD/EURUSD only, max 5000 candles per
-- batch, rolling latest 300 enforced in the database (the Edge
-- Function also trims each imported batch to its latest 300).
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
  pruned integer := 0;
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
    -- No day-based retention any more: the rolling latest-300
    -- prune below decides what stays stored.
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

  pruned := public.prune_market_candles(p_environment, p_symbol, p_timeframe);

  return jsonb_build_object(
    'inserted', inserted,
    'updated', updated,
    'skipped', total - inserted - updated,
    'pruned', pruned,
    'kept', 300,
    'candles', total);
end;
$$;
revoke all on function public.import_market_candles(text, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.import_market_candles(text, text, text, jsonb)
  to service_role;


-- 6. Shared SMC signal history. Analysis records only; written
-- and read exclusively through the market-prices Edge Function
-- (service role), exactly like market_candles: RLS on, no direct
-- anon/authenticated policy or grant.
create table if not exists public.market_signals (
  id uuid primary key default gen_random_uuid(),
  environment text not null default 'demo'
    check (environment in ('demo','live')),
  symbol text not null check (symbol in ('XAUUSD','EURUSD')),
  timeframe text not null
    check (timeframe in ('M1','M5','M15','H1','H4','D1')),
  direction text not null check (direction in ('up','down')),
  order_type text not null check (order_type in
    ('Market Buy','Market Sell','Buy Limit','Buy Stop',
     'Sell Limit','Sell Stop')),
  entry numeric(20,8) not null check (entry > 0),
  entry_zone_top numeric(20,8),
  entry_zone_bottom numeric(20,8),
  stop_loss numeric(20,8) not null check (stop_loss > 0),
  take_profit numeric(20,8) not null check (take_profit > 0),
  rr numeric(10,4),
  confidence integer not null default 0
    check (confidence between 0 and 100),
  reasons jsonb not null default '[]'::jsonb
    check (jsonb_typeof(reasons) = 'array'),
  invalidation text,
  current_price_at_signal numeric(20,8),
  status text not null default 'Pending' check (status in
    ('Pending','Active','TP','SL','Expired','Invalidated')),
  created_at timestamptz not null default now(),
  triggered_at timestamptz,
  result_at timestamptz,
  result_price numeric(20,8),
  result_r numeric(10,4),
  dedupe_key text not null unique,
  source text not null default 'smc_robot',
  updated_at timestamptz not null default now(),
  check (
    (direction = 'up'
      and order_type in ('Market Buy','Buy Limit','Buy Stop')
      and stop_loss < entry and take_profit > entry)
    or
    (direction = 'down'
      and order_type in ('Market Sell','Sell Limit','Sell Stop')
      and stop_loss > entry and take_profit < entry)
  ),
  check (entry_zone_top is null or entry_zone_bottom is null
         or entry_zone_top >= entry_zone_bottom)
);
create index if not exists market_signals_created_idx
  on public.market_signals (created_at desc);
create index if not exists market_signals_open_idx
  on public.market_signals (environment, symbol, timeframe, status);
comment on table public.market_signals is
  'Shared SMC analysis signal history (v13.15.0): order type, entry zone, SL/TP, status and result; analysis only, never orders. Edge Function (service role) is the sole reader/writer.';

alter table public.market_signals enable row level security;
drop policy if exists market_signals_approved_read on public.market_signals;
revoke all on public.market_signals from public, anon, authenticated;
grant all on public.market_signals to service_role;

drop trigger if exists set_updated_at on public.market_signals;
create trigger set_updated_at before update on public.market_signals
  for each row execute function public.set_updated_at();

-- Insert a signal once: on dedupe_key conflict the existing row
-- is returned unchanged (created=false), never duplicated and
-- never overwritten (its status/result history stays intact).
create or replace function public.upsert_market_signal(p_signal jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  row_out public.market_signals;
  was_created boolean := false;
begin
  if jsonb_typeof(p_signal) <> 'object'
     or coalesce(p_signal->>'dedupe_key','') = '' then
    raise exception 'invalid signal';
  end if;
  insert into public.market_signals (
    environment, symbol, timeframe, direction, order_type, entry,
    entry_zone_top, entry_zone_bottom, stop_loss, take_profit, rr,
    confidence, reasons, invalidation, current_price_at_signal,
    status, created_at, triggered_at, dedupe_key, source)
  values (
    coalesce(nullif(p_signal->>'environment',''), 'demo'),
    p_signal->>'symbol',
    p_signal->>'timeframe',
    p_signal->>'direction',
    p_signal->>'order_type',
    nullif(p_signal->>'entry','')::numeric,
    nullif(p_signal->>'entry_zone_top','')::numeric,
    nullif(p_signal->>'entry_zone_bottom','')::numeric,
    nullif(p_signal->>'stop_loss','')::numeric,
    nullif(p_signal->>'take_profit','')::numeric,
    nullif(p_signal->>'rr','')::numeric,
    coalesce(nullif(p_signal->>'confidence','')::integer, 0),
    coalesce(p_signal->'reasons', '[]'::jsonb),
    nullif(p_signal->>'invalidation',''),
    nullif(p_signal->>'current_price_at_signal','')::numeric,
    coalesce(nullif(p_signal->>'status',''), 'Pending'),
    coalesce(nullif(p_signal->>'created_at','')::timestamptz, now()),
    nullif(p_signal->>'triggered_at','')::timestamptz,
    p_signal->>'dedupe_key',
    coalesce(nullif(p_signal->>'source',''), 'smc_robot'))
  on conflict (dedupe_key) do nothing
  returning * into row_out;
  if row_out.id is not null then
    was_created := true;
  else
    select * into row_out from public.market_signals
    where dedupe_key = p_signal->>'dedupe_key';
  end if;
  return jsonb_build_object(
    'created', was_created,
    'signal', to_jsonb(row_out));
end;
$$;
revoke all on function public.upsert_market_signal(jsonb)
  from public, anon, authenticated;
grant execute on function public.upsert_market_signal(jsonb) to service_role;

-- Forward-only status transitions. Terminal states (TP, SL,
-- Expired, Invalidated) are immutable; Pending may go to Active
-- or a terminal state, Active only to a terminal state. Returns
-- the row plus whether this call changed it.
create or replace function public.update_market_signal_status(
  p_id uuid, p_status text, p_triggered_at timestamptz default null,
  p_result_at timestamptz default null,
  p_result_price numeric default null,
  p_result_r numeric default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  current_row public.market_signals;
  row_out public.market_signals;
begin
  if p_status not in ('Pending','Active','TP','SL','Expired','Invalidated') then
    raise exception 'invalid status';
  end if;
  select * into current_row from public.market_signals
  where id = p_id for update;
  if current_row.id is null then
    raise exception 'signal not found';
  end if;
  if current_row.status in ('TP','SL','Expired','Invalidated')
     or current_row.status = p_status
     or (current_row.status = 'Active' and p_status = 'Pending') then
    return jsonb_build_object(
      'changed', false, 'signal', to_jsonb(current_row));
  end if;
  update public.market_signals set
    status = p_status,
    triggered_at = coalesce(triggered_at, p_triggered_at,
      case when p_status = 'Active' then now() end),
    result_at = case
      when p_status in ('TP','SL','Expired','Invalidated')
        then coalesce(p_result_at, now())
      else result_at end,
    result_price = case
      when p_status in ('TP','SL','Expired','Invalidated')
        then coalesce(p_result_price, result_price)
      else result_price end,
    result_r = case
      when p_status in ('TP','SL','Expired','Invalidated')
        then coalesce(p_result_r, result_r)
      else result_r end
  where id = p_id
  returning * into row_out;
  return jsonb_build_object(
    'changed', true, 'signal', to_jsonb(row_out));
end;
$$;
revoke all on function public.update_market_signal_status(
  uuid, text, timestamptz, timestamptz, numeric, numeric)
  from public, anon, authenticated;
grant execute on function public.update_market_signal_status(
  uuid, text, timestamptz, timestamptz, numeric, numeric)
  to service_role;


-- 7. Per-user notification preferences (own row only).
create table if not exists public.market_notification_prefs (
  user_id uuid primary key
    references public.profiles (id) on delete cascade,
  in_app_enabled boolean not null default true,
  browser_enabled boolean not null default false,
  symbols text[] not null default array['XAUUSD','EURUSD'],
  min_confidence integer not null default 0
    check (min_confidence between 0 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (symbols <@ array['XAUUSD','EURUSD'])
);
comment on table public.market_notification_prefs is
  'Per-user Market signal notification preferences (v13.15.0); own-row RLS only.';

alter table public.market_notification_prefs enable row level security;
drop policy if exists market_notification_prefs_owner_all
  on public.market_notification_prefs;
create policy market_notification_prefs_owner_all
  on public.market_notification_prefs
  for all to authenticated
  using (auth.uid() = user_id and public.is_approved())
  with check (auth.uid() = user_id and public.is_approved());
revoke all on public.market_notification_prefs from public, anon;
grant select, insert, update, delete
  on public.market_notification_prefs to authenticated;
grant all on public.market_notification_prefs to service_role;

drop trigger if exists set_updated_at on public.market_notification_prefs;
create trigger set_updated_at before update
  on public.market_notification_prefs
  for each row execute function public.set_updated_at();

-- 8. Web Push subscriptions (own rows only). Stored so a future
-- VAPID-configured push sender can reach closed apps; without
-- VAPID keys nothing is subscribed and nothing is sent.
create table if not exists public.market_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null
    references public.profiles (id) on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, endpoint)
);
create index if not exists market_push_subscriptions_user_idx
  on public.market_push_subscriptions (user_id);
comment on table public.market_push_subscriptions is
  'Per-user Web Push subscriptions for Market signals (v13.15.0); own-row RLS only, used only when VAPID keys are configured.';

alter table public.market_push_subscriptions enable row level security;
drop policy if exists market_push_subscriptions_owner_all
  on public.market_push_subscriptions;
create policy market_push_subscriptions_owner_all
  on public.market_push_subscriptions
  for all to authenticated
  using (auth.uid() = user_id and public.is_approved())
  with check (auth.uid() = user_id and public.is_approved());
revoke all on public.market_push_subscriptions from public, anon;
grant select, insert, update, delete
  on public.market_push_subscriptions to authenticated;
grant all on public.market_push_subscriptions to service_role;

drop trigger if exists set_updated_at on public.market_push_subscriptions;
create trigger set_updated_at before update
  on public.market_push_subscriptions
  for each row execute function public.set_updated_at();


insert into public.app_meta (key, value)
values ('schema_version','13.15.0'), ('app_version','13.15.0')
on conflict (key) do update set value=excluded.value, updated_at=now();

-- Reminder (run separately, NOT inside this file/transaction):
--   VACUUM ANALYZE public.market_candles;
