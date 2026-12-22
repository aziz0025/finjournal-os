#!/usr/bin/env python3
"""Assemble setup.sql / upgrade.sql / upgrade-v12.4.sql / upgrade-v12.5.sql
/ upgrade-v13.4.sql / upgrade-v13.5.sql / upgrade-v13.14.sql
/ upgrade-v13.14.2.sql / upgrade-v13.14.3.sql / upgrade-v13.14.4.sql
/ upgrade-v13.14.5.sql / upgrade-v13.15.0.sql / upgrade-v13.15.1.sql
/ upgrade-v13.15.2.sql / upgrade-v13.15.3.sql / upgrade-v13.16.0.sql
/ upgrade-v13.16.1.sql / upgrade-v13.17.0.sql / upgrade-v13.17.1.sql
/ upgrade-v13.17.2.sql / upgrade-v13.17.3.sql / upgrade-v13.17.4.sql
/ upgrade-v13.17.5.sql / upgrade-v13.17.6.sql
/ upgrade-v13.17.7.sql / upgrade-v13.17.8.sql.

setup.sql and upgrade.sql share one body: the v11.1 SQL
(supabase/migrations/0005_v11_1.sql), then the v11.2 parity delta
(0006_v11_2.sql), then the v12.4.0 roles delta (0007_v12_4.sql), then
the v12.5.0 delta (0008_v12_5.sql: user_storage_stats record counts +
widened trading_accounts.account_type check), then the v13.4.0
shopping delta (0009_v13_4.sql), then the v13.14.0 shopping
types/subtypes + templates delta (0010_v13_5.sql). All parts are
fully idempotent and additive, so the same text is correct for a
fresh project and for upgrading any earlier project; only the header
instructions differ. (0005 carries a drop-function guard before its
user_storage_stats and the widened account_type check inline, so
re-running the whole body after the 0008 definition exists still
works; 0008 also replaces the constraint for existing projects.)
upgrade-v13.5.sql is the 0010 delta verbatim, for the live project
that is already on the v13.4.0 schema; upgrade-v13.4.sql is the 0009
delta verbatim; upgrade-v12.5.sql is the 0008 delta verbatim;
upgrade-v12.4.sql is the 0007 delta verbatim. upgrade-v11.2.sql is
historical (v11.2 body) and is NOT regenerated here.
Run after editing a migration:  python3 scripts/build-sql.py
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MIGRATIONS = ROOT / "supabase/migrations"
V124 = (MIGRATIONS / "0007_v12_4.sql").read_text()
V125 = (MIGRATIONS / "0008_v12_5.sql").read_text()
V134 = (MIGRATIONS / "0009_v13_4.sql").read_text()
V135 = (MIGRATIONS / "0010_v13_5.sql").read_text()
V1314 = (MIGRATIONS / "0011_v13_14_market_candles.sql").read_text()
V13142 = (MIGRATIONS / "0012_v13_14_2_market_candle_cleanup.sql").read_text()
V13143 = (MIGRATIONS / "0013_v13_14_3_market_history_import.sql").read_text()
V13144 = (MIGRATIONS / "0014_v13_14_4_btc_tiny_quote_cleanup.sql").read_text()
V13145 = (MIGRATIONS / "0015_v13_14_5_market_two_symbols_prune.sql").read_text()
V13150 = (MIGRATIONS / "0016_v13_15_0_rolling300_signals.sql").read_text()
V13151 = (MIGRATIONS / "0017_v13_15_1_m15_strict_signals_telegram.sql").read_text()
V13152 = (MIGRATIONS / "0018_v13_15_2_background_evaluator.sql").read_text()
V13153 = (MIGRATIONS / "0019_v13_15_3_m5_strict_signals.sql").read_text()
V13160 = (MIGRATIONS / "0020_v13_16_0_home_guide_recovery.sql").read_text()
V13161 = (MIGRATIONS / "0021_v13_16_1_launch_home.sql").read_text()
V13170 = (MIGRATIONS / "0022_v13_17_0_trilingual.sql").read_text()
V13171 = (MIGRATIONS / "0023_v13_17_1_logo.sql").read_text()
V13172 = (MIGRATIONS / "0024_v13_17_2_inline_logo.sql").read_text()
V13173 = (MIGRATIONS / "0025_v13_17_3_kpi_cards.sql").read_text()
V13174 = (MIGRATIONS / "0026_v13_17_4_kpi_cards_cache.sql").read_text()
V13175 = (MIGRATIONS / "0027_v13_17_5_shared_section_box.sql").read_text()
V13176 = (MIGRATIONS / "0028_v13_17_6_shared_section_box_all_pages.sql").read_text()
V13177 = (MIGRATIONS / "0029_v13_17_7_shopping_hierarchy.sql").read_text()
V13178 = (MIGRATIONS / "0030_v13_17_8_shopping_type_category_items.sql").read_text()
BODY = (
    (MIGRATIONS / "0005_v11_1.sql").read_text()
    + "\n"
    + (MIGRATIONS / "0006_v11_2.sql").read_text()
    + "\n"
    + V124
    + "\n"
    + V125
    + "\n"
    + V134
    + "\n"
    + V135
    + "\n"
    + V1314
    + "\n"
    + V13142
    + "\n"
    + V13143
    + "\n"
    + V13144
    + "\n"
    + V13145
    + "\n"
    + V13150
    + "\n"
    + V13151
    + "\n"
    + V13152
    + "\n"
    + V13153
    + "\n"
    + V13160
    + "\n"
    + V13161
    + "\n"
    + V13170
    + "\n"
    + V13171
    + "\n"
    + V13172
    + "\n"
    + V13173
    + "\n"
    + V13174
    + "\n"
    + V13175
    + "\n"
    + V13176
    + "\n"
    + V13177
    + "\n"
    + V13178
)

SETUP_HEADER = """-- ============================================================================
-- FinJournal OS (Supabase Edition) v13.17.8 -- complete database setup
-- ============================================================================
-- FRESH INSTALL (new/empty Supabase project):
--   1. Supabase Dashboard -> SQL Editor -> New query.
--   2. Paste this whole file, click Run. Expect "Success. No rows returned".
--   3. Register in the app, verify the 6-digit email code, then make
--      yourself the Owner (exactly one owner; the creator account):
--        update public.profiles
--           set role = 'owner', status = 'approved', email_verified = true
--         where email = 'your email';
--      (If you promoted yourself to 'admin' first and re-run this file,
--      the earliest approved admin becomes Owner automatically.)
-- Safe to run again: idempotent, never deletes user financial
-- data (shared Market candles prune to XAUUSD/EURUSD latest 300
-- per timeframe; shared signal history keeps only strict M5
-- signals -- minimum 1:3 RR, confidence >= 70 -- so re-running
-- deletes any non-M5 / RR-under-3 signal rows), and re-running
-- can never change or duplicate the existing Owner.
-- EXISTING project already on v13.17.7? Use
-- upgrade-v13.17.8.sql instead (the v13.17.8 delta only: Shopping
-- Type + Category define the item, grouped rows and -/+ quantity
-- controls; frontend-only version stamp, no table, cron, signal,
-- Telegram or calculation change, strict M5 signals and the
-- every-minute background evaluator preserved unchanged).
-- On v13.17.6? Run upgrade-v13.17.7.sql, then
-- upgrade-v13.17.8.sql.
-- On v13.17.5? Run upgrade-v13.17.6.sql, upgrade-v13.17.7.sql,
-- then upgrade-v13.17.8.sql.
-- On v13.17.3? Run upgrade-v13.17.4.sql, upgrade-v13.17.6.sql,
-- then upgrade-v13.17.7.sql, then upgrade-v13.17.8.sql.
-- On v13.17.2? Run upgrade-v13.17.3.sql, upgrade-v13.17.4.sql,
-- upgrade-v13.17.6.sql, upgrade-v13.17.7.sql, then
-- upgrade-v13.17.8.sql.
-- On v13.17.0/v13.17.1? Run upgrade-v13.17.2.sql, then
-- upgrade-v13.17.3.sql, upgrade-v13.17.4.sql,
-- upgrade-v13.17.6.sql, upgrade-v13.17.7.sql and
-- upgrade-v13.17.8.sql.
-- On v13.16.1? Run upgrade-v13.17.0.sql, upgrade-v13.17.2.sql,
-- upgrade-v13.17.3.sql, upgrade-v13.17.4.sql,
-- upgrade-v13.17.6.sql, upgrade-v13.17.7.sql, then
-- upgrade-v13.17.8.sql.
-- On v13.16.0? Run upgrade-v13.16.1.sql, upgrade-v13.17.0.sql,
-- upgrade-v13.17.2.sql, upgrade-v13.17.3.sql,
-- upgrade-v13.17.4.sql, upgrade-v13.17.6.sql,
-- upgrade-v13.17.7.sql, then upgrade-v13.17.8.sql.
-- On v13.15.3? Run upgrade-v13.16.0.sql, upgrade-v13.16.1.sql,
-- upgrade-v13.17.0.sql, upgrade-v13.17.2.sql,
-- upgrade-v13.17.3.sql, upgrade-v13.17.4.sql,
-- upgrade-v13.17.6.sql, upgrade-v13.17.7.sql, then
-- upgrade-v13.17.8.sql.
-- On v13.15.1? Run upgrade-v13.15.2.sql, then
-- upgrade-v13.15.3.sql (and finish
-- BACKGROUND-EVALUATOR-SETUP-v13.15.3.md: Edge secret
-- MARKET_CRON_SECRET + Vault secrets by name, no values in SQL).
-- On v13.15.0? Run upgrade-v13.15.1.sql, then
-- upgrade-v13.15.2.sql, then upgrade-v13.15.3.sql.
-- On v13.14.5/v13.14.6? Run upgrade-v13.15.0.sql, then
-- upgrade-v13.15.1.sql, upgrade-v13.15.2.sql and
-- upgrade-v13.15.3.sql (then VACUUM ANALYZE
-- public.market_candles as a separate query).
-- On v13.4.0? Use upgrade-v13.14.sql, then upgrade-v13.14.2.sql,
-- then upgrade-v13.14.3.sql, upgrade-v13.14.4.sql and
-- upgrade-v13.14.5.sql. On
-- v12.5.0? Run upgrade-v13.4.sql then upgrade-v13.5.sql, or just
-- upgrade.sql.
-- Older project? Use upgrade.sql (same body as this file, upgrade
-- instructions).
-- VERIFY JWT: OFF for market-prices ONLY (the publishable
-- sb_publishable_ key is not a JWT, so the platform check would
-- reject the pg_net background call; the function enforces the
-- internal-secret / approved-user gate itself). Every other
-- Edge Function keeps Verify JWT ON.
-- CLI users: supabase db push applies supabase/migrations/.
-- ============================================================================
"""

UPGRADE_HEADER = """-- ============================================================================
-- FinJournal OS (Supabase Edition) -- upgrade existing project to v13.17.8
-- ============================================================================
-- For an EXISTING project on any earlier version (this file contains
-- the full v11.1 body + every delta through v13.17.8, all
-- idempotent). Already on v13.17.7?
-- upgrade-v13.17.8.sql (delta only: Shopping Type + Category
-- define the item, grouped rows, -/+ quantity controls;
-- frontend-only version stamp) is enough;
-- running this full
-- file is also safe. NOTE: the Market deltas delete candles for
-- symbols other than XAUUSD/EURUSD, prune to the rolling
-- latest 300 candles per symbol/timeframe, and keep only strict
-- M5 signals (minimum 1:3 RR, confidence >= 70) in the shared
-- signal history -- shared Market data only, never user
-- financial records. Afterwards run
-- VACUUM ANALYZE public.market_candles; as a separate query.
--   1. Back up first: in the app, Settings -> Personal backup ->
--      export/download, and keep the file off the site.
--   2. Dashboard -> SQL Editor -> New query, paste this whole file, Run.
--      Expect "Success. No rows returned". Safe to run twice.
--   3. Verify:  select value from public.app_meta where key='schema_version';
--      -> 13.17.8
--      The earliest approved admin has become the Owner:
--        select email, role from public.profiles where role='owner';
--   4. Redeploy the admin-actions Edge Function from the
--      edge-functions/ single file (Verify JWT ON) so the Admin
--      module toggle knows the `shopping` flag. (Coming from before
--      v12.4.0, also redeploy delete-account and send-email.)
--   5. Upload the changed GitHub files, wait for the Pages deploy to go
--      green; the app updates itself, starts on Home, and shows
--      version 13.17.8 with the approved Reports design on
--      every page: one shared large box per major section
--      (Home, Finance all tabs, Budgets, Planning, Work
--      Hours, Shopping, Trading all tabs, Market, Market
--      Clock, AI, Guide, Settings, Admin, Reports and auth;
--      borderless figures/charts/tables inside, no separate
--      KPI boxes, no inner dividers or coloured side lines)
--      and the
--      chosen logo in the sidebar, sign-in/register,
--      Home, favicon/PWA icons and report header. Language
--      (English/Deutsch/فارسی) is chosen on the sign-in screen
--      or in Settings -> Profile and saved per user in
--      profiles.language. No Edge Function redeploy and no
--      secret changes are needed for v13.17.8 (the paste
--      bundles only carry the new version header; Verify JWT
--      stays OFF for market-prices only, ON for the rest).
--   6. Market signals + background evaluator (v13.15.3): strict
--      signals are M5 XAUUSD/EURUSD only, minimum 1:3 RR,
--      confidence >= 70, kill zone + HTF alignment + sweep +
--      displacement + FVG/OB, 2-hour cooldown, one open per
--      symbol/direction; other timeframes are analysis only and
--      are never recorded or notified. Follow
--      BACKGROUND-EVALUATOR-SETUP-v13.15.3.md (enable pg_cron +
--      pg_net, Edge secret MARKET_CRON_SECRET, Vault secrets
--      market_cron_secret / market_edge_function_url /
--      market_supabase_anon_key by name, redeploy market-prices
--      with Verify JWT OFF for market-prices only -- the
--      publishable sb_publishable_ key is not a JWT; the function
--      enforces the internal-secret / approved-user gate itself;
--      every other function keeps Verify JWT ON). No secret
--      values in SQL or GitHub. An existing v13.15.2 cron job,
--      background tables and secret setup are preserved as-is.
-- v13.14.0: Shopping items gain editable type/subtype (with the
--      existing category; sensible defaults, custom values kept),
--      and lists can be reusable templates (is_template): save a
--      list as a template, create a fresh unchecked list from a
--      template, duplicate any list, reset (uncheck all) a list.
--      Existing lists/items are preserved; still no prices.
-- v13.4.0: Shopping list / checklist module -- per-user
-- shopping_lists (name/date/store) + shopping_items (name, quantity,
-- unit, category, note, checked; no prices), owner-only RLS, the
-- `shopping` module flag defaulting on and switchable per user in
-- Admin, included in reports and personal backup/restore.
-- v12.5.0: user_storage_stats() also returns per-user record counts
-- and backup count/last-backup (counts only, staff stay blind to row
-- contents), and trading_accounts.account_type accepts real, demo,
-- cent, standard, ecn, prop, other.
-- v12.4.0 adds five roles -- owner (exactly one, cannot be blocked,
-- demoted, restricted or deleted by admins; ownership moves only via
-- the password-confirmed Transfer ownership action), admin, manager,
-- support (Support / Moderator, read-only staff) and user. Staff see
-- profiles/status and aggregate counts only; RLS stays on every table
-- and no staff role can read other users' financial data.
-- ============================================================================
"""

(ROOT / "setup.sql").write_text(SETUP_HEADER + BODY)
(ROOT / "upgrade.sql").write_text(UPGRADE_HEADER + BODY)
(ROOT / "upgrade-v12.4.sql").write_text(V124)
(ROOT / "upgrade-v12.5.sql").write_text(V125)
(ROOT / "upgrade-v13.4.sql").write_text(V134)
(ROOT / "upgrade-v13.5.sql").write_text(V135)
(ROOT / "upgrade-v13.14.sql").write_text(V1314)
(ROOT / "upgrade-v13.14.2.sql").write_text(V13142)
(ROOT / "upgrade-v13.14.3.sql").write_text(V13143)
(ROOT / "upgrade-v13.14.4.sql").write_text(V13144)
(ROOT / "upgrade-v13.14.5.sql").write_text(V13145)
(ROOT / "upgrade-v13.15.0.sql").write_text(V13150)
(ROOT / "upgrade-v13.15.1.sql").write_text(V13151)
(ROOT / "upgrade-v13.15.2.sql").write_text(V13152)
(ROOT / "upgrade-v13.15.3.sql").write_text(V13153)
(ROOT / "upgrade-v13.16.0.sql").write_text(V13160)
(ROOT / "upgrade-v13.16.1.sql").write_text(V13161)
(ROOT / "upgrade-v13.17.0.sql").write_text(V13170)
(ROOT / "upgrade-v13.17.1.sql").write_text(V13171)
(ROOT / "upgrade-v13.17.2.sql").write_text(V13172)
(ROOT / "upgrade-v13.17.3.sql").write_text(V13173)
(ROOT / "upgrade-v13.17.4.sql").write_text(V13174)
(ROOT / "upgrade-v13.17.5.sql").write_text(V13175)
(ROOT / "upgrade-v13.17.6.sql").write_text(V13176)
(ROOT / "upgrade-v13.17.7.sql").write_text(V13177)
(ROOT / "upgrade-v13.17.8.sql").write_text(V13178)
print("wrote setup.sql, upgrade.sql from", len(BODY),
      "byte body; upgrade-v12.4.sql =", len(V124), "byte 0007 delta;",
      "upgrade-v12.5.sql =", len(V125), "byte 0008 delta;",
      "upgrade-v13.4.sql =", len(V134), "byte 0009 delta;",
      "upgrade-v13.5.sql =", len(V135), "byte 0010 delta")
