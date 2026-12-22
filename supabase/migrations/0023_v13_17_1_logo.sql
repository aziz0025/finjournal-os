-- FinJournal OS (Supabase Edition) -- v13.17.1 delta (0023):
-- Chosen logo (blue F, teal candles, green J, white book) in the
-- sidebar/header, sign-in/register, Home, favicon, PWA icons and
-- manifest, and the formal report header (print, generated PDF and
-- report email). Frontend/assets release: NO table, column, policy,
-- RPC, cron or data change. Trilingual English/Deutsch/فارسی with
-- RTL, the black/Jet Black/thin-blue design, navigation, features
-- and calculations are preserved, and strict M5 XAUUSD/EURUSD
-- signals (minimum 1:3 RR, confidence >= 70, kill zone + HTF +
-- sweep + displacement + FVG/OB, 2-hour cooldown, background
-- evaluator every minute, Telegram alerts) are preserved exactly
-- as v13.17.0 left them: no signal, candle, cron, market table or
-- Telegram change in this delta.
-- This delta only stamps the app/schema version markers.
-- Run AFTER v13.17.0. Idempotent: safe to run again. Back up first
-- (Settings -> My backup, keep the file off the site).

insert into public.app_meta (key, value)
values ('schema_version','13.17.1'), ('app_version','13.17.1')
on conflict (key) do update set value=excluded.value, updated_at=now();
