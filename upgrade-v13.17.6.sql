-- FinJournal OS (Supabase Edition) -- v13.17.6 delta (0028):
-- Approved Reports design applied to every page: each major
-- section is ONE shared large Jet Black #0A0A0A box with a
-- thin #35A2F5 border containing heading, figures, charts
-- and tables -- Home/Dashboard, Finance all tabs, Budgets,
-- Planning, Work Hours, Shopping, Trading all tabs, Market,
-- Market Clock, AI, Guide, Settings, Admin, Reports and the
-- auth pages. Inside there are no separate KPI boxes, no
-- inner divider lines and no coloured side lines; subtle
-- borderless inner panels only. The stylesheet version
-- stamp (--fj-css-version 13.17.6) and the JS/CSS mismatch
-- self-recovery are preserved, so a device still holding
-- older CSS updates itself once. Frontend-only release: NO
-- table, column, policy, RPC, cron, signal, Telegram or
-- data change; calculations, trilingual English/Deutsch/
-- فارسی with RTL, the chosen logo, navigation and strict
-- M5 XAUUSD/EURUSD RR>=1:3 background signals preserved.
-- This delta only stamps the app/schema version markers.
-- Run AFTER v13.17.5. Idempotent: safe to run again. Back up first
-- (Settings -> My backup, keep the file off the site).

insert into public.app_meta (key, value)
values ('schema_version','13.17.6'), ('app_version','13.17.6')
on conflict (key) do update set value=excluded.value, updated_at=now();
