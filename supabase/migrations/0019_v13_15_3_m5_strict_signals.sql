-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.15.3 delta (0019):
-- Strict signals move from M15 / minimum 1:4 RR to
-- M5 / minimum 1:3 RR (confidence >= 70 unchanged)
-- ============================================================================
-- Run AFTER v13.15.2. Idempotent: safe to run again. Back up
-- first (Settings -> Personal backup, plus a database backup if
-- you have one), then run this whole file once in the Supabase
-- SQL Editor. Expect "Success. No rows returned".
--
-- WHAT THIS DELETES (shared SMC signal history only -- never user
-- financial records, trades, candles or journal symbols):
--   * every market_signals row that is not M5 XAUUSD/EURUSD
--     (including every old M15 signal, open or historical);
--   * every signal with rr < 3 (or rr missing), confidence < 70,
--     a recomputed RR from entry/SL/TP under 1:3, stop/target on
--     the wrong side of entry, or no FVG/OB entry zone containing
--     the entry (the old M15 / 1:4 history does not meet the
--     strict v13.15.3 gate);
--   * older duplicate OPEN signals per (environment, symbol,
--     direction), keeping the newest, so exactly one Pending/
--     Active signal per symbol/direction can exist.
-- Telegram claim rows for deleted signals cascade away with them
-- (market_signal_notifications.signal_id on delete cascade), so
-- no stale alert can be retried for a deleted M15 signal.
-- Then check constraints enforce timeframe = 'M5', rr >= 3 and
-- confidence >= 70 for every future row, the partial unique index
-- keeps one open signal per symbol/direction, and the
-- upsert_market_signal RPC re-validates the same rules. The
-- 2-hour per-symbol/direction cooldown (24 M5 bars) is enforced
-- in the browser + Edge Function from the shared signal logic.
--
-- PRESERVED UNCHANGED: the every-minute pg_cron job
-- 'finjournal-market-background-every-minute', pg_net, the
-- market_background_runs / market_signal_notifications tables
-- and their RPCs, and every secret setup (Edge Function secrets
-- MARKET_CRON_SECRET / TELEGRAM_* / IG_* and the Vault secrets
-- market_cron_secret / market_edge_function_url /
-- market_supabase_anon_key, by name only -- no values in SQL).
-- This file creates no secret and touches no cron job.
--
-- VERIFY JWT: turn Verify JWT OFF for the market-prices Edge
-- Function ONLY when redeploying it. The project publishable key
-- (sb_publishable_...) is not a JWT, so the platform Verify JWT
-- check rejects pg_net's background call before the function
-- runs. The function still enforces its own gate itself: a
-- verified signed-in approved user for every normal action, and
-- the exact internal MARKET_CRON_SECRET header (or an
-- owner/admin login) for background_evaluate. Every other Edge
-- Function keeps Verify JWT ON.
-- ============================================================================

-- 1. Remove signals that fail the strict M5 gate (see header).
-- RR is recomputed from entry/SL/TP, never trusted from the
-- stored rr column alone.
delete from public.market_signals
where timeframe <> 'M5'
   or symbol not in ('XAUUSD', 'EURUSD')
   or rr is null
   or rr < 3
   or confidence < 70
   or confidence > 100
   or entry_zone_top is null
   or entry_zone_bottom is null
   or entry < entry_zone_bottom
   or entry > entry_zone_top
   or entry = stop_loss
   or (direction = 'up'
       and not (stop_loss < entry and take_profit > entry))
   or (direction = 'down'
       and not (stop_loss > entry and take_profit < entry))
   or abs(take_profit - entry) / nullif(abs(entry - stop_loss), 0) < 3;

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

-- 3. Strict check constraints for every future row. The old
-- M15-only check is dropped; the broader timeframe-list and
-- confidence checks from 0016 may remain underneath.
alter table public.market_signals
  drop constraint if exists market_signals_timeframe_m15_check;
alter table public.market_signals
  drop constraint if exists market_signals_timeframe_m5_check;
alter table public.market_signals
  add constraint market_signals_timeframe_m5_check
  check (timeframe = 'M5');

alter table public.market_signals
  drop constraint if exists market_signals_rr_min_check;
alter table public.market_signals
  add constraint market_signals_rr_min_check
  check (rr is not null and rr >= 3);

alter table public.market_signals
  drop constraint if exists market_signals_confidence_min_check;
alter table public.market_signals
  add constraint market_signals_confidence_min_check
  check (confidence >= 70 and confidence <= 100);

create unique index if not exists market_signals_one_open_idx
  on public.market_signals (environment, symbol, direction)
  where status in ('Pending', 'Active');

comment on table public.market_signals is
  'Shared strict SMC analysis signal history (v13.15.3): M5 XAUUSD/EURUSD only, minimum 1:3 RR to the nearest realistic opposing liquidity/structure level, confidence >= 70, kill zone + HTF alignment + sweep + displacement + FVG/OB required, 2-hour cooldown, one open per symbol/direction; order type, entry zone, SL/TP, status and result; analysis only, never orders. Edge Function (service role) is the sole reader/writer; Telegram alerts use Edge Function secrets only.';

-- Background tables/job are preserved; refresh their comments so
-- the database itself describes the M5 rules. No table, RPC,
-- cron job or secret setup is changed by this file.
comment on table public.market_background_runs is
  'Background Market evaluator run log (v13.15.3): one row per pg_cron/manual run (every minute, strict M5 signals), exactly one running at a time, sanitized details only (never secrets). Edge Function (service role) is the sole reader/writer; Market UI shows the last check via the market-prices function.';
comment on table public.market_signal_notifications is
  'Exactly-once Telegram alert claims per signal/event (v13.15.3, strict M5 signals): claimed atomically before sending, failed/not-configured attempts retried by the background evaluator, sent alerts never resent. Service-role only.';
comment on function public.invoke_market_background_evaluator() is
  'pg_cron target (v13.15.3): reads market_cron_secret / market_edge_function_url / market_supabase_anon_key from Vault by name and POSTs background_evaluate (strict M5 signals) to market-prices via pg_net with the x-market-cron-secret header. Verify JWT is OFF for market-prices only (publishable sb_publishable_ key is not a JWT); the function enforces the internal-secret / approved-user gate itself. No secret value in SQL.';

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
  if coalesce(p_signal->>'timeframe','') <> 'M5'
     or coalesce(p_signal->>'symbol','') not in ('XAUUSD','EURUSD')
     or nullif(p_signal->>'rr','')::numeric is null
     or nullif(p_signal->>'rr','')::numeric < 3
     or coalesce(nullif(p_signal->>'confidence','')::integer, 0) < 70 then
    raise exception 'signal fails strict M5 quality gate';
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
values ('schema_version','13.15.3'), ('app_version','13.15.3')
on conflict (key) do update set value=excluded.value, updated_at=now();
