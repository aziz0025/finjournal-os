-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.15.1 delta (0017):
-- Strict M15-only SMC signals (min 1:4 RR, confidence >= 70) +
-- Telegram notifications (Edge Function secrets only, no schema)
-- ============================================================================
-- Run AFTER v13.15.0. Idempotent. Back up first (Settings ->
-- Personal backup, plus a database backup if you have one), then
-- run this whole file once in the Supabase SQL Editor. Expect
-- "Success. No rows returned".
--
-- WHAT THIS DELETES (shared SMC signal history only -- never user
-- financial records, trades, candles or journal symbols):
--   * every market_signals row that is not M15 XAUUSD/EURUSD;
--   * every signal with rr < 4 (or rr missing) or confidence < 70
--     (the old 1:2 / low-confidence setups do not meet the strict
--     v13.15.1 quality gate, open or historical alike);
--   * older duplicate OPEN signals per (environment, symbol,
--     direction), keeping the newest, so exactly one Pending/
--     Active signal per symbol/direction can exist from now on.
-- Then check constraints enforce timeframe = 'M15', rr >= 4 and
-- confidence >= 70 for every future row, a partial unique index
-- enforces one open signal per symbol/direction, and the
-- upsert_market_signal RPC re-validates the same rules.
-- Telegram needs no table/column: the market-prices Edge Function
-- reads TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID from Edge Function
-- secrets only. Never put those values in SQL, the repo or the
-- frontend.
-- ============================================================================

-- 1. Remove signals that fail the strict gate (see header).
delete from public.market_signals
where timeframe <> 'M15'
   or symbol not in ('XAUUSD', 'EURUSD')
   or rr is null
   or rr < 4
   or confidence < 70;

-- 2. One open signal per (environment, symbol, direction):
-- delete older open duplicates, keep the newest.
delete from public.market_signals s
using (
  select id,
         row_number() over (
           partition by environment, symbol, direction
           order by created_at desc, id desc
         ) as rn
  from public.market_signals
  where status in ('Pending', 'Active')
) ranked
where s.id = ranked.id
  and ranked.rn > 1;

-- 3. Strict check constraints for every future row. The older
-- broader checks from 0016 (timeframe list, confidence 0-100) may
-- remain; these narrower named checks are the binding ones.
alter table public.market_signals
  drop constraint if exists market_signals_timeframe_m15_check;
alter table public.market_signals
  add constraint market_signals_timeframe_m15_check
  check (timeframe = 'M15');

alter table public.market_signals
  drop constraint if exists market_signals_rr_min_check;
alter table public.market_signals
  add constraint market_signals_rr_min_check
  check (rr is not null and rr >= 4);

alter table public.market_signals
  drop constraint if exists market_signals_confidence_min_check;
alter table public.market_signals
  add constraint market_signals_confidence_min_check
  check (confidence >= 70 and confidence <= 100);

create unique index if not exists market_signals_one_open_idx
  on public.market_signals (environment, symbol, direction)
  where status in ('Pending', 'Active');

comment on table public.market_signals is
  'Shared strict SMC analysis signal history (v13.15.1): M15 XAUUSD/EURUSD only, minimum 1:4 RR, confidence >= 70, kill zone + HTF + sweep + displacement + FVG/OB required, 4-hour cooldown; order type, entry zone, SL/TP, status and result; analysis only, never orders. Edge Function (service role) is the sole reader/writer; Telegram alerts use Edge Function secrets only.';

-- 4. Insert RPC re-validates the strict gate (defence in depth;
-- the Edge Function validates first and strips the quality
-- attestation, which is not a column). Dedupe behaviour is
-- unchanged: on dedupe_key conflict the existing row is returned.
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
  if coalesce(p_signal->>'timeframe','') <> 'M15'
     or coalesce(p_signal->>'symbol','') not in ('XAUUSD','EURUSD')
     or nullif(p_signal->>'rr','')::numeric is null
     or nullif(p_signal->>'rr','')::numeric < 4
     or coalesce(nullif(p_signal->>'confidence','')::integer, 0) < 70 then
    raise exception 'signal fails strict M15 quality gate';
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

insert into public.app_meta (key, value)
values ('schema_version','13.15.1'), ('app_version','13.15.1')
on conflict (key) do update set value=excluded.value, updated_at=now();
