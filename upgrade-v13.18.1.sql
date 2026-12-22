-- FinJournal OS (Supabase Edition) -- v13.18.1 delta (0033):
-- Market fix release (details only, exactly 10 symbols):
-- USOIL prices were blank despite a Tradeable status because
-- IG quotes US crude in cents (8623.5 = $86.24/barrel) and the
-- market-prices Edge Function treated it as dollars, so its
-- sanity range rejected every live oil quote; and card Updated
-- times showed 1 hour behind the header in Berlin because
-- IG's naive local updateTime was parsed as the user's local
-- time. Both fixes live in the market-prices Edge Function
-- (USOIL scale 100 with magnitude detection, extra epic/search
-- terms, Yahoo CL=F labelled public fallback after Stooq
-- cl.f, quote times normalised to ISO UTC) and the frontend
-- (header + cards formatted in the user's Settings timezone).
--
-- This delta is a version stamp ONLY: no table, column,
-- policy, function, cron job or data change, and no secret
-- change (IG_USERNAME / IG_PASSWORD / IG_API_KEY / IG_ENV stay
-- exactly as they are in Edge Function Secrets). Market still
-- stores nothing and runs nothing in the background.
--
-- Run AFTER v13.18.0 (or any earlier version -- the stamp is
-- idempotent and the market objects removed by v13.18.0 stay
-- removed only when that delta has run; coming from before
-- v13.18.0, run upgrade-v13.18.0.sql first, then this file).
-- Then redeploy ONLY the market-prices Edge Function (Verify
-- JWT OFF for market-prices only, ON for every other
-- function), then upload the frontend. Safe to run again.
-- Back up first (Settings -> My backup, keep the file off
-- the site).

insert into public.app_meta (key, value)
values ('schema_version','13.18.1'), ('app_version','13.18.1')
on conflict (key) do update set value=excluded.value, updated_at=now();

-- Verify:
--   select value from public.app_meta where key = 'schema_version';  -- 13.18.1
