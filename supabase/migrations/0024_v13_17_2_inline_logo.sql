-- FinJournal OS (Supabase Edition) -- v13.17.2 delta (0024):
-- Inline-logo deployment: in-app/header/login/Home/report logo is a
-- base64 data URI in UTF-8 JS and the favicon is a UTF-8 SVG with an
-- embedded PNG, so a text-only deploy needs no binary logo push.
-- Binary PWA icons remain in the full package for later upload.
-- NO table, column, policy, RPC, cron, signal, Telegram or data
-- change; trilingual RTL, design, features/calculations and strict
-- M5 XAUUSD/EURUSD RR>=1:3 background signals preserved.
-- This delta only stamps the app/schema version markers.
-- Run AFTER v13.17.1. Idempotent: safe to run again. Back up first
-- (Settings -> My backup, keep the file off the site).

insert into public.app_meta (key, value)
values ('schema_version','13.17.2'), ('app_version','13.17.2')
on conflict (key) do update set value=excluded.value, updated_at=now();
