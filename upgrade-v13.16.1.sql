-- FinJournal OS (Supabase Edition) -- v13.16.1 delta (0021):
-- Every fresh app launch, reopen or refresh starts on Home
-- (Dashboard): the initial hash is normalized to #/dashboard via
-- history.replaceState before first render, including an explicit
-- deep link opened as a fresh launch; in-session navigation,
-- hash changes and back/forward then work normally.
-- Frontend routing release: NO table, column, policy, RPC, cron
-- or data change. Home preload/instant navigation, the in-app
-- Guide, design and features are preserved, and strict M5
-- XAUUSD/EURUSD signals (minimum 1:3 RR, confidence >= 70, kill
-- zone + HTF + sweep + displacement + FVG/OB, 2-hour cooldown,
-- background evaluator every minute, Telegram alerts) are
-- preserved exactly as v13.16.0/v13.15.3 left them.
-- This delta only stamps the app/schema version markers.
-- Run AFTER v13.16.0. Idempotent: safe to run again. Back up first
-- (Settings -> My backup, keep the file off the site).

insert into public.app_meta (key, value)
values ('schema_version','13.16.1'), ('app_version','13.16.1')
on conflict (key) do update set value=excluded.value, updated_at=now();
