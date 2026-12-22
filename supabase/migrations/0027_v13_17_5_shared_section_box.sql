-- FinJournal OS (Supabase Edition) -- v13.17.5 delta (0027):
-- One shared large box per major section: Reports Finance,
-- Trading, Budgets, Planning, Work hours and Shopping each sit
-- in ONE shared Jet Black #0A0A0A box with a thin #35A2F5
-- border containing everything (figures, charts and tables),
-- and so do Finance Analytics, Trading Analytics and the Home
-- Finance and Trading panels. Inside the shared box the
-- KPI/stat figures are borderless stats separated by clean
-- spacing -- no separate KPI card borders, no inner divider
-- lines, no coloured side lines -- reverting the v13.17.3/
-- v13.17.4 individual-KPI-card styling; a standalone KPI/stat
-- grid is itself the one shared box. The stylesheet version
-- stamp (--fj-css-version 13.17.5) and the JS/CSS mismatch
-- self-recovery are preserved, so a device still holding the
-- individual-card CSS updates itself once. Frontend-only
-- release: NO table, column, policy, RPC, cron, signal,
-- Telegram or data change; calculations, trilingual
-- English/Deutsch/فارسی with RTL, the chosen logo, navigation
-- and strict M5 XAUUSD/EURUSD RR>=1:3 background signals are
-- preserved.
-- This delta only stamps the app/schema version markers.
-- Run AFTER v13.17.4. Idempotent: safe to run again. Back up first
-- (Settings -> My backup, keep the file off the site).

insert into public.app_meta (key, value)
values ('schema_version','13.17.5'), ('app_version','13.17.5')
on conflict (key) do update set value=excluded.value, updated_at=now();
