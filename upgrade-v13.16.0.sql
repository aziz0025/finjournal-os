-- FinJournal OS (Supabase Edition) -- v13.16.0 delta (0020):
-- Home-first instant navigation + stale-build auto-recovery +
-- selected Home Finance/Trading analytics + in-app Guide.
-- Frontend/service-worker release: NO table, column, policy, RPC,
-- cron or data change. Strict M5 XAUUSD/EURUSD signals (minimum
-- 1:3 RR, confidence >= 70, kill zone + HTF + sweep + displacement
-- + FVG/OB, 2-hour cooldown, background evaluator every minute,
-- Telegram alerts) are preserved exactly as v13.15.3 left them.
-- This delta only stamps the app/schema version markers.
-- Run AFTER v13.15.3. Idempotent: safe to run again. Back up first
-- (Settings -> My backup, keep the file off the site).

insert into public.app_meta (key, value)
values ('schema_version','13.16.0'), ('app_version','13.16.0')
on conflict (key) do update set value=excluded.value, updated_at=now();
