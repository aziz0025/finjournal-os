-- FinJournal OS (Supabase Edition) -- v13.18.0 delta (0032):
-- Market details only. At the user's explicit request the
-- Market chart, SMC robot, signals/signal history, candle
-- collection/import, background evaluator and Telegram
-- notifications are removed because the chart slowed the app.
-- Market now shows exactly 10 symbols (XAUUSD, EURUSD, GBPUSD,
-- USDJPY, USDCHF, XAGUSD, BTCUSD, US30, NAS100, USOIL) with
-- live price / bid / ask / spread / daily change % / high /
-- low / updated time + status, read-only from IG through the
-- market-prices Edge Function (shared 1.5s cache, labelled
-- public fallback, bid/ask never fabricated). Nothing is
-- stored and nothing runs in the background any more.
--
-- This delta, idempotently:
--   1. Unschedules the pg_cron background-evaluator job
--      'finjournal-market-background-every-minute' if it exists
--      (guarded: a project without pg_cron/pg_net is a no-op).
--   2. Drops the market-only RPCs (candle record/import/prune,
--      signal upsert/status, background run/notification claim
--      + finish, pending-notification list, cron invoker).
--   3. Drops the market-only tables: market_candles,
--      market_signals, market_signal_notifications,
--      market_background_runs, market_notification_prefs and
--      market_push_subscriptions (their indexes, policies and
--      set_updated_at triggers go with them). This permanently
--      deletes stored candles, signal history, notification
--      preferences/subscriptions and background run logs --
--      shared Market data only.
--   4. Stamps schema_version / app_version 13.18.0.
--
-- Safety: NO user financial or trading-journal data is touched
-- -- profiles, accounts, transactions, transfers, budgets,
-- planning, work hours, shopping, debts, trading accounts,
-- trades, attachments and backups are all preserved exactly.
-- The dropped tables have no foreign keys from user-data
-- tables (only market_signal_notifications -> market_signals,
-- dropped first, and the two per-user Market preference tables
-- -> profiles, which is the safe direction). Drops therefore
-- deliberately use NO CASCADE: if anything unexpected ever
-- depended on a market table, this script would fail loudly
-- instead of deleting user data. The shared set_updated_at()
-- function is kept (other tables use it).
--
-- Secrets: the IG_* Edge Function Secrets stay exactly as they
-- are (names only: IG_USERNAME / IG_PASSWORD / IG_API_KEY /
-- IG_ENV). TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID and
-- MARKET_CRON_SECRET are no longer read by any code and may be
-- deleted from Edge Function Secrets / Vault by the owner at
-- leisure; this script never touches secret values.
--
-- Run AFTER v13.17.9 (or v13.17.8 / v13.17.7 -- the market
-- objects removed here are the same; v13.17.8/v13.17.9 were
-- frontend-only stamps). Then redeploy ONLY the market-prices
-- Edge Function (Verify JWT OFF for market-prices only, ON for
-- every other function), then upload the frontend. Idempotent:
-- safe to run again. Back up first (Settings -> My backup,
-- keep the file off the site).

-- 1. Stop the every-minute background evaluator first, so no
--    tick can fire while its tables/functions are dropped.
do $$
declare
  v_jobid bigint;
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and to_regclass('cron.job') is not null then
    execute 'select jobid from cron.job where jobname = $1'
      into v_jobid
      using 'finjournal-market-background-every-minute';
    if v_jobid is not null then
      execute 'select cron.unschedule($1)' using v_jobid;
      raise notice 'FinJournal v13.18.0: background evaluator cron job % unscheduled.', v_jobid;
    end if;
  end if;
exception when others then
  raise notice 'FinJournal v13.18.0: could not unschedule the background evaluator cron job (%). Unschedule finjournal-market-background-every-minute manually in Dashboard -> Database -> Cron, then re-run this file.', sqlerrm;
end;
$$;

-- 2. Market-only RPCs (no CASCADE: nothing else may depend on
--    them, and a surprise dependency must fail, not delete).
drop function if exists public.invoke_market_background_evaluator();
drop function if exists public.list_pending_market_signal_notifications(integer);
drop function if exists public.finish_market_signal_notification(uuid, text, text, integer, text);
drop function if exists public.claim_market_signal_notification(uuid, text);
drop function if exists public.finish_market_background_run(uuid, text, jsonb, text);
drop function if exists public.claim_market_background_run(text);
drop function if exists public.update_market_signal_status(uuid, text, timestamptz, timestamptz, numeric, numeric);
drop function if exists public.upsert_market_signal(jsonb);
drop function if exists public.import_market_candles(text, text, text, jsonb);
drop function if exists public.record_market_quotes(text, jsonb);
drop function if exists public.prune_market_candles(text, text, text);

-- 3. Market-only tables, child first (notifications reference
--    signals). Indexes, RLS policies and triggers on these
--    tables are dropped with them. No CASCADE, as above.
drop table if exists public.market_signal_notifications;
drop table if exists public.market_background_runs;
drop table if exists public.market_push_subscriptions;
drop table if exists public.market_notification_prefs;
drop table if exists public.market_signals;
drop table if exists public.market_candles;

-- 4. Version stamp.
insert into public.app_meta (key, value)
values ('schema_version','13.18.0'), ('app_version','13.18.0')
on conflict (key) do update set value=excluded.value, updated_at=now();

-- Verify:
--   select value from public.app_meta where key = 'schema_version';  -- 13.18.0
--   select to_regclass('public.market_candles'),
--          to_regclass('public.market_signals');  -- both null
--   -- and, where pg_cron exists, no row for
--   -- 'finjournal-market-background-every-minute' in cron.job.
