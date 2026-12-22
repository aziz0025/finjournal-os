-- FinJournal OS (Supabase Edition) -- v13.17.8 delta (0030):
-- Shopping: the Type + Category define the item. The add form is
-- only Type, Category (filtered by Type), Quantity with a -/+
-- stepper, Unit and Add / Add with details -- the free-text
-- "Quick add item" name field is gone, and a new item is stored
-- and shown under its Category name (Fruits / Apple). Existing
-- items with their own custom name keep that name exactly.
-- Every list AND template item row has touch-friendly
-- - quantity + controls that save immediately and silently
-- (optimistic, no reload, checked state preserved; whole
-- quantities never below 1, fractional quantities step by 0.5
-- and never below 0.5). Item rows are grouped under their Type
-- heading, unclassified items last under Unclassified. No price
-- anywhere. Shared-section-box design preserved: one shared
-- large Jet Black #0A0A0A box, thin #35A2F5 border, no inner
-- divider/coloured lines; trilingual English/Deutsch/فارسی
-- with RTL, the chosen logo, calculations, strict M5
-- XAUUSD/EURUSD RR>=1:3 signals, the every-minute background
-- evaluator and Telegram are preserved unchanged. The
-- stylesheet version stamp (--fj-css-version 13.17.8) and the
-- JS/CSS mismatch self-recovery are preserved, so a device
-- still holding older CSS updates itself once.
-- Frontend-only release: NO table, column, policy, RPC, cron,
-- signal, Telegram or data change. This delta only stamps the
-- app/schema version markers.
-- Run AFTER v13.17.7. Idempotent: safe to run again. Back up
-- first (Settings -> My backup, keep the file off the site).

insert into public.app_meta (key, value)
values ('schema_version','13.17.8'), ('app_version','13.17.8')
on conflict (key) do update set value=excluded.value, updated_at=now();

-- Verify:
--   select value from public.app_meta where key = 'schema_version';  -- 13.17.8
