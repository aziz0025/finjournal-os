-- FinJournal OS (Supabase Edition) -- v13.17.3 delta (0025):
-- Individual KPI/stat cards: every KPI/stat (Finance Analytics,
-- Trading Journal analytics, Reports finance/trading, Home and
-- the other KPI/stat grids) now sits in its own equal Jet Black
-- #0A0A0A box with a thin #35A2F5 border on phone, tablet and
-- computer, instead of one consolidated panel. Frontend-only
-- release: NO table, column, policy, RPC, cron, signal, Telegram
-- or data change; calculations, trilingual English/Deutsch/فارسی
-- with RTL, the chosen logo, navigation and strict M5
-- XAUUSD/EURUSD RR>=1:3 background signals are preserved.
-- This delta only stamps the app/schema version markers.
-- Run AFTER v13.17.2. Idempotent: safe to run again. Back up first
-- (Settings -> My backup, keep the file off the site).

insert into public.app_meta (key, value)
values ('schema_version','13.17.3'), ('app_version','13.17.3')
on conflict (key) do update set value=excluded.value, updated_at=now();
