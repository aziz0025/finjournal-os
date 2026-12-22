-- FinJournal OS (Supabase Edition) -- v13.17.4 delta (0026):
-- Individual KPI/stat cards, enforced: every KPI/stat (Home,
-- Finance overview/Analytics, Trading Journal analytics, Reports
-- finance/trading, Shopping, Admin, WorkHours, Budgets/Planning,
-- debt totals, Market SMC/signal figures and the other KPI/stat
-- grids) sits in its own equal Jet Black #0A0A0A box with a thin
-- #35A2F5 border on phone, tablet and computer, and a JS/CSS
-- version check self-recovers a tablet that still holds stale
-- consolidated-panel CSS under fresh JS. Frontend-only release:
-- NO table, column, policy, RPC, cron, signal, Telegram or data
-- change; calculations, trilingual English/Deutsch/فارسی with
-- RTL, the chosen logo, navigation and strict M5 XAUUSD/EURUSD
-- RR>=1:3 background signals are preserved.
-- This delta only stamps the app/schema version markers.
-- Run AFTER v13.17.3. Idempotent: safe to run again. Back up first
-- (Settings -> My backup, keep the file off the site).

insert into public.app_meta (key, value)
values ('schema_version','13.17.4'), ('app_version','13.17.4')
on conflict (key) do update set value=excluded.value, updated_at=now();
