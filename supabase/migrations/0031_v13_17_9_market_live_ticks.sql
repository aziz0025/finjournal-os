-- FinJournal OS (Supabase Edition) -- v13.17.9 delta (0031):
-- Market live price movement like MT5/TradingView. While the
-- Market page is open, Live is on and the tab is visible, the
-- browser polls the shared snapshot every 2 seconds: bid, ask
-- and spread cards tick, the chart price line and axis label
-- move smoothly to each real received price, the current
-- candle ticks from real quotes only (green flash up, red
-- flash down), and zoom/pan/SMC overlays are preserved with no
-- reload or page jump. Polling pauses while the tab is hidden,
-- resumes immediately on return, backs off on errors (longer
-- on 429), and a price with no fresh snapshot for over
-- 10 seconds is labelled Stale, never live. The market-prices
-- Edge Function serves every user from one shared 1.5-second
-- snapshot cache, so IG sees at most ~30 bulk snapshot calls
-- per minute in total however many users watch, plus the
-- unchanged every-minute background evaluator; IG failure
-- backoff (10s, 30s on IG 429) and once-a-minute epic probing
-- protect the IG quota, and no IG historical endpoint is
-- called. XAUUSD and EURUSD only, rolling exactly the latest
-- 300 candles per symbol/timeframe, strict M5 signals
-- (RR>=1:3, confidence>=70, kill zone, HTF, sweep,
-- displacement, FVG/OB), Telegram and the background evaluator
-- are preserved unchanged. Shared-section-box design preserved:
-- one shared large Jet Black #0A0A0A box, thin #35A2F5 border,
-- no inner divider/coloured lines; trilingual English/Deutsch/
-- فارسی with RTL, the chosen logo and calculations preserved.
-- The stylesheet version stamp (--fj-css-version 13.17.9) and
-- the JS/CSS mismatch self-recovery are preserved, so a device
-- still holding older CSS updates itself once.
-- No table, column, policy, RPC, cron, signal, Telegram or
-- data change. This delta only stamps the app/schema version
-- markers. The market-prices Edge Function MUST be redeployed
-- from edge-functions/market-prices.ts for the 1.5-second
-- shared cache (Verify JWT OFF for market-prices only, ON for
-- every other function; no secret changes).
-- Run AFTER v13.17.8. Idempotent: safe to run again. Back up
-- first (Settings -> My backup, keep the file off the site).

insert into public.app_meta (key, value)
values ('schema_version','13.17.9'), ('app_version','13.17.9')
on conflict (key) do update set value=excluded.value, updated_at=now();

-- Verify:
--   select value from public.app_meta where key = 'schema_version';  -- 13.17.9
