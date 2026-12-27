-- ============================================================================
-- FinJournal OS (Supabase Edition) -- upgrade existing project to v14.5.0
-- ============================================================================
-- For an EXISTING project on any earlier version (this file contains
-- the full v11.1 body + every delta through v14.5.0, all
-- idempotent). Already on v14.3.0? upgrade-v14.5.0.sql alone
-- is enough. On v13.21.0, run upgrade-v14.3.0.sql before it. On v13.20.3, run upgrade-v13.21.0.sql before it. On v13.18.1, run upgrade-v13.20.3.sql before it. Coming from an older version by single deltas, run
-- it last. Already on v13.18.0? upgrade-v13.18.1.sql
-- (version stamp only) is enough. Already on v13.17.7,
-- v13.17.8 or v13.17.9? upgrade-v13.18.0.sql then
-- upgrade-v13.18.1.sql (delta only: Market details only for
-- exactly 10 symbols; unschedules the background-evaluator
-- cron job and drops the market-only candle/signal/
-- notification/background tables and RPCs) is enough; running
-- this full file is also safe. NOTE: stored Market candles,
-- signal history, notification preferences/subscriptions and
-- background run logs are permanently deleted -- shared Market
-- data only, never user financial or trading-journal records.
--   1. Back up first: in the app, Settings -> Personal backup ->
--      export/download, and keep the file off the site.
--   2. Dashboard -> SQL Editor -> New query, paste this whole file, Run.
--      Expect "Success. No rows returned". Safe to run twice.
--   3. Verify:  select value from public.app_meta where key='schema_version';
--      -> 14.5.0
--      The earliest approved admin has become the Owner:
--        select email, role from public.profiles where role='owner';
--   4. Redeploy the admin-actions Edge Function from the
--      edge-functions/ single file (Verify JWT ON) so the Admin
--      module toggle knows the `shopping` flag. (Coming from before
--      v12.4.0, also redeploy delete-account and send-email.)
--   5. Upload the changed GitHub files, wait for the Pages deploy to go
--      green; the app updates itself, starts on Home, and shows
--      version 13.18.1 with the approved Reports design on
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
--      profiles.language.
--   6. Market details only (v13.18.0, USOIL/timezone fixes
--      in v13.18.1): redeploy ONLY the
--      market-prices Edge Function from the paste bundle
--      (exactly 10 symbols, read-only IG snapshot, 1.5s shared
--      cache for 2s live ticks, labelled public fallback;
--      Verify JWT OFF for market-prices only, ON for the rest;
--      IG_* secrets unchanged, no secret values in SQL or
--      GitHub). The other paste bundles only carry the new
--      version header. TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID /
--      MARKET_CRON_SECRET are no longer read and may be deleted
--      from Edge Function Secrets / Vault by the owner.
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
-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v11.1.0 schema (matches Ubuntu v11.1.0)
-- ============================================================================
-- This ONE idempotent body is used verbatim for:
--   * setup.sql    (fresh install, empty Supabase project)
--   * upgrade.sql  (existing project where the old setup.sql already ran)
--   * supabase/migrations/0005_v11_1.sql (CLI users; run after 0001-0004,
--     or on its own -- it creates every table if missing)
-- Safe to run twice. It never drops tables/columns and never deletes data.
-- The only destructive-looking statements replace outdated CHECK constraints
-- with wider v11.1 ones (after backfilling legacy values) and recreate
-- RLS/storage policies with the current definitions.
--
-- Privacy model (non-negotiable):
--   * RLS is enabled on EVERY table.
--   * User data tables: owner-only (auth.uid() = user_id) AND the owner must
--     be status='approved'. Admins get NO policy on financial tables, so an
--     admin cannot read another user's finances, trades, files or backups.
--   * profiles: own row read/update; admins may READ all profiles (account
--     management only). Role/status/modules can only change via Edge
--     Functions (service role) or the SQL Editor -- enforced by trigger.
--   * audit_log: append own entries; admins read (actions/metadata only --
--     never put financial record contents in details).
--   * Storage: private buckets, objects only under the owner's <user_id>/
--     folder, approved users only.
--   * Cross-user foreign keys are rejected by trigger: a row can never
--     reference another user's account/category/trade/etc., even though
--     plain FK checks would bypass RLS.
-- The service_role key bypasses RLS by design; it must only ever live in
-- Edge Functions, never in the browser/GitHub.
-- ============================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Helper: maintain updated_at
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ===========================================================================
-- 1. Base tables (created only if missing; v11.1 columns are added in §3,
--    so fresh installs and upgrades converge on exactly the same shape)
-- ===========================================================================

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  name text,
  role text not null default 'user' check (role in ('admin', 'user')),
  -- unverified (email code not entered) | pending (verified, awaiting admin)
  -- | approved | rejected | blocked
  status text not null default 'unverified'
    check (status in ('unverified', 'pending', 'approved', 'rejected', 'blocked')),
  modules jsonb not null default
    '{"finance": true, "budgets": true, "planning": true, "work": true, "trading": true, "ai": true, "reports": true}'::jsonb,
  base_currency text not null default 'EUR',
  timezone text not null default 'Europe/Berlin',
  last_seen_at timestamptz,
  current_page text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text,
  kind text,                       -- bank | cash | wallet | ... (Ubuntu: type)
  currency text not null default 'EUR',
  opening_balance numeric not null default 0,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.transaction_types (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text,
  system_key text,                 -- income|expenses|saving|debt|transfer|null
  archived boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists transaction_types_user_system_key_uidx
  on public.transaction_types (user_id, system_key)
  where system_key is not null;

create table if not exists public.subtypes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  type_id uuid not null references public.transaction_types (id) on delete cascade,
  name text,
  default_direction text check (default_direction in ('receive', 'payment')),
  archived boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  subtype_id uuid references public.subtypes (id) on delete set null,
  name text,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text,
  target_amount numeric check (target_amount >= 0),
  currency text not null default 'EUR',
  deadline date,                   -- Ubuntu: target_date
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.debts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text,
  counterparty text,
  kind text check (kind in ('owe', 'owed')),   -- legacy; see direction (§3)
  amount numeric check (amount >= 0),
  currency text not null default 'EUR',
  due_date date,
  status text not null default 'open',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  account_id uuid not null references public.accounts (id),
  type_id uuid references public.transaction_types (id) on delete set null,
  subtype_id uuid references public.subtypes (id) on delete set null,
  category_id uuid references public.categories (id) on delete set null,
  goal_id uuid references public.goals (id) on delete set null,
  debt_id uuid references public.debts (id) on delete set null,
  amount numeric not null check (amount > 0),
  currency text not null default 'EUR',
  direction text not null default 'payment' check (direction in ('receive', 'payment')),
  occurred_on date not null default current_date,   -- Ubuntu: date
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.transfers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  from_account_id uuid not null references public.accounts (id),
  to_account_id uuid not null references public.accounts (id),
  from_amount numeric not null check (from_amount > 0),  -- Ubuntu: amount
  to_amount numeric check (to_amount > 0),   -- null = same amount arrives
  rate numeric check (rate > 0),            -- Ubuntu: exchange_rate
  occurred_on date not null default current_date,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (from_account_id <> to_account_id)
);

create table if not exists public.budgets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text,
  kind text,
  period_type text,                -- month | year | custom
  period_start date,
  period_end date,
  amount numeric check (amount >= 0),       -- Ubuntu: planned_amount
  currency text not null default 'EUR',
  type_id uuid references public.transaction_types (id) on delete set null,
  subtype_id uuid references public.subtypes (id) on delete set null,
  category_id uuid references public.categories (id) on delete set null,
  account_id uuid references public.accounts (id) on delete set null,
  goal_id uuid references public.goals (id) on delete set null,
  debt_id uuid references public.debts (id) on delete set null,
  alert_threshold numeric not null default 80 check (alert_threshold >= 0),
  max_risk_percent numeric check (max_risk_percent >= 0),
  daily_loss_limit numeric check (daily_loss_limit >= 0),
  weekly_loss_limit numeric check (weekly_loss_limit >= 0),
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (period_end is null or period_start is null or period_end >= period_start)
);

create table if not exists public.plans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text,                       -- Ubuntu: title
  kind text,
  period_type text,
  period_start date,
  period_end date,
  planned_amount numeric check (planned_amount >= 0),
  currency text not null default 'EUR',
  type_id uuid references public.transaction_types (id) on delete set null,
  subtype_id uuid references public.subtypes (id) on delete set null,
  category_id uuid references public.categories (id) on delete set null,
  account_id uuid references public.accounts (id) on delete set null,
  goal_id uuid references public.goals (id) on delete set null,
  debt_id uuid references public.debts (id) on delete set null,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (period_end is null or period_start is null or period_end >= period_start)
);

-- Ubuntu: plan_transaction_links. Linked transactions determine a plan's
-- actual amount (v11.1); unlinked plans fall back to category/type actuals
-- in the frontend, exactly as on Ubuntu.
create table if not exists public.plan_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  plan_id uuid not null references public.plans (id) on delete cascade,
  transaction_id uuid not null references public.transactions (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (plan_id, transaction_id)
);

create table if not exists public.work_settings (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  contract_hours_week numeric not null default 40 check (contract_hours_week >= 0),
  hourly_wage numeric check (hourly_wage >= 0),
  currency text not null default 'EUR',     -- Ubuntu: wage_currency
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.work_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  work_date date not null default current_date,   -- Ubuntu: date
  start_time time,
  end_time time,
  break_minutes integer not null default 0 check (break_minutes >= 0),
  kind text not null default 'work',   -- Ubuntu: entry_type (see check in §5)
  absence_type text,
  shift_name text,
  workplace text,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Manual trading journal only. No broker/MetaTrader connection, no stored
-- trading password, no sync -- exactly as Ubuntu v9+.
create table if not exists public.trades (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  instrument text,
  direction text,                  -- buy | sell (legacy long/short backfilled)
  status text not null default 'closed',  -- pending|open|closed|cancelled
  opened_at timestamptz,
  closed_at timestamptz,
  entry_price numeric check (entry_price >= 0),
  exit_price numeric check (exit_price >= 0),
  stop_loss numeric check (stop_loss >= 0),
  take_profit numeric check (take_profit >= 0),
  lot_size numeric check (lot_size > 0),
  risk_amount numeric check (risk_amount >= 0),
  risk_percent numeric check (risk_percent >= 0),
  pnl numeric,                     -- Ubuntu: profit_loss
  currency text not null default 'USD',
  strategy text,
  session text,
  notes text,
  emotion_before text,
  emotion_during text,
  emotion_after text,
  mistakes text,
  lessons text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (closed_at is null or opened_at is null or closed_at >= opened_at)
);

create table if not exists public.trade_attachments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  trade_id uuid not null references public.trades (id) on delete cascade,
  storage_path text,   -- <user_id>/<trade_id>/<file> in trade-attachments bucket
  file_name text,      -- Ubuntu: filename (original display name)
  content_type text,
  size_bytes bigint check (size_bytes >= 0),
  caption text,
  label text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Dated FX rates. Convention: 1 base_currency = rate quote_currency
-- (e.g. base EUR, quote USD, rate 1.0867). Ubuntu names: currency =
-- quote_currency. Amounts without a dated rate are excluded from base
-- totals by the frontend with a warning, never converted 1:1.
create table if not exists public.exchange_rates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  base_currency text not null,
  quote_currency text not null,
  rate numeric not null check (rate > 0),
  rate_date date not null default current_date,   -- Ubuntu: date
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, base_currency, quote_currency, rate_date)
);

create table if not exists public.audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles (id) on delete set null,
  action text not null,
  details jsonb,
  created_at timestamptz not null default now()
);

-- Personal backup metadata; files live in the personal-backups bucket
-- under <user_id>/... paths. There is no whole-server backup on Supabase;
-- project-level backups are Supabase's (Dashboard -> Database -> Backups).
create table if not exists public.personal_backups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  file_name text,
  storage_path text,
  label text,
  size_bytes bigint check (size_bytes >= 0),
  counts jsonb,
  source text,
  created_at timestamptz not null default now()
);

-- ===========================================================================
-- 2. New v11.1 tables (trading accounts/movements/symbols, user settings)
-- ===========================================================================

-- Manually recorded broker/trading account (Ubuntu v9.1). Journal record
-- only: account_number is text for display, never used to connect anywhere.
-- Balance = initial_balance + cash movements + closed-trade pnl;
-- equity = balance + open trades' open_pnl (computed in the frontend).
create table if not exists public.trading_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  broker_name text not null default '',
  account_number text not null default '',
  account_type text not null default 'real'
    check (account_type in ('real', 'demo', 'cent', 'standard', 'ecn', 'prop', 'other')),
  platform text not null default '',
  server_name text not null default '',
  currency text not null default 'USD',
  leverage integer not null default 100 check (leverage > 0),
  initial_balance numeric not null default 0,
  notes text not null default '',
  is_default boolean not null default false,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One manual cash movement. amount is positive for every kind except
-- 'adjustment', whose amount is signed.
create table if not exists public.trading_cash_movements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  trading_account_id uuid not null
    references public.trading_accounts (id) on delete cascade,
  kind text not null default 'deposit'
    check (kind in ('deposit', 'withdrawal', 'bonus', 'fee', 'adjustment')),
  amount numeric not null,
  occurred_on date not null default current_date,   -- Ubuntu: date
  note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Per-user instrument specification (Ubuntu v9.2). Automatic risk =
-- |entry - stop_loss| / pip_size * pip_value_per_lot * lot_size.
-- pip_value_per_lot is nullable: unknown instruments get no invented risk.
-- name_normalized (upper-case alphanumerics) is unique per user, so
-- "eur/usd" and "EURUSD" cannot both exist. Deleting a symbol unlinks its
-- trades (SET NULL), never deletes journal history.
create table if not exists public.trading_symbols (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null,
  name_normalized text generated always as
    (upper(regexp_replace(name, '[^A-Za-z0-9]', '', 'g'))) stored,
  contract_size numeric not null default 100000 check (contract_size > 0),
  pip_size numeric not null default 0.0001 check (pip_size > 0),
  pip_value_per_lot numeric check (pip_value_per_lot is null or pip_value_per_lot >= 0),
  digits integer not null default 5 check (digits >= 0 and digits <= 10),
  currency text not null default 'USD',
  archived boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, name_normalized)
);

-- Free-form per-user app settings (dashboard/report/AI preferences).
-- Base currency, timezone and module access stay on profiles, matching
-- Ubuntu's user row. Never store API keys or passwords in settings:
-- the AI user key is sent per-request to the Edge Function, not stored.
create table if not exists public.user_settings (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  settings jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Schema version marker the frontend/admin panel can read (no user data).
create table if not exists public.app_meta (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

insert into public.app_meta (key, value)
values ('schema_version', '11.1.0')
on conflict (key) do update set value = excluded.value, updated_at = now();

-- ===========================================================================
-- 3. v11.1 columns on existing tables (additive only; existing data kept)
-- ===========================================================================

alter table public.profiles
  add column if not exists approved_at timestamptz,
  add column if not exists approved_by uuid references public.profiles (id) on delete set null;

alter table public.accounts
  add column if not exists color text not null default '#6366f1',
  add column if not exists icon text not null default '',
  add column if not exists notes text not null default '',
  add column if not exists sort_order integer not null default 0,
  add column if not exists is_default boolean not null default false;

alter table public.transaction_types
  add column if not exists color text not null default '#6366f1',
  add column if not exists icon text not null default '',
  add column if not exists is_system boolean not null default false;

alter table public.subtypes
  add column if not exists system_key text,
  add column if not exists color text not null default '#6366f1',
  add column if not exists icon text not null default '',
  add column if not exists is_system boolean not null default false;

alter table public.categories
  add column if not exists parent_id uuid references public.categories (id) on delete set null,
  add column if not exists type_key text,  -- legacy slug: income|expense|saving|debt|transfer
  add column if not exists color text not null default '#6366f1',
  add column if not exists icon text not null default '',
  add column if not exists sort_order integer not null default 0;

alter table public.goals
  add column if not exists current_amount numeric not null default 0,
  add column if not exists notes text not null default '',
  add column if not exists color text not null default '#6366f1',
  add column if not exists icon text not null default '',
  add column if not exists archived boolean not null default false;

-- Ubuntu debt model (v7.1): direction owed_by_me|owed_to_me, paid_amount is
-- settled so far, account_id/start_date/opening_transaction_id record where
-- the borrowed/lent money moved; record_only debts move no account money.
alter table public.debts
  add column if not exists direction text,
  add column if not exists paid_amount numeric not null default 0 check (paid_amount >= 0),
  add column if not exists notes text not null default '',
  add column if not exists account_id uuid references public.accounts (id) on delete set null,
  add column if not exists start_date date,
  add column if not exists record_only boolean not null default false,
  add column if not exists opening_transaction_id uuid;

alter table public.transactions
  add column if not exists description text not null default '',
  add column if not exists notes text not null default '',
  add column if not exists type_key text,  -- legacy slug kept in sync by frontend
  -- '' ordinary | 'opening' debt money moved (does not settle) |
  -- 'settlement' repayment. One debt-movement definition (v11.1): received,
  -- paid and net are reported separately, never negative in charts.
  add column if not exists debt_event text not null default '';

alter table public.transfers
  add column if not exists category_id uuid references public.categories (id) on delete set null,
  add column if not exists fee numeric not null default 0 check (fee >= 0),
  add column if not exists description text not null default '';

alter table public.budgets
  add column if not exists month text,     -- 'YYYY-MM' anchor (Ubuntu)
  add column if not exists year integer,
  add column if not exists notes text not null default '',
  add column if not exists capital_amount numeric check (capital_amount is null or capital_amount >= 0);

alter table public.plans
  add column if not exists month text,
  add column if not exists year integer,
  add column if not exists notes text not null default '';

alter table public.work_settings
  add column if not exists contract_hours_month numeric not null default 173.33
    check (contract_hours_month >= 0),
  add column if not exists daily_overtime_threshold_hours numeric not null default 8
    check (daily_overtime_threshold_hours >= 0);

alter table public.work_entries
  add column if not exists paid boolean not null default true;

-- Ubuntu v9.1/v9.2 trade lifecycle: six order types, pending/open/closed/
-- cancelled, result + close_reason, MAE/MFE, commission/swap, floating
-- open_pnl, symbol + trading-account links, risk/session automation flags.
alter table public.trades
  add column if not exists trading_account_id uuid
    references public.trading_accounts (id) on delete set null,
  add column if not exists symbol_id uuid
    references public.trading_symbols (id) on delete set null,
  add column if not exists order_type text,
  add column if not exists result text,
  add column if not exists close_reason text,
  add column if not exists mae numeric check (mae is null or mae >= 0),
  add column if not exists mfe numeric check (mfe is null or mfe >= 0),
  add column if not exists commission numeric,
  add column if not exists swap numeric,
  add column if not exists open_pnl numeric,       -- Ubuntu: open_profit_loss
  add column if not exists close_session text,
  add column if not exists risk_auto boolean not null default true,
  add column if not exists session_auto boolean not null default true,
  add column if not exists emotions text not null default '',
  add column if not exists source text not null default 'manual';

alter table public.exchange_rates
  add column if not exists note text not null default '';

alter table public.audit_log
  add column if not exists actor_email text,
  add column if not exists target_user_id uuid references public.profiles (id) on delete set null;

alter table public.personal_backups
  add column if not exists app_version text,
  add column if not exists checksum text,
  add column if not exists updated_at timestamptz not null default now();

-- Relax NOT NULLs that Ubuntu does not have (older Supabase shape required
-- them; v11.1 allows uncategorised/legacy rows instead of failing writes).
alter table public.categories alter column subtype_id drop not null;
alter table public.transactions alter column type_id drop not null;
alter table public.transactions alter column subtype_id drop not null;
alter table public.transfers alter column to_amount drop not null;
alter table public.profiles alter column status set default 'unverified';

-- debts.opening_transaction_id -> transactions (added late: circular FK).
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'debts_opening_transaction_fk'
      and conrelid = 'public.debts'::regclass
  ) then
    alter table public.debts
      add constraint debts_opening_transaction_fk
      foreign key (opening_transaction_id)
      references public.transactions (id) on delete set null;
  end if;
end;
$$;

-- ===========================================================================
-- 4. Backfills from legacy values (idempotent; only fills empty fields)
-- ===========================================================================
-- Drop the narrow pre-v11.1 checks first, or backfilling long->buy etc.
-- would violate them. Wider replacements are added in section 5.
alter table public.trades drop constraint if exists trades_direction_check;
alter table public.trades drop constraint if exists trades_status_check;
alter table public.work_entries drop constraint if exists work_entries_kind_check;

update public.debts
   set direction = case kind when 'owed' then 'owed_to_me' else 'owed_by_me' end
 where direction is null;

update public.trades set direction = 'buy'  where direction = 'long';
update public.trades set direction = 'sell' where direction = 'short';
update public.trades set status = 'pending' where status = 'planned';
update public.trades
   set order_type = case when direction = 'sell' then 'sell' else 'buy' end
 where order_type is null;
update public.trades
   set result = case
                  when status = 'cancelled' then 'cancel'
                  when status = 'closed' and pnl > 0 then 'win'
                  when status = 'closed' and pnl < 0 then 'loss'
                  when status = 'closed' and pnl = 0 then 'break_even'
                  else result
                end
 where result is null and status in ('closed', 'cancelled');

update public.transaction_types set is_system = true
 where system_key is not null and not is_system;

update public.subtypes s
   set system_key = v.system_key, is_system = true
  from public.transaction_types t,
       (values
         ('income',   'Fixed',             'fixed'),
         ('income',   'Variable',          'variable'),
         ('expenses', 'Needed',            'needed'),
         ('expenses', 'Wanted',            'wanted'),
         ('saving',   'Fixed',             'fixed'),
         ('saving',   'Variable',          'variable'),
         ('debt',     'Debt I Owe',        'debt_i_owe'),
         ('debt',     'Debt Owed To Me',   'debt_owed_to_me'),
         ('transfer', 'Internal Transfer', 'internal_transfer')
       ) as v(type_key, subtype_name, system_key)
 where s.type_id = t.id
   and t.system_key = v.type_key
   and s.name = v.subtype_name
   and s.system_key is null;

update public.categories c
   set type_key = case t.system_key when 'expenses' then 'expense' else t.system_key end
  from public.subtypes s
  join public.transaction_types t on t.id = s.type_id
 where c.subtype_id = s.id and c.type_key is null;

update public.budgets
   set month = to_char(period_start, 'YYYY-MM')
 where month is null and period_start is not null;
update public.plans
   set month = to_char(period_start, 'YYYY-MM')
 where month is null and period_start is not null;

-- ===========================================================================
-- 5. Widened CHECK constraints + indexes
-- ===========================================================================

do $$
declare
  c record;
begin
  for c in
    select * from (values
      ('debts', 'debts_direction_v111_check',
       'direction is null or direction in (''owed_by_me'', ''owed_to_me'')'),
      ('transactions', 'transactions_debt_event_v111_check',
       'debt_event in ('''', ''opening'', ''settlement'')'),
      ('trades', 'trades_direction_v111_check',
       'direction is null or direction in (''buy'', ''sell'')'),
      ('trades', 'trades_status_v111_check',
       'status in (''pending'', ''open'', ''closed'', ''cancelled'')'),
      ('trades', 'trades_order_type_v111_check',
       'order_type is null or order_type in (''buy'', ''buy_limit'', ''buy_stop'', ''sell'', ''sell_limit'', ''sell_stop'')'),
      ('trades', 'trades_result_v111_check',
       'result is null or result in (''win'', ''loss'', ''break_even'', ''cancel'')'),
      ('trades', 'trades_close_reason_v111_check',
       'close_reason is null or close_reason in (''take_profit'', ''stop_loss'', ''manual_close'')'),
      -- Ubuntu entry types plus the legacy Supabase shift/holiday/absence.
      ('work_entries', 'work_entries_kind_v111_check',
       'kind in (''work'', ''shift'', ''holiday'', ''absence'', ''holiday_public'', ''holiday_personal'', ''absence_sick'', ''absence_vacation'', ''absence_unpaid'', ''absence_other'')'),
      ('budgets', 'budgets_month_v111_check',
       'month is null or month ~ ''^[0-9]{4}-[0-9]{2}$'''),
      ('plans', 'plans_month_v111_check',
       'month is null or month ~ ''^[0-9]{4}-[0-9]{2}$''')
    ) as v(tbl, conname, expr)
  loop
    if not exists (
      select 1 from pg_constraint
      where conname = c.conname
        and conrelid = ('public.' || c.tbl)::regclass
    ) then
      execute format('alter table public.%I add constraint %I check (%s)',
                     c.tbl, c.conname, c.expr);
    end if;
  end loop;
end;
$$;

-- system_key repeats across types (income/fixed, saving/fixed), so
-- uniqueness is per type, matching Ubuntu.
create unique index if not exists subtypes_type_system_key_uidx
  on public.subtypes (type_id, system_key)
  where system_key is not null;

create index if not exists profiles_status_idx on public.profiles (status);
create index if not exists profiles_role_status_idx on public.profiles (role, status);
create index if not exists accounts_user_idx on public.accounts (user_id, sort_order);
create index if not exists transaction_types_user_idx on public.transaction_types (user_id, sort_order);
create index if not exists subtypes_user_idx on public.subtypes (user_id);
create index if not exists subtypes_type_idx on public.subtypes (type_id, sort_order);
create index if not exists categories_user_idx on public.categories (user_id);
create index if not exists categories_subtype_idx on public.categories (subtype_id);
create index if not exists categories_parent_idx on public.categories (parent_id);
create index if not exists goals_user_idx on public.goals (user_id);
create index if not exists goals_user_deadline_idx on public.goals (user_id, deadline);
create index if not exists debts_user_idx on public.debts (user_id);
create index if not exists debts_user_due_idx on public.debts (user_id, due_date);
create index if not exists transactions_user_date_idx on public.transactions (user_id, occurred_on desc);
create index if not exists transactions_account_idx on public.transactions (account_id, occurred_on desc);
create index if not exists transactions_type_idx on public.transactions (type_id);
create index if not exists transactions_subtype_idx on public.transactions (subtype_id);
create index if not exists transactions_category_idx on public.transactions (category_id);
create index if not exists transactions_goal_idx on public.transactions (goal_id);
create index if not exists transactions_debt_idx on public.transactions (debt_id);
create index if not exists transfers_user_date_idx on public.transfers (user_id, occurred_on desc);
create index if not exists transfers_from_account_idx on public.transfers (from_account_id);
create index if not exists transfers_to_account_idx on public.transfers (to_account_id);
create index if not exists budgets_user_period_idx on public.budgets (user_id, period_start, period_end);
create index if not exists budgets_user_month_idx on public.budgets (user_id, month);
create index if not exists plans_user_period_idx on public.plans (user_id, period_start, period_end);
create index if not exists plans_user_month_idx on public.plans (user_id, month);
create index if not exists plan_links_user_idx on public.plan_links (user_id);
create index if not exists plan_links_plan_idx on public.plan_links (plan_id);
create index if not exists plan_links_transaction_idx on public.plan_links (transaction_id);
create index if not exists work_entries_user_date_idx on public.work_entries (user_id, work_date desc);
create index if not exists trades_user_opened_idx on public.trades (user_id, opened_at desc);
create index if not exists trades_user_status_idx on public.trades (user_id, status);
create index if not exists trades_user_account_idx on public.trades (user_id, trading_account_id);
create index if not exists trades_user_order_type_idx on public.trades (user_id, order_type);
create index if not exists trades_user_symbol_idx on public.trades (user_id, symbol_id);
create index if not exists trade_attachments_user_idx on public.trade_attachments (user_id);
create index if not exists trade_attachments_trade_idx on public.trade_attachments (trade_id);
create index if not exists exchange_rates_user_date_idx on public.exchange_rates (user_id, rate_date desc);
create index if not exists audit_log_created_idx on public.audit_log (created_at desc);
create index if not exists audit_log_actor_idx on public.audit_log (actor_id, created_at desc);
create index if not exists audit_log_action_idx on public.audit_log (action, created_at desc);
create index if not exists personal_backups_user_created_idx on public.personal_backups (user_id, created_at desc);
create index if not exists trading_accounts_user_idx on public.trading_accounts (user_id, is_default);
create index if not exists trading_movements_user_date_idx
  on public.trading_cash_movements (user_id, occurred_on desc);
create index if not exists trading_movements_account_date_idx
  on public.trading_cash_movements (trading_account_id, occurred_on desc);
create index if not exists trading_symbols_user_sort_idx
  on public.trading_symbols (user_id, sort_order);

-- updated_at triggers on every table that has updated_at.
do $$
declare
  t text;
begin
  foreach t in array array[
    'profiles', 'accounts', 'transaction_types', 'subtypes', 'categories',
    'goals', 'debts', 'transactions', 'transfers', 'budgets', 'plans',
    'plan_links', 'work_settings', 'work_entries', 'trades',
    'trade_attachments', 'exchange_rates', 'personal_backups',
    'trading_accounts', 'trading_cash_movements', 'trading_symbols',
    'user_settings', 'app_meta'
  ]
  loop
    execute format('drop trigger if exists set_updated_at on public.%I', t);
    execute format(
      'create trigger set_updated_at before update on public.%I '
      'for each row execute function public.set_updated_at()', t);
  end loop;
end;
$$;

-- ===========================================================================
-- 6. Helpers, seeding, auth triggers, audit, cross-user FK guard
-- ===========================================================================

-- Security definer so RLS policies/RPCs can check the caller without
-- recursing into profiles policies.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin' and status = 'approved'
  );
$$;

create or replace function public.is_approved()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and status = 'approved'
  );
$$;

revoke all on function public.is_admin() from public, anon;
revoke all on function public.is_approved() from public, anon;
grant execute on function public.is_admin() to authenticated, service_role;
grant execute on function public.is_approved() to authenticated, service_role;

-- Seed the exact Type/Subtype structure for one user (idempotent):
-- Income (Fixed, Variable), Expenses (Needed, Wanted), Saving (Fixed,
-- Variable), Debt (Debt I Owe, Debt Owed To Me), Transfer (Internal
-- Transfer). System rows are matched by system_key, so renaming a type or
-- subtype never breaks income/expense maths and re-seeding is a no-op.
create or replace function public.seed_user_types(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and auth.uid() <> p_user_id and not public.is_admin() then
    raise exception 'You can only seed your own transaction types.'
      using errcode = '42501';
  end if;

  insert into public.transaction_types
    (user_id, name, system_key, sort_order, is_system)
  select p_user_id, v.name, v.system_key, v.sort_order, true
  from (values
    ('Income',   'income',   1),
    ('Expenses', 'expenses', 2),
    ('Saving',   'saving',   3),
    ('Debt',     'debt',     4),
    ('Transfer', 'transfer', 5)
  ) as v(name, system_key, sort_order)
  on conflict (user_id, system_key) where system_key is not null do nothing;

  insert into public.subtypes
    (user_id, type_id, name, system_key, default_direction, sort_order, is_system)
  select p_user_id, t.id, v.subtype_name, v.system_key,
         v.default_direction, v.sort_order, true
  from (values
    ('income',   'Fixed',             'fixed',             'receive', 1),
    ('income',   'Variable',          'variable',          'receive', 2),
    ('expenses', 'Needed',            'needed',            'payment', 1),
    ('expenses', 'Wanted',            'wanted',            'payment', 2),
    ('saving',   'Fixed',             'fixed',             'payment', 1),
    ('saving',   'Variable',          'variable',          'payment', 2),
    ('debt',     'Debt I Owe',        'debt_i_owe',        'payment', 1),
    ('debt',     'Debt Owed To Me',   'debt_owed_to_me',   'receive', 2),
    ('transfer', 'Internal Transfer', 'internal_transfer', 'payment', 1)
  ) as v(type_key, subtype_name, system_key, default_direction, sort_order)
  join public.transaction_types t
    on t.user_id = p_user_id and t.system_key = v.type_key
  on conflict (type_id, system_key) where system_key is not null do nothing;
end;
$$;

-- Seed Ubuntu's default trading symbols for one user (idempotent, matched
-- by normalized name). Pip values for JPY/CAD/CHF pairs are editable USD
-- approximations, exactly as on Ubuntu; contract sizes are broker-dependent.
create or replace function public.seed_user_symbols(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and auth.uid() <> p_user_id and not public.is_admin() then
    raise exception 'You can only seed your own trading symbols.'
      using errcode = '42501';
  end if;

  insert into public.trading_symbols
    (user_id, name, contract_size, pip_size, pip_value_per_lot, digits,
     currency, sort_order)
  select p_user_id, v.name, v.contract_size, v.pip_size,
         v.pip_value_per_lot, v.digits, 'USD', v.sort_order
  from (values
    ('XAUUSD',     100,    0.1,    10,   2,  1),
    ('EURUSD',     100000, 0.0001, 10,   5,  2),
    ('GBPUSD',     100000, 0.0001, 10,   5,  3),
    ('USDJPY',     100000, 0.01,   6.67, 3,  4),
    ('GBPJPY',     100000, 0.01,   6.67, 3,  5),
    ('AUDUSD',     100000, 0.0001, 10,   5,  6),
    ('NZDUSD',     100000, 0.0001, 10,   5,  7),
    ('USDCAD',     100000, 0.0001, 7.35, 5,  8),
    ('USDCHF',     100000, 0.0001, 11.1, 5,  9),
    ('BTCUSD',     1,      1,      1,    2, 10),
    ('ETHUSD',     1,      0.1,    0.1,  2, 11),
    ('US30',       1,      1,      1,    2, 12),
    ('NAS100',     1,      1,      1,    2, 13),
    ('SPX500',     1,      0.1,    0.1,  2, 14)
  ) as v(name, contract_size, pip_size, pip_value_per_lot, digits, sort_order)
  on conflict (user_id, name_normalized) do nothing;
end;
$$;

revoke all on function public.seed_user_types(uuid) from public, anon;
revoke all on function public.seed_user_symbols(uuid) from public, anon;
grant execute on function public.seed_user_types(uuid) to authenticated, service_role;
grant execute on function public.seed_user_symbols(uuid) to authenticated, service_role;

-- New auth user -> profile (unverified, or pending if the email is already
-- confirmed) + seeded types/subtypes/symbols + empty settings row.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, name, status)
  values (
    new.id,
    new.email,
    coalesce(nullif(new.raw_user_meta_data ->> 'name', ''), new.email),
    case when new.email_confirmed_at is not null then 'pending'
         else 'unverified' end
  )
  on conflict (id) do nothing;

  perform public.seed_user_types(new.id);
  perform public.seed_user_symbols(new.id);
  insert into public.user_settings (user_id) values (new.id)
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Email confirmed (6-digit code entered) -> unverified becomes pending,
-- ready for admin approval. Approved/blocked/etc. are never touched.
create or replace function public.handle_email_confirmed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.email_confirmed_at is not null
     and old.email_confirmed_at is null then
    update public.profiles
       set status = 'pending'
     where id = new.id and status = 'unverified';
  end if;
  return new;
end;
$$;

drop trigger if exists on_auth_user_email_confirmed on auth.users;
create trigger on_auth_user_email_confirmed
  after update of email_confirmed_at on auth.users
  for each row execute function public.handle_email_confirmed();

-- Protect privileged profile columns. A signed-in user may update their own
-- name/base_currency/timezone/presence, never role/status/modules/
-- approved_*. An admin cannot change their OWN role/status/modules either
-- (self-lockout protection). Edge Functions (service_role) and the SQL
-- Editor (postgres) are trusted callers. Security invoker on purpose so
-- current_user is the real caller role.
create or replace function public.protect_profile_privileges()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.id is distinct from old.id then
    raise exception 'Profile id cannot be changed.' using errcode = '42501';
  end if;

  if current_user not in ('postgres', 'service_role', 'supabase_admin')
     and auth.uid() is not null
     and (new.role is distinct from old.role
          or new.status is distinct from old.status
          or new.modules is distinct from old.modules
          or new.approved_at is distinct from old.approved_at
          or new.approved_by is distinct from old.approved_by)
     and not (public.is_admin() and old.id <> auth.uid()) then
    raise exception 'Role, status and module access can only be changed by an administrator.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists protect_profile_privileges on public.profiles;
create trigger protect_profile_privileges
  before update on public.profiles
  for each row execute function public.protect_profile_privileges();

-- Audit every role/status/modules change, whoever made it (Edge Function,
-- admin, or SQL Editor). Details carry account metadata only, never
-- financial data. actor_email survives later account deletion.
create or replace function public.audit_profile_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.role is distinct from old.role
     or new.status is distinct from old.status
     or new.modules is distinct from old.modules then
    insert into public.audit_log (actor_id, actor_email, target_user_id, action, details)
    values (
      auth.uid(),
      coalesce((select email from public.profiles where id = auth.uid()),
               case when auth.uid() is null then 'sql-editor' end),
      new.id,
      'profile_updated',
      jsonb_build_object(
        'target_email', new.email,
        'old', jsonb_build_object('role', old.role, 'status', old.status,
                                  'modules', old.modules),
        'new', jsonb_build_object('role', new.role, 'status', new.status,
                                  'modules', new.modules)
      )
    );
  end if;
  return new;
end;
$$;

drop trigger if exists audit_profile_change on public.profiles;
create trigger audit_profile_change
  after update on public.profiles
  for each row execute function public.audit_profile_change();

-- Client-callable audit append (actor is always the caller). Use for
-- backup create/restore, report email, etc. Keep details free of
-- financial record contents.
create or replace function public.log_audit(p_action text, p_details jsonb default '{}'::jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in required.' using errcode = '42501';
  end if;
  insert into public.audit_log (actor_id, actor_email, action, details)
  values (
    auth.uid(),
    (select email from public.profiles where id = auth.uid()),
    left(coalesce(nullif(trim(p_action), ''), 'event'), 100),
    coalesce(p_details, '{}'::jsonb)
  );
end;
$$;

revoke all on function public.log_audit(text, jsonb) from public, anon;
grant execute on function public.log_audit(text, jsonb) to authenticated, service_role;

-- Cross-user FK guard: every referenced row must belong to the same user.
-- Arguments are (column, referenced_table) pairs. This closes the gap
-- where FK checks bypass RLS and a client could otherwise link its row
-- to another user's account/category/trade by guessing a UUID.
-- Note for backup restore: insert parent rows before children.
create or replace function public.enforce_same_user()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  i integer;
  col text;
  tbl text;
  ref uuid;
  owner uuid;
  row_json jsonb := to_jsonb(new);
begin
  for i in 0 .. (array_length(TG_ARGV, 1) / 2 - 1) loop
    col := TG_ARGV[i * 2];
    tbl := TG_ARGV[i * 2 + 1];
    ref := nullif(row_json ->> col, '')::uuid;
    if ref is not null then
      execute format('select user_id from public.%I where id = $1', tbl)
        into owner using ref;
      if owner is null or owner <> new.user_id then
        raise exception 'Referenced % does not belong to you.', tbl
          using errcode = '42501';
      end if;
    end if;
  end loop;
  return new;
end;
$$;

do $$
declare
  spec record;
begin
  for spec in
    select * from (values
      ('subtypes', 'type_id,transaction_types'),
      ('categories', 'subtype_id,subtypes,parent_id,categories'),
      ('debts', 'account_id,accounts,opening_transaction_id,transactions'),
      ('transactions', 'account_id,accounts,type_id,transaction_types,subtype_id,subtypes,category_id,categories,goal_id,goals,debt_id,debts'),
      ('transfers', 'from_account_id,accounts,to_account_id,accounts,category_id,categories'),
      ('budgets', 'type_id,transaction_types,subtype_id,subtypes,category_id,categories,account_id,accounts,goal_id,goals,debt_id,debts'),
      ('plans', 'type_id,transaction_types,subtype_id,subtypes,category_id,categories,account_id,accounts,goal_id,goals,debt_id,debts'),
      ('plan_links', 'plan_id,plans,transaction_id,transactions'),
      ('trades', 'trading_account_id,trading_accounts,symbol_id,trading_symbols'),
      ('trade_attachments', 'trade_id,trades'),
      ('trading_cash_movements', 'trading_account_id,trading_accounts')
    ) as v(tbl, args)
  loop
    execute format('drop trigger if exists enforce_same_user on public.%I', spec.tbl);
    execute format(
      'create trigger enforce_same_user before insert or update on public.%I '
      'for each row execute function public.enforce_same_user(%s)',
      spec.tbl,
      (select string_agg(quote_literal(a), ', ')
         from unnest(string_to_array(spec.args, ',')) as a));
  end loop;
end;
$$;

-- Backfill: profiles for auth users who registered before setup ran, then
-- seed types/symbols/settings for every profile that is missing them.
-- Existing profiles/data are otherwise untouched, so re-running is a no-op.
insert into public.profiles (id, email, name, status)
select
  u.id,
  u.email,
  coalesce(nullif(u.raw_user_meta_data ->> 'name', ''), u.email),
  case when u.email_confirmed_at is not null then 'pending' else 'unverified' end
from auth.users u
on conflict (id) do nothing;

update public.profiles p
   set status = 'pending'
  from auth.users u
 where u.id = p.id
   and p.status = 'unverified'
   and u.email_confirmed_at is not null;

do $$
declare
  r record;
begin
  for r in select id from public.profiles loop
    perform public.seed_user_types(r.id);
    perform public.seed_user_symbols(r.id);
    insert into public.user_settings (user_id) values (r.id)
    on conflict (user_id) do nothing;
  end loop;
end;
$$;

-- ===========================================================================
-- 7. Row Level Security on EVERY table + table privileges
-- ===========================================================================
-- User data: owner-only AND approved. No admin policy on any financial
-- table -- admins see profiles/status and aggregate counts only.

do $$
declare
  t text;
begin
  foreach t in array array[
    'profiles', 'accounts', 'transaction_types', 'subtypes', 'categories',
    'goals', 'debts', 'transactions', 'transfers', 'budgets', 'plans',
    'plan_links', 'work_settings', 'work_entries', 'trades',
    'trade_attachments', 'exchange_rates', 'audit_log', 'personal_backups',
    'trading_accounts', 'trading_cash_movements', 'trading_symbols',
    'user_settings', 'app_meta'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
  end loop;

  foreach t in array array[
    'accounts', 'transaction_types', 'subtypes', 'categories', 'goals',
    'debts', 'transactions', 'transfers', 'budgets', 'plans', 'plan_links',
    'work_settings', 'work_entries', 'trades', 'trade_attachments',
    'exchange_rates', 'personal_backups', 'trading_accounts',
    'trading_cash_movements', 'trading_symbols', 'user_settings'
  ]
  loop
    execute format('drop policy if exists %I on public.%I', t || '_owner_all', t);
    execute format(
      'create policy %I on public.%I for all to authenticated '
      'using (auth.uid() = user_id and public.is_approved()) '
      'with check (auth.uid() = user_id and public.is_approved())',
      t || '_owner_all', t);
  end loop;
end;
$$;

-- Profiles: read/update own row; admins read all (management only).
-- No client insert/delete: created by trigger, deleted by cascade/Edge Fn.
drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
  for select to authenticated using (auth.uid() = id);

drop policy if exists profiles_select_admin on public.profiles;
create policy profiles_select_admin on public.profiles
  for select to authenticated using (public.is_admin());

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (auth.uid() = id) with check (auth.uid() = id);

-- Audit log: append own entries; admins read. No update/delete (append-only).
drop policy if exists audit_log_insert_own on public.audit_log;
create policy audit_log_insert_own on public.audit_log
  for insert to authenticated with check (auth.uid() = actor_id);

drop policy if exists audit_log_select_admin on public.audit_log;
create policy audit_log_select_admin on public.audit_log
  for select to authenticated using (public.is_admin());

-- App meta: any signed-in user may read the schema version; nobody writes
-- from the client.
drop policy if exists app_meta_select_authenticated on public.app_meta;
create policy app_meta_select_authenticated on public.app_meta
  for select to authenticated using (true);

-- Privileges: anon/public get nothing. Authenticated gets exactly what the
-- policies can allow. Service role (Edge Functions only) keeps full access.
revoke all on public.profiles, public.accounts, public.transaction_types,
  public.subtypes, public.categories, public.goals, public.debts,
  public.transactions, public.transfers, public.budgets, public.plans,
  public.plan_links, public.work_settings, public.work_entries,
  public.trades, public.trade_attachments, public.exchange_rates,
  public.audit_log, public.personal_backups, public.trading_accounts,
  public.trading_cash_movements, public.trading_symbols,
  public.user_settings, public.app_meta
  from public, anon;

grant select, update on public.profiles to authenticated;
grant select, insert on public.audit_log to authenticated;
grant select on public.app_meta to authenticated;

grant select, insert, update, delete on public.accounts,
  public.transaction_types, public.subtypes, public.categories,
  public.goals, public.debts, public.transactions, public.transfers,
  public.budgets, public.plans, public.plan_links, public.work_settings,
  public.work_entries, public.trades, public.trade_attachments,
  public.exchange_rates, public.personal_backups, public.trading_accounts,
  public.trading_cash_movements, public.trading_symbols,
  public.user_settings
  to authenticated;

grant all on public.profiles, public.accounts, public.transaction_types,
  public.subtypes, public.categories, public.goals, public.debts,
  public.transactions, public.transfers, public.budgets, public.plans,
  public.plan_links, public.work_settings, public.work_entries,
  public.trades, public.trade_attachments, public.exchange_rates,
  public.audit_log, public.personal_backups, public.trading_accounts,
  public.trading_cash_movements, public.trading_symbols,
  public.user_settings, public.app_meta
  to service_role;

-- ===========================================================================
-- 8. Storage buckets/policies + admin statistics RPCs
-- ===========================================================================
-- Private buckets; files under <user_id>/... ; approved owner only.
-- Size limits mirror Ubuntu attachments (15 MB/file) and keep backups
-- inside Supabase's free-plan object limit. No MIME restriction, so
-- existing uploads/restores keep working.
insert into storage.buckets (id, name, public, file_size_limit)
values
  ('trade-attachments', 'trade-attachments', false, 15728640),
  ('personal-backups', 'personal-backups', false, 52428800)
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit;

do $$
declare
  b text;
  op text;
begin
  foreach b in array array['trade-attachments', 'personal-backups']
  loop
    foreach op in array array['select', 'insert', 'update', 'delete']
    loop
      execute format('drop policy if exists %I on storage.objects',
                     b || '_owner_' || op);
      if op = 'insert' then
        execute format(
          'create policy %I on storage.objects for insert to authenticated '
          'with check (bucket_id = %L and public.is_approved() '
          'and (storage.foldername(name))[1] = auth.uid()::text)',
          b || '_owner_' || op, b);
      elsif op = 'update' then
        execute format(
          'create policy %I on storage.objects for update to authenticated '
          'using (bucket_id = %L and public.is_approved() '
          'and (storage.foldername(name))[1] = auth.uid()::text) '
          'with check (bucket_id = %L and public.is_approved() '
          'and (storage.foldername(name))[1] = auth.uid()::text)',
          b || '_owner_' || op, b, b);
      else
        execute format(
          'create policy %I on storage.objects for %s to authenticated '
          'using (bucket_id = %L and public.is_approved() '
          'and (storage.foldername(name))[1] = auth.uid()::text)',
          b || '_owner_' || op, op, b);
      end if;
    end loop;
  end loop;
end;
$$;

-- Admin RPC: whole-project statistics. Counts/sizes only, never contents.
create or replace function public.project_stats()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  result jsonb;
begin
  if not public.is_admin() then
    raise exception 'Admin access required.' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'generated_at', now(),
    'schema_version', (select value from public.app_meta where key = 'schema_version'),
    'database_size_bytes', pg_database_size(current_database()),
    'users', jsonb_build_object(
      'total', (select count(*) from public.profiles),
      'by_status', coalesce((
        select jsonb_object_agg(status, cnt)
        from (select status, count(*) as cnt
              from public.profiles group by status) s
      ), '{}'::jsonb),
      'by_role', coalesce((
        select jsonb_object_agg(role, cnt)
        from (select role, count(*) as cnt
              from public.profiles group by role) s
      ), '{}'::jsonb)
    ),
    'tables', jsonb_build_object(
      'profiles', (select count(*) from public.profiles),
      'accounts', (select count(*) from public.accounts),
      'transaction_types', (select count(*) from public.transaction_types),
      'subtypes', (select count(*) from public.subtypes),
      'categories', (select count(*) from public.categories),
      'goals', (select count(*) from public.goals),
      'debts', (select count(*) from public.debts),
      'transactions', (select count(*) from public.transactions),
      'transfers', (select count(*) from public.transfers),
      'budgets', (select count(*) from public.budgets),
      'plans', (select count(*) from public.plans),
      'plan_links', (select count(*) from public.plan_links),
      'work_settings', (select count(*) from public.work_settings),
      'work_entries', (select count(*) from public.work_entries),
      'trades', (select count(*) from public.trades),
      'trade_attachments', (select count(*) from public.trade_attachments),
      'exchange_rates', (select count(*) from public.exchange_rates),
      'audit_log', (select count(*) from public.audit_log),
      'personal_backups', (select count(*) from public.personal_backups),
      'trading_accounts', (select count(*) from public.trading_accounts),
      'trading_cash_movements', (select count(*) from public.trading_cash_movements),
      'trading_symbols', (select count(*) from public.trading_symbols),
      'user_settings', (select count(*) from public.user_settings)
    ),
    'storage', jsonb_build_object(
      'total_objects', (
        select count(*) from storage.objects
        where bucket_id in ('trade-attachments', 'personal-backups')
      ),
      'total_bytes', coalesce((
        select sum(case when metadata ->> 'size' ~ '^[0-9]+$'
                        then (metadata ->> 'size')::bigint else 0 end)
        from storage.objects
        where bucket_id in ('trade-attachments', 'personal-backups')
      ), 0),
      'buckets', coalesce((
        select jsonb_object_agg(bucket_id, jsonb_build_object(
                 'objects', objects, 'bytes', bytes))
        from (
          select bucket_id, count(*) as objects,
                 coalesce(sum(case when metadata ->> 'size' ~ '^[0-9]+$'
                                   then (metadata ->> 'size')::bigint
                                   else 0 end), 0) as bytes
          from storage.objects
          where bucket_id in ('trade-attachments', 'personal-backups')
          group by bucket_id
        ) s
      ), '{}'::jsonb)
    )
  ) into result;

  return result;
end;
$$;

revoke all on function public.project_stats() from public, anon;
grant execute on function public.project_stats() to authenticated, service_role;

-- Drop first: the v12.5 delta at the end of this file recreates this
-- function with extra return columns, and CREATE OR REPLACE cannot
-- change a return type, so re-running this file would otherwise fail
-- here. The delta recreates the full current definition.
drop function if exists public.user_storage_stats();

-- Admin RPC: per-user storage consumption (sizes only, no file contents).
create or replace function public.user_storage_stats()
returns table (
  user_id uuid,
  email text,
  name text,
  attachment_count bigint,
  attachment_bytes bigint,
  backup_count bigint,
  backup_bytes bigint,
  total_bytes bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Admin access required.' using errcode = '42501';
  end if;

  return query
  with per_user as (
    select
      (storage.foldername(o.name))[1] as owner_folder,
      count(*) filter (where o.bucket_id = 'trade-attachments') as att_count,
      coalesce(sum(case when o.bucket_id = 'trade-attachments'
                         and o.metadata ->> 'size' ~ '^[0-9]+$'
                        then (o.metadata ->> 'size')::bigint else 0 end), 0)::bigint as att_bytes,
      count(*) filter (where o.bucket_id = 'personal-backups') as bak_count,
      coalesce(sum(case when o.bucket_id = 'personal-backups'
                         and o.metadata ->> 'size' ~ '^[0-9]+$'
                        then (o.metadata ->> 'size')::bigint else 0 end), 0)::bigint as bak_bytes
    from storage.objects o
    where o.bucket_id in ('trade-attachments', 'personal-backups')
    group by (storage.foldername(o.name))[1]
  )
  select
    p.id, p.email, p.name,
    coalesce(u.att_count, 0)::bigint,
    coalesce(u.att_bytes, 0)::bigint,
    coalesce(u.bak_count, 0)::bigint,
    coalesce(u.bak_bytes, 0)::bigint,
    (coalesce(u.att_bytes, 0) + coalesce(u.bak_bytes, 0))::bigint
  from public.profiles p
  left join per_user u on u.owner_folder = p.id::text
  order by coalesce(u.att_bytes, 0) + coalesce(u.bak_bytes, 0) desc, p.email;
end;
$$;

revoke all on function public.user_storage_stats() from public, anon;
grant execute on function public.user_storage_stats() to authenticated, service_role;

-- Done. Verify with:
--   select value from public.app_meta where key = 'schema_version';  -- 11.1.0

-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v11.2.0 parity delta
-- ============================================================================
-- Run AFTER 0005_v11_1.sql (CLI: supabase db push applies 0001-0006 in
-- order). setup.sql / upgrade.sql / upgrade-v11.2.sql contain the 0005 body
-- followed by this file verbatim, so the Dashboard paste path works from
-- any earlier state in one run.
--
-- Idempotent and additive: safe to run twice, never drops tables/columns,
-- never deletes data. Legacy vocabulary values are backfilled to the exact
-- Ubuntu v11.1 vocabulary (budget/plan kind + period_type, work entry
-- kind); new CHECK constraints then keep writes canonical. A few checks
-- are added NOT VALID so pre-existing legacy rows that Ubuntu would not
-- accept today (e.g. account kind 'savings') are preserved untouched while
-- every new insert/update must use the canonical values.
--
-- Privacy model unchanged: RLS on every table, owner+approved only, admins
-- have NO policy on financial tables (blind to other users' finances).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. New columns (Ubuntu models.py fields the site schema was missing)
-- ----------------------------------------------------------------------------

-- profiles.email_verified mirrors Ubuntu users.email_verified. On Supabase
-- the 6-digit code is verified by Auth; status alone cannot distinguish
-- "rejected/blocked after verifying" from "never verified", which the
-- admin state machine needs (only verified users may be approved/admin).
alter table public.profiles
  add column if not exists email_verified boolean not null default false;

-- Legacy single trade screenshot (Ubuntu trades.screenshot_filename).
-- Manual journal only: no MetaTrader columns are added, by design.
alter table public.trades
  add column if not exists screenshot_filename text;

-- Attachment display order (Ubuntu orders by created_at; explicit order
-- lets the gallery reorder). caption/size_bytes/content_type already exist.
alter table public.trade_attachments
  add column if not exists sort_order integer not null default 0;

-- Personal-backup metadata: safety snapshots taken before a restore, when
-- a backup was restored, and the schema the backup was made under.
alter table public.personal_backups
  add column if not exists is_safety_snapshot boolean not null default false,
  add column if not exists restored_at timestamptz,
  add column if not exists schema_version text;

-- Debt "applied to account" is derived state on Ubuntu
-- (opening_transaction_id set and not record_only); expose it as a plain
-- column kept in sync by trigger below so the frontend can read/write it
-- directly without recomputing the rule in every view.
alter table public.debts
  add column if not exists applied_to_account boolean not null default false;

-- ----------------------------------------------------------------------------
-- 2. Backfills: canonical Ubuntu vocabulary + derived values
-- ----------------------------------------------------------------------------

-- Email verified: anyone past 'unverified', or confirmed in Auth.
update public.profiles p
   set email_verified = true
 where not p.email_verified
   and (p.status <> 'unverified'
        or exists (select 1 from auth.users u
                    where u.id = p.id and u.email_confirmed_at is not null));

-- Module flags: exact Ubuntu keys finance/trading/ai/reports/budget/
-- planning/work, plus the site's 'budgets' alias kept in sync. Missing
-- keys default to true (Ubuntu column defaults); an explicit false in
-- either spelling wins for budget/budgets.
update public.profiles
   set modules = jsonb_build_object(
         'finance',  coalesce((modules ->> 'finance')::boolean, true),
         'trading',  coalesce((modules ->> 'trading')::boolean, true),
         'ai',       coalesce((modules ->> 'ai')::boolean, true),
         'reports',  coalesce((modules ->> 'reports')::boolean, true),
         'budget',   coalesce((modules ->> 'budget')::boolean,
                              (modules ->> 'budgets')::boolean, true),
         'budgets',  coalesce((modules ->> 'budget')::boolean,
                              (modules ->> 'budgets')::boolean, true),
         'planning', coalesce((modules ->> 'planning')::boolean, true),
         'work',     coalesce((modules ->> 'work')::boolean, true))
 where modules is null
    or not (modules ?& array['finance','trading','ai','reports','budget',
                              'budgets','planning','work'])
    or (modules ->> 'budget') is distinct from (modules ->> 'budgets');

alter table public.profiles
  alter column modules set default
    '{"finance": true, "trading": true, "ai": true, "reports": true, "budget": true, "budgets": true, "planning": true, "work": true}'::jsonb;

-- Budgets: Ubuntu kinds expense|income|saving|investment|debt_repayment|
-- trading|category|monthly|yearly; period_type month|year|custom.
update public.budgets set kind = case kind
    when 'expenses' then 'expense'
    when 'savings' then 'saving'
    when 'debt repayment' then 'debt_repayment'
    when 'debt' then 'debt_repayment'
    else kind end
 where kind in ('expenses', 'savings', 'debt repayment', 'debt');
update public.budgets set kind = 'monthly' where kind is null or kind = '';
update public.budgets set period_type = case period_type
    when 'monthly' then 'month' when 'yearly' then 'year' else period_type end
 where period_type in ('monthly', 'yearly');
update public.budgets set period_type = 'month'
 where period_type is null or period_type = '';
-- Month/year anchors from the period dates when not yet set (Ubuntu
-- month is the YYYY-MM anchor every budget/plan carries).
update public.budgets
   set month = to_char(coalesce(period_start, created_at::date), 'YYYY-MM')
 where month is null;
update public.budgets
   set year = extract(year from coalesce(period_start, created_at::date))::int
 where year is null and period_type = 'year';

-- Plans: Ubuntu kinds income|expense|saving|investment|debt|trading|
-- monthly|yearly (note: plan 'debt', budget 'debt_repayment').
update public.plans set kind = case kind
    when 'expenses' then 'expense'
    when 'savings' then 'saving'
    when 'debt repayment' then 'debt'
    when 'debt_repayment' then 'debt'
    else kind end
 where kind in ('expenses', 'savings', 'debt repayment', 'debt_repayment');
update public.plans set kind = 'monthly' where kind is null or kind = '';
update public.plans set period_type = case period_type
    when 'monthly' then 'month' when 'yearly' then 'year' else period_type end
 where period_type in ('monthly', 'yearly');
update public.plans set period_type = 'month'
 where period_type is null or period_type = '';
update public.plans
   set month = to_char(coalesce(period_start, created_at::date), 'YYYY-MM')
 where month is null;
update public.plans
   set year = extract(year from coalesce(period_start, created_at::date))::int
 where year is null and period_type = 'year';

-- Work entries: Ubuntu entry types work|holiday_public|holiday_personal|
-- absence_sick|absence_vacation|absence_unpaid|absence_other.
-- Legacy shift -> work; holiday -> holiday_public; absence + absence_type
-- -> the matching absence_* (unknown -> absence_other). Unpaid leave is
-- never paid (Ubuntu v10.3 rule).
update public.work_entries set kind = 'work' where kind = 'shift';
update public.work_entries set kind = 'holiday_public' where kind = 'holiday';
update public.work_entries
   set kind = case lower(coalesce(absence_type, ''))
                when 'sick' then 'absence_sick'
                when 'vacation' then 'absence_vacation'
                when 'holiday' then 'absence_vacation'
                when 'unpaid' then 'absence_unpaid'
                else 'absence_other' end
 where kind = 'absence';
update public.work_entries set paid = false
 where kind = 'absence_unpaid' and paid;

-- Debt applied flag from the opening transaction (see §1).
update public.debts
   set applied_to_account = (opening_transaction_id is not null
                             and not record_only)
 where applied_to_account is distinct from
       (opening_transaction_id is not null and not record_only);
update public.debts set direction = 'owed_by_me' where direction is null;

-- Attachment order: number existing files per trade by creation, but only
-- for trades never ordered (all zero), so re-running never undoes a
-- manual reorder.
update public.trade_attachments a
   set sort_order = r.rn - 1
  from (select id,
               row_number() over (partition by trade_id
                                  order by created_at, id) as rn,
               max(sort_order) over (partition by trade_id) as mx
          from public.trade_attachments) r
 where a.id = r.id and r.mx = 0 and a.sort_order <> r.rn - 1;

-- Currency codes are upper-case on Ubuntu (validated on write there).
update public.profiles set base_currency = upper(trim(base_currency))
 where base_currency <> upper(trim(base_currency));
update public.accounts set currency = upper(trim(currency))
 where currency <> upper(trim(currency));
update public.transactions set currency = upper(trim(currency))
 where currency <> upper(trim(currency));
update public.budgets set currency = upper(trim(currency))
 where currency <> upper(trim(currency));
update public.plans set currency = upper(trim(currency))
 where currency <> upper(trim(currency));
update public.goals set currency = upper(trim(currency))
 where currency <> upper(trim(currency));
update public.debts set currency = upper(trim(currency))
 where currency <> upper(trim(currency));
update public.trades set currency = upper(trim(currency))
 where currency <> upper(trim(currency));
update public.trading_accounts set currency = upper(trim(currency))
 where currency <> upper(trim(currency));
update public.trading_symbols set currency = upper(trim(currency))
 where currency <> upper(trim(currency));
update public.exchange_rates
   set base_currency = upper(trim(base_currency)),
       quote_currency = upper(trim(quote_currency))
 where base_currency <> upper(trim(base_currency))
    or quote_currency <> upper(trim(quote_currency));
update public.work_settings set currency = upper(trim(currency))
 where currency <> upper(trim(currency));

-- Non-null text defaults Ubuntu guarantees (strategy/session/emotions...).
update public.trades set strategy = '' where strategy is null;
update public.trades set session = 'Other' where session is null or session = '';
update public.trades set notes = '' where notes is null;
update public.trades set direction = 'buy' where direction is null;
update public.trades set order_type = 'buy' where order_type is null;
update public.goals set current_amount = 0 where current_amount is null;
update public.audit_log set details = '{}'::jsonb where details is null;

-- Work-settings bounds (Ubuntu schemas: week <= 168, month <= 744,
-- daily overtime threshold <= 24). Clamp rather than fail the upgrade.
update public.work_settings
   set contract_hours_week = least(greatest(contract_hours_week, 0), 168),
       contract_hours_month = least(greatest(contract_hours_month, 0), 744),
       daily_overtime_threshold_hours =
         least(greatest(daily_overtime_threshold_hours, 0), 24)
 where contract_hours_week not between 0 and 168
    or contract_hours_month not between 0 and 744
    or daily_overtime_threshold_hours not between 0 and 24;

-- ----------------------------------------------------------------------------
-- 3. Defaults + CHECK constraints (canonical vocabulary, Ubuntu bounds)
-- ----------------------------------------------------------------------------

alter table public.debts alter column direction set default 'owed_by_me';
alter table public.debts alter column direction set not null;
alter table public.budgets alter column kind set default 'monthly';
alter table public.budgets alter column period_type set default 'month';
alter table public.plans alter column kind set default 'monthly';
alter table public.plans alter column period_type set default 'month';
alter table public.work_entries alter column kind set default 'work';
alter table public.trades alter column direction set default 'buy';
alter table public.trades alter column order_type set default 'buy';
alter table public.trades alter column session set default 'Other';
alter table public.trades alter column lot_size set default 0.01;
alter table public.audit_log alter column details set default '{}'::jsonb;
alter table public.audit_log alter column details set not null;

-- Replace the v11.1 work-kind check (it allowed legacy shift/holiday/
-- absence) with the exact Ubuntu set, now that rows are backfilled.
alter table public.work_entries
  drop constraint if exists work_entries_kind_v111_check;

do $$
declare
  c record;
begin
  for c in
    select * from (values
      -- (table, constraint, expression, not_valid)
      ('budgets', 'budgets_kind_v112_check',
       'kind in (''expense'',''income'',''saving'',''investment'',''debt_repayment'',''trading'',''category'',''monthly'',''yearly'')', false),
      ('budgets', 'budgets_period_type_v112_check',
       'period_type in (''month'',''year'',''custom'')', false),
      ('plans', 'plans_kind_v112_check',
       'kind in (''income'',''expense'',''saving'',''investment'',''debt'',''trading'',''monthly'',''yearly'')', false),
      ('plans', 'plans_period_type_v112_check',
       'period_type in (''month'',''year'',''custom'')', false),
      ('work_entries', 'work_entries_kind_v112_check',
       'kind in (''work'',''holiday_public'',''holiday_personal'',''absence_sick'',''absence_vacation'',''absence_unpaid'',''absence_other'')', false),
      ('work_entries', 'work_entries_unpaid_v112_check',
       'kind <> ''absence_unpaid'' or not paid', false),
      ('work_entries', 'work_entries_break_v112_check',
       'break_minutes between 0 and 1440', true),
      ('work_settings', 'work_settings_bounds_v112_check',
       'contract_hours_week between 0 and 168 and contract_hours_month between 0 and 744 and daily_overtime_threshold_hours between 0 and 24', false),
      ('budgets', 'budgets_month_v112_check',
       'month ~ ''^(19|20|21|22)[0-9]{2}-(0[1-9]|1[0-2])$''', true),
      ('plans', 'plans_month_v112_check',
       'month ~ ''^(19|20|21|22)[0-9]{2}-(0[1-9]|1[0-2])$''', true),
      ('budgets', 'budgets_year_v112_check',
       'year is null or year between 1900 and 2200', true),
      ('plans', 'plans_year_v112_check',
       'year is null or year between 1900 and 2200', true),
      ('budgets', 'budgets_max_risk_v112_check',
       'max_risk_percent is null or max_risk_percent between 0 and 100', true),
      ('goals', 'goals_current_v112_check',
       'current_amount >= 0', true),
      ('debts', 'debts_paid_v112_check',
       'paid_amount >= 0', false),
      ('accounts', 'accounts_kind_v112_check',
       'kind is null or kind in (''bank'',''wallet'',''cash'',''crypto'',''other'')', true),
      ('trades', 'trades_session_v112_check',
       'session in (''Sydney'',''Tokyo'',''London'',''New York'',''Sydney–Tokyo overlap'',''Tokyo–London overlap'',''London–New York overlap'',''Off-hours'',''Overlap'',''Other'')', true),
      ('trades', 'trades_close_session_v112_check',
       'close_session is null or close_session in (''Sydney'',''Tokyo'',''London'',''New York'',''Sydney–Tokyo overlap'',''Tokyo–London overlap'',''London–New York overlap'',''Off-hours'',''Overlap'',''Other'')', true),
      ('trades', 'trades_entry_price_v112_check',
       'entry_price is null or entry_price > 0', true),
      ('trade_attachments', 'trade_attachments_size_v112_check',
       'size_bytes is null or size_bytes between 0 and 15728640', true),
      ('exchange_rates', 'exchange_rates_pair_v112_check',
       'base_currency <> quote_currency', true),
      ('trading_symbols', 'trading_symbols_currency_v112_check',
       'currency ~ ''^[A-Z]{3,10}$''', true),
      ('profiles', 'profiles_base_currency_v112_check',
       'base_currency in (''EUR'',''USD'',''AFN'',''BTC'',''ETH'',''SOL'',''XRP'')', true),
      ('accounts', 'accounts_currency_v112_check',
       'currency in (''EUR'',''USD'',''AFN'',''BTC'',''ETH'',''SOL'',''XRP'')', true),
      ('transactions', 'transactions_currency_v112_check',
       'currency in (''EUR'',''USD'',''AFN'',''BTC'',''ETH'',''SOL'',''XRP'')', true),
      ('budgets', 'budgets_currency_v112_check',
       'currency in (''EUR'',''USD'',''AFN'',''BTC'',''ETH'',''SOL'',''XRP'')', true),
      ('plans', 'plans_currency_v112_check',
       'currency in (''EUR'',''USD'',''AFN'',''BTC'',''ETH'',''SOL'',''XRP'')', true),
      ('goals', 'goals_currency_v112_check',
       'currency in (''EUR'',''USD'',''AFN'',''BTC'',''ETH'',''SOL'',''XRP'')', true),
      ('debts', 'debts_currency_v112_check',
       'currency in (''EUR'',''USD'',''AFN'',''BTC'',''ETH'',''SOL'',''XRP'')', true),
      ('exchange_rates', 'exchange_rates_currency_v112_check',
       'base_currency in (''EUR'',''USD'',''AFN'',''BTC'',''ETH'',''SOL'',''XRP'') and quote_currency in (''EUR'',''USD'',''AFN'',''BTC'',''ETH'',''SOL'',''XRP'')', true)
    ) as v(tbl, conname, expr, not_valid)
  loop
    if not exists (
      select 1 from pg_constraint
      where conname = c.conname
        and conrelid = ('public.' || c.tbl)::regclass
    ) then
      execute format('alter table public.%I add constraint %I check (%s)%s',
                     c.tbl, c.conname, c.expr,
                     case when c.not_valid then ' not valid' else '' end);
    end if;
  end loop;
end;
$$;

-- ----------------------------------------------------------------------------
-- 4. Indexes for the parity queries (audit target, attachment order, ...)
-- ----------------------------------------------------------------------------
create index if not exists audit_log_target_idx
  on public.audit_log (target_user_id, created_at desc);
create index if not exists trade_attachments_trade_order_idx
  on public.trade_attachments (trade_id, sort_order, created_at);
create index if not exists debts_account_idx on public.debts (account_id);
create index if not exists debts_opening_tx_idx
  on public.debts (opening_transaction_id);
create index if not exists profiles_last_seen_idx
  on public.profiles (last_seen_at desc);
create index if not exists exchange_rates_user_quote_date_idx
  on public.exchange_rates (user_id, quote_currency, rate_date desc);
create index if not exists budgets_user_kind_month_idx
  on public.budgets (user_id, kind, month);
create index if not exists plans_user_kind_month_idx
  on public.plans (user_id, kind, month);
create index if not exists work_entries_user_kind_date_idx
  on public.work_entries (user_id, kind, work_date desc);
create index if not exists trades_user_closed_idx
  on public.trades (user_id, closed_at desc);
create index if not exists trading_symbols_user_archived_sort_idx
  on public.trading_symbols (user_id, archived, sort_order);
create index if not exists personal_backups_user_safety_idx
  on public.personal_backups (user_id, is_safety_snapshot, created_at desc);

-- ----------------------------------------------------------------------------
-- 5. Triggers / RPCs: single default account, debt applied sync, heartbeat,
--    profile privilege protection (now incl. email + email_verified),
--    auth hooks maintaining email_verified.
-- ----------------------------------------------------------------------------

-- Exactly one default trading account per user (Ubuntu clears the others
-- in the router; the form must never leave two defaults). Same for the
-- site's default finance account.
create or replace function public.enforce_single_default()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.is_default then
    execute format(
      'update public.%I set is_default = false '
      'where user_id = $1 and id <> $2 and is_default', TG_TABLE_NAME)
      using new.user_id, new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists enforce_single_default on public.trading_accounts;
create trigger enforce_single_default
  after insert or update of is_default on public.trading_accounts
  for each row when (new.is_default)
  execute function public.enforce_single_default();

drop trigger if exists enforce_single_default on public.accounts;
create trigger enforce_single_default
  after insert or update of is_default on public.accounts
  for each row when (new.is_default)
  execute function public.enforce_single_default();

-- Keep debts.applied_to_account derived from the opening transaction.
create or replace function public.sync_debt_applied()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.applied_to_account :=
    (new.opening_transaction_id is not null and not new.record_only);
  return new;
end;
$$;

drop trigger if exists sync_debt_applied on public.debts;
create trigger sync_debt_applied
  before insert or update on public.debts
  for each row execute function public.sync_debt_applied();

-- Presence heartbeat (Ubuntu POST /api/auth/heartbeat): the caller marks
-- themselves seen on a page. Own row only; page is display metadata.
create or replace function public.heartbeat(p_page text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in required.' using errcode = '42501';
  end if;
  update public.profiles
     set last_seen_at = now(),
         current_page = left(nullif(trim(coalesce(p_page, '')), ''), 255)
   where id = auth.uid();
end;
$$;

revoke all on function public.heartbeat(text) from public, anon;
grant execute on function public.heartbeat(text) to authenticated, service_role;

-- Protect privileged profile columns (v11.2 adds email + email_verified:
-- a user must not rewrite their registered email, which is where account
-- notices and report emails are sent, nor fake verification).
create or replace function public.protect_profile_privileges()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.id is distinct from old.id then
    raise exception 'Profile id cannot be changed.' using errcode = '42501';
  end if;

  if current_user not in ('postgres', 'service_role', 'supabase_admin')
     and auth.uid() is not null
     and (new.role is distinct from old.role
          or new.status is distinct from old.status
          or new.modules is distinct from old.modules
          or new.email is distinct from old.email
          or new.email_verified is distinct from old.email_verified
          or new.approved_at is distinct from old.approved_at
          or new.approved_by is distinct from old.approved_by)
     and not (public.is_admin() and old.id <> auth.uid()) then
    raise exception 'Role, status and module access can only be changed by an administrator.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists protect_profile_privileges on public.profiles;
create trigger protect_profile_privileges
  before update on public.profiles
  for each row execute function public.protect_profile_privileges();

-- Auth hooks: maintain email_verified alongside status.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, name, status, email_verified)
  values (
    new.id,
    new.email,
    coalesce(nullif(new.raw_user_meta_data ->> 'name', ''), new.email),
    case when new.email_confirmed_at is not null then 'pending'
         else 'unverified' end,
    new.email_confirmed_at is not null
  )
  on conflict (id) do nothing;

  perform public.seed_user_types(new.id);
  perform public.seed_user_symbols(new.id);
  insert into public.user_settings (user_id) values (new.id)
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.handle_email_confirmed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.email_confirmed_at is not null
     and old.email_confirmed_at is null then
    update public.profiles
       set email_verified = true,
           status = case when status = 'unverified' then 'pending'
                         else status end
     where id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists on_auth_user_email_confirmed on auth.users;
create trigger on_auth_user_email_confirmed
  after update of email_confirmed_at on auth.users
  for each row execute function public.handle_email_confirmed();

-- ----------------------------------------------------------------------------
-- 6. RLS re-asserted on every table (no new tables in v11.2; this keeps
--    the delta self-contained and the admin blind to financial tables).
-- ----------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array[
    'profiles', 'accounts', 'transaction_types', 'subtypes', 'categories',
    'goals', 'debts', 'transactions', 'transfers', 'budgets', 'plans',
    'plan_links', 'work_settings', 'work_entries', 'trades',
    'trade_attachments', 'exchange_rates', 'audit_log', 'personal_backups',
    'trading_accounts', 'trading_cash_movements', 'trading_symbols',
    'user_settings', 'app_meta'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end;
$$;

-- ----------------------------------------------------------------------------
-- 7. Version marker
-- ----------------------------------------------------------------------------
insert into public.app_meta (key, value)
values ('schema_version', '11.2.0'), ('app_version', '11.2.0')
on conflict (key) do update set value = excluded.value, updated_at = now();

-- Done. Verify with:
--   select value from public.app_meta where key = 'schema_version';  -- 11.2.0

-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v12.4.0 roles delta (0007)
-- ============================================================================
-- Five roles: owner (exactly one, the creator), admin, manager,
-- support (Support / Moderator, read-only staff) and user.
--
-- Run AFTER 0005_v11_1.sql + 0006_v11_2.sql (CLI: supabase db push
-- applies migrations in order). setup.sql / upgrade.sql contain the
-- 0005 + 0006 bodies followed by this file verbatim;
-- upgrade-v12.4.sql is this file on its own for the live project:
--   1. Back up first (Settings -> Personal backup -> export, keep the
--      file off the site).
--   2. Dashboard -> SQL Editor -> New query, paste, Run.
--      Expect "Success. No rows returned". Safe to run twice.
--   3. Verify:  select value from public.app_meta
--               where key = 'schema_version';            -- 12.4.0
--               select email, role from public.profiles
--               where role = 'owner';   -- your account (see below)
--   4. Redeploy the Edge Functions admin-actions, delete-account and
--      send-email from the edge-functions/ single files (Verify JWT
--      ON), then upload the changed GitHub files and hard-refresh.
--
-- The earliest approved admin becomes the Owner automatically (only
-- when no owner exists yet), so the creator account is protected from
-- then on: nobody -- not even another admin through the Edge
-- Functions (service_role) -- can block, demote, restrict the modules
-- of, or delete the owner. Ownership moves only through the
-- password-confirmed Transfer ownership action, which calls
-- public.transfer_ownership() (service_role only).
--
-- Idempotent and additive: no tables/columns dropped, no data deleted.
-- Privacy unchanged: staff see profiles/status and aggregate counts
-- only; NO staff role gets a policy on any financial table.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Widen the profiles.role CHECK to the five roles.
--    The original inline check (0001/0005) is unnamed in the source, so
--    Postgres named it profiles_role_check; find every CHECK constraint
--    on profiles that mentions role (whatever its name) and replace it
--    with one canonical constraint. Re-running drops and re-adds the
--    same constraint, which is a no-op for the data.
-- ----------------------------------------------------------------------------
do $$
declare
  names text[];
  n text;
begin
  select coalesce(array_agg(conname), '{}')
    into names
    from pg_constraint
   where conrelid = 'public.profiles'::regclass
     and contype = 'c'
     and pg_get_constraintdef(oid) ilike '%role%';
  foreach n in array names loop
    execute format('alter table public.profiles drop constraint %I', n);
  end loop;
end;
$$;

-- Defensive: any unexpected legacy value becomes a plain user before
-- the canonical constraint is added (owner/admin/manager/support/user
-- rows are untouched).
update public.profiles
   set role = 'user'
 where role not in ('owner', 'admin', 'manager', 'support', 'user');

alter table public.profiles
  add constraint profiles_role_check
  check (role in ('owner', 'admin', 'manager', 'support', 'user'));

-- ----------------------------------------------------------------------------
-- 2. Promote the earliest approved admin to Owner (once only).
--    Runs before the owner-protection trigger below is created, and is
--    a no-op whenever an owner already exists -- including after an
--    ownership transfer, so re-running this file can never steal or
--    duplicate ownership. On a fresh install with no users yet this
--    does nothing; the setup.sql header tells the first user to set
--    role='owner' directly in the SQL Editor instead.
-- ----------------------------------------------------------------------------
update public.profiles
   set role = 'owner'
 where id = (
   select id from public.profiles
    where role = 'admin' and status = 'approved'
    order by created_at asc, id asc
    limit 1
 )
   and not exists (select 1 from public.profiles where role = 'owner');

-- Exactly one owner, enforced by the database itself.
create unique index if not exists profiles_one_owner_idx
  on public.profiles (role) where role = 'owner';

-- ----------------------------------------------------------------------------
-- 3. Role helpers (security definer so RLS policies/RPCs can check the
--    caller without recursing into profiles policies). All require an
--    approved account: a blocked/pending staff account has no powers.
--      is_admin()       owner or admin   (module bypass, settings)
--      is_staff()       owner/admin/manager/support (users + system)
--      can_view_audit() owner/admin/manager
-- ----------------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid()
      and role in ('owner', 'admin') and status = 'approved'
  );
$$;

create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid()
      and role in ('owner', 'admin', 'manager', 'support')
      and status = 'approved'
  );
$$;

create or replace function public.can_view_audit()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid()
      and role in ('owner', 'admin', 'manager') and status = 'approved'
  );
$$;

revoke all on function public.is_admin() from public, anon;
revoke all on function public.is_staff() from public, anon;
revoke all on function public.can_view_audit() from public, anon;
grant execute on function public.is_admin() to authenticated, service_role;
grant execute on function public.is_staff() to authenticated, service_role;
grant execute on function public.can_view_audit() to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 4. Policies: staff read all profiles (account management only, still
--    no financial tables); audit log readable by owner/admin/manager.
-- ----------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.audit_log enable row level security;

drop policy if exists profiles_select_admin on public.profiles;
drop policy if exists profiles_select_staff on public.profiles;
create policy profiles_select_staff on public.profiles
  for select to authenticated using (public.is_staff());

drop policy if exists audit_log_select_admin on public.audit_log;
drop policy if exists audit_log_select_audit on public.audit_log;
create policy audit_log_select_audit on public.audit_log
  for select to authenticated using (public.can_view_audit());

-- ----------------------------------------------------------------------------
-- 5. Privileged profile columns: direct client updates of role/status/
--    modules (and email/email_verified/approved_*) are blocked for
--    EVERYONE, staff included -- account changes go through the
--    admin-actions Edge Function (service_role), which enforces the
--    role matrix, or the SQL Editor (postgres). Own-profile fields
--    (name, base_currency, timezone, presence) stay editable.
--    Security invoker on purpose so current_user is the real caller;
--    security-definer helpers (heartbeat, email-confirmed hook) run as
--    postgres and are unaffected.
-- ----------------------------------------------------------------------------
create or replace function public.protect_profile_privileges()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.id is distinct from old.id then
    raise exception 'Profile id cannot be changed.' using errcode = '42501';
  end if;

  if current_user not in ('postgres', 'service_role', 'supabase_admin')
     and (new.role is distinct from old.role
          or new.status is distinct from old.status
          or new.modules is distinct from old.modules
          or new.email is distinct from old.email
          or new.email_verified is distinct from old.email_verified
          or new.approved_at is distinct from old.approved_at
          or new.approved_by is distinct from old.approved_by) then
    raise exception 'Role, status and module access can only be changed through the admin actions.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists protect_profile_privileges on public.profiles;
create trigger protect_profile_privileges
  before update on public.profiles
  for each row execute function public.protect_profile_privileges();

-- ----------------------------------------------------------------------------
-- 6. Owner protection: the creator cannot be removed by admins.
--    Changing the owner's role/status/modules, or deleting the owner
--    row, raises for every caller -- including service_role (the Edge
--    Functions) and the SQL Editor -- unless the transaction-local
--    flag app.transfer_ownership='1' is set, which only
--    public.transfer_ownership() below does, inside its own
--    transaction. Ordinary owner profile edits (name, timezone,
--    base_currency, presence) are unaffected.
-- ----------------------------------------------------------------------------
create or replace function public.protect_owner_profile()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(current_setting('app.transfer_ownership', true), '') = '1' then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.role = 'owner' then
      raise exception 'The owner account cannot be deleted. Transfer ownership first.'
        using errcode = '42501';
    end if;
    return old;
  end if;

  if old.role = 'owner'
     and (new.role is distinct from old.role
          or new.status is distinct from old.status
          or new.modules is distinct from old.modules) then
    raise exception 'The owner account cannot be blocked, demoted or restricted. Transfer ownership first.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists protect_owner_profile on public.profiles;
create trigger protect_owner_profile
  before update or delete on public.profiles
  for each row execute function public.protect_owner_profile();

-- ----------------------------------------------------------------------------
-- 7. Atomic ownership transfer. Called ONLY by the admin-actions Edge
--    Function (service_role) after it has verified the caller is the
--    owner and re-checked the owner's password. The old owner becomes
--    admin, the new owner must already be approved + email-verified.
--    The transaction-local flag lets the swap pass the owner
--    protection trigger; it is cleared again before returning so no
--    later statement in the same transaction inherits it.
-- ----------------------------------------------------------------------------
create or replace function public.transfer_ownership(p_old uuid, p_new uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  old_role text;
  new_role text;
  new_status text;
  new_verified boolean;
begin
  if p_old is null or p_new is null or p_old = p_new then
    raise exception 'Ownership cannot be transferred to the same account.'
      using errcode = '22023';
  end if;

  select role into old_role
    from public.profiles where id = p_old for update;
  if not found or old_role <> 'owner' then
    raise exception 'Only the current owner can transfer ownership.'
      using errcode = '42501';
  end if;

  select role, status, email_verified
    into new_role, new_status, new_verified
    from public.profiles where id = p_new for update;
  if not found then
    raise exception 'The new owner account was not found.'
      using errcode = '22023';
  end if;
  if new_role = 'owner' then
    raise exception 'That account is already the owner.'
      using errcode = '22023';
  end if;
  if new_status <> 'approved' or not coalesce(new_verified, false) then
    raise exception 'The new owner must be an approved, email-verified user.'
      using errcode = '42501';
  end if;

  perform set_config('app.transfer_ownership', '1', true);
  -- Old owner first, so the one-owner unique index never sees two.
  update public.profiles set role = 'admin' where id = p_old;
  update public.profiles set role = 'owner' where id = p_new;
  perform set_config('app.transfer_ownership', '', true);
end;
$$;

revoke all on function public.transfer_ownership(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.transfer_ownership(uuid, uuid)
  to service_role;

-- ----------------------------------------------------------------------------
-- 8. System statistics RPCs: staff (owner/admin/manager/support) may
--    view users + system status. Bodies identical to 0005 except the
--    guard: is_staff() instead of is_admin(). Counts/sizes only,
--    never contents; staff still cannot read financial tables.
-- ----------------------------------------------------------------------------
-- Staff RPC: whole-project statistics. Counts/sizes only, never contents.
create or replace function public.project_stats()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  result jsonb;
begin
  if not public.is_staff() then
    raise exception 'Staff access required.' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'generated_at', now(),
    'schema_version', (select value from public.app_meta where key = 'schema_version'),
    'database_size_bytes', pg_database_size(current_database()),
    'users', jsonb_build_object(
      'total', (select count(*) from public.profiles),
      'by_status', coalesce((
        select jsonb_object_agg(status, cnt)
        from (select status, count(*) as cnt
              from public.profiles group by status) s
      ), '{}'::jsonb),
      'by_role', coalesce((
        select jsonb_object_agg(role, cnt)
        from (select role, count(*) as cnt
              from public.profiles group by role) s
      ), '{}'::jsonb)
    ),
    'tables', jsonb_build_object(
      'profiles', (select count(*) from public.profiles),
      'accounts', (select count(*) from public.accounts),
      'transaction_types', (select count(*) from public.transaction_types),
      'subtypes', (select count(*) from public.subtypes),
      'categories', (select count(*) from public.categories),
      'goals', (select count(*) from public.goals),
      'debts', (select count(*) from public.debts),
      'transactions', (select count(*) from public.transactions),
      'transfers', (select count(*) from public.transfers),
      'budgets', (select count(*) from public.budgets),
      'plans', (select count(*) from public.plans),
      'plan_links', (select count(*) from public.plan_links),
      'work_settings', (select count(*) from public.work_settings),
      'work_entries', (select count(*) from public.work_entries),
      'trades', (select count(*) from public.trades),
      'trade_attachments', (select count(*) from public.trade_attachments),
      'exchange_rates', (select count(*) from public.exchange_rates),
      'audit_log', (select count(*) from public.audit_log),
      'personal_backups', (select count(*) from public.personal_backups),
      'trading_accounts', (select count(*) from public.trading_accounts),
      'trading_cash_movements', (select count(*) from public.trading_cash_movements),
      'trading_symbols', (select count(*) from public.trading_symbols),
      'user_settings', (select count(*) from public.user_settings)
    ),
    'storage', jsonb_build_object(
      'total_objects', (
        select count(*) from storage.objects
        where bucket_id in ('trade-attachments', 'personal-backups')
      ),
      'total_bytes', coalesce((
        select sum(case when metadata ->> 'size' ~ '^[0-9]+$'
                        then (metadata ->> 'size')::bigint else 0 end)
        from storage.objects
        where bucket_id in ('trade-attachments', 'personal-backups')
      ), 0),
      'buckets', coalesce((
        select jsonb_object_agg(bucket_id, jsonb_build_object(
                 'objects', objects, 'bytes', bytes))
        from (
          select bucket_id, count(*) as objects,
                 coalesce(sum(case when metadata ->> 'size' ~ '^[0-9]+$'
                                   then (metadata ->> 'size')::bigint
                                   else 0 end), 0) as bytes
          from storage.objects
          where bucket_id in ('trade-attachments', 'personal-backups')
          group by bucket_id
        ) s
      ), '{}'::jsonb)
    )
  ) into result;

  return result;
end;
$$;

revoke all on function public.project_stats() from public, anon;
grant execute on function public.project_stats() to authenticated, service_role;

-- Staff RPC: per-user storage consumption (sizes only, no file contents).
create or replace function public.user_storage_stats()
returns table (
  user_id uuid,
  email text,
  name text,
  attachment_count bigint,
  attachment_bytes bigint,
  backup_count bigint,
  backup_bytes bigint,
  total_bytes bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_staff() then
    raise exception 'Staff access required.' using errcode = '42501';
  end if;

  return query
  with per_user as (
    select
      (storage.foldername(o.name))[1] as owner_folder,
      count(*) filter (where o.bucket_id = 'trade-attachments') as att_count,
      coalesce(sum(case when o.bucket_id = 'trade-attachments'
                         and o.metadata ->> 'size' ~ '^[0-9]+$'
                        then (o.metadata ->> 'size')::bigint else 0 end), 0)::bigint as att_bytes,
      count(*) filter (where o.bucket_id = 'personal-backups') as bak_count,
      coalesce(sum(case when o.bucket_id = 'personal-backups'
                         and o.metadata ->> 'size' ~ '^[0-9]+$'
                        then (o.metadata ->> 'size')::bigint else 0 end), 0)::bigint as bak_bytes
    from storage.objects o
    where o.bucket_id in ('trade-attachments', 'personal-backups')
    group by (storage.foldername(o.name))[1]
  )
  select
    p.id, p.email, p.name,
    coalesce(u.att_count, 0)::bigint,
    coalesce(u.att_bytes, 0)::bigint,
    coalesce(u.bak_count, 0)::bigint,
    coalesce(u.bak_bytes, 0)::bigint,
    (coalesce(u.att_bytes, 0) + coalesce(u.bak_bytes, 0))::bigint
  from public.profiles p
  left join per_user u on u.owner_folder = p.id::text
  order by coalesce(u.att_bytes, 0) + coalesce(u.bak_bytes, 0) desc, p.email;
end;
$$;

revoke all on function public.user_storage_stats() from public, anon;
grant execute on function public.user_storage_stats() to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 9. Version marker
-- ----------------------------------------------------------------------------
insert into public.app_meta (key, value)
values ('schema_version', '12.4.0'), ('app_version', '12.4.0')
on conflict (key) do update set value = excluded.value, updated_at = now();

-- Done. Verify with:
--   select value from public.app_meta where key = 'schema_version';  -- 12.4.0
--   select email, role, status from public.profiles where role = 'owner';

-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v12.5.0 delta (0008)
-- ============================================================================
-- Run AFTER the v12.4.0 schema (setup.sql / upgrade.sql already contain
-- this delta at the end; this file is the delta on its own for the live
-- project):
--   1. Back up first (Settings -> Personal backup -> export, keep the
--      file off the site).
--   2. Dashboard -> SQL Editor -> New query, paste, Run.
--      Expect "Success. No rows returned". Safe to run twice.
--
-- What changes:
--   * user_storage_stats() also returns per-user record COUNTS only
--     (trades / transactions / budgets / plans / work entries and
--     their sum as records_count, matching the Ubuntu definition of
--     "records") plus personal_backups backup_count and
--     last_backup_at (max created_at). Still security definer +
--     staff-only, still no row contents: staff remain blind to other
--     users' financial data, they only see how many rows exist so the
--     admin panel can show real counts and a DB-size estimate
--     proportional to records instead of nulls.
--   * app_meta schema_version / app_version set to 12.5.0.
--   * trading_accounts.account_type check widened to the real Ubuntu
--     vocabulary: real, demo, cent, standard, ecn, prop, other
--     (previously cent/standard/ecn collapsed to 'other').
-- Idempotent and additive: no tables/columns dropped, no data deleted
-- (the function is dropped and recreated only because Postgres cannot
-- change a function's return type with CREATE OR REPLACE).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Widen trading_accounts.account_type.
--    The original inline check is unnamed in the source, so Postgres
--    named it trading_accounts_account_type_check; find every CHECK
--    constraint on trading_accounts that mentions account_type
--    (whatever its name) and replace it with one canonical constraint.
-- ----------------------------------------------------------------------------
do $$
declare
  names text[];
  n text;
begin
  select coalesce(array_agg(conname), '{}')
    into names
    from pg_constraint
   where conrelid = 'public.trading_accounts'::regclass
     and contype = 'c'
     and pg_get_constraintdef(oid) ilike '%account_type%';
  foreach n in array names loop
    execute format('alter table public.trading_accounts drop constraint %I', n);
  end loop;
end;
$$;

-- Defensive: normalise any legacy capitalised/unknown value before the
-- canonical constraint is added (valid lowercase rows are untouched).
update public.trading_accounts
   set account_type = case
         when lower(trim(account_type)) in
              ('real', 'demo', 'cent', 'standard', 'ecn', 'prop', 'other')
           then lower(trim(account_type))
         when lower(trim(account_type)) = 'pro' then 'prop'
         else 'other'
       end
 where account_type not in
       ('real', 'demo', 'cent', 'standard', 'ecn', 'prop', 'other');

alter table public.trading_accounts
  add constraint trading_accounts_account_type_check
  check (account_type in
         ('real', 'demo', 'cent', 'standard', 'ecn', 'prop', 'other'));

-- ----------------------------------------------------------------------------
-- 2. user_storage_stats(): storage bytes + record counts + backup meta.
--    Counts only, grouped by user_id, across the user tables that make
--    up Ubuntu's "records" (trades + transactions + budgets + plans +
--    work entries). backup_count / last_backup_at come from the
--    personal_backups metadata rows; backup_bytes stays the real
--    storage-object bytes. Staff-only, security definer, exactly like
--    the v12.4 definition it replaces.
-- ----------------------------------------------------------------------------
drop function if exists public.user_storage_stats();

create function public.user_storage_stats()
returns table (
  user_id uuid,
  email text,
  name text,
  attachment_count bigint,
  attachment_bytes bigint,
  backup_count bigint,
  backup_bytes bigint,
  total_bytes bigint,
  records_count bigint,
  trades_count bigint,
  transactions_count bigint,
  budgets_count bigint,
  plans_count bigint,
  work_entries_count bigint,
  last_backup_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_staff() then
    raise exception 'Staff access required.' using errcode = '42501';
  end if;

  return query
  with per_user as (
    select
      (storage.foldername(o.name))[1] as owner_folder,
      count(*) filter (where o.bucket_id = 'trade-attachments') as att_count,
      coalesce(sum(case when o.bucket_id = 'trade-attachments'
                         and o.metadata ->> 'size' ~ '^[0-9]+$'
                        then (o.metadata ->> 'size')::bigint else 0 end), 0)::bigint as att_bytes,
      coalesce(sum(case when o.bucket_id = 'personal-backups'
                         and o.metadata ->> 'size' ~ '^[0-9]+$'
                        then (o.metadata ->> 'size')::bigint else 0 end), 0)::bigint as bak_bytes
    from storage.objects o
    where o.bucket_id in ('trade-attachments', 'personal-backups')
    group by (storage.foldername(o.name))[1]
  ),
  trade_counts as (
    select t.user_id, count(*) as c from public.trades t group by t.user_id
  ),
  transaction_counts as (
    select t.user_id, count(*) as c from public.transactions t group by t.user_id
  ),
  budget_counts as (
    select b.user_id, count(*) as c from public.budgets b group by b.user_id
  ),
  plan_counts as (
    select p.user_id, count(*) as c from public.plans p group by p.user_id
  ),
  work_counts as (
    select w.user_id, count(*) as c from public.work_entries w group by w.user_id
  ),
  backup_meta as (
    select b.user_id, count(*) as c, max(b.created_at) as last_at
      from public.personal_backups b
     group by b.user_id
  )
  select
    p.id, p.email, p.name,
    coalesce(u.att_count, 0)::bigint,
    coalesce(u.att_bytes, 0)::bigint,
    coalesce(bm.c, 0)::bigint,
    coalesce(u.bak_bytes, 0)::bigint,
    (coalesce(u.att_bytes, 0) + coalesce(u.bak_bytes, 0))::bigint,
    (coalesce(tc.c, 0) + coalesce(xc.c, 0) + coalesce(bc.c, 0)
      + coalesce(pc.c, 0) + coalesce(wc.c, 0))::bigint,
    coalesce(tc.c, 0)::bigint,
    coalesce(xc.c, 0)::bigint,
    coalesce(bc.c, 0)::bigint,
    coalesce(pc.c, 0)::bigint,
    coalesce(wc.c, 0)::bigint,
    bm.last_at
  from public.profiles p
  left join per_user u on u.owner_folder = p.id::text
  left join trade_counts tc on tc.user_id = p.id
  left join transaction_counts xc on xc.user_id = p.id
  left join budget_counts bc on bc.user_id = p.id
  left join plan_counts pc on pc.user_id = p.id
  left join work_counts wc on wc.user_id = p.id
  left join backup_meta bm on bm.user_id = p.id
  order by coalesce(u.att_bytes, 0) + coalesce(u.bak_bytes, 0) desc, p.email;
end;
$$;

revoke all on function public.user_storage_stats() from public, anon;
grant execute on function public.user_storage_stats() to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 3. Version marker
-- ----------------------------------------------------------------------------
insert into public.app_meta (key, value)
values ('schema_version', '12.5.0'), ('app_version', '12.5.0')
on conflict (key) do update set value = excluded.value, updated_at = now();

-- Done. Verify with:
--   select value from public.app_meta where key = 'schema_version';  -- 12.5.0

-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.4.0 delta (0009): Shopping lists
-- ============================================================================
-- Run AFTER the v12.5.0 schema (setup.sql / upgrade.sql already contain
-- this delta at the end; this file is the delta on its own for the live
-- project, also shipped as upgrade-v13.4.sql):
--   1. Back up first (Settings -> My backup -> create/download, keep
--      the file off the site).
--   2. Dashboard -> SQL Editor -> New query, paste, Run.
--      Expect "Success. No rows returned". Safe to run twice.
--   3. Verify:  select value from public.app_meta
--                where key = 'schema_version';          -- 13.4.0
--   4. Redeploy the admin-actions Edge Function from the
--      edge-functions/ single file (Verify JWT ON) so the Admin
--      module toggle can switch Shopping on/off per user, then upload
--      the changed GitHub files and hard-refresh (version 13.4.0).
--
-- What changes:
--   * New per-user tables shopping_lists (name / date / store / notes)
--     and shopping_items (name / quantity / unit / category / note /
--     checked). A checklist only: no price columns, no money totals.
--   * Strict per-user isolation, exactly like every other user table:
--     RLS owner-only + approved, no staff/admin policy, so staff stay
--     blind to other users' shopping lists. A composite foreign key
--     (list_id, user_id) also makes an item pointing at another
--     user's list impossible at the database level.
--   * The `shopping` module flag: default ON for new accounts and
--     backfilled ON where absent (an explicit false set by an admin
--     is kept), so existing users see Shopping and the owner/admin
--     can disable it per user in Admin -> Users.
--   * project_stats() / user_storage_stats() count the new tables
--     (counts only, still staff-only, still no row contents).
--   * app_meta schema_version / app_version set to 13.4.0.
-- Idempotent and additive: no tables/columns dropped, no data deleted.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Tables
-- ----------------------------------------------------------------------------
create table if not exists public.shopping_lists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null default '',
  list_date date,                  -- the planned shopping day (optional)
  store text not null default '',
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Target of the composite FK from shopping_items: an item can only
  -- ever belong to a list owned by the same user.
  unique (id, user_id)
);

create table if not exists public.shopping_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  list_id uuid not null,
  name text not null default '',
  quantity numeric not null default 1 check (quantity > 0),
  unit text not null default '',        -- pcs, kg, l, pack, ... (free text)
  category text not null default '',    -- Groceries, Household, ... (free text)
  note text not null default '',
  checked boolean not null default false,
  checked_at timestamptz,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (list_id, user_id)
    references public.shopping_lists (id, user_id) on delete cascade,
  check (checked or checked_at is null)
);

-- Converge a partially-created table (re-runs / manual experiments).
alter table public.shopping_lists
  add column if not exists name text not null default '',
  add column if not exists list_date date,
  add column if not exists store text not null default '',
  add column if not exists notes text not null default '',
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();
alter table public.shopping_items
  add column if not exists name text not null default '',
  add column if not exists quantity numeric not null default 1,
  add column if not exists unit text not null default '',
  add column if not exists category text not null default '',
  add column if not exists note text not null default '',
  add column if not exists checked boolean not null default false,
  add column if not exists checked_at timestamptz,
  add column if not exists sort_order integer not null default 0,
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();

create index if not exists shopping_lists_user_date_idx
  on public.shopping_lists (user_id, list_date desc, created_at desc);
create index if not exists shopping_items_list_idx
  on public.shopping_items (list_id, checked, sort_order, created_at);
create index if not exists shopping_items_user_idx
  on public.shopping_items (user_id);

-- updated_at maintenance (public.set_updated_at() exists since 0005).
drop trigger if exists set_updated_at on public.shopping_lists;
create trigger set_updated_at before update on public.shopping_lists
  for each row execute function public.set_updated_at();
drop trigger if exists set_updated_at on public.shopping_items;
create trigger set_updated_at before update on public.shopping_items
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. Row Level Security: owner-only + approved, no staff policy.
-- ----------------------------------------------------------------------------
alter table public.shopping_lists enable row level security;
alter table public.shopping_items enable row level security;

drop policy if exists shopping_lists_owner_all on public.shopping_lists;
create policy shopping_lists_owner_all on public.shopping_lists
  for all to authenticated
  using (auth.uid() = user_id and public.is_approved())
  with check (auth.uid() = user_id and public.is_approved());

drop policy if exists shopping_items_owner_all on public.shopping_items;
create policy shopping_items_owner_all on public.shopping_items
  for all to authenticated
  using (auth.uid() = user_id and public.is_approved())
  with check (auth.uid() = user_id and public.is_approved());

revoke all on public.shopping_lists, public.shopping_items from public, anon;
grant select, insert, update, delete
  on public.shopping_lists, public.shopping_items to authenticated;
grant all on public.shopping_lists, public.shopping_items to service_role;

-- ----------------------------------------------------------------------------
-- 3. Module flag: shopping defaults ON; backfill where absent, keep an
--    explicit false. The owner row is included, so the update runs
--    inside one DO block with the owner-protection bypass flag set
--    transaction-locally (the same flag transfer_ownership() uses);
--    only the missing `shopping` key is added, nothing is restricted.
-- ----------------------------------------------------------------------------
alter table public.profiles
  alter column modules set default
    '{"finance": true, "trading": true, "ai": true, "reports": true, "budget": true, "budgets": true, "planning": true, "work": true, "shopping": true}'::jsonb;

do $$
begin
  perform set_config('app.transfer_ownership', '1', true);
  update public.profiles
     set modules = coalesce(modules, '{}'::jsonb)
                   || jsonb_build_object(
                        'shopping',
                        coalesce((modules ->> 'shopping')::boolean, true))
   where modules is null or not (modules ? 'shopping');
  perform set_config('app.transfer_ownership', '', true);
end;
$$;

-- ----------------------------------------------------------------------------
-- 4. Staff statistics count the new tables (counts only, no contents).
--    project_stats body = v12.4.0 (0007) + shopping_lists/items.
-- ----------------------------------------------------------------------------
create or replace function public.project_stats()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  result jsonb;
begin
  if not public.is_staff() then
    raise exception 'Staff access required.' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'generated_at', now(),
    'schema_version', (select value from public.app_meta where key = 'schema_version'),
    'database_size_bytes', pg_database_size(current_database()),
    'users', jsonb_build_object(
      'total', (select count(*) from public.profiles),
      'by_status', coalesce((
        select jsonb_object_agg(status, cnt)
        from (select status, count(*) as cnt
              from public.profiles group by status) s
      ), '{}'::jsonb),
      'by_role', coalesce((
        select jsonb_object_agg(role, cnt)
        from (select role, count(*) as cnt
              from public.profiles group by role) s
      ), '{}'::jsonb)
    ),
    'tables', jsonb_build_object(
      'profiles', (select count(*) from public.profiles),
      'accounts', (select count(*) from public.accounts),
      'transaction_types', (select count(*) from public.transaction_types),
      'subtypes', (select count(*) from public.subtypes),
      'categories', (select count(*) from public.categories),
      'goals', (select count(*) from public.goals),
      'debts', (select count(*) from public.debts),
      'transactions', (select count(*) from public.transactions),
      'transfers', (select count(*) from public.transfers),
      'budgets', (select count(*) from public.budgets),
      'plans', (select count(*) from public.plans),
      'plan_links', (select count(*) from public.plan_links),
      'work_settings', (select count(*) from public.work_settings),
      'work_entries', (select count(*) from public.work_entries),
      'shopping_lists', (select count(*) from public.shopping_lists),
      'shopping_items', (select count(*) from public.shopping_items),
      'trades', (select count(*) from public.trades),
      'trade_attachments', (select count(*) from public.trade_attachments),
      'exchange_rates', (select count(*) from public.exchange_rates),
      'audit_log', (select count(*) from public.audit_log),
      'personal_backups', (select count(*) from public.personal_backups),
      'trading_accounts', (select count(*) from public.trading_accounts),
      'trading_cash_movements', (select count(*) from public.trading_cash_movements),
      'trading_symbols', (select count(*) from public.trading_symbols),
      'user_settings', (select count(*) from public.user_settings)
    ),
    'storage', jsonb_build_object(
      'total_objects', (
        select count(*) from storage.objects
        where bucket_id in ('trade-attachments', 'personal-backups')
      ),
      'total_bytes', coalesce((
        select sum(case when metadata ->> 'size' ~ '^[0-9]+$'
                        then (metadata ->> 'size')::bigint else 0 end)
        from storage.objects
        where bucket_id in ('trade-attachments', 'personal-backups')
      ), 0),
      'buckets', coalesce((
        select jsonb_object_agg(bucket_id, jsonb_build_object(
                 'objects', objects, 'bytes', bytes))
        from (
          select bucket_id, count(*) as objects,
                 coalesce(sum(case when metadata ->> 'size' ~ '^[0-9]+$'
                                   then (metadata ->> 'size')::bigint
                                   else 0 end), 0) as bytes
          from storage.objects
          where bucket_id in ('trade-attachments', 'personal-backups')
          group by bucket_id
        ) s
      ), '{}'::jsonb)
    )
  ) into result;

  return result;
end;
$$;

revoke all on function public.project_stats() from public, anon;
grant execute on function public.project_stats() to authenticated, service_role;

-- user_storage_stats body = v12.5.0 (0008) + shopping counts, which
-- also join records_count. Dropped first: the return type changes.
drop function if exists public.user_storage_stats();

create function public.user_storage_stats()
returns table (
  user_id uuid,
  email text,
  name text,
  attachment_count bigint,
  attachment_bytes bigint,
  backup_count bigint,
  backup_bytes bigint,
  total_bytes bigint,
  records_count bigint,
  trades_count bigint,
  transactions_count bigint,
  budgets_count bigint,
  plans_count bigint,
  work_entries_count bigint,
  shopping_lists_count bigint,
  shopping_items_count bigint,
  last_backup_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_staff() then
    raise exception 'Staff access required.' using errcode = '42501';
  end if;

  return query
  with per_user as (
    select
      (storage.foldername(o.name))[1] as owner_folder,
      count(*) filter (where o.bucket_id = 'trade-attachments') as att_count,
      coalesce(sum(case when o.bucket_id = 'trade-attachments'
                         and o.metadata ->> 'size' ~ '^[0-9]+$'
                        then (o.metadata ->> 'size')::bigint else 0 end), 0)::bigint as att_bytes,
      coalesce(sum(case when o.bucket_id = 'personal-backups'
                         and o.metadata ->> 'size' ~ '^[0-9]+$'
                        then (o.metadata ->> 'size')::bigint else 0 end), 0)::bigint as bak_bytes
    from storage.objects o
    where o.bucket_id in ('trade-attachments', 'personal-backups')
    group by (storage.foldername(o.name))[1]
  ),
  trade_counts as (
    select t.user_id, count(*) as c from public.trades t group by t.user_id
  ),
  transaction_counts as (
    select t.user_id, count(*) as c from public.transactions t group by t.user_id
  ),
  budget_counts as (
    select b.user_id, count(*) as c from public.budgets b group by b.user_id
  ),
  plan_counts as (
    select p.user_id, count(*) as c from public.plans p group by p.user_id
  ),
  work_counts as (
    select w.user_id, count(*) as c from public.work_entries w group by w.user_id
  ),
  shopping_list_counts as (
    select s.user_id, count(*) as c from public.shopping_lists s group by s.user_id
  ),
  shopping_item_counts as (
    select s.user_id, count(*) as c from public.shopping_items s group by s.user_id
  ),
  backup_meta as (
    select b.user_id, count(*) as c, max(b.created_at) as last_at
      from public.personal_backups b
     group by b.user_id
  )
  select
    p.id, p.email, p.name,
    coalesce(u.att_count, 0)::bigint,
    coalesce(u.att_bytes, 0)::bigint,
    coalesce(bm.c, 0)::bigint,
    coalesce(u.bak_bytes, 0)::bigint,
    (coalesce(u.att_bytes, 0) + coalesce(u.bak_bytes, 0))::bigint,
    (coalesce(tc.c, 0) + coalesce(xc.c, 0) + coalesce(bc.c, 0)
      + coalesce(pc.c, 0) + coalesce(wc.c, 0)
      + coalesce(slc.c, 0) + coalesce(sic.c, 0))::bigint,
    coalesce(tc.c, 0)::bigint,
    coalesce(xc.c, 0)::bigint,
    coalesce(bc.c, 0)::bigint,
    coalesce(pc.c, 0)::bigint,
    coalesce(wc.c, 0)::bigint,
    coalesce(slc.c, 0)::bigint,
    coalesce(sic.c, 0)::bigint,
    bm.last_at
  from public.profiles p
  left join per_user u on u.owner_folder = p.id::text
  left join trade_counts tc on tc.user_id = p.id
  left join transaction_counts xc on xc.user_id = p.id
  left join budget_counts bc on bc.user_id = p.id
  left join plan_counts pc on pc.user_id = p.id
  left join work_counts wc on wc.user_id = p.id
  left join shopping_list_counts slc on slc.user_id = p.id
  left join shopping_item_counts sic on sic.user_id = p.id
  left join backup_meta bm on bm.user_id = p.id
  order by coalesce(u.att_bytes, 0) + coalesce(u.bak_bytes, 0) desc, p.email;
end;
$$;

revoke all on function public.user_storage_stats() from public, anon;
grant execute on function public.user_storage_stats() to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 5. Version marker
-- ----------------------------------------------------------------------------
insert into public.app_meta (key, value)
values ('schema_version', '13.4.0'), ('app_version', '13.4.0')
on conflict (key) do update set value = excluded.value, updated_at = now();

-- Done. Verify with:
--   select value from public.app_meta where key = 'schema_version';  -- 13.4.0
--   select count(*) from public.shopping_lists;  -- your lists only (RLS)

-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.5.0 delta (0010): Shopping
-- types/subtypes and reusable templates
-- ============================================================================
-- Run AFTER the v13.4.0 schema (setup.sql / upgrade.sql already contain
-- this delta at the end; this file is the delta on its own for the live
-- project, also shipped as upgrade-v13.5.sql):
--   1. Back up first (Settings -> My backup -> create/download, keep
--      the file off the site).
--   2. Dashboard -> SQL Editor -> New query, paste, Run.
--      Expect "Success. No rows returned". Safe to run twice.
--   3. Verify:  select value from public.app_meta
--                where key = 'schema_version';          -- 13.5.0
--   4. Upload the changed GitHub files and hard-refresh
--      (version 13.5.0). No Edge Function change is needed.
--
-- What changes (additive only -- every existing list and item is kept
-- exactly as it is):
--   * shopping_items.type and shopping_items.subtype (free text,
--     default ''): each item can carry an editable Type (Food, Drink,
--     Household, Personal care, ...), Subtype and the existing
--     Category. The app offers sensible defaults and remembers any
--     custom value the user types. Existing items keep their category
--     and simply start with empty type/subtype until edited.
--   * shopping_lists.is_template (boolean, default false): a reusable
--     template is an ordinary list with this flag set. Existing lists
--     stay regular lists (false). Save a list as a template, create a
--     fresh unchecked list from a template, duplicate any list, or
--     reset (uncheck) a list for the next shop -- all in the app.
--   * Still a checklist only: no price columns, no money totals.
--   * Row Level Security is unchanged: owner-only + approved on both
--     tables, no staff/admin policy, so staff stay blind to other
--     users' shopping lists and templates. The policies are restated
--     below verbatim so a partially-created table converges.
--   * app_meta schema_version / app_version set to 13.5.0.
-- Idempotent and additive: no tables/columns dropped, no data deleted.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. New columns (existing rows keep their data; defaults apply)
-- ----------------------------------------------------------------------------
alter table public.shopping_lists
  add column if not exists is_template boolean not null default false;
alter table public.shopping_items
  add column if not exists type text not null default '',
  add column if not exists subtype text not null default '';

comment on column public.shopping_lists.is_template is
  'Reusable shopping template when true; a regular list when false.';
comment on column public.shopping_items.type is
  'Editable item type, free text (Food, Drink, Household, ...). No prices.';
comment on column public.shopping_items.subtype is
  'Editable item subtype, free text. No prices.';

create index if not exists shopping_lists_user_template_idx
  on public.shopping_lists (user_id, is_template, list_date desc, created_at desc);
create index if not exists shopping_items_classification_idx
  on public.shopping_items (user_id, type, subtype, category);

-- ----------------------------------------------------------------------------
-- 2. Row Level Security: unchanged (owner-only + approved, no staff
--    policy), restated verbatim from v13.4.0 for convergence.
-- ----------------------------------------------------------------------------
alter table public.shopping_lists enable row level security;
alter table public.shopping_items enable row level security;

drop policy if exists shopping_lists_owner_all on public.shopping_lists;
create policy shopping_lists_owner_all on public.shopping_lists
  for all to authenticated
  using (auth.uid() = user_id and public.is_approved())
  with check (auth.uid() = user_id and public.is_approved());

drop policy if exists shopping_items_owner_all on public.shopping_items;
create policy shopping_items_owner_all on public.shopping_items
  for all to authenticated
  using (auth.uid() = user_id and public.is_approved())
  with check (auth.uid() = user_id and public.is_approved());

revoke all on public.shopping_lists, public.shopping_items from public, anon;
grant select, insert, update, delete
  on public.shopping_lists, public.shopping_items to authenticated;
grant all on public.shopping_lists, public.shopping_items to service_role;

-- ----------------------------------------------------------------------------
-- 3. Version marker
-- ----------------------------------------------------------------------------
insert into public.app_meta (key, value)
values ('schema_version', '13.5.0'), ('app_version', '13.5.0')
on conflict (key) do update set value = excluded.value, updated_at = now();

-- Done. Verify with:
--   select value from public.app_meta where key = 'schema_version';  -- 13.5.0
--   select count(*) from public.shopping_lists;  -- your lists only (RLS)

-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.14.2 delta (0011): own Market candles
-- ============================================================================
-- Run AFTER v13.5.0 schema. Additive/idempotent. Creates shared (not
-- per-user financial) market_candles built by market-prices from IG live
-- snapshots only. Normal chart path never calls IG historical /prices,
-- so IG weekly historical allowance is not consumed.
-- Approved users may read; only service_role (Edge Function) may write.
-- ============================================================================

create table if not exists public.market_candles (
  environment text not null default 'demo' check (environment in ('demo','live')),
  symbol text not null check (symbol in ('XAUUSD','BTCUSD','EURUSD','GBPUSD','US30','NAS100')),
  timeframe text not null check (timeframe in ('M1','M5','M15','H1','H4','D1')),
  bucket_start timestamptz not null,
  open numeric(20,8) not null check (open > 0),
  high numeric(20,8) not null check (high > 0),
  low numeric(20,8) not null check (low > 0),
  close numeric(20,8) not null check (close > 0),
  bid numeric(20,8),
  ask numeric(20,8),
  spread numeric(20,8),
  ticks bigint not null default 1 check (ticks > 0),
  source text not null default 'ig_snapshot',
  first_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (environment, symbol, timeframe, bucket_start),
  check (high >= greatest(open, close) and low <= least(open, close) and high >= low)
);
create index if not exists market_candles_lookup_idx
  on public.market_candles (environment, symbol, timeframe, bucket_start desc);
comment on table public.market_candles is
  'Shared read-only Market OHLC built from live IG snapshots (v13.14.2); no IG historical allowance used.';

alter table public.market_candles enable row level security;
drop policy if exists market_candles_approved_read on public.market_candles;
-- No direct client policy/grant: approved-user Edge Function is sole reader.
revoke all on public.market_candles from public, anon, authenticated;
grant all on public.market_candles to service_role;

-- Atomically merge one snapshot batch into every timeframe. Input:
-- [{"symbol":"XAUUSD","mid":3679.72,"bid":3679.5,"ask":3679.94,
--   "observed_at":"2026-12-21T01:00:07Z"}]
-- Buckets are UTC epoch-aligned (D1 = UTC midnight). Open is preserved;
-- high/low expand; close/bid/ask only move forward in time.
create or replace function public.record_market_quotes(p_environment text, p_quotes jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  q jsonb;
  tf record;
  observed timestamptz;
  bucket timestamptz;
  price numeric;
  changed integer := 0;
begin
  if p_environment not in ('demo','live') or jsonb_typeof(p_quotes) <> 'array' then return 0; end if;
  for q in select value from jsonb_array_elements(p_quotes) loop
    if coalesce(q->>'symbol','') not in ('XAUUSD','BTCUSD','EURUSD','GBPUSD','US30','NAS100') then
      continue;
    end if;
    price := nullif(q->>'mid','')::numeric;
    if price is null or price <= 0 then continue; end if;
    observed := coalesce(nullif(q->>'observed_at','')::timestamptz, now());
    for tf in select * from (values
      ('M1',60),('M5',300),('M15',900),('H1',3600),('H4',14400),('D1',86400)
    ) as t(timeframe, seconds) loop
      bucket := to_timestamp(floor(extract(epoch from observed) / tf.seconds) * tf.seconds);
      insert into public.market_candles as c
        (environment,symbol,timeframe,bucket_start,open,high,low,close,bid,ask,spread,ticks,source,first_seen_at,updated_at)
      values (
        p_environment, q->>'symbol', tf.timeframe, bucket, price, price, price, price,
        nullif(q->>'bid','')::numeric, nullif(q->>'ask','')::numeric,
        case when nullif(q->>'bid','') is not null and nullif(q->>'ask','') is not null
          then (q->>'ask')::numeric - (q->>'bid')::numeric end,
        1, 'ig_snapshot', observed, observed)
      on conflict (environment,symbol,timeframe,bucket_start) do update set
        high = greatest(c.high, excluded.high),
        low = least(c.low, excluded.low),
        close = case when excluded.updated_at >= c.updated_at then excluded.close else c.close end,
        bid = case when excluded.updated_at >= c.updated_at then excluded.bid else c.bid end,
        ask = case when excluded.updated_at >= c.updated_at then excluded.ask else c.ask end,
        spread = case when excluded.updated_at >= c.updated_at then excluded.spread else c.spread end,
        ticks = c.ticks + 1,
        source = case when c.source = 'seed' then 'seed+ig_snapshot' else c.source end,
        updated_at = greatest(c.updated_at, excluded.updated_at);
      changed := changed + 1;
    end loop;
  end loop;
  return changed;
end;
$$;
revoke all on function public.record_market_quotes(text, jsonb) from public, anon, authenticated;
grant execute on function public.record_market_quotes(text, jsonb) to service_role;

insert into public.app_meta (key, value)
values ('schema_version','13.14.2'), ('app_version','13.14.2')
on conflict (key) do update set value=excluded.value, updated_at=now();

-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.14.2 delta (0012):
-- Market candle price-sanity cleanup + versioned source
-- ============================================================================
-- Run AFTER v13.14.0 schema (upgrade-v13.14.sql). Idempotent.
-- Fixes mis-scaled own candles (EURUSD/GBPUSD stored as 0.00011 when
-- an already-real FX price was divided by the IG points scale):
--   1. Deletes market_candles rows whose OHLC is outside the symbol's
--      sanity range (shared market data only, never user finances).
--   2. record_market_quotes rejects implausible prices, replaces a
--      mis-scaled existing bucket wholesale instead of merging into
--      its high/low, and stores the versioned source sent by the
--      Edge Function (ig_snapshot:v13.14.2 / public_fallback:v13.14.2).
-- ============================================================================

delete from public.market_candles
where not (
  case symbol
    when 'XAUUSD' then open between 100 and 20000 and high between 100 and 20000
                   and low between 100 and 20000 and close between 100 and 20000
    when 'BTCUSD' then open between 1000 and 1000000 and high between 1000 and 1000000
                   and low between 1000 and 1000000 and close between 1000 and 1000000
    when 'EURUSD' then open between 0.2 and 5 and high between 0.2 and 5
                   and low between 0.2 and 5 and close between 0.2 and 5
    when 'GBPUSD' then open between 0.2 and 5 and high between 0.2 and 5
                   and low between 0.2 and 5 and close between 0.2 and 5
    when 'US30'   then open between 1000 and 200000 and high between 1000 and 200000
                   and low between 1000 and 200000 and close between 1000 and 200000
    when 'NAS100' then open between 1000 and 200000 and high between 1000 and 200000
                   and low between 1000 and 200000 and close between 1000 and 200000
    else false
  end
);

create or replace function public.record_market_quotes(p_environment text, p_quotes jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  q jsonb;
  tf record;
  observed timestamptz;
  bucket timestamptz;
  price numeric;
  lo numeric;
  hi numeric;
  src text;
  changed integer := 0;
begin
  if p_environment not in ('demo','live') or jsonb_typeof(p_quotes) <> 'array' then return 0; end if;
  for q in select value from jsonb_array_elements(p_quotes) loop
    select r.lo, r.hi into lo, hi from (values
      ('XAUUSD',100,20000),('BTCUSD',1000,1000000),
      ('EURUSD',0.2,5),('GBPUSD',0.2,5),
      ('US30',1000,200000),('NAS100',1000,200000)
    ) as r(symbol, lo, hi) where r.symbol = coalesce(q->>'symbol','');
    if lo is null then continue; end if;
    price := nullif(q->>'mid','')::numeric;
    -- Reject mis-scaled / zero prices: never store 0.00011 EURUSD.
    if price is null or price < lo or price > hi then continue; end if;
    src := coalesce(nullif(q->>'source',''), 'ig_snapshot:v13.14.2');
    if src !~ '^(ig_snapshot|public_fallback)(:v[0-9.]+)?$' then
      src := 'ig_snapshot:v13.14.2';
    end if;
    observed := coalesce(nullif(q->>'observed_at','')::timestamptz, now());
    for tf in select * from (values
      ('M1',60),('M5',300),('M15',900),('H1',3600),('H4',14400),('D1',86400)
    ) as t(timeframe, seconds) loop
      bucket := to_timestamp(floor(extract(epoch from observed) / tf.seconds) * tf.seconds);
      insert into public.market_candles as c
        (environment,symbol,timeframe,bucket_start,open,high,low,close,bid,ask,spread,ticks,source,first_seen_at,updated_at)
      values (
        p_environment, q->>'symbol', tf.timeframe, bucket, price, price, price, price,
        case when nullif(q->>'bid','')::numeric between lo and hi
             then (q->>'bid')::numeric end,
        case when nullif(q->>'ask','')::numeric between lo and hi
             then (q->>'ask')::numeric end,
        case when nullif(q->>'bid','')::numeric between lo and hi
              and nullif(q->>'ask','')::numeric between lo and hi
          then (q->>'ask')::numeric - (q->>'bid')::numeric end,
        1, src, observed, observed)
      on conflict (environment,symbol,timeframe,bucket_start) do update set
        -- A mis-scaled legacy bucket is replaced wholesale; a sane
        -- bucket merges normally (open preserved, high/low expand).
        open  = case when c.open between lo and hi and c.high between lo and hi
                      and c.low between lo and hi and c.close between lo and hi
                     then c.open else excluded.open end,
        high  = case when c.open between lo and hi and c.high between lo and hi
                      and c.low between lo and hi and c.close between lo and hi
                     then greatest(c.high, excluded.high) else excluded.high end,
        low   = case when c.open between lo and hi and c.high between lo and hi
                      and c.low between lo and hi and c.close between lo and hi
                     then least(c.low, excluded.low) else excluded.low end,
        close = case when not (c.open between lo and hi and c.high between lo and hi
                      and c.low between lo and hi and c.close between lo and hi)
                     then excluded.close
                     when excluded.updated_at >= c.updated_at then excluded.close
                     else c.close end,
        bid   = case when excluded.updated_at >= c.updated_at then excluded.bid else c.bid end,
        ask   = case when excluded.updated_at >= c.updated_at then excluded.ask else c.ask end,
        spread = case when excluded.updated_at >= c.updated_at then excluded.spread else c.spread end,
        ticks = case when c.open between lo and hi and c.high between lo and hi
                      and c.low between lo and hi and c.close between lo and hi
                     then c.ticks + 1 else 1 end,
        source = case when c.source like 'seed%' then 'seed+' || src else src end,
        updated_at = greatest(c.updated_at, excluded.updated_at);
      changed := changed + 1;
    end loop;
  end loop;
  return changed;
end;
$$;
revoke all on function public.record_market_quotes(text, jsonb) from public, anon, authenticated;
grant execute on function public.record_market_quotes(text, jsonb) to service_role;

insert into public.app_meta (key, value)
values ('schema_version','13.14.2'), ('app_version','13.14.2')
on conflict (key) do update set value=excluded.value, updated_at=now();

-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.14.3 delta (0013):
-- MetaTrader history import into shared Market candles
-- ============================================================================
-- Run AFTER v13.14.2 schema (upgrade-v13.14.2.sql). Idempotent.
-- Adds market_candles.volume and the service-role-only
-- import_market_candles RPC used by the market-prices Edge Function
-- action import_history (authenticated, approved users only; the
-- function re-validates every candle before calling this).
-- Imported rows carry source 'metatrader_import'. They are shared
-- market data, never per-user financial records, and importing can
-- never place, change or close a trade.
-- Merge rule: an imported candle replaces an older seed/imported
-- bucket (a corrected re-export wins, re-import is idempotent) and
-- replaces a snapshot-built historical bucket (imported OHLC is the
-- complete history); it never overwrites the current live bucket
-- while that bucket holds a live IG/public snapshot candle.
-- ============================================================================

alter table public.market_candles
  add column if not exists volume numeric(20,8)
  check (volume is null or volume >= 0);
comment on table public.market_candles is
  'Shared read-only Market OHLC: live IG snapshots + user-imported MetaTrader history (source metatrader_import, v13.14.3); no IG historical allowance used.';

-- Upsert one validated import batch. Input candles:
-- [{"time":"2026-12-18T08:00:00.000Z","open":3650.1,"high":3652,
--   "low":3649.5,"close":3651.25,"volume":1234}]
-- Returns {"inserted":n,"updated":n,"skipped":n,"candles":n} where
-- skipped counts buckets protected by the live-bucket rule above.
-- Any invalid candle raises, so a bad batch writes nothing.
create or replace function public.import_market_candles(
  p_environment text, p_symbol text, p_timeframe text, p_candles jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  lo numeric;
  hi numeric;
  seconds integer;
  total integer;
  inserted integer := 0;
  updated integer := 0;
  invalid integer := 0;
begin
  if p_environment not in ('demo','live') then
    raise exception 'invalid environment';
  end if;
  select r.lo, r.hi into lo, hi from (values
    ('XAUUSD',100,20000),('BTCUSD',1000,1000000),
    ('EURUSD',0.2,5),('GBPUSD',0.2,5),
    ('US30',1000,200000),('NAS100',1000,200000)
  ) as r(symbol, lo, hi) where r.symbol = p_symbol;
  if lo is null then raise exception 'invalid symbol'; end if;
  select t.seconds into seconds from (values
    ('M1',60),('M5',300),('M15',900),('H1',3600),('H4',14400),('D1',86400)
  ) as t(timeframe, seconds) where t.timeframe = p_timeframe;
  if seconds is null then raise exception 'invalid timeframe'; end if;
  if jsonb_typeof(p_candles) <> 'array'
     or jsonb_array_length(p_candles) = 0
     or jsonb_array_length(p_candles) > 10000 then
    raise exception 'invalid candle batch size';
  end if;

  -- Reject the whole batch if any candle is invalid (nothing is
  -- silently dropped or guessed). Bad casts raise here too.
  select count(*) into invalid
  from jsonb_array_elements(p_candles) as e(c)
  where coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start','')) is null
     or coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start',''))::timestamptz
          < timestamptz '2000-01-01 00:00:00+00'
     or coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start',''))::timestamptz
          > now() + interval '1 day'
     or extract(epoch from
          coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start',''))::timestamptz
        )::bigint % seconds <> 0
     or nullif(c->>'open','')::numeric is null
     or nullif(c->>'high','')::numeric is null
     or nullif(c->>'low','')::numeric is null
     or nullif(c->>'close','')::numeric is null
     or nullif(c->>'open','')::numeric not between lo and hi
     or nullif(c->>'high','')::numeric not between lo and hi
     or nullif(c->>'low','')::numeric not between lo and hi
     or nullif(c->>'close','')::numeric not between lo and hi
     or nullif(c->>'high','')::numeric
          < greatest(nullif(c->>'open','')::numeric,
                     nullif(c->>'close','')::numeric)
     or nullif(c->>'low','')::numeric
          > least(nullif(c->>'open','')::numeric,
                  nullif(c->>'close','')::numeric)
     or (nullif(c->>'volume','')::numeric is not null
         and (nullif(c->>'volume','')::numeric < 0
              or nullif(c->>'volume','')::numeric > 1e15));
  if invalid > 0 then
    raise exception 'invalid candle in import batch';
  end if;

  with raw as (
    select ord, value as c
    from jsonb_array_elements(p_candles) with ordinality as e(value, ord)
  ),
  parsed as (
    select
      ord,
      coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start',''))::timestamptz
        as bucket_start,
      nullif(c->>'open','')::numeric as open,
      nullif(c->>'high','')::numeric as high,
      nullif(c->>'low','')::numeric as low,
      nullif(c->>'close','')::numeric as close,
      nullif(c->>'volume','')::numeric as volume
    from raw
  ),
  checked as (
    select * from parsed
    where bucket_start is not null
      and bucket_start >= timestamptz '2000-01-01 00:00:00+00'
      and bucket_start <= now() + interval '1 day'
      and extract(epoch from bucket_start)::bigint % seconds = 0
      and open between lo and hi and high between lo and hi
      and low between lo and hi and close between lo and hi
      and high >= greatest(open, close)
      and low <= least(open, close)
      and (volume is null or (volume >= 0 and volume <= 1e15))
  ),
  deduped as (
    -- Last row for a bucket wins, matching the client/Edge parse.
    select distinct on (bucket_start) *
    from checked
    order by bucket_start, ord desc
  ),
  upserted as (
    insert into public.market_candles as c
      (environment,symbol,timeframe,bucket_start,open,high,low,close,
       bid,ask,spread,ticks,volume,source,first_seen_at,updated_at)
    select p_environment, p_symbol, p_timeframe, bucket_start,
           open, high, low, close,
           null, null, null, 1, volume, 'metatrader_import',
           bucket_start, now()
    from deduped
    on conflict (environment,symbol,timeframe,bucket_start) do update set
      open = excluded.open,
      high = excluded.high,
      low = excluded.low,
      close = excluded.close,
      bid = null,
      ask = null,
      spread = null,
      ticks = 1,
      volume = excluded.volume,
      source = 'metatrader_import',
      first_seen_at = least(c.first_seen_at, excluded.first_seen_at),
      updated_at = now()
    where not (
      -- Protect the current live bucket: a stale import must not
      -- overwrite the candle live snapshots are still building.
      c.bucket_start >= to_timestamp(
        floor(extract(epoch from now()) / seconds) * seconds)
      and (c.source like 'ig_snapshot%' or c.source like 'public_fallback%'
           or c.source like 'seed+%')
    )
    returning (xmax = 0) as was_insert
  )
  select
    (select count(*) from deduped),
    (select count(*) from upserted where was_insert),
    (select count(*) from upserted where not was_insert)
  into total, inserted, updated;

  return jsonb_build_object(
    'inserted', inserted,
    'updated', updated,
    'skipped', total - inserted - updated,
    'candles', total);
end;
$$;
revoke all on function public.import_market_candles(text, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.import_market_candles(text, text, text, jsonb)
  to service_role;

insert into public.app_meta (key, value)
values ('schema_version','13.14.3'), ('app_version','13.14.3')
on conflict (key) do update set value=excluded.value, updated_at=now();

-- FinJournal OS v13.14.4 delta (0014): delete implausible Market
-- candles (e.g. tiny positive BTC rows that displayed as 0.0).
-- Shared market data only; no user financial records touched.
delete from public.market_candles
where not (
  (symbol='XAUUSD' and open between 100 and 20000 and high between 100 and 20000 and low between 100 and 20000 and close between 100 and 20000)
  or (symbol='BTCUSD' and open between 1000 and 1000000 and high between 1000 and 1000000 and low between 1000 and 1000000 and close between 1000 and 1000000)
  or (symbol in ('EURUSD','GBPUSD') and open between 0.2 and 5 and high between 0.2 and 5 and low between 0.2 and 5 and close between 0.2 and 5)
  or (symbol in ('US30','NAS100') and open between 1000 and 200000 and high between 1000 and 200000 and low between 1000 and 200000 and close between 1000 and 200000)
);
insert into public.app_meta (key, value)
values ('schema_version','13.14.4'), ('app_version','13.14.4')
on conflict (key) do update set value=excluded.value, updated_at=now();

-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.14.5 delta (0015):
-- Market keeps XAUUSD + EURUSD only; prune heavy imported history
-- ============================================================================
-- Run AFTER v13.14.4 (or any earlier Market schema). Idempotent.
-- WHY: six Market symbols plus a heavy MetaTrader M1 import grew
-- market_candles past 100 MB and Market stopped opening
-- (edge_function_error). Market is now XAUUSD + EURUSD only.
-- WHAT THIS DELETES (shared Market candles only -- never user
-- financial records, trades, or journal symbols):
--   * every market_candles row whose symbol is not XAUUSD/EURUSD;
--   * M1 candles older than 30 days;
--   * M5/M15 candles older than 180 days;
--   * H1/H4/D1 history is kept in full.
-- Back up first (Settings -> Personal backup, plus a database
-- backup if you have one), then run this whole file once in the
-- Supabase SQL Editor. Expect "Success. No rows returned".
-- AFTER this file, reclaim the freed disk space by running, as a
-- SEPARATE query (VACUUM cannot run inside a transaction block):
--   VACUUM ANALYZE public.market_candles;
-- Plain VACUUM makes the space reusable inside the database; the
-- reported database size may not drop until autovacuum catches up.
-- Only if you must shrink the file on disk immediately, run
-- VACUUM FULL public.market_candles; instead -- it locks the table
-- while it rewrites it, so do it at a quiet moment.
-- ============================================================================

-- 1. Market is XAUUSD + EURUSD only.
delete from public.market_candles
where symbol not in ('XAUUSD', 'EURUSD');

-- 2. Retention prune for the two remaining symbols.
delete from public.market_candles
where timeframe = 'M1'
  and bucket_start < now() - interval '30 days';
delete from public.market_candles
where timeframe in ('M5', 'M15')
  and bucket_start < now() - interval '180 days';
-- H1, H4 and D1: keep all history (no delete).

-- 3. Latest-N candle reads stay indexed: chart/SMC queries order by
-- bucket_start desc with a hard limit (max 500), never a full scan.
create index if not exists market_candles_lookup_idx
  on public.market_candles (environment, symbol, timeframe, bucket_start desc);

-- 4. Tighten the symbol check so no other Market symbol can be
-- stored again (trading-journal symbols are a different table and
-- are untouched).
alter table public.market_candles
  drop constraint if exists market_candles_symbol_check;
alter table public.market_candles
  add constraint market_candles_symbol_check
  check (symbol in ('XAUUSD', 'EURUSD'));
comment on table public.market_candles is
  'Shared read-only Market OHLC for XAUUSD/EURUSD only (v13.14.5): live IG snapshots + user-imported MetaTrader history (source metatrader_import), retention M1 30d / M5+M15 180d / H1+H4+D1 all; no IG historical allowance used.';

-- 5. Snapshot collector RPC: XAUUSD/EURUSD only.
create or replace function public.record_market_quotes(p_environment text, p_quotes jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  q jsonb;
  tf record;
  observed timestamptz;
  bucket timestamptz;
  price numeric;
  changed integer := 0;
begin
  if p_environment not in ('demo','live') or jsonb_typeof(p_quotes) <> 'array' then return 0; end if;
  for q in select value from jsonb_array_elements(p_quotes) loop
    if coalesce(q->>'symbol','') not in ('XAUUSD','EURUSD') then
      continue;
    end if;
    price := nullif(q->>'mid','')::numeric;
    if price is null or price <= 0 then continue; end if;
    observed := coalesce(nullif(q->>'observed_at','')::timestamptz, now());
    for tf in select * from (values
      ('M1',60),('M5',300),('M15',900),('H1',3600),('H4',14400),('D1',86400)
    ) as t(timeframe, seconds) loop
      bucket := to_timestamp(floor(extract(epoch from observed) / tf.seconds) * tf.seconds);
      insert into public.market_candles as c
        (environment,symbol,timeframe,bucket_start,open,high,low,close,bid,ask,spread,ticks,source,first_seen_at,updated_at)
      values (
        p_environment, q->>'symbol', tf.timeframe, bucket, price, price, price, price,
        nullif(q->>'bid','')::numeric, nullif(q->>'ask','')::numeric,
        case when nullif(q->>'bid','') is not null and nullif(q->>'ask','') is not null
          then (q->>'ask')::numeric - (q->>'bid')::numeric end,
        1, 'ig_snapshot', observed, observed)
      on conflict (environment,symbol,timeframe,bucket_start) do update set
        high = greatest(c.high, excluded.high),
        low = least(c.low, excluded.low),
        close = case when excluded.updated_at >= c.updated_at then excluded.close else c.close end,
        bid = case when excluded.updated_at >= c.updated_at then excluded.bid else c.bid end,
        ask = case when excluded.updated_at >= c.updated_at then excluded.ask else c.ask end,
        spread = case when excluded.updated_at >= c.updated_at then excluded.spread else c.spread end,
        ticks = c.ticks + 1,
        source = case when c.source = 'seed' then 'seed+ig_snapshot' else c.source end,
        updated_at = greatest(c.updated_at, excluded.updated_at);
      changed := changed + 1;
    end loop;
  end loop;
  return changed;
end;
$$;
revoke all on function public.record_market_quotes(text, jsonb) from public, anon, authenticated;
grant execute on function public.record_market_quotes(text, jsonb) to service_role;


-- 6. History-import RPC: XAUUSD/EURUSD only, max 5000 candles per
-- batch, same retention windows enforced in the database.
create or replace function public.import_market_candles(
  p_environment text, p_symbol text, p_timeframe text, p_candles jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  lo numeric;
  hi numeric;
  seconds integer;
  total integer;
  inserted integer := 0;
  updated integer := 0;
  invalid integer := 0;
begin
  if p_environment not in ('demo','live') then
    raise exception 'invalid environment';
  end if;
  select r.lo, r.hi into lo, hi from (values
    ('XAUUSD',100,20000),
    ('EURUSD',0.2,5)
  ) as r(symbol, lo, hi) where r.symbol = p_symbol;
  if lo is null then raise exception 'invalid symbol'; end if;
  select t.seconds into seconds from (values
    ('M1',60),('M5',300),('M15',900),('H1',3600),('H4',14400),('D1',86400)
  ) as t(timeframe, seconds) where t.timeframe = p_timeframe;
  if seconds is null then raise exception 'invalid timeframe'; end if;
  if jsonb_typeof(p_candles) <> 'array'
     or jsonb_array_length(p_candles) = 0
     or jsonb_array_length(p_candles) > 5000 then
    raise exception 'invalid candle batch size';
  end if;

  -- Reject the whole batch if any candle is invalid (nothing is
  -- silently dropped or guessed). Bad casts raise here too.
  select count(*) into invalid
  from jsonb_array_elements(p_candles) as e(c)
  where coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start','')) is null
     or coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start',''))::timestamptz
          < timestamptz '2000-01-01 00:00:00+00'
     or coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start',''))::timestamptz
          > now() + interval '1 day'
     or extract(epoch from
          coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start',''))::timestamptz
        )::bigint % seconds <> 0
     or nullif(c->>'open','')::numeric is null
     or nullif(c->>'high','')::numeric is null
     or nullif(c->>'low','')::numeric is null
     or nullif(c->>'close','')::numeric is null
     or nullif(c->>'open','')::numeric not between lo and hi
     or nullif(c->>'high','')::numeric not between lo and hi
     or nullif(c->>'low','')::numeric not between lo and hi
     or nullif(c->>'close','')::numeric not between lo and hi
     or nullif(c->>'high','')::numeric
          < greatest(nullif(c->>'open','')::numeric,
                     nullif(c->>'close','')::numeric)
     or nullif(c->>'low','')::numeric
          > least(nullif(c->>'open','')::numeric,
                  nullif(c->>'close','')::numeric)
     or (nullif(c->>'volume','')::numeric is not null
         and (nullif(c->>'volume','')::numeric < 0
              or nullif(c->>'volume','')::numeric > 1e15));
  if invalid > 0 then
    raise exception 'invalid candle in import batch';
  end if;

  with raw as (
    select ord, value as c
    from jsonb_array_elements(p_candles) with ordinality as e(value, ord)
  ),
  parsed as (
    select
      ord,
      coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start',''))::timestamptz
        as bucket_start,
      nullif(c->>'open','')::numeric as open,
      nullif(c->>'high','')::numeric as high,
      nullif(c->>'low','')::numeric as low,
      nullif(c->>'close','')::numeric as close,
      nullif(c->>'volume','')::numeric as volume
    from raw
  ),
  checked as (
    select * from parsed
    where bucket_start is not null
      and bucket_start >= timestamptz '2000-01-01 00:00:00+00'
      and bucket_start <= now() + interval '1 day'
      and extract(epoch from bucket_start)::bigint % seconds = 0
      and open between lo and hi and high between lo and hi
      and low between lo and hi and close between lo and hi
      and high >= greatest(open, close)
      and low <= least(open, close)
      and (volume is null or (volume >= 0 and volume <= 1e15))
  ),
  deduped as (
    -- Last row for a bucket wins, matching the client/Edge parse.
    -- Retention (v13.14.5): M1 last 30 days, M5/M15 last 180 days,
    -- H1/H4/D1 keep all; older rows are skipped, never stored.
    select distinct on (bucket_start) *
    from checked
    where case p_timeframe
            when 'M1' then bucket_start >= now() - interval '30 days'
            when 'M5' then bucket_start >= now() - interval '180 days'
            when 'M15' then bucket_start >= now() - interval '180 days'
            else true
          end
    order by bucket_start, ord desc
  ),
  upserted as (
    insert into public.market_candles as c
      (environment,symbol,timeframe,bucket_start,open,high,low,close,
       bid,ask,spread,ticks,volume,source,first_seen_at,updated_at)
    select p_environment, p_symbol, p_timeframe, bucket_start,
           open, high, low, close,
           null, null, null, 1, volume, 'metatrader_import',
           bucket_start, now()
    from deduped
    on conflict (environment,symbol,timeframe,bucket_start) do update set
      open = excluded.open,
      high = excluded.high,
      low = excluded.low,
      close = excluded.close,
      bid = null,
      ask = null,
      spread = null,
      ticks = 1,
      volume = excluded.volume,
      source = 'metatrader_import',
      first_seen_at = least(c.first_seen_at, excluded.first_seen_at),
      updated_at = now()
    where not (
      -- Protect the current live bucket: a stale import must not
      -- overwrite the candle live snapshots are still building.
      c.bucket_start >= to_timestamp(
        floor(extract(epoch from now()) / seconds) * seconds)
      and (c.source like 'ig_snapshot%' or c.source like 'public_fallback%'
           or c.source like 'seed+%')
    )
    returning (xmax = 0) as was_insert
  )
  select
    (select count(*) from deduped),
    (select count(*) from upserted where was_insert),
    (select count(*) from upserted where not was_insert)
  into total, inserted, updated;

  return jsonb_build_object(
    'inserted', inserted,
    'updated', updated,
    'skipped', total - inserted - updated,
    'candles', total);
end;
$$;
revoke all on function public.import_market_candles(text, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.import_market_candles(text, text, text, jsonb)
  to service_role;


insert into public.app_meta (key, value)
values ('schema_version','13.14.5'), ('app_version','13.14.5')
on conflict (key) do update set value=excluded.value, updated_at=now();

-- Reminder (run separately, NOT inside this file/transaction):
--   VACUUM ANALYZE public.market_candles;

-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.15.0 delta (0016):
-- Market rolling latest-300 candles + SMC signal history/notifications
-- ============================================================================
-- Run AFTER v13.14.5 (or any earlier Market schema). Idempotent.
-- WHAT THIS DELETES (shared Market candles only -- never user
-- financial records, trades, or journal symbols):
--   * every market_candles row whose symbol is not XAUUSD/EURUSD;
--   * every market_candles row beyond the latest 300 per
--     (environment, symbol, timeframe) -- M1/M5/M15/H1/H4/D1 all
--     keep exactly the newest 300 candles, nothing older.
-- From now on the snapshot collector and the MetaTrader history
-- import prune to the same rolling latest 300 after every write,
-- so the table can never grow past 2 symbols x 6 timeframes x 300
-- candles per environment again.
-- NEW TABLES: market_signals (shared SMC signal history, written
-- only by the market-prices Edge Function via service-role RPCs;
-- no direct client access, mirroring market_candles),
-- market_notification_prefs and market_push_subscriptions
-- (per-user, own-row RLS only). Signals are analysis records
-- only: nothing here can place, change or close a trade.
-- Back up first (Settings -> Personal backup, plus a database
-- backup if you have one), then run this whole file once in the
-- Supabase SQL Editor. Expect "Success. No rows returned".
-- AFTER this file, reclaim the freed disk space by running, as a
-- SEPARATE query (VACUUM cannot run inside a transaction block):
--   VACUUM ANALYZE public.market_candles;
-- ============================================================================

-- 1. Market is XAUUSD + EURUSD only (again, harmless if already).
delete from public.market_candles
where symbol not in ('XAUUSD', 'EURUSD');

-- 2. Rolling retention: keep exactly the latest 300 candles per
-- (environment, symbol, timeframe); delete everything older.
delete from public.market_candles c
using (
  select environment, symbol, timeframe, bucket_start,
         row_number() over (
           partition by environment, symbol, timeframe
           order by bucket_start desc
         ) as rn
  from public.market_candles
) ranked
where c.environment = ranked.environment
  and c.symbol = ranked.symbol
  and c.timeframe = ranked.timeframe
  and c.bucket_start = ranked.bucket_start
  and ranked.rn > 300;

create index if not exists market_candles_lookup_idx
  on public.market_candles (environment, symbol, timeframe, bucket_start desc);

alter table public.market_candles
  drop constraint if exists market_candles_symbol_check;
alter table public.market_candles
  add constraint market_candles_symbol_check
  check (symbol in ('XAUUSD', 'EURUSD'));
comment on table public.market_candles is
  'Shared read-only Market OHLC for XAUUSD/EURUSD only (v13.15.0): live IG snapshots + user-imported MetaTrader history (source metatrader_import), rolling latest 300 candles per environment/symbol/timeframe; no IG historical allowance used.';

-- 3. Prune helper used by both write RPCs (service-role only).
create or replace function public.prune_market_candles(
  p_environment text, p_symbol text, p_timeframe text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  pruned integer := 0;
begin
  delete from public.market_candles c
  using (
    select bucket_start,
           row_number() over (order by bucket_start desc) as rn
    from public.market_candles
    where environment = p_environment
      and symbol = p_symbol
      and timeframe = p_timeframe
  ) ranked
  where c.environment = p_environment
    and c.symbol = p_symbol
    and c.timeframe = p_timeframe
    and c.bucket_start = ranked.bucket_start
    and ranked.rn > 300;
  get diagnostics pruned = row_count;
  return pruned;
end;
$$;
revoke all on function public.prune_market_candles(text, text, text)
  from public, anon, authenticated;
grant execute on function public.prune_market_candles(text, text, text)
  to service_role;

-- 4. Snapshot collector RPC: XAUUSD/EURUSD only, then prune every
-- affected symbol/timeframe back to the rolling latest 300.
create or replace function public.record_market_quotes(p_environment text, p_quotes jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  q jsonb;
  tf record;
  sym text;
  observed timestamptz;
  bucket timestamptz;
  price numeric;
  changed integer := 0;
begin
  if p_environment not in ('demo','live') or jsonb_typeof(p_quotes) <> 'array' then return 0; end if;
  for q in select value from jsonb_array_elements(p_quotes) loop
    if coalesce(q->>'symbol','') not in ('XAUUSD','EURUSD') then
      continue;
    end if;
    price := nullif(q->>'mid','')::numeric;
    if price is null or price <= 0 then continue; end if;
    observed := coalesce(nullif(q->>'observed_at','')::timestamptz, now());
    for tf in select * from (values
      ('M1',60),('M5',300),('M15',900),('H1',3600),('H4',14400),('D1',86400)
    ) as t(timeframe, seconds) loop
      bucket := to_timestamp(floor(extract(epoch from observed) / tf.seconds) * tf.seconds);
      insert into public.market_candles as c
        (environment,symbol,timeframe,bucket_start,open,high,low,close,bid,ask,spread,ticks,source,first_seen_at,updated_at)
      values (
        p_environment, q->>'symbol', tf.timeframe, bucket, price, price, price, price,
        nullif(q->>'bid','')::numeric, nullif(q->>'ask','')::numeric,
        case when nullif(q->>'bid','') is not null and nullif(q->>'ask','') is not null
          then (q->>'ask')::numeric - (q->>'bid')::numeric end,
        1, 'ig_snapshot', observed, observed)
      on conflict (environment,symbol,timeframe,bucket_start) do update set
        high = greatest(c.high, excluded.high),
        low = least(c.low, excluded.low),
        close = case when excluded.updated_at >= c.updated_at then excluded.close else c.close end,
        bid = case when excluded.updated_at >= c.updated_at then excluded.bid else c.bid end,
        ask = case when excluded.updated_at >= c.updated_at then excluded.ask else c.ask end,
        spread = case when excluded.updated_at >= c.updated_at then excluded.spread else c.spread end,
        ticks = c.ticks + 1,
        source = case when c.source = 'seed' then 'seed+ig_snapshot' else c.source end,
        updated_at = greatest(c.updated_at, excluded.updated_at);
      changed := changed + 1;
    end loop;
  end loop;
  -- Rolling latest 300 for every symbol this batch touched.
  for sym in
    select distinct value->>'symbol'
    from jsonb_array_elements(p_quotes)
    where coalesce(value->>'symbol','') in ('XAUUSD','EURUSD')
  loop
    for tf in select * from (values
      ('M1'),('M5'),('M15'),('H1'),('H4'),('D1')
    ) as t(timeframe) loop
      perform public.prune_market_candles(p_environment, sym, tf.timeframe);
    end loop;
  end loop;
  return changed;
end;
$$;
revoke all on function public.record_market_quotes(text, jsonb) from public, anon, authenticated;
grant execute on function public.record_market_quotes(text, jsonb) to service_role;


-- 5. History-import RPC: XAUUSD/EURUSD only, max 5000 candles per
-- batch, rolling latest 300 enforced in the database (the Edge
-- Function also trims each imported batch to its latest 300).
create or replace function public.import_market_candles(
  p_environment text, p_symbol text, p_timeframe text, p_candles jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  lo numeric;
  hi numeric;
  seconds integer;
  total integer;
  inserted integer := 0;
  updated integer := 0;
  invalid integer := 0;
  pruned integer := 0;
begin
  if p_environment not in ('demo','live') then
    raise exception 'invalid environment';
  end if;
  select r.lo, r.hi into lo, hi from (values
    ('XAUUSD',100,20000),
    ('EURUSD',0.2,5)
  ) as r(symbol, lo, hi) where r.symbol = p_symbol;
  if lo is null then raise exception 'invalid symbol'; end if;
  select t.seconds into seconds from (values
    ('M1',60),('M5',300),('M15',900),('H1',3600),('H4',14400),('D1',86400)
  ) as t(timeframe, seconds) where t.timeframe = p_timeframe;
  if seconds is null then raise exception 'invalid timeframe'; end if;
  if jsonb_typeof(p_candles) <> 'array'
     or jsonb_array_length(p_candles) = 0
     or jsonb_array_length(p_candles) > 5000 then
    raise exception 'invalid candle batch size';
  end if;

  -- Reject the whole batch if any candle is invalid (nothing is
  -- silently dropped or guessed). Bad casts raise here too.
  select count(*) into invalid
  from jsonb_array_elements(p_candles) as e(c)
  where coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start','')) is null
     or coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start',''))::timestamptz
          < timestamptz '2000-01-01 00:00:00+00'
     or coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start',''))::timestamptz
          > now() + interval '1 day'
     or extract(epoch from
          coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start',''))::timestamptz
        )::bigint % seconds <> 0
     or nullif(c->>'open','')::numeric is null
     or nullif(c->>'high','')::numeric is null
     or nullif(c->>'low','')::numeric is null
     or nullif(c->>'close','')::numeric is null
     or nullif(c->>'open','')::numeric not between lo and hi
     or nullif(c->>'high','')::numeric not between lo and hi
     or nullif(c->>'low','')::numeric not between lo and hi
     or nullif(c->>'close','')::numeric not between lo and hi
     or nullif(c->>'high','')::numeric
          < greatest(nullif(c->>'open','')::numeric,
                     nullif(c->>'close','')::numeric)
     or nullif(c->>'low','')::numeric
          > least(nullif(c->>'open','')::numeric,
                  nullif(c->>'close','')::numeric)
     or (nullif(c->>'volume','')::numeric is not null
         and (nullif(c->>'volume','')::numeric < 0
              or nullif(c->>'volume','')::numeric > 1e15));
  if invalid > 0 then
    raise exception 'invalid candle in import batch';
  end if;

  with raw as (
    select ord, value as c
    from jsonb_array_elements(p_candles) with ordinality as e(value, ord)
  ),
  parsed as (
    select
      ord,
      coalesce(nullif(c->>'time',''), nullif(c->>'bucket_start',''))::timestamptz
        as bucket_start,
      nullif(c->>'open','')::numeric as open,
      nullif(c->>'high','')::numeric as high,
      nullif(c->>'low','')::numeric as low,
      nullif(c->>'close','')::numeric as close,
      nullif(c->>'volume','')::numeric as volume
    from raw
  ),
  checked as (
    select * from parsed
    where bucket_start is not null
      and bucket_start >= timestamptz '2000-01-01 00:00:00+00'
      and bucket_start <= now() + interval '1 day'
      and extract(epoch from bucket_start)::bigint % seconds = 0
      and open between lo and hi and high between lo and hi
      and low between lo and hi and close between lo and hi
      and high >= greatest(open, close)
      and low <= least(open, close)
      and (volume is null or (volume >= 0 and volume <= 1e15))
  ),
  deduped as (
    -- Last row for a bucket wins, matching the client/Edge parse.
    -- No day-based retention any more: the rolling latest-300
    -- prune below decides what stays stored.
    select distinct on (bucket_start) *
    from checked
    order by bucket_start, ord desc
  ),
  upserted as (
    insert into public.market_candles as c
      (environment,symbol,timeframe,bucket_start,open,high,low,close,
       bid,ask,spread,ticks,volume,source,first_seen_at,updated_at)
    select p_environment, p_symbol, p_timeframe, bucket_start,
           open, high, low, close,
           null, null, null, 1, volume, 'metatrader_import',
           bucket_start, now()
    from deduped
    on conflict (environment,symbol,timeframe,bucket_start) do update set
      open = excluded.open,
      high = excluded.high,
      low = excluded.low,
      close = excluded.close,
      bid = null,
      ask = null,
      spread = null,
      ticks = 1,
      volume = excluded.volume,
      source = 'metatrader_import',
      first_seen_at = least(c.first_seen_at, excluded.first_seen_at),
      updated_at = now()
    where not (
      -- Protect the current live bucket: a stale import must not
      -- overwrite the candle live snapshots are still building.
      c.bucket_start >= to_timestamp(
        floor(extract(epoch from now()) / seconds) * seconds)
      and (c.source like 'ig_snapshot%' or c.source like 'public_fallback%'
           or c.source like 'seed+%')
    )
    returning (xmax = 0) as was_insert
  )
  select
    (select count(*) from deduped),
    (select count(*) from upserted where was_insert),
    (select count(*) from upserted where not was_insert)
  into total, inserted, updated;

  pruned := public.prune_market_candles(p_environment, p_symbol, p_timeframe);

  return jsonb_build_object(
    'inserted', inserted,
    'updated', updated,
    'skipped', total - inserted - updated,
    'pruned', pruned,
    'kept', 300,
    'candles', total);
end;
$$;
revoke all on function public.import_market_candles(text, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.import_market_candles(text, text, text, jsonb)
  to service_role;


-- 6. Shared SMC signal history. Analysis records only; written
-- and read exclusively through the market-prices Edge Function
-- (service role), exactly like market_candles: RLS on, no direct
-- anon/authenticated policy or grant.
create table if not exists public.market_signals (
  id uuid primary key default gen_random_uuid(),
  environment text not null default 'demo'
    check (environment in ('demo','live')),
  symbol text not null check (symbol in ('XAUUSD','EURUSD')),
  timeframe text not null
    check (timeframe in ('M1','M5','M15','H1','H4','D1')),
  direction text not null check (direction in ('up','down')),
  order_type text not null check (order_type in
    ('Market Buy','Market Sell','Buy Limit','Buy Stop',
     'Sell Limit','Sell Stop')),
  entry numeric(20,8) not null check (entry > 0),
  entry_zone_top numeric(20,8),
  entry_zone_bottom numeric(20,8),
  stop_loss numeric(20,8) not null check (stop_loss > 0),
  take_profit numeric(20,8) not null check (take_profit > 0),
  rr numeric(10,4),
  confidence integer not null default 0
    check (confidence between 0 and 100),
  reasons jsonb not null default '[]'::jsonb
    check (jsonb_typeof(reasons) = 'array'),
  invalidation text,
  current_price_at_signal numeric(20,8),
  status text not null default 'Pending' check (status in
    ('Pending','Active','TP','SL','Expired','Invalidated')),
  created_at timestamptz not null default now(),
  triggered_at timestamptz,
  result_at timestamptz,
  result_price numeric(20,8),
  result_r numeric(10,4),
  dedupe_key text not null unique,
  source text not null default 'smc_robot',
  updated_at timestamptz not null default now(),
  check (
    (direction = 'up'
      and order_type in ('Market Buy','Buy Limit','Buy Stop')
      and stop_loss < entry and take_profit > entry)
    or
    (direction = 'down'
      and order_type in ('Market Sell','Sell Limit','Sell Stop')
      and stop_loss > entry and take_profit < entry)
  ),
  check (entry_zone_top is null or entry_zone_bottom is null
         or entry_zone_top >= entry_zone_bottom)
);
create index if not exists market_signals_created_idx
  on public.market_signals (created_at desc);
create index if not exists market_signals_open_idx
  on public.market_signals (environment, symbol, timeframe, status);
comment on table public.market_signals is
  'Shared SMC analysis signal history (v13.15.0): order type, entry zone, SL/TP, status and result; analysis only, never orders. Edge Function (service role) is the sole reader/writer.';

alter table public.market_signals enable row level security;
drop policy if exists market_signals_approved_read on public.market_signals;
revoke all on public.market_signals from public, anon, authenticated;
grant all on public.market_signals to service_role;

drop trigger if exists set_updated_at on public.market_signals;
create trigger set_updated_at before update on public.market_signals
  for each row execute function public.set_updated_at();

-- Insert a signal once: on dedupe_key conflict the existing row
-- is returned unchanged (created=false), never duplicated and
-- never overwritten (its status/result history stays intact).
create or replace function public.upsert_market_signal(p_signal jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  row_out public.market_signals;
  was_created boolean := false;
begin
  if jsonb_typeof(p_signal) <> 'object'
     or coalesce(p_signal->>'dedupe_key','') = '' then
    raise exception 'invalid signal';
  end if;
  insert into public.market_signals (
    environment, symbol, timeframe, direction, order_type, entry,
    entry_zone_top, entry_zone_bottom, stop_loss, take_profit, rr,
    confidence, reasons, invalidation, current_price_at_signal,
    status, created_at, triggered_at, dedupe_key, source)
  values (
    coalesce(nullif(p_signal->>'environment',''), 'demo'),
    p_signal->>'symbol',
    p_signal->>'timeframe',
    p_signal->>'direction',
    p_signal->>'order_type',
    nullif(p_signal->>'entry','')::numeric,
    nullif(p_signal->>'entry_zone_top','')::numeric,
    nullif(p_signal->>'entry_zone_bottom','')::numeric,
    nullif(p_signal->>'stop_loss','')::numeric,
    nullif(p_signal->>'take_profit','')::numeric,
    nullif(p_signal->>'rr','')::numeric,
    coalesce(nullif(p_signal->>'confidence','')::integer, 0),
    coalesce(p_signal->'reasons', '[]'::jsonb),
    nullif(p_signal->>'invalidation',''),
    nullif(p_signal->>'current_price_at_signal','')::numeric,
    coalesce(nullif(p_signal->>'status',''), 'Pending'),
    coalesce(nullif(p_signal->>'created_at','')::timestamptz, now()),
    nullif(p_signal->>'triggered_at','')::timestamptz,
    p_signal->>'dedupe_key',
    coalesce(nullif(p_signal->>'source',''), 'smc_robot'))
  on conflict (dedupe_key) do nothing
  returning * into row_out;
  if row_out.id is not null then
    was_created := true;
  else
    select * into row_out from public.market_signals
    where dedupe_key = p_signal->>'dedupe_key';
  end if;
  return jsonb_build_object(
    'created', was_created,
    'signal', to_jsonb(row_out));
end;
$$;
revoke all on function public.upsert_market_signal(jsonb)
  from public, anon, authenticated;
grant execute on function public.upsert_market_signal(jsonb) to service_role;

-- Forward-only status transitions. Terminal states (TP, SL,
-- Expired, Invalidated) are immutable; Pending may go to Active
-- or a terminal state, Active only to a terminal state. Returns
-- the row plus whether this call changed it.
create or replace function public.update_market_signal_status(
  p_id uuid, p_status text, p_triggered_at timestamptz default null,
  p_result_at timestamptz default null,
  p_result_price numeric default null,
  p_result_r numeric default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  current_row public.market_signals;
  row_out public.market_signals;
begin
  if p_status not in ('Pending','Active','TP','SL','Expired','Invalidated') then
    raise exception 'invalid status';
  end if;
  select * into current_row from public.market_signals
  where id = p_id for update;
  if current_row.id is null then
    raise exception 'signal not found';
  end if;
  if current_row.status in ('TP','SL','Expired','Invalidated')
     or current_row.status = p_status
     or (current_row.status = 'Active' and p_status = 'Pending') then
    return jsonb_build_object(
      'changed', false, 'signal', to_jsonb(current_row));
  end if;
  update public.market_signals set
    status = p_status,
    triggered_at = coalesce(triggered_at, p_triggered_at,
      case when p_status = 'Active' then now() end),
    result_at = case
      when p_status in ('TP','SL','Expired','Invalidated')
        then coalesce(p_result_at, now())
      else result_at end,
    result_price = case
      when p_status in ('TP','SL','Expired','Invalidated')
        then coalesce(p_result_price, result_price)
      else result_price end,
    result_r = case
      when p_status in ('TP','SL','Expired','Invalidated')
        then coalesce(p_result_r, result_r)
      else result_r end
  where id = p_id
  returning * into row_out;
  return jsonb_build_object(
    'changed', true, 'signal', to_jsonb(row_out));
end;
$$;
revoke all on function public.update_market_signal_status(
  uuid, text, timestamptz, timestamptz, numeric, numeric)
  from public, anon, authenticated;
grant execute on function public.update_market_signal_status(
  uuid, text, timestamptz, timestamptz, numeric, numeric)
  to service_role;


-- 7. Per-user notification preferences (own row only).
create table if not exists public.market_notification_prefs (
  user_id uuid primary key
    references public.profiles (id) on delete cascade,
  in_app_enabled boolean not null default true,
  browser_enabled boolean not null default false,
  symbols text[] not null default array['XAUUSD','EURUSD'],
  min_confidence integer not null default 0
    check (min_confidence between 0 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (symbols <@ array['XAUUSD','EURUSD'])
);
comment on table public.market_notification_prefs is
  'Per-user Market signal notification preferences (v13.15.0); own-row RLS only.';

alter table public.market_notification_prefs enable row level security;
drop policy if exists market_notification_prefs_owner_all
  on public.market_notification_prefs;
create policy market_notification_prefs_owner_all
  on public.market_notification_prefs
  for all to authenticated
  using (auth.uid() = user_id and public.is_approved())
  with check (auth.uid() = user_id and public.is_approved());
revoke all on public.market_notification_prefs from public, anon;
grant select, insert, update, delete
  on public.market_notification_prefs to authenticated;
grant all on public.market_notification_prefs to service_role;

drop trigger if exists set_updated_at on public.market_notification_prefs;
create trigger set_updated_at before update
  on public.market_notification_prefs
  for each row execute function public.set_updated_at();

-- 8. Web Push subscriptions (own rows only). Stored so a future
-- VAPID-configured push sender can reach closed apps; without
-- VAPID keys nothing is subscribed and nothing is sent.
create table if not exists public.market_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null
    references public.profiles (id) on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, endpoint)
);
create index if not exists market_push_subscriptions_user_idx
  on public.market_push_subscriptions (user_id);
comment on table public.market_push_subscriptions is
  'Per-user Web Push subscriptions for Market signals (v13.15.0); own-row RLS only, used only when VAPID keys are configured.';

alter table public.market_push_subscriptions enable row level security;
drop policy if exists market_push_subscriptions_owner_all
  on public.market_push_subscriptions;
create policy market_push_subscriptions_owner_all
  on public.market_push_subscriptions
  for all to authenticated
  using (auth.uid() = user_id and public.is_approved())
  with check (auth.uid() = user_id and public.is_approved());
revoke all on public.market_push_subscriptions from public, anon;
grant select, insert, update, delete
  on public.market_push_subscriptions to authenticated;
grant all on public.market_push_subscriptions to service_role;

drop trigger if exists set_updated_at on public.market_push_subscriptions;
create trigger set_updated_at before update
  on public.market_push_subscriptions
  for each row execute function public.set_updated_at();


insert into public.app_meta (key, value)
values ('schema_version','13.15.0'), ('app_version','13.15.0')
on conflict (key) do update set value=excluded.value, updated_at=now();

-- Reminder (run separately, NOT inside this file/transaction):
--   VACUUM ANALYZE public.market_candles;

-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.15.1 delta (0017):
-- Strict M15-only SMC signals (min 1:4 RR, confidence >= 70) +
-- Telegram notifications (Edge Function secrets only, no schema)
-- ============================================================================
-- Run AFTER v13.15.0. Idempotent. Back up first (Settings ->
-- Personal backup, plus a database backup if you have one), then
-- run this whole file once in the Supabase SQL Editor. Expect
-- "Success. No rows returned".
--
-- WHAT THIS DELETES (shared SMC signal history only -- never user
-- financial records, trades, candles or journal symbols):
--   * every market_signals row that is not M15 XAUUSD/EURUSD;
--   * every signal with rr < 4 (or rr missing) or confidence < 70
--     (the old 1:2 / low-confidence setups do not meet the strict
--     v13.15.1 quality gate, open or historical alike);
--   * older duplicate OPEN signals per (environment, symbol,
--     direction), keeping the newest, so exactly one Pending/
--     Active signal per symbol/direction can exist from now on.
-- Then check constraints enforce timeframe = 'M15', rr >= 4 and
-- confidence >= 70 for every future row, a partial unique index
-- enforces one open signal per symbol/direction, and the
-- upsert_market_signal RPC re-validates the same rules.
-- Telegram needs no table/column: the market-prices Edge Function
-- reads TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID from Edge Function
-- secrets only. Never put those values in SQL, the repo or the
-- frontend.
-- ============================================================================

-- 1. Remove signals that fail the strict gate (see header).
delete from public.market_signals
where timeframe <> 'M15'
   or symbol not in ('XAUUSD', 'EURUSD')
   or rr is null
   or rr < 4
   or confidence < 70;

-- 2. One open signal per (environment, symbol, direction):
-- delete older open duplicates, keep the newest.
delete from public.market_signals s
using (
  select id,
         row_number() over (
           partition by environment, symbol, direction
           order by created_at desc, id desc
         ) as rn
  from public.market_signals
  where status in ('Pending', 'Active')
) ranked
where s.id = ranked.id
  and ranked.rn > 1;

-- 3. Strict check constraints for every future row. The older
-- broader checks from 0016 (timeframe list, confidence 0-100) may
-- remain; these narrower named checks are the binding ones.
alter table public.market_signals
  drop constraint if exists market_signals_timeframe_m15_check;
alter table public.market_signals
  add constraint market_signals_timeframe_m15_check
  check (timeframe = 'M15');

alter table public.market_signals
  drop constraint if exists market_signals_rr_min_check;
alter table public.market_signals
  add constraint market_signals_rr_min_check
  check (rr is not null and rr >= 4);

alter table public.market_signals
  drop constraint if exists market_signals_confidence_min_check;
alter table public.market_signals
  add constraint market_signals_confidence_min_check
  check (confidence >= 70 and confidence <= 100);

create unique index if not exists market_signals_one_open_idx
  on public.market_signals (environment, symbol, direction)
  where status in ('Pending', 'Active');

comment on table public.market_signals is
  'Shared strict SMC analysis signal history (v13.15.1): M15 XAUUSD/EURUSD only, minimum 1:4 RR, confidence >= 70, kill zone + HTF + sweep + displacement + FVG/OB required, 4-hour cooldown; order type, entry zone, SL/TP, status and result; analysis only, never orders. Edge Function (service role) is the sole reader/writer; Telegram alerts use Edge Function secrets only.';

-- 4. Insert RPC re-validates the strict gate (defence in depth;
-- the Edge Function validates first and strips the quality
-- attestation, which is not a column). Dedupe behaviour is
-- unchanged: on dedupe_key conflict the existing row is returned.
create or replace function public.upsert_market_signal(p_signal jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  row_out public.market_signals;
  was_created boolean := false;
begin
  if jsonb_typeof(p_signal) <> 'object'
     or coalesce(p_signal->>'dedupe_key','') = '' then
    raise exception 'invalid signal';
  end if;
  if coalesce(p_signal->>'timeframe','') <> 'M15'
     or coalesce(p_signal->>'symbol','') not in ('XAUUSD','EURUSD')
     or nullif(p_signal->>'rr','')::numeric is null
     or nullif(p_signal->>'rr','')::numeric < 4
     or coalesce(nullif(p_signal->>'confidence','')::integer, 0) < 70 then
    raise exception 'signal fails strict M15 quality gate';
  end if;
  insert into public.market_signals (
    environment, symbol, timeframe, direction, order_type, entry,
    entry_zone_top, entry_zone_bottom, stop_loss, take_profit, rr,
    confidence, reasons, invalidation, current_price_at_signal,
    status, created_at, triggered_at, dedupe_key, source)
  values (
    coalesce(nullif(p_signal->>'environment',''), 'demo'),
    p_signal->>'symbol',
    p_signal->>'timeframe',
    p_signal->>'direction',
    p_signal->>'order_type',
    nullif(p_signal->>'entry','')::numeric,
    nullif(p_signal->>'entry_zone_top','')::numeric,
    nullif(p_signal->>'entry_zone_bottom','')::numeric,
    nullif(p_signal->>'stop_loss','')::numeric,
    nullif(p_signal->>'take_profit','')::numeric,
    nullif(p_signal->>'rr','')::numeric,
    coalesce(nullif(p_signal->>'confidence','')::integer, 0),
    coalesce(p_signal->'reasons', '[]'::jsonb),
    nullif(p_signal->>'invalidation',''),
    nullif(p_signal->>'current_price_at_signal','')::numeric,
    coalesce(nullif(p_signal->>'status',''), 'Pending'),
    coalesce(nullif(p_signal->>'created_at','')::timestamptz, now()),
    nullif(p_signal->>'triggered_at','')::timestamptz,
    p_signal->>'dedupe_key',
    coalesce(nullif(p_signal->>'source',''), 'smc_robot'))
  on conflict (dedupe_key) do nothing
  returning * into row_out;
  if row_out.id is not null then
    was_created := true;
  else
    select * into row_out from public.market_signals
    where dedupe_key = p_signal->>'dedupe_key';
  end if;
  return jsonb_build_object(
    'created', was_created,
    'signal', to_jsonb(row_out));
end;
$$;
revoke all on function public.upsert_market_signal(jsonb)
  from public, anon, authenticated;
grant execute on function public.upsert_market_signal(jsonb) to service_role;

insert into public.app_meta (key, value)
values ('schema_version','13.15.1'), ('app_version','13.15.1')
on conflict (key) do update set value=excluded.value, updated_at=now();

-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.15.2 delta (0018):
-- Background Market evaluator: pg_cron + pg_net every minute ->
-- market-prices Edge Function (collect XAUUSD/EURUSD, rolling
-- latest 300 candles, strict M15 SMC signals, Telegram alerts
-- with the app closed)
-- ============================================================================
-- Run AFTER v13.15.1. Idempotent: safe to run again (the cron job
-- is replaced, never duplicated). Back up first (Settings ->
-- Personal backup, plus a database backup if you have one), then
-- run this whole file once in the Supabase SQL Editor. Expect
-- "Success. No rows returned" (notices about extensions/secrets
-- are guidance, not errors -- see below).
--
-- WHAT THIS CREATES (shared Market data only -- never user
-- financial records, trades or journal data; nothing is deleted
-- except background run logs older than the newest 10,080):
--   * market_background_runs -- one row per evaluator run
--     (running/success/partial/error, trigger, sanitized details).
--     A partial unique index allows exactly one 'running' row, so
--     overlapping minute ticks can never evaluate twice.
--   * market_signal_notifications -- exactly-once Telegram claim
--     per (signal, event): new/triggered/tp/sl are claimed
--     atomically before sending, failures are retried by the
--     background evaluator, successes are never resent.
--   * invoke_market_background_evaluator() -- called by pg_cron
--     every minute; reads the internal secret, the Edge Function
--     URL and the publishable anon key from Supabase Vault BY NAME
--     at call time and POSTs {action:"background_evaluate"} via
--     pg_net with an x-market-cron-secret header.
--   * the pg_cron job 'finjournal-market-background-every-minute'
--     with schedule '* * * * *' (when pg_cron + pg_net exist).
--
-- SECRETS: no secret VALUE is in this file, the repo or the cron
-- job command. Before/after running this file you must create
-- (values only in the Dashboard, never in SQL/GitHub/chat):
--   * Edge Function secret MARKET_CRON_SECRET (a long random
--     value you generate, at least 16 characters, 32+ advised);
--   * Vault secret market_cron_secret = the SAME value;
--   * Vault secret market_edge_function_url =
--     https://YOUR-PROJECT-REF.supabase.co/functions/v1/market-prices
--   * Vault secret market_supabase_anon_key = your publishable
--     anon key (lets pg_net pass the platform Verify JWT check;
--     it is the public key, NOT the service-role key -- the
--     service-role key is never sent over HTTP).
-- Full step-by-step: BACKGROUND-EVALUATOR-SETUP-v13.15.2.md.
-- Until the Vault secrets exist the minute tick is a harmless
-- no-op (notice in the cron log) and the Market page shows
-- "Waiting for the first background check".
--
-- EXTENSIONS: this file tries to enable pg_cron / pg_net /
-- supabase_vault and never fails if it cannot (some projects must
-- enable them in Dashboard -> Database -> Extensions first). If
-- the notice says extensions are missing, enable pg_cron and
-- pg_net there, then run this file again to create the job.
-- ============================================================================

-- 1. Extensions (best-effort; guidance notice instead of failure).
do $$
begin
  begin
    execute 'create extension if not exists pg_cron with schema pg_catalog';
  exception when others then
    raise notice 'pg_cron not enabled here (%). Enable it in Dashboard -> Database -> Extensions, then re-run this file.', sqlerrm;
  end;
  begin
    execute 'create extension if not exists pg_net';
  exception when others then
    raise notice 'pg_net not enabled here (%). Enable it in Dashboard -> Database -> Extensions, then re-run this file.', sqlerrm;
  end;
  begin
    execute 'create extension if not exists supabase_vault';
  exception when others then
    raise notice 'supabase_vault not enabled here (%). Vault is normally preinstalled; check Dashboard -> Database -> Extensions.', sqlerrm;
  end;
end;
$$;

-- 2. Background run log + overlap claim. Service-role only, like
-- market_candles / market_signals: RLS on, no client policy.
create table if not exists public.market_background_runs (
  id uuid primary key default gen_random_uuid(),
  trigger text not null default 'cron'
    check (trigger in ('cron', 'manual')),
  status text not null default 'running'
    check (status in ('running', 'success', 'partial', 'error')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  error_code text,
  details jsonb not null default '{}'::jsonb
    check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists market_background_runs_started_idx
  on public.market_background_runs (started_at desc);
-- Exactly one run may be 'running' at a time, database-enforced:
-- a minute tick that arrives while the previous run is still
-- working is skipped, never queued or doubled.
create unique index if not exists market_background_runs_one_running_idx
  on public.market_background_runs ((true))
  where status = 'running';
comment on table public.market_background_runs is
  'Background Market evaluator run log (v13.15.2): one row per pg_cron/manual run, exactly one running at a time, sanitized details only (never secrets). Edge Function (service role) is the sole reader/writer; Market UI shows the last check via the market-prices function.';

alter table public.market_background_runs enable row level security;
revoke all on public.market_background_runs from public, anon, authenticated;
grant all on public.market_background_runs to service_role;

drop trigger if exists set_updated_at on public.market_background_runs;
create trigger set_updated_at before update
  on public.market_background_runs
  for each row execute function public.set_updated_at();

-- 3. Exactly-once Telegram notification claims.
create table if not exists public.market_signal_notifications (
  signal_id uuid not null
    references public.market_signals (id) on delete cascade,
  event text not null check (event in ('new', 'triggered', 'tp', 'sl')),
  status text not null default 'claimed'
    check (status in ('claimed', 'sent', 'failed', 'not_configured', 'skipped')),
  attempts integer not null default 0 check (attempts >= 0),
  claimed_at timestamptz,
  sent_at timestamptz,
  http_status integer,
  last_error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (signal_id, event)
);
create index if not exists market_signal_notifications_pending_idx
  on public.market_signal_notifications (status, updated_at);
comment on table public.market_signal_notifications is
  'Exactly-once Telegram alert claims per signal/event (v13.15.2): claimed atomically before sending, failed/not-configured attempts retried by the background evaluator, sent alerts never resent. Service-role only.';

alter table public.market_signal_notifications enable row level security;
revoke all on public.market_signal_notifications
  from public, anon, authenticated;
grant all on public.market_signal_notifications to service_role;

drop trigger if exists set_updated_at on public.market_signal_notifications;
create trigger set_updated_at before update
  on public.market_signal_notifications
  for each row execute function public.set_updated_at();

-- 4. Claim one background run. Serializes claimants with an
-- advisory transaction lock, marks a run abandoned for over
-- 10 minutes (Edge Function died mid-run) as error so the next
-- tick can proceed, and prunes the log to the newest 10,080 runs
-- (about a week of minute ticks). Returns claimed=false plus the
-- current running row when a run is already in progress.
create or replace function public.claim_market_background_run(
  p_trigger text default 'cron')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  row_out public.market_background_runs;
begin
  if coalesce(p_trigger, '') not in ('cron', 'manual') then
    raise exception 'invalid trigger';
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('finjournal_market_background', 0));
  update public.market_background_runs
  set status = 'error', finished_at = now(),
      error_code = 'stale_run_timeout'
  where status = 'running'
    and started_at < now() - interval '10 minutes';
  begin
    insert into public.market_background_runs (trigger, status)
    values (p_trigger, 'running')
    returning * into row_out;
  exception when unique_violation then
    select * into row_out from public.market_background_runs
    where status = 'running'
    order by started_at desc
    limit 1;
    return jsonb_build_object(
      'claimed', false, 'reason', 'already_running',
      'run', to_jsonb(row_out));
  end;
  delete from public.market_background_runs
  where id in (
    select id from public.market_background_runs
    order by started_at desc
    offset 10080
  );
  return jsonb_build_object(
    'claimed', true, 'run', to_jsonb(row_out));
end;
$$;
revoke all on function public.claim_market_background_run(text)
  from public, anon, authenticated;
grant execute on function public.claim_market_background_run(text)
  to service_role;

-- 5. Finish a claimed run (only the running row can finish;
-- finishing twice is a harmless no-op returning the stored row).
create or replace function public.finish_market_background_run(
  p_run_id uuid, p_status text,
  p_details jsonb default '{}'::jsonb, p_error_code text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  row_out public.market_background_runs;
begin
  if coalesce(p_status, '') not in ('success', 'partial', 'error') then
    raise exception 'invalid run status';
  end if;
  update public.market_background_runs
  set status = p_status, finished_at = now(),
      details = coalesce(p_details, '{}'::jsonb),
      error_code = p_error_code
  where id = p_run_id and status = 'running'
  returning * into row_out;
  if row_out.id is null then
    select * into row_out from public.market_background_runs
    where id = p_run_id;
    return jsonb_build_object(
      'changed', false, 'run', to_jsonb(row_out));
  end if;
  return jsonb_build_object(
    'changed', true, 'run', to_jsonb(row_out));
end;
$$;
revoke all on function public.finish_market_background_run(
    uuid, text, jsonb, text)
  from public, anon, authenticated;
grant execute on function public.finish_market_background_run(
    uuid, text, jsonb, text)
  to service_role;

-- 6. Claim one Telegram alert. First claim wins; a failed or
-- not-configured attempt may be reclaimed (retry), a claim
-- abandoned for over 10 minutes may be reclaimed, and a sent
-- alert can never be claimed again.
create or replace function public.claim_market_signal_notification(
  p_signal_id uuid, p_event text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  row_out public.market_signal_notifications;
begin
  if coalesce(p_event, '') not in ('new', 'triggered', 'tp', 'sl') then
    raise exception 'invalid notification event';
  end if;
  insert into public.market_signal_notifications as n
    (signal_id, event, status, attempts, claimed_at)
  values (p_signal_id, p_event, 'claimed', 1, now())
  on conflict (signal_id, event) do update set
    status = 'claimed',
    attempts = n.attempts + 1,
    claimed_at = now(),
    updated_at = now()
  where n.status in ('failed', 'not_configured')
     or (n.status = 'claimed'
         and n.claimed_at < now() - interval '10 minutes')
  returning * into row_out;
  if row_out.signal_id is null then
    select * into row_out from public.market_signal_notifications
    where signal_id = p_signal_id and event = p_event;
    return jsonb_build_object(
      'claimed', false, 'notification', to_jsonb(row_out));
  end if;
  return jsonb_build_object(
    'claimed', true, 'notification', to_jsonb(row_out));
end;
$$;
revoke all on function public.claim_market_signal_notification(uuid, text)
  from public, anon, authenticated;
grant execute on function public.claim_market_signal_notification(uuid, text)
  to service_role;

-- 7. Record a claimed alert's outcome.
create or replace function public.finish_market_signal_notification(
  p_signal_id uuid, p_event text, p_status text,
  p_http_status integer default null, p_error_code text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  row_out public.market_signal_notifications;
begin
  if coalesce(p_status, '') not in ('sent', 'failed', 'not_configured') then
    raise exception 'invalid notification status';
  end if;
  update public.market_signal_notifications
  set status = p_status,
      sent_at = case when p_status = 'sent' then now() else sent_at end,
      http_status = p_http_status,
      last_error_code = p_error_code
  where signal_id = p_signal_id and event = p_event
    and status = 'claimed'
  returning * into row_out;
  if row_out.signal_id is null then
    select * into row_out from public.market_signal_notifications
    where signal_id = p_signal_id and event = p_event;
    return jsonb_build_object(
      'changed', false, 'notification', to_jsonb(row_out));
  end if;
  return jsonb_build_object(
    'changed', true, 'notification', to_jsonb(row_out));
end;
$$;
revoke all on function public.finish_market_signal_notification(
    uuid, text, text, integer, text)
  from public, anon, authenticated;
grant execute on function public.finish_market_signal_notification(
    uuid, text, text, integer, text)
  to service_role;

-- 8. Alerts due a retry, with their signal row: failed after
-- 1 minute, not-configured after 15 minutes (so a project without
-- Telegram secrets does not churn every tick), abandoned claims
-- after 10 minutes. Capped at 50 attempts per alert.
create or replace function public.list_pending_market_signal_notifications(
  p_limit integer default 10)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  result jsonb;
begin
  select coalesce(jsonb_agg(item order by item_updated_at), '[]'::jsonb)
  into result
  from (
    select n.updated_at as item_updated_at,
           jsonb_build_object(
             'signal_id', n.signal_id,
             'event', n.event,
             'status', n.status,
             'attempts', n.attempts,
             'signal', to_jsonb(s)) as item
    from public.market_signal_notifications n
    join public.market_signals s on s.id = n.signal_id
    where n.attempts < 50
      and ((n.status = 'failed'
            and n.updated_at < now() - interval '1 minute')
        or (n.status = 'not_configured'
            and n.updated_at < now() - interval '15 minutes')
        or (n.status = 'claimed'
            and n.claimed_at < now() - interval '10 minutes'))
    order by n.updated_at asc
    limit least(greatest(coalesce(p_limit, 10), 1), 20)
  ) pending;
  return result;
end;
$$;
revoke all on function public.list_pending_market_signal_notifications(integer)
  from public, anon, authenticated;
grant execute on function public.list_pending_market_signal_notifications(integer)
  to service_role;

-- 9. The pg_cron target. Reads Vault secrets BY NAME at call time
-- (values never appear in SQL, the cron job command or logs),
-- then POSTs the background_evaluate action via pg_net. Returns
-- the pg_net request id, or null (with a notice) when setup is
-- incomplete -- a harmless no-op tick, never an error storm.
-- Only the job owner (postgres, via pg_cron) can execute this:
-- no anon/authenticated/service-role grant.
create or replace function public.invoke_market_background_evaluator()
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_secret text;
  v_url text;
  v_anon_key text;
  v_headers jsonb;
  v_request_id bigint;
begin
  begin
    select decrypted_secret into v_secret
    from vault.decrypted_secrets
    where name = 'market_cron_secret';
    select decrypted_secret into v_url
    from vault.decrypted_secrets
    where name = 'market_edge_function_url';
    select decrypted_secret into v_anon_key
    from vault.decrypted_secrets
    where name = 'market_supabase_anon_key';
  exception when others then
    raise notice 'FinJournal background evaluator: Vault is not readable (%). Finish BACKGROUND-EVALUATOR-SETUP-v13.15.2.md.', sqlerrm;
    return null;
  end;
  if v_secret is null or length(v_secret) < 16 then
    raise notice 'FinJournal background evaluator: Vault secret market_cron_secret is missing or too short; tick skipped.';
    return null;
  end if;
  if v_url is null
     or (v_url not like 'https://%/functions/v1/market-prices'
         and v_url not like 'https://%/functions/v1/market-prices/') then
    raise notice 'FinJournal background evaluator: Vault secret market_edge_function_url is missing or not a market-prices function URL; tick skipped.';
    return null;
  end if;
  v_headers := jsonb_build_object(
    'Content-Type', 'application/json',
    'x-market-cron-secret', v_secret);
  -- Publishable anon key (public, RLS-protected) so the platform
  -- Verify JWT check passes; the internal secret above is the
  -- actual background credential. Never the service-role key.
  if v_anon_key is not null and v_anon_key <> '' then
    v_headers := v_headers || jsonb_build_object(
      'Authorization', 'Bearer ' || v_anon_key,
      'apikey', v_anon_key);
  end if;
  begin
    select net.http_post(
      url := v_url,
      headers := v_headers,
      body := jsonb_build_object(
        'action', 'background_evaluate', 'trigger', 'cron'),
      timeout_milliseconds := 60000
    ) into v_request_id;
  exception when others then
    raise notice 'FinJournal background evaluator: pg_net call failed (%). Is pg_net enabled?', sqlerrm;
    return null;
  end;
  return v_request_id;
end;
$$;
revoke all on function public.invoke_market_background_evaluator()
  from public, anon, authenticated, service_role;
comment on function public.invoke_market_background_evaluator() is
  'pg_cron target (v13.15.2): reads market_cron_secret / market_edge_function_url / market_supabase_anon_key from Vault by name and POSTs background_evaluate to market-prices via pg_net with the x-market-cron-secret header. No secret value in SQL.';

-- 10. Schedule every minute (idempotent: replace any existing job
-- with the same name). Skips with a notice when the extensions
-- are not enabled yet; re-run this file after enabling them.
do $$
declare
  v_jobid bigint;
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from pg_extension where extname = 'pg_net') then
    execute 'select jobid from cron.job where jobname = $1'
      into v_jobid
      using 'finjournal-market-background-every-minute';
    if v_jobid is not null then
      execute 'select cron.unschedule($1)' using v_jobid;
    end if;
    execute 'select cron.schedule($1, $2, $3)'
      into v_jobid
      using 'finjournal-market-background-every-minute',
            '* * * * *',
            'select public.invoke_market_background_evaluator();';
    raise notice 'FinJournal background evaluator scheduled every minute (pg_cron job %).', v_jobid;
  else
    raise notice 'FinJournal background evaluator NOT scheduled: enable pg_cron and pg_net in Dashboard -> Database -> Extensions, then re-run this file.';
  end if;
exception when others then
  raise notice 'FinJournal background evaluator could not be scheduled (%). Enable pg_cron and pg_net in Dashboard -> Database -> Extensions, then re-run this file.', sqlerrm;
end;
$$;

insert into public.app_meta (key, value)
values ('schema_version','13.15.2'), ('app_version','13.15.2')
on conflict (key) do update set value=excluded.value, updated_at=now();

-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.15.3 delta (0019):
-- Strict signals move from M15 / minimum 1:4 RR to
-- M5 / minimum 1:3 RR (confidence >= 70 unchanged)
-- ============================================================================
-- Run AFTER v13.15.2. Idempotent: safe to run again. Back up
-- first (Settings -> Personal backup, plus a database backup if
-- you have one), then run this whole file once in the Supabase
-- SQL Editor. Expect "Success. No rows returned".
--
-- WHAT THIS DELETES (shared SMC signal history only -- never user
-- financial records, trades, candles or journal symbols):
--   * every market_signals row that is not M5 XAUUSD/EURUSD
--     (including every old M15 signal, open or historical);
--   * every signal with rr < 3 (or rr missing), confidence < 70,
--     a recomputed RR from entry/SL/TP under 1:3, stop/target on
--     the wrong side of entry, or no FVG/OB entry zone containing
--     the entry (the old M15 / 1:4 history does not meet the
--     strict v13.15.3 gate);
--   * older duplicate OPEN signals per (environment, symbol,
--     direction), keeping the newest, so exactly one Pending/
--     Active signal per symbol/direction can exist.
-- Telegram claim rows for deleted signals cascade away with them
-- (market_signal_notifications.signal_id on delete cascade), so
-- no stale alert can be retried for a deleted M15 signal.
-- Then check constraints enforce timeframe = 'M5', rr >= 3 and
-- confidence >= 70 for every future row, the partial unique index
-- keeps one open signal per symbol/direction, and the
-- upsert_market_signal RPC re-validates the same rules. The
-- 2-hour per-symbol/direction cooldown (24 M5 bars) is enforced
-- in the browser + Edge Function from the shared signal logic.
--
-- PRESERVED UNCHANGED: the every-minute pg_cron job
-- 'finjournal-market-background-every-minute', pg_net, the
-- market_background_runs / market_signal_notifications tables
-- and their RPCs, and every secret setup (Edge Function secrets
-- MARKET_CRON_SECRET / TELEGRAM_* / IG_* and the Vault secrets
-- market_cron_secret / market_edge_function_url /
-- market_supabase_anon_key, by name only -- no values in SQL).
-- This file creates no secret and touches no cron job.
--
-- VERIFY JWT: turn Verify JWT OFF for the market-prices Edge
-- Function ONLY when redeploying it. The project publishable key
-- (sb_publishable_...) is not a JWT, so the platform Verify JWT
-- check rejects pg_net's background call before the function
-- runs. The function still enforces its own gate itself: a
-- verified signed-in approved user for every normal action, and
-- the exact internal MARKET_CRON_SECRET header (or an
-- owner/admin login) for background_evaluate. Every other Edge
-- Function keeps Verify JWT ON.
-- ============================================================================

-- 1. Remove signals that fail the strict M5 gate (see header).
-- RR is recomputed from entry/SL/TP, never trusted from the
-- stored rr column alone.
delete from public.market_signals
where timeframe <> 'M5'
   or symbol not in ('XAUUSD', 'EURUSD')
   or rr is null
   or rr < 3
   or confidence < 70
   or confidence > 100
   or entry_zone_top is null
   or entry_zone_bottom is null
   or entry < entry_zone_bottom
   or entry > entry_zone_top
   or entry = stop_loss
   or (direction = 'up'
       and not (stop_loss < entry and take_profit > entry))
   or (direction = 'down'
       and not (stop_loss > entry and take_profit < entry))
   or abs(take_profit - entry) / nullif(abs(entry - stop_loss), 0) < 3;

-- 2. One open signal per (environment, symbol, direction):
-- delete older open duplicates, keep the newest.
delete from public.market_signals s
using (
  select id,
         row_number() over (
           partition by environment, symbol, direction
           order by created_at desc, id desc
         ) as rn
  from public.market_signals
  where status in ('Pending', 'Active')
) ranked
where s.id = ranked.id
  and ranked.rn > 1;

-- 3. Strict check constraints for every future row. The old
-- M15-only check is dropped; the broader timeframe-list and
-- confidence checks from 0016 may remain underneath.
alter table public.market_signals
  drop constraint if exists market_signals_timeframe_m15_check;
alter table public.market_signals
  drop constraint if exists market_signals_timeframe_m5_check;
alter table public.market_signals
  add constraint market_signals_timeframe_m5_check
  check (timeframe = 'M5');

alter table public.market_signals
  drop constraint if exists market_signals_rr_min_check;
alter table public.market_signals
  add constraint market_signals_rr_min_check
  check (rr is not null and rr >= 3);

alter table public.market_signals
  drop constraint if exists market_signals_confidence_min_check;
alter table public.market_signals
  add constraint market_signals_confidence_min_check
  check (confidence >= 70 and confidence <= 100);

create unique index if not exists market_signals_one_open_idx
  on public.market_signals (environment, symbol, direction)
  where status in ('Pending', 'Active');

comment on table public.market_signals is
  'Shared strict SMC analysis signal history (v13.15.3): M5 XAUUSD/EURUSD only, minimum 1:3 RR to the nearest realistic opposing liquidity/structure level, confidence >= 70, kill zone + HTF alignment + sweep + displacement + FVG/OB required, 2-hour cooldown, one open per symbol/direction; order type, entry zone, SL/TP, status and result; analysis only, never orders. Edge Function (service role) is the sole reader/writer; Telegram alerts use Edge Function secrets only.';

-- Background tables/job are preserved; refresh their comments so
-- the database itself describes the M5 rules. No table, RPC,
-- cron job or secret setup is changed by this file.
comment on table public.market_background_runs is
  'Background Market evaluator run log (v13.15.3): one row per pg_cron/manual run (every minute, strict M5 signals), exactly one running at a time, sanitized details only (never secrets). Edge Function (service role) is the sole reader/writer; Market UI shows the last check via the market-prices function.';
comment on table public.market_signal_notifications is
  'Exactly-once Telegram alert claims per signal/event (v13.15.3, strict M5 signals): claimed atomically before sending, failed/not-configured attempts retried by the background evaluator, sent alerts never resent. Service-role only.';
comment on function public.invoke_market_background_evaluator() is
  'pg_cron target (v13.15.3): reads market_cron_secret / market_edge_function_url / market_supabase_anon_key from Vault by name and POSTs background_evaluate (strict M5 signals) to market-prices via pg_net with the x-market-cron-secret header. Verify JWT is OFF for market-prices only (publishable sb_publishable_ key is not a JWT); the function enforces the internal-secret / approved-user gate itself. No secret value in SQL.';

-- 4. Insert RPC re-validates the strict gate (defence in depth;
-- the Edge Function validates first and strips the quality
-- attestation, which is not a column). Dedupe behaviour is
-- unchanged: on dedupe_key conflict the existing row is returned.
create or replace function public.upsert_market_signal(p_signal jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  row_out public.market_signals;
  was_created boolean := false;
begin
  if jsonb_typeof(p_signal) <> 'object'
     or coalesce(p_signal->>'dedupe_key','') = '' then
    raise exception 'invalid signal';
  end if;
  if coalesce(p_signal->>'timeframe','') <> 'M5'
     or coalesce(p_signal->>'symbol','') not in ('XAUUSD','EURUSD')
     or nullif(p_signal->>'rr','')::numeric is null
     or nullif(p_signal->>'rr','')::numeric < 3
     or coalesce(nullif(p_signal->>'confidence','')::integer, 0) < 70 then
    raise exception 'signal fails strict M5 quality gate';
  end if;
  insert into public.market_signals (
    environment, symbol, timeframe, direction, order_type, entry,
    entry_zone_top, entry_zone_bottom, stop_loss, take_profit, rr,
    confidence, reasons, invalidation, current_price_at_signal,
    status, created_at, triggered_at, dedupe_key, source)
  values (
    coalesce(nullif(p_signal->>'environment',''), 'demo'),
    p_signal->>'symbol',
    p_signal->>'timeframe',
    p_signal->>'direction',
    p_signal->>'order_type',
    nullif(p_signal->>'entry','')::numeric,
    nullif(p_signal->>'entry_zone_top','')::numeric,
    nullif(p_signal->>'entry_zone_bottom','')::numeric,
    nullif(p_signal->>'stop_loss','')::numeric,
    nullif(p_signal->>'take_profit','')::numeric,
    nullif(p_signal->>'rr','')::numeric,
    coalesce(nullif(p_signal->>'confidence','')::integer, 0),
    coalesce(p_signal->'reasons', '[]'::jsonb),
    nullif(p_signal->>'invalidation',''),
    nullif(p_signal->>'current_price_at_signal','')::numeric,
    coalesce(nullif(p_signal->>'status',''), 'Pending'),
    coalesce(nullif(p_signal->>'created_at','')::timestamptz, now()),
    nullif(p_signal->>'triggered_at','')::timestamptz,
    p_signal->>'dedupe_key',
    coalesce(nullif(p_signal->>'source',''), 'smc_robot'))
  on conflict (dedupe_key) do nothing
  returning * into row_out;
  if row_out.id is not null then
    was_created := true;
  else
    select * into row_out from public.market_signals
    where dedupe_key = p_signal->>'dedupe_key';
  end if;
  return jsonb_build_object(
    'created', was_created,
    'signal', to_jsonb(row_out));
end;
$$;
revoke all on function public.upsert_market_signal(jsonb)
  from public, anon, authenticated;
grant execute on function public.upsert_market_signal(jsonb) to service_role;

insert into public.app_meta (key, value)
values ('schema_version','13.15.3'), ('app_version','13.15.3')
on conflict (key) do update set value=excluded.value, updated_at=now();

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

-- FinJournal OS (Supabase Edition) -- v13.17.0 delta (0022):
-- Trilingual interface: English / Deutsch / فارسی.
-- Adds public.profiles.language ('en' | 'de' | 'fa', default 'en')
-- so each user's UI language is saved on their own account and
-- follows them across devices; the sign-in screen choice is kept
-- on the device and applied at sign-in. Account emails and the
-- owner's Telegram signal alerts use this saved language.
-- No existing policy change is needed: the own-profile update
-- policy already lets a user update their own row, and the
-- protect_profile_privileges trigger only blocks role/status/
-- modules/email changes, so language is own-profile editable
-- while strict per-user isolation is preserved exactly.
-- Records, amounts, dates and calculations are untouched.
-- Strict M5 XAUUSD/EURUSD signals (minimum 1:3 RR, confidence
-- >= 70, kill zone + HTF + sweep + displacement + FVG/OB,
-- 2-hour cooldown, background evaluator every minute, Telegram
-- alerts) are preserved exactly as v13.16.1 left them: no
-- signal, candle, cron or market table change in this delta.
-- Run AFTER v13.16.1. Idempotent: safe to run again. Back up
-- first (Settings -> My backup, keep the file off the site).

alter table public.profiles
  add column if not exists language text not null default 'en';

-- Normalise any null/invalid value left by an earlier partial run.
update public.profiles
set language = 'en'
where language is null or language not in ('en', 'de', 'fa');

alter table public.profiles
  alter column language set default 'en',
  alter column language set not null;

do $$
begin
  alter table public.profiles
    add constraint profiles_language_check
    check (language in ('en', 'de', 'fa'));
exception
  when duplicate_object then null;
end $$;

comment on column public.profiles.language is
  'UI language: en (English), de (Deutsch) or fa (فارسی). '
  'Saved per user; English is the default.';

-- New accounts keep the language chosen on the sign-in screen
-- (sent in auth metadata); anything else falls back to English.
-- Everything else in the trigger is unchanged from v11.2.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles
    (id, email, name, status, email_verified, language)
  values (
    new.id,
    new.email,
    coalesce(nullif(new.raw_user_meta_data ->> 'name', ''), new.email),
    case when new.email_confirmed_at is not null then 'pending'
         else 'unverified' end,
    new.email_confirmed_at is not null,
    case
      when lower(coalesce(new.raw_user_meta_data ->> 'language', ''))
        in ('en', 'de', 'fa')
      then lower(new.raw_user_meta_data ->> 'language')
      else 'en'
    end
  )
  on conflict (id) do nothing;

  perform public.seed_user_types(new.id);
  perform public.seed_user_symbols(new.id);
  insert into public.user_settings (user_id) values (new.id)
  on conflict (user_id) do nothing;
  return new;
end;
$$;

insert into public.app_meta (key, value)
values ('schema_version','13.17.0'), ('app_version','13.17.0')
on conflict (key) do update set value=excluded.value, updated_at=now();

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

-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.17.7 delta (0029): Shopping
-- Types -> Categories hierarchy
-- ============================================================================
-- Run AFTER v13.17.6. Back up first (Settings -> My backup, keep the
-- file off the site). Idempotent: safe to run again; the one-time
-- legacy migration + preset seeding for existing accounts is guarded
-- by an app_meta marker, so re-running never resurrects a type or
-- category the user deleted and never re-files an item.
--
-- What changes:
--   * New per-user tables shopping_types and shopping_categories:
--     editable Shopping Types, each containing editable Categories
--     inside it, like the Finance hierarchy. Every existing account
--     is seeded once with the presets (Fruits with Apple / Orange /
--     Pomegranate / Banana / ..., Vegetables, Liquids / Drinks, Meat
--     & Fish, Dairy & Eggs, Bakery, Pantry, Frozen, Snacks & Sweets,
--     Household, Cleaning, Personal Care, Health & Pharmacy, Baby &
--     Children, Pet, Other); new accounts are seeded by the sign-up
--     trigger. Presets are then fully the user's own: rename, delete
--     and reorder them in Shopping -> Shopping types & categories.
--     preset_key remembers which rows started as presets so the app
--     can translate untouched preset labels EN/DE/FA while showing
--     renamed / user-entered names exactly as typed.
--   * shopping_items.shopping_type_id / shopping_category_id link an
--     item to its type and to a category inside that type (guard
--     triggers enforce same-user + category-inside-type at the
--     database level; deleting a type/category sets the link null
--     and the item keeps its text type/category snapshot, so no
--     item ever loses its classification label).
--   * Existing lists, templates and items are preserved and filed
--     into the hierarchy from their old free-text type/subtype/
--     category (deterministic mapping, mirrored in
--     src/lib/shopping.js mapLegacyShoppingClassification): a
--     specific old type wins, generic Food lets the subtype name the
--     type, Fruit & vegetables resolves by item name (Apple ->
--     Fruits / Apple), custom labels become custom types/categories
--     verbatim, and an unclassified item stays unclassified. The old
--     subtype text is kept on the item as a legacy snapshot.
--   * Still a checklist only: no price columns, no money totals.
--   * Strict per-user isolation: RLS owner-only + approved on both
--     new tables, no staff/admin policy, exactly like
--     shopping_lists/items. No signal, candle, cron, Telegram,
--     logo, language or calculation change: strict M5 XAUUSD/EURUSD
--     RR>=1:3 background signals are preserved exactly.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Tables
-- ----------------------------------------------------------------------------
create table if not exists public.shopping_types (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null default '',
  -- Set only on seeded preset rows (fruits, vegetables, ...); null
  -- for user-entered types. Renaming a preset keeps the key, and the
  -- app then shows the user's name untranslated.
  preset_key text,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

create table if not exists public.shopping_categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  shopping_type_id uuid not null
    references public.shopping_types (id) on delete cascade,
  name text not null default '',
  preset_key text,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

-- Converge a partially-created table (re-runs / manual experiments).
alter table public.shopping_types
  add column if not exists name text not null default '',
  add column if not exists preset_key text,
  add column if not exists sort_order integer not null default 0,
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();
alter table public.shopping_categories
  add column if not exists name text not null default '',
  add column if not exists preset_key text,
  add column if not exists sort_order integer not null default 0,
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();

alter table public.shopping_items
  add column if not exists shopping_type_id uuid
    references public.shopping_types (id) on delete set null,
  add column if not exists shopping_category_id uuid
    references public.shopping_categories (id) on delete set null;

comment on table public.shopping_types is
  'Per-user editable Shopping Types (v13.17.7), each containing shopping_categories. No prices.';
comment on table public.shopping_categories is
  'Per-user editable Shopping Categories inside one shopping_type (v13.17.7). No prices.';
comment on column public.shopping_items.shopping_type_id is
  'Linked Shopping Type; text type column keeps the name snapshot.';
comment on column public.shopping_items.shopping_category_id is
  'Linked Shopping Category inside shopping_type_id; text category keeps the name snapshot.';

create unique index if not exists shopping_types_user_preset_uidx
  on public.shopping_types (user_id, preset_key)
  where preset_key is not null;
create unique index if not exists shopping_categories_user_preset_uidx
  on public.shopping_categories (user_id, preset_key)
  where preset_key is not null;
create index if not exists shopping_types_user_order_idx
  on public.shopping_types (user_id, sort_order, created_at);
create index if not exists shopping_categories_type_order_idx
  on public.shopping_categories (shopping_type_id, sort_order, created_at);
create index if not exists shopping_categories_user_idx
  on public.shopping_categories (user_id);
create index if not exists shopping_items_hierarchy_idx
  on public.shopping_items (user_id, shopping_type_id, shopping_category_id);

drop trigger if exists set_updated_at on public.shopping_types;
create trigger set_updated_at before update on public.shopping_types
  for each row execute function public.set_updated_at();
drop trigger if exists set_updated_at on public.shopping_categories;
create trigger set_updated_at before update on public.shopping_categories
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. Same-user / category-inside-type guards. RLS already scopes every
--    row to its owner; these triggers also make pointing a category
--    or an item at another user's type/category (or at a category of
--    a different type) impossible at the database level.
-- ----------------------------------------------------------------------------
create or replace function public.shopping_category_parent_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.shopping_types t
    where t.id = new.shopping_type_id and t.user_id = new.user_id
  ) then
    raise exception 'A shopping category must belong to a shopping type of the same user.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists shopping_category_parent_guard
  on public.shopping_categories;
create trigger shopping_category_parent_guard
  before insert or update of shopping_type_id, user_id
  on public.shopping_categories
  for each row execute function public.shopping_category_parent_guard();

create or replace function public.shopping_item_hierarchy_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_category_type uuid;
begin
  -- Deleting a type cascades to its categories and sets the item
  -- links null in an order this trigger can observe mid-flight
  -- (type link nulled while the category link still points at a
  -- category being cascade-deleted). That referential set-null is
  -- not a user pointing an item at someone else's category, so let
  -- it through; any real assignment changes the category link.
  if tg_op = 'UPDATE'
     and new.shopping_type_id is null
     and old.shopping_type_id is not null
     and new.shopping_category_id is not distinct from old.shopping_category_id
     and new.user_id = old.user_id then
    return new;
  end if;
  if new.shopping_category_id is not null then
    select c.shopping_type_id into v_category_type
    from public.shopping_categories c
    where c.id = new.shopping_category_id and c.user_id = new.user_id;
    if v_category_type is null then
      raise exception 'A shopping item category must belong to the same user.'
        using errcode = '42501';
    end if;
    if new.shopping_type_id is null then
      new.shopping_type_id := v_category_type;
    elsif new.shopping_type_id <> v_category_type then
      raise exception 'A shopping item category must be inside its shopping type.'
        using errcode = '42501';
    end if;
  end if;
  if new.shopping_type_id is not null and not exists (
    select 1 from public.shopping_types t
    where t.id = new.shopping_type_id and t.user_id = new.user_id
  ) then
    raise exception 'A shopping item type must belong to the same user.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists shopping_item_hierarchy_guard
  on public.shopping_items;
create trigger shopping_item_hierarchy_guard
  before insert or update of shopping_type_id, shopping_category_id, user_id
  on public.shopping_items
  for each row execute function public.shopping_item_hierarchy_guard();

-- ----------------------------------------------------------------------------
-- 3. Row Level Security: owner-only + approved, no staff policy.
-- ----------------------------------------------------------------------------
alter table public.shopping_types enable row level security;
alter table public.shopping_categories enable row level security;

drop policy if exists shopping_types_owner_all on public.shopping_types;
create policy shopping_types_owner_all on public.shopping_types
  for all to authenticated
  using (auth.uid() = user_id and public.is_approved())
  with check (auth.uid() = user_id and public.is_approved());

drop policy if exists shopping_categories_owner_all
  on public.shopping_categories;
create policy shopping_categories_owner_all on public.shopping_categories
  for all to authenticated
  using (auth.uid() = user_id and public.is_approved())
  with check (auth.uid() = user_id and public.is_approved());

revoke all on public.shopping_types, public.shopping_categories
  from public, anon;
grant select, insert, update, delete
  on public.shopping_types, public.shopping_categories to authenticated;
grant all on public.shopping_types, public.shopping_categories
  to service_role;

-- ----------------------------------------------------------------------------
-- 4. Preset seeding (idempotent, matched by preset_key, so a renamed
--    preset is never duplicated and re-seeding is a no-op). The app
--    calls this only for a brand-new account (sign-up trigger below)
--    or to self-heal a restore of a pre-v13.17.7 backup; it is never
--    called over a hierarchy the user has edited.
-- ----------------------------------------------------------------------------
create or replace function public.seed_shopping_hierarchy(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and auth.uid() <> p_user_id
     and not public.is_admin() then
    raise exception 'You can only seed your own shopping types.'
      using errcode = '42501';
  end if;

  insert into public.shopping_types (user_id, name, preset_key, sort_order)
  select p_user_id, v.name, v.preset_key, v.sort_order
  from (values
    ('fruits', 'Fruits', 10),
    ('vegetables', 'Vegetables', 20),
    ('liquids-drinks', 'Liquids / Drinks', 30),
    ('meat-fish', 'Meat & Fish', 40),
    ('dairy-eggs', 'Dairy & Eggs', 50),
    ('bakery', 'Bakery', 60),
    ('pantry', 'Pantry', 70),
    ('frozen', 'Frozen', 80),
    ('snacks-sweets', 'Snacks & Sweets', 90),
    ('household', 'Household', 100),
    ('cleaning', 'Cleaning', 110),
    ('personal-care', 'Personal Care', 120),
    ('health-pharmacy', 'Health & Pharmacy', 130),
    ('baby-children', 'Baby & Children', 140),
    ('pet', 'Pet', 150),
    ('other', 'Other', 160)
  ) as v(preset_key, name, sort_order)
  on conflict (user_id, preset_key) where preset_key is not null
  do nothing;

  insert into public.shopping_categories
    (user_id, shopping_type_id, name, preset_key, sort_order)
  select p_user_id, t.id, v.name, v.preset_key, v.sort_order
  from (values
    ('fruits', 'fruits.apple', 'Apple', 10),
    ('fruits', 'fruits.orange', 'Orange', 20),
    ('fruits', 'fruits.pomegranate', 'Pomegranate', 30),
    ('fruits', 'fruits.banana', 'Banana', 40),
    ('fruits', 'fruits.grapes', 'Grapes', 50),
    ('fruits', 'fruits.pear', 'Pear', 60),
    ('fruits', 'fruits.peach', 'Peach', 70),
    ('fruits', 'fruits.melon', 'Melon', 80),
    ('fruits', 'fruits.berries', 'Berries', 90),
    ('fruits', 'fruits.lemon', 'Lemon', 100),
    ('fruits', 'fruits.other', 'Other fruits', 110),
    ('vegetables', 'vegetables.potato', 'Potato', 10),
    ('vegetables', 'vegetables.onion', 'Onion', 20),
    ('vegetables', 'vegetables.tomato', 'Tomato', 30),
    ('vegetables', 'vegetables.cucumber', 'Cucumber', 40),
    ('vegetables', 'vegetables.carrot', 'Carrot', 50),
    ('vegetables', 'vegetables.pepper', 'Pepper', 60),
    ('vegetables', 'vegetables.garlic', 'Garlic', 70),
    ('vegetables', 'vegetables.leafy-greens', 'Leafy greens', 80),
    ('vegetables', 'vegetables.herbs', 'Herbs', 90),
    ('vegetables', 'vegetables.other', 'Other vegetables', 100),
    ('liquids-drinks', 'liquids-drinks.water', 'Water', 10),
    ('liquids-drinks', 'liquids-drinks.milk', 'Milk', 20),
    ('liquids-drinks', 'liquids-drinks.juice', 'Juice', 30),
    ('liquids-drinks', 'liquids-drinks.soft-drinks', 'Soft drinks', 40),
    ('liquids-drinks', 'liquids-drinks.tea', 'Tea', 50),
    ('liquids-drinks', 'liquids-drinks.coffee', 'Coffee', 60),
    ('liquids-drinks', 'liquids-drinks.yogurt-drink', 'Yogurt drink', 70),
    ('liquids-drinks', 'liquids-drinks.other', 'Other drinks', 80),
    ('meat-fish', 'meat-fish.beef', 'Beef', 10),
    ('meat-fish', 'meat-fish.chicken', 'Chicken', 20),
    ('meat-fish', 'meat-fish.lamb', 'Lamb', 30),
    ('meat-fish', 'meat-fish.fish', 'Fish', 40),
    ('meat-fish', 'meat-fish.minced-meat', 'Minced meat', 50),
    ('meat-fish', 'meat-fish.sausages', 'Sausages', 60),
    ('meat-fish', 'meat-fish.other', 'Other meat & fish', 70),
    ('dairy-eggs', 'dairy-eggs.milk', 'Milk', 10),
    ('dairy-eggs', 'dairy-eggs.cheese', 'Cheese', 20),
    ('dairy-eggs', 'dairy-eggs.yogurt', 'Yogurt', 30),
    ('dairy-eggs', 'dairy-eggs.butter', 'Butter', 40),
    ('dairy-eggs', 'dairy-eggs.cream', 'Cream', 50),
    ('dairy-eggs', 'dairy-eggs.eggs', 'Eggs', 60),
    ('dairy-eggs', 'dairy-eggs.other', 'Other dairy & eggs', 70),
    ('bakery', 'bakery.bread', 'Bread', 10),
    ('bakery', 'bakery.flatbread', 'Flatbread', 20),
    ('bakery', 'bakery.rolls', 'Rolls', 30),
    ('bakery', 'bakery.cake-pastries', 'Cake & pastries', 40),
    ('bakery', 'bakery.other', 'Other bakery', 50),
    ('pantry', 'pantry.rice', 'Rice', 10),
    ('pantry', 'pantry.pasta', 'Pasta', 20),
    ('pantry', 'pantry.flour', 'Flour', 30),
    ('pantry', 'pantry.sugar', 'Sugar', 40),
    ('pantry', 'pantry.salt', 'Salt', 50),
    ('pantry', 'pantry.oil', 'Oil', 60),
    ('pantry', 'pantry.spices', 'Spices', 70),
    ('pantry', 'pantry.beans-lentils', 'Beans & lentils', 80),
    ('pantry', 'pantry.canned-food', 'Canned food', 90),
    ('pantry', 'pantry.other', 'Other pantry', 100),
    ('frozen', 'frozen.vegetables', 'Frozen vegetables', 10),
    ('frozen', 'frozen.meat', 'Frozen meat', 20),
    ('frozen', 'frozen.ready-meals', 'Ready meals', 30),
    ('frozen', 'frozen.ice-cream', 'Ice cream', 40),
    ('frozen', 'frozen.other', 'Other frozen', 50),
    ('snacks-sweets', 'snacks-sweets.biscuits', 'Biscuits', 10),
    ('snacks-sweets', 'snacks-sweets.chocolate', 'Chocolate', 20),
    ('snacks-sweets', 'snacks-sweets.nuts-dried-fruit', 'Nuts & dried fruit', 30),
    ('snacks-sweets', 'snacks-sweets.crisps', 'Crisps', 40),
    ('snacks-sweets', 'snacks-sweets.other', 'Other snacks & sweets', 50),
    ('household', 'household.kitchen', 'Kitchen', 10),
    ('household', 'household.laundry', 'Laundry', 20),
    ('household', 'household.paper-goods', 'Paper goods', 30),
    ('household', 'household.storage', 'Storage', 40),
    ('household', 'household.batteries-bulbs', 'Batteries & bulbs', 50),
    ('household', 'household.other', 'Other household', 60),
    ('cleaning', 'cleaning.dishwashing', 'Dishwashing', 10),
    ('cleaning', 'cleaning.laundry-detergent', 'Laundry detergent', 20),
    ('cleaning', 'cleaning.bathroom-cleaning', 'Bathroom cleaning', 30),
    ('cleaning', 'cleaning.floor-care', 'Floor care', 40),
    ('cleaning', 'cleaning.rubbish-bags', 'Rubbish bags', 50),
    ('cleaning', 'cleaning.other', 'Other cleaning', 60),
    ('personal-care', 'personal-care.hair', 'Hair', 10),
    ('personal-care', 'personal-care.skin', 'Skin', 20),
    ('personal-care', 'personal-care.dental', 'Dental', 30),
    ('personal-care', 'personal-care.hygiene', 'Hygiene', 40),
    ('personal-care', 'personal-care.shaving', 'Shaving', 50),
    ('personal-care', 'personal-care.other', 'Other personal care', 60),
    ('health-pharmacy', 'health-pharmacy.medicine', 'Medicine', 10),
    ('health-pharmacy', 'health-pharmacy.vitamins', 'Vitamins', 20),
    ('health-pharmacy', 'health-pharmacy.first-aid', 'First aid', 30),
    ('health-pharmacy', 'health-pharmacy.other', 'Other health', 40),
    ('baby-children', 'baby-children.nappies-wipes', 'Nappies & wipes', 10),
    ('baby-children', 'baby-children.baby-food', 'Baby food', 20),
    ('baby-children', 'baby-children.childrens-items', 'Children''s items', 30),
    ('baby-children', 'baby-children.other', 'Other baby & children', 40),
    ('pet', 'pet.pet-food', 'Pet food', 10),
    ('pet', 'pet.pet-care', 'Pet care', 20),
    ('pet', 'pet.other', 'Other pet', 30),
    ('other', 'other.other', 'Other', 10)
  ) as v(type_key, preset_key, name, sort_order)
  join public.shopping_types t
    on t.user_id = p_user_id and t.preset_key = v.type_key
  on conflict (user_id, preset_key) where preset_key is not null
  do nothing;
end;
$$;

revoke all on function public.seed_shopping_hierarchy(uuid)
  from public, anon;
grant execute on function public.seed_shopping_hierarchy(uuid)
  to authenticated, service_role;

-- New accounts also get the shopping presets. Everything else in the
-- trigger is unchanged from v13.17.0 (registration language kept).
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles
    (id, email, name, status, email_verified, language)
  values (
    new.id,
    new.email,
    coalesce(nullif(new.raw_user_meta_data ->> 'name', ''), new.email),
    case when new.email_confirmed_at is not null then 'pending'
         else 'unverified' end,
    new.email_confirmed_at is not null,
    case
      when lower(coalesce(new.raw_user_meta_data ->> 'language', ''))
        in ('en', 'de', 'fa')
      then lower(new.raw_user_meta_data ->> 'language')
      else 'en'
    end
  )
  on conflict (id) do nothing;

  perform public.seed_user_types(new.id);
  perform public.seed_user_symbols(new.id);
  perform public.seed_shopping_hierarchy(new.id);
  insert into public.user_settings (user_id) values (new.id)
  on conflict (user_id) do nothing;
  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- 5. One-time migration: seed every existing account, then file every
--    existing item (lists and templates alike) into the hierarchy
--    from its old free-text type/subtype/category. Guarded by the
--    app_meta marker below, so it runs exactly once even though this
--    file is safe to re-run. Nothing is deleted; the old subtype text
--    stays on the item, and type/category text become the linked
--    names. Mapping mirrors mapLegacyShoppingClassification() in
--    src/lib/shopping.js.
-- ----------------------------------------------------------------------------
create or replace function public.shopping_legacy_type_key(p_label text)
returns text
language sql
immutable
as $$
  select case lower(btrim(regexp_replace(coalesce(p_label, ''), '\s+', ' ', 'g')))
    when 'drink' then 'liquids-drinks'
    when 'drinks' then 'liquids-drinks'
    when 'liquid' then 'liquids-drinks'
    when 'liquids' then 'liquids-drinks'
    when 'liquids / drinks' then 'liquids-drinks'
    when 'liquids/drinks' then 'liquids-drinks'
    when 'beverages' then 'liquids-drinks'
    when 'beverage' then 'liquids-drinks'
    when 'fruit' then 'fruits'
    when 'fruits' then 'fruits'
    when 'vegetable' then 'vegetables'
    when 'vegetables' then 'vegetables'
    when 'veg' then 'vegetables'
    when 'meat' then 'meat-fish'
    when 'meat & fish' then 'meat-fish'
    when 'meat and fish' then 'meat-fish'
    when 'fish' then 'meat-fish'
    when 'dairy' then 'dairy-eggs'
    when 'dairy & eggs' then 'dairy-eggs'
    when 'bakery' then 'bakery'
    when 'bread' then 'bakery'
    when 'pantry' then 'pantry'
    when 'frozen' then 'frozen'
    when 'snacks' then 'snacks-sweets'
    when 'snacks & sweets' then 'snacks-sweets'
    when 'sweets' then 'snacks-sweets'
    when 'household' then 'household'
    when 'cleaning' then 'cleaning'
    when 'personal care' then 'personal-care'
    when 'health' then 'health-pharmacy'
    when 'health & pharmacy' then 'health-pharmacy'
    when 'pharmacy' then 'health-pharmacy'
    when 'baby & children' then 'baby-children'
    when 'baby' then 'baby-children'
    when 'children' then 'baby-children'
    when 'pet' then 'pet'
    when 'pets' then 'pet'
    when 'other' then 'other'
    when 'groceries' then 'other'
    when 'grocery' then 'other'
    when 'spices & oils' then 'pantry'
    when 'ready meals' then 'frozen'
    when 'water' then 'liquids-drinks'
    when 'juice' then 'liquids-drinks'
    when 'soft drinks' then 'liquids-drinks'
    when 'tea & coffee' then 'liquids-drinks'
    when 'milk alternatives' then 'liquids-drinks'
    when 'alcohol-free' then 'liquids-drinks'
    when 'other drinks' then 'liquids-drinks'
    when 'kitchen' then 'household'
    when 'laundry' then 'household'
    when 'paper goods' then 'household'
    when 'storage' then 'household'
    when 'tools & repairs' then 'household'
    when 'batteries & bulbs' then 'household'
    when 'other household' then 'household'
    when 'hair' then 'personal-care'
    when 'skin' then 'personal-care'
    when 'dental' then 'personal-care'
    when 'hygiene' then 'personal-care'
    when 'shaving' then 'personal-care'
    when 'cosmetics' then 'personal-care'
    when 'kitchen cleaning' then 'cleaning'
    when 'bathroom cleaning' then 'cleaning'
    when 'laundry detergent' then 'cleaning'
    when 'dishwashing' then 'cleaning'
    when 'floor care' then 'cleaning'
    when 'rubbish bags' then 'cleaning'
    when 'other cleaning' then 'cleaning'
    when 'medicine' then 'health-pharmacy'
    when 'vitamins' then 'health-pharmacy'
    when 'first aid' then 'health-pharmacy'
    when 'other health' then 'health-pharmacy'
    when 'nappies & wipes' then 'baby-children'
    when 'baby food' then 'baby-children'
    when 'other baby & children' then 'baby-children'
    when 'pet food' then 'pet'
    when 'pet care' then 'pet'
    when 'other pet' then 'pet'
    else null
  end;
$$;
revoke all on function public.shopping_legacy_type_key(text)
  from public, anon, authenticated;
grant execute on function public.shopping_legacy_type_key(text)
  to service_role;

do $$
declare
  item record;
  v_t text; v_s text; v_c text;
  v_produce boolean;
  v_type_key text; v_type_name text;
  v_type_id uuid; v_type_label text;
  v_category_id uuid; v_category_label text;
  v_candidate text;
  v_hit_type_key text; v_hit_category_key text;
  v_found_id uuid; v_found_name text;
begin
  if exists (select 1 from public.app_meta
             where key = 'shopping_hierarchy_v13_17_7') then
    return;
  end if;

  -- Seed presets for every existing account.
  for item in select id from public.profiles loop
    perform public.seed_shopping_hierarchy(item.id);
  end loop;

  for item in
    select * from public.shopping_items
    where shopping_type_id is null and shopping_category_id is null
      and (btrim(coalesce(type, '')) <> ''
        or btrim(coalesce(subtype, '')) <> ''
        or btrim(coalesce(category, '')) <> '')
    order by created_at, id
  loop
    v_t := lower(btrim(regexp_replace(coalesce(item.type, ''), '\s+', ' ', 'g')));
    v_s := lower(btrim(regexp_replace(coalesce(item.subtype, ''), '\s+', ' ', 'g')));
    v_c := lower(btrim(regexp_replace(coalesce(item.category, ''), '\s+', ' ', 'g')));
    v_produce := v_t in ('fruit & vegetables', 'fruits & vegetables', 'fruit and vegetables', 'produce')
      or v_s in ('fruit & vegetables', 'fruits & vegetables', 'fruit and vegetables', 'produce') or v_c in ('fruit & vegetables', 'fruits & vegetables', 'fruit and vegetables', 'produce');
    v_type_key := null; v_type_name := null;
    v_type_id := null; v_category_id := null;
    v_type_label := null; v_category_label := null;

    -- Fruit & vegetables resolves by the item name first.
    if v_produce and public.shopping_legacy_type_key(item.type) is null then
      select t.preset_key, c.preset_key into v_hit_type_key, v_hit_category_key
      from public.shopping_categories c
      join public.shopping_types t on t.id = c.shopping_type_id
      where c.user_id = item.user_id and c.preset_key is not null
        and t.preset_key in ('fruits', 'vegetables')
        and lower(c.name) = lower(btrim(coalesce(item.name, '')))
      order by t.sort_order, c.sort_order
      limit 1;
      if v_hit_type_key is not null then
        v_type_key := v_hit_type_key;
        select id, name into v_category_id, v_category_label
        from public.shopping_categories
        where user_id = item.user_id and preset_key = v_hit_category_key;
      end if;
    end if;

    if v_type_key is null then
      v_type_key := public.shopping_legacy_type_key(item.type);
      if v_type_key is null and v_t <> '' and v_t <> 'food'
         and v_t not in ('fruit & vegetables', 'fruits & vegetables', 'fruit and vegetables', 'produce') then
        v_type_name := btrim(item.type);
      end if;
      if v_type_key is null and v_type_name is null then
        if v_produce then
          v_type_key := 'vegetables';
        elsif public.shopping_legacy_type_key(item.subtype) is not null then
          v_type_key := public.shopping_legacy_type_key(item.subtype);
        elsif v_s <> '' and v_s not in ('', 'groceries', 'grocery', 'other', 'food') then
          v_type_name := btrim(item.subtype);
        elsif public.shopping_legacy_type_key(item.category) is not null then
          v_type_key := public.shopping_legacy_type_key(item.category);
        else
          select t.preset_key, c.preset_key
            into v_hit_type_key, v_hit_category_key
          from public.shopping_categories c
          join public.shopping_types t on t.id = c.shopping_type_id
          where c.user_id = item.user_id and c.preset_key is not null
            and lower(c.name) in (v_c, v_s) and lower(c.name) <> ''
          order by case when lower(c.name) = v_c then 0 else 1 end,
            t.sort_order, c.sort_order
          limit 1;
          if v_hit_type_key is not null then
            v_type_key := v_hit_type_key;
            select id, name into v_category_id, v_category_label
            from public.shopping_categories
            where user_id = item.user_id and preset_key = v_hit_category_key;
          elsif v_c <> '' and v_c not in ('', 'groceries', 'grocery', 'other', 'food') then
            v_type_key := 'other';
            v_category_label := btrim(item.category);
          elsif v_s <> '' then
            v_type_key := 'other';
            v_category_label := btrim(item.subtype);
          else
            v_type_key := 'other';
          end if;
        end if;
      end if;
    end if;

    -- Resolve / create the type row.
    if v_type_name is not null then
      select id, name into v_type_id, v_type_label
      from public.shopping_types
      where user_id = item.user_id and lower(name) = lower(v_type_name)
      order by sort_order, created_at limit 1;
      if v_type_id is null then
        insert into public.shopping_types (user_id, name, sort_order)
        values (item.user_id, v_type_name,
          coalesce((select max(sort_order) from public.shopping_types
                    where user_id = item.user_id), 0) + 10)
        returning id, name into v_type_id, v_type_label;
      end if;
      if v_category_label is null then
        v_category_label := case
          when v_c <> '' and v_c not in ('', 'groceries', 'grocery', 'other', 'food')
            then btrim(item.category)
          when lower(v_type_name) = v_s then nullif(btrim(item.category), '')
          when v_s <> '' and v_s not in ('', 'groceries', 'grocery', 'other', 'food')
            then btrim(item.subtype)
          else nullif(btrim(item.category), '')
        end;
        v_category_label := coalesce(v_category_label, 'Other');
      end if;
    else
      select id, name into v_type_id, v_type_label
      from public.shopping_types
      where user_id = item.user_id and preset_key = v_type_key;
    end if;

    -- Resolve / create the category row inside the type.
    if v_category_id is null and v_category_label is null
       and v_type_name is null then
      -- Old category when specific, else old subtype: preset match
      -- inside the type first, then the item-name preset, then the
      -- label verbatim as a custom category, else "Other ...".
      foreach v_candidate in array array[
        case when v_c <> '' and v_c not in ('', 'groceries', 'grocery', 'other', 'food')
          then btrim(item.category) end,
        case when v_s <> '' and v_s not in ('', 'groceries', 'grocery', 'other', 'food')
          then btrim(item.subtype) end,
        case when v_produce then 'Fruit & vegetables' end
      ] loop
        if v_candidate is not null and v_category_id is null then
          select id, name into v_category_id, v_category_label
          from public.shopping_categories
          where user_id = item.user_id and shopping_type_id = v_type_id
            and lower(name) = lower(v_candidate)
          order by sort_order, created_at limit 1;
        end if;
      end loop;
      if v_category_id is null then
        select id, name into v_category_id, v_category_label
        from public.shopping_categories
        where user_id = item.user_id and shopping_type_id = v_type_id
          and preset_key is not null
          and lower(name) = lower(btrim(coalesce(item.name, '')))
        order by sort_order limit 1;
      end if;
      if v_category_id is null then
        foreach v_candidate in array array[
          case when v_c <> '' and v_c not in ('', 'groceries', 'grocery', 'other', 'food')
            then btrim(item.category) end,
          case when v_s <> '' and v_s not in ('', 'groceries', 'grocery', 'other', 'food')
            then btrim(item.subtype) end,
          case when v_produce then 'Fruit & vegetables' end
        ] loop
          if v_candidate is not null and v_category_label is null
             and coalesce(public.shopping_legacy_type_key(v_candidate), '')
                 <> v_type_key then
            v_category_label := v_candidate;
          end if;
        end loop;
      end if;
      if v_category_id is null and v_category_label is null then
        select id, name into v_category_id, v_category_label
        from public.shopping_categories
        where user_id = item.user_id
          and preset_key = v_type_key || '.other';
      end if;
    end if;
    if v_category_id is null then
      -- (Separate target variables: SELECT INTO with no match would
      -- null v_category_label itself before the insert below.)
      v_found_id := null; v_found_name := null;
      select id, name into v_found_id, v_found_name
      from public.shopping_categories
      where user_id = item.user_id and shopping_type_id = v_type_id
        and lower(name) = lower(v_category_label)
      order by sort_order, created_at limit 1;
      if v_found_id is not null then
        v_category_id := v_found_id;
        v_category_label := v_found_name;
      else
        insert into public.shopping_categories
          (user_id, shopping_type_id, name, sort_order)
        values (item.user_id, v_type_id, v_category_label,
          coalesce((select max(sort_order) from public.shopping_categories
                    where shopping_type_id = v_type_id), 0) + 10)
        returning id, name into v_category_id, v_category_label;
      end if;
    end if;

    update public.shopping_items
    set shopping_type_id = v_type_id,
        shopping_category_id = v_category_id,
        type = v_type_label,
        category = v_category_label
    where id = item.id;
  end loop;

  insert into public.app_meta (key, value)
  values ('shopping_hierarchy_v13_17_7', 'done')
  on conflict (key) do nothing;
end;
$$;

-- ----------------------------------------------------------------------------
-- 6. Version marker
-- ----------------------------------------------------------------------------
insert into public.app_meta (key, value)
values ('schema_version', '13.17.7'), ('app_version', '13.17.7')
on conflict (key) do update set value = excluded.value, updated_at = now();

-- Done. Verify with:
--   select value from public.app_meta where key = 'schema_version';  -- 13.17.7
--   select count(*) from public.shopping_types;  -- your types only (RLS)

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

-- FinJournal OS (Supabase Edition) -- v13.17.9 delta (0031):
-- Market live price movement like MT5/TradingView. While the
-- Market page is open, Live is on and the tab is visible, the
-- browser polls the shared snapshot every 2 seconds: bid, ask
-- and spread cards tick, the chart price line and axis label
-- move smoothly to each real received price, the current
-- candle ticks from real quotes only (green flash up, red
-- flash down), and zoom/pan/SMC overlays are preserved with no
-- reload or page jump. Polling pauses while the tab is hidden,
-- resumes immediately on return, backs off on errors (longer
-- on 429), and a price with no fresh snapshot for over
-- 10 seconds is labelled Stale, never live. The market-prices
-- Edge Function serves every user from one shared 1.5-second
-- snapshot cache, so IG sees at most ~30 bulk snapshot calls
-- per minute in total however many users watch, plus the
-- unchanged every-minute background evaluator; IG failure
-- backoff (10s, 30s on IG 429) and once-a-minute epic probing
-- protect the IG quota, and no IG historical endpoint is
-- called. XAUUSD and EURUSD only, rolling exactly the latest
-- 300 candles per symbol/timeframe, strict M5 signals
-- (RR>=1:3, confidence>=70, kill zone, HTF, sweep,
-- displacement, FVG/OB), Telegram and the background evaluator
-- are preserved unchanged. Shared-section-box design preserved:
-- one shared large Jet Black #0A0A0A box, thin #35A2F5 border,
-- no inner divider/coloured lines; trilingual English/Deutsch/
-- فارسی with RTL, the chosen logo and calculations preserved.
-- The stylesheet version stamp (--fj-css-version 13.17.9) and
-- the JS/CSS mismatch self-recovery are preserved, so a device
-- still holding older CSS updates itself once.
-- No table, column, policy, RPC, cron, signal, Telegram or
-- data change. This delta only stamps the app/schema version
-- markers. The market-prices Edge Function MUST be redeployed
-- from edge-functions/market-prices.ts for the 1.5-second
-- shared cache (Verify JWT OFF for market-prices only, ON for
-- every other function; no secret changes).
-- Run AFTER v13.17.8. Idempotent: safe to run again. Back up
-- first (Settings -> My backup, keep the file off the site).

insert into public.app_meta (key, value)
values ('schema_version','13.17.9'), ('app_version','13.17.9')
on conflict (key) do update set value=excluded.value, updated_at=now();

-- Verify:
--   select value from public.app_meta where key = 'schema_version';  -- 13.17.9

-- FinJournal OS (Supabase Edition) -- v13.18.0 delta (0032):
-- Market details only. At the user's explicit request the
-- Market chart, SMC robot, signals/signal history, candle
-- collection/import, background evaluator and Telegram
-- notifications are removed because the chart slowed the app.
-- Market now shows exactly 10 symbols (XAUUSD, EURUSD, GBPUSD,
-- USDJPY, USDCHF, XAGUSD, BTCUSD, US30, NAS100, USOIL) with
-- live price / bid / ask / spread / daily change % / high /
-- low / updated time + status, read-only from IG through the
-- market-prices Edge Function (shared 1.5s cache, labelled
-- public fallback, bid/ask never fabricated). Nothing is
-- stored and nothing runs in the background any more.
--
-- This delta, idempotently:
--   1. Unschedules the pg_cron background-evaluator job
--      'finjournal-market-background-every-minute' if it exists
--      (guarded: a project without pg_cron/pg_net is a no-op).
--   2. Drops the market-only RPCs (candle record/import/prune,
--      signal upsert/status, background run/notification claim
--      + finish, pending-notification list, cron invoker).
--   3. Drops the market-only tables: market_candles,
--      market_signals, market_signal_notifications,
--      market_background_runs, market_notification_prefs and
--      market_push_subscriptions (their indexes, policies and
--      set_updated_at triggers go with them). This permanently
--      deletes stored candles, signal history, notification
--      preferences/subscriptions and background run logs --
--      shared Market data only.
--   4. Stamps schema_version / app_version 13.18.0.
--
-- Safety: NO user financial or trading-journal data is touched
-- -- profiles, accounts, transactions, transfers, budgets,
-- planning, work hours, shopping, debts, trading accounts,
-- trades, attachments and backups are all preserved exactly.
-- The dropped tables have no foreign keys from user-data
-- tables (only market_signal_notifications -> market_signals,
-- dropped first, and the two per-user Market preference tables
-- -> profiles, which is the safe direction). Drops therefore
-- deliberately use NO CASCADE: if anything unexpected ever
-- depended on a market table, this script would fail loudly
-- instead of deleting user data. The shared set_updated_at()
-- function is kept (other tables use it).
--
-- Secrets: the IG_* Edge Function Secrets stay exactly as they
-- are (names only: IG_USERNAME / IG_PASSWORD / IG_API_KEY /
-- IG_ENV). TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID and
-- MARKET_CRON_SECRET are no longer read by any code and may be
-- deleted from Edge Function Secrets / Vault by the owner at
-- leisure; this script never touches secret values.
--
-- Run AFTER v13.17.9 (or v13.17.8 / v13.17.7 -- the market
-- objects removed here are the same; v13.17.8/v13.17.9 were
-- frontend-only stamps). Then redeploy ONLY the market-prices
-- Edge Function (Verify JWT OFF for market-prices only, ON for
-- every other function), then upload the frontend. Idempotent:
-- safe to run again. Back up first (Settings -> My backup,
-- keep the file off the site).

-- 1. Stop the every-minute background evaluator first, so no
--    tick can fire while its tables/functions are dropped.
do $$
declare
  v_jobid bigint;
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and to_regclass('cron.job') is not null then
    execute 'select jobid from cron.job where jobname = $1'
      into v_jobid
      using 'finjournal-market-background-every-minute';
    if v_jobid is not null then
      execute 'select cron.unschedule($1)' using v_jobid;
      raise notice 'FinJournal v13.18.0: background evaluator cron job % unscheduled.', v_jobid;
    end if;
  end if;
exception when others then
  raise notice 'FinJournal v13.18.0: could not unschedule the background evaluator cron job (%). Unschedule finjournal-market-background-every-minute manually in Dashboard -> Database -> Cron, then re-run this file.', sqlerrm;
end;
$$;

-- 2. Market-only RPCs (no CASCADE: nothing else may depend on
--    them, and a surprise dependency must fail, not delete).
drop function if exists public.invoke_market_background_evaluator();
drop function if exists public.list_pending_market_signal_notifications(integer);
drop function if exists public.finish_market_signal_notification(uuid, text, text, integer, text);
drop function if exists public.claim_market_signal_notification(uuid, text);
drop function if exists public.finish_market_background_run(uuid, text, jsonb, text);
drop function if exists public.claim_market_background_run(text);
drop function if exists public.update_market_signal_status(uuid, text, timestamptz, timestamptz, numeric, numeric);
drop function if exists public.upsert_market_signal(jsonb);
drop function if exists public.import_market_candles(text, text, text, jsonb);
drop function if exists public.record_market_quotes(text, jsonb);
drop function if exists public.prune_market_candles(text, text, text);

-- 3. Market-only tables, child first (notifications reference
--    signals). Indexes, RLS policies and triggers on these
--    tables are dropped with them. No CASCADE, as above.
drop table if exists public.market_signal_notifications;
drop table if exists public.market_background_runs;
drop table if exists public.market_push_subscriptions;
drop table if exists public.market_notification_prefs;
drop table if exists public.market_signals;
drop table if exists public.market_candles;

-- 4. Version stamp.
insert into public.app_meta (key, value)
values ('schema_version','13.18.0'), ('app_version','13.18.0')
on conflict (key) do update set value=excluded.value, updated_at=now();

-- Verify:
--   select value from public.app_meta where key = 'schema_version';  -- 13.18.0
--   select to_regclass('public.market_candles'),
--          to_regclass('public.market_signals');  -- both null
--   -- and, where pg_cron exists, no row for
--   -- 'finjournal-market-background-every-minute' in cron.job.

-- FinJournal OS (Supabase Edition) -- v13.18.1 delta (0033):
-- Market fix release (details only, exactly 10 symbols):
-- USOIL prices were blank despite a Tradeable status because
-- IG quotes US crude in cents (8623.5 = $86.24/barrel) and the
-- market-prices Edge Function treated it as dollars, so its
-- sanity range rejected every live oil quote; and card Updated
-- times showed 1 hour behind the header in Berlin because
-- IG's naive local updateTime was parsed as the user's local
-- time. Both fixes live in the market-prices Edge Function
-- (USOIL scale 100 with magnitude detection, extra epic/search
-- terms, Yahoo CL=F labelled public fallback after Stooq
-- cl.f, quote times normalised to ISO UTC) and the frontend
-- (header + cards formatted in the user's Settings timezone).
--
-- This delta is a version stamp ONLY: no table, column,
-- policy, function, cron job or data change, and no secret
-- change (IG_USERNAME / IG_PASSWORD / IG_API_KEY / IG_ENV stay
-- exactly as they are in Edge Function Secrets). Market still
-- stores nothing and runs nothing in the background.
--
-- Run AFTER v13.18.0 (or any earlier version -- the stamp is
-- idempotent and the market objects removed by v13.18.0 stay
-- removed only when that delta has run; coming from before
-- v13.18.0, run upgrade-v13.18.0.sql first, then this file).
-- Then redeploy ONLY the market-prices Edge Function (Verify
-- JWT OFF for market-prices only, ON for every other
-- function), then upload the frontend. Safe to run again.
-- Back up first (Settings -> My backup, keep the file off
-- the site).

insert into public.app_meta (key, value)
values ('schema_version','13.18.1'), ('app_version','13.18.1')
on conflict (key) do update set value=excluded.value, updated_at=now();

-- Verify:
--   select value from public.app_meta where key = 'schema_version';  -- 13.18.1

-- FinJournal OS (Supabase Edition) -- v13.20.3 delta (0034):
-- Atomic goal/debt totals + all-or-nothing personal restore.
--
-- 1. transactions.goal_effect / debt_effect store exactly how much
--    a linked transaction moved its goal (goals.current_amount) or
--    debt (debts.paid_amount). A trigger applies the difference in
--    the SAME database transaction as the insert/update/delete, so
--    a failed or simultaneous save can never leave a wrong total,
--    and a later exchange-rate edit can never change what is
--    reversed. NULL = not recorded yet (older rows): the trigger
--    ignores it and the app records it on the next edit.
-- 2. restore_user_data() replaces the caller's own records inside
--    one database transaction: everything or nothing.
--
-- Additive only: no existing record, amount or policy is changed.
-- Safe to run again. Run AFTER v13.18.1. The v13.20.3 frontend also
-- works before this file is run (old, non-atomic behaviour), so
-- deploy the frontend first, reload every open tab, then run this.

alter table public.transactions
  add column if not exists goal_effect numeric,
  add column if not exists debt_effect numeric;

-- Runs as the caller, so RLS still limits it to their own rows.
create or replace function public.apply_transaction_effects()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_old_goal uuid; v_new_goal uuid; v_old_debt uuid; v_new_debt uuid;
  v_old_ge numeric := 0; v_new_ge numeric := 0;
  v_old_de numeric := 0; v_new_de numeric := 0;
  v_paid numeric; v_amount numeric;
begin
  if current_setting('finjournal.skip_effects', true) = 'on' then
    return null;
  end if;
  if tg_op <> 'INSERT' then
    v_old_goal := old.goal_id; v_old_ge := coalesce(old.goal_effect, 0);
    v_old_debt := old.debt_id; v_old_de := coalesce(old.debt_effect, 0);
  end if;
  if tg_op <> 'DELETE' then
    v_new_goal := new.goal_id; v_new_ge := coalesce(new.goal_effect, 0);
    v_new_debt := new.debt_id; v_new_de := coalesce(new.debt_effect, 0);
  end if;

  if v_old_goal is not distinct from v_new_goal then
    if v_new_goal is not null and v_new_ge <> v_old_ge then
      update public.goals
         set current_amount = round(current_amount + v_new_ge - v_old_ge, 8)
       where id = v_new_goal;
    end if;
  else
    -- Undoing never blocks a delete: if the total was lowered by
    -- hand meanwhile it stops at zero.
    if v_old_goal is not null and v_old_ge <> 0 then
      update public.goals
         set current_amount = greatest(round(current_amount - v_old_ge, 8), 0)
       where id = v_old_goal;
    end if;
    if v_new_goal is not null and v_new_ge <> 0 then
      update public.goals
         set current_amount = round(current_amount + v_new_ge, 8)
       where id = v_new_goal;
    end if;
  end if;

  if v_old_debt is not distinct from v_new_debt then
    if v_new_debt is not null and v_new_de <> v_old_de then
      update public.debts
         set paid_amount = round(paid_amount + v_new_de - v_old_de, 8)
       where id = v_new_debt;
    end if;
  else
    if v_old_debt is not null and v_old_de <> 0 then
      update public.debts
         set paid_amount = greatest(round(paid_amount - v_old_de, 8), 0)
       where id = v_old_debt;
    end if;
    if v_new_debt is not null and v_new_de <> 0 then
      update public.debts
         set paid_amount = round(paid_amount + v_new_de, 8)
       where id = v_new_debt
      returning paid_amount, amount into v_paid, v_amount;
      -- The row is locked here, so of two simultaneous repayments
      -- the second one sees the first and is refused.
      if tg_op = 'INSERT' and new.debt_event = 'settlement'
         and v_new_de > 0 and v_paid > v_amount + 0.005 then
        raise exception 'debt_overpaid' using errcode = 'P0001';
      end if;
    end if;
  end if;
  return null;
end;
$$;

drop trigger if exists apply_transaction_effects on public.transactions;
create trigger apply_transaction_effects
  after insert or delete or update of goal_id, debt_id, goal_effect, debt_effect
  on public.transactions
  for each row execute function public.apply_transaction_effects();

-- Record the effect of older rows WITHOUT applying it again (their
-- effect is already inside the goal/debt total).
-- p_rows: [{"id": "...", "goal_effect": 1, "debt_effect": null}, ...]
create or replace function public.record_transaction_effects(p_rows jsonb)
returns void
language plpgsql
set search_path = public
as $$
begin
  perform set_config('finjournal.skip_effects', 'on', true);
  update public.transactions t
     set goal_effect = coalesce(t.goal_effect, r.goal_effect),
         debt_effect = coalesce(t.debt_effect, r.debt_effect)
    from jsonb_to_recordset(p_rows)
         as r(id uuid, goal_effect numeric, debt_effect numeric)
   where t.id = r.id and t.user_id = auth.uid();
  perform set_config('finjournal.skip_effects', 'off', true);
end;
$$;

-- A goal's currency, or a debt's currency/direction, defines the unit
-- of the recorded effects. When it changes, forget them; the app
-- records them again in the new unit on the next edit.
create or replace function public.reset_linked_effects()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  perform set_config('finjournal.skip_effects', 'on', true);
  if tg_table_name = 'goals' then
    update public.transactions set goal_effect = null
     where goal_id = new.id and goal_effect is not null;
  else
    update public.transactions set debt_effect = null
     where debt_id = new.id and debt_effect is not null;
  end if;
  perform set_config('finjournal.skip_effects', 'off', true);
  return null;
end;
$$;

drop trigger if exists reset_linked_effects on public.goals;
create trigger reset_linked_effects
  after update of currency on public.goals
  for each row when (old.currency is distinct from new.currency)
  execute function public.reset_linked_effects();
drop trigger if exists reset_linked_effects on public.debts;
create trigger reset_linked_effects
  after update of currency, direction on public.debts
  for each row when (old.currency is distinct from new.currency
                     or old.direction is distinct from new.direction)
  execute function public.reset_linked_effects();

-- Replace ALL of the caller's journal rows in one transaction. Any
-- error undoes everything, including the deletes. Runs as the caller
-- (RLS + the cross-user guard apply) and forces user_id to the
-- caller. Unknown columns in p_tables are ignored.
create or replace function public.restore_user_data(
  p_tables jsonb,
  p_debt_openings jsonb default '[]'::jsonb,
  p_profile jsonb default '{}'::jsonb,
  p_user_settings jsonb default null
)
returns jsonb
language plpgsql
set search_path = public
set statement_timeout = '120s'
as $$
declare
  v_uid uuid := auth.uid();
  -- parents first; deleted in reverse
  v_tables constant text[] := array[
    'transaction_types', 'subtypes', 'accounts', 'goals', 'debts',
    'categories', 'transactions', 'transfers', 'budgets', 'plans',
    'plan_links', 'shopping_types', 'shopping_categories',
    'shopping_lists', 'shopping_items', 'trading_accounts',
    'trading_cash_movements', 'trading_symbols', 'trades',
    'trade_attachments', 'exchange_rates', 'work_entries'];
  v_table text;
  v_rows jsonb;
  v_cols text;
  v_sets text;
  v_count bigint;
  v_counts jsonb := '{}'::jsonb;
begin
  if v_uid is null or not public.is_approved() then
    raise exception 'Sign in required.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_tables) is distinct from 'object' then
    raise exception 'Invalid backup data.' using errcode = '22023';
  end if;
  for v_table in select jsonb_object_keys(p_tables) loop
    if v_table <> all (v_tables || array['work_settings']) then
      raise exception 'Unknown backup table: %', v_table using errcode = '22023';
    end if;
  end loop;

  -- Goal/debt totals come from the backup itself.
  perform set_config('finjournal.skip_effects', 'on', true);
  update public.debts set opening_transaction_id = null
   where user_id = v_uid and opening_transaction_id is not null;
  update public.categories set parent_id = null
   where user_id = v_uid and parent_id is not null;
  for i in reverse array_length(v_tables, 1) .. 1 loop
    execute format('delete from public.%I where user_id = $1', v_tables[i])
      using v_uid;
  end loop;

  foreach v_table in array v_tables || array['work_settings'] loop
    v_rows := p_tables -> v_table;
    continue when v_rows is null or jsonb_typeof(v_rows) <> 'array'
      or jsonb_array_length(v_rows) = 0;
    select string_agg(format('%I', a.attname), ', ' order by a.attnum),
           string_agg(format('%1$I = excluded.%1$I', a.attname), ', ')
      into v_cols, v_sets
      from pg_attribute a
     where a.attrelid = format('public.%I', v_table)::regclass
       and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
       and a.attname <> 'user_id'
       and a.attname in (
         select k from jsonb_array_elements(v_rows) r, jsonb_object_keys(r) k);
    execute format(
      'insert into public.%1$I (user_id, %2$s) '
      'select $1, %2$s from jsonb_populate_recordset(null::public.%1$I, $2)%3$s',
      v_table, v_cols,
      case when v_table = 'work_settings'
        then ' on conflict (user_id) do update set ' || v_sets else '' end)
      using v_uid, v_rows;
    get diagnostics v_count = row_count;
    v_counts := v_counts || jsonb_build_object(v_table, v_count);
  end loop;

  update public.debts d
     set opening_transaction_id = o.opening_transaction_id
    from jsonb_to_recordset(coalesce(p_debt_openings, '[]'::jsonb))
         as o(id uuid, opening_transaction_id uuid)
   where d.id = o.id and d.user_id = v_uid;

  -- Personal settings only; role/status/modules are never touched.
  update public.profiles
     set name = coalesce(p_profile ->> 'name', name),
         base_currency = coalesce(p_profile ->> 'base_currency', base_currency),
         timezone = coalesce(p_profile ->> 'timezone', timezone),
         language = coalesce(p_profile ->> 'language', language)
   where id = v_uid;
  if jsonb_typeof(p_user_settings) = 'object' then
    insert into public.user_settings (user_id, settings)
    values (v_uid, p_user_settings)
    on conflict (user_id) do update set settings = excluded.settings;
  end if;

  perform set_config('finjournal.skip_effects', 'off', true);
  return v_counts;
end;
$$;

revoke all on function public.record_transaction_effects(jsonb) from public, anon;
revoke all on function public.restore_user_data(jsonb, jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.record_transaction_effects(jsonb) to authenticated, service_role;
grant execute on function public.restore_user_data(jsonb, jsonb, jsonb, jsonb) to authenticated, service_role;

insert into public.app_meta (key, value)
values ('schema_version','13.20.3'), ('app_version','13.20.3')
on conflict (key) do update set value=excluded.value, updated_at=now();

-- Make the new columns/functions visible to the API immediately.
notify pgrst, 'reload schema';

-- Verify:
--   select value from public.app_meta where key = 'schema_version';  -- 13.20.3

-- FinJournal OS (Supabase Edition) -- v13.21.0 delta (0035):
-- AI token usage, visible to the Owner only.
--
-- 1. ai_usage: one row per answered AI question (who, which model,
--    how many tokens, estimated cost). Never the question, the
--    answer or any financial figure. Written only by the
--    ai-assistant Edge Function (service role).
-- 2. ai_credit: the credit balance the Owner copied from the Claude
--    Console and when. Claude has no API that reports the balance,
--    so the app subtracts the measured usage since that moment.
-- 3. ai_usage_report() / set_ai_credit(): the only way to read or
--    change this from the app; both refuse everybody but the Owner.
--
-- Additive only: no existing record or policy is changed.
-- Safe to run again. Run AFTER v13.20.3.

create table if not exists public.ai_usage (
  id bigint generated always as identity primary key,
  -- Kept (without a name) when the account is deleted, so the
  -- totals still match what was spent.
  user_id uuid references public.profiles (id) on delete set null,
  model text not null,
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  -- NULL = the price of this model is not known to the app.
  cost_usd numeric(14,8) check (cost_usd >= 0),
  created_at timestamptz not null default now()
);
create index if not exists ai_usage_created_idx on public.ai_usage (created_at);
create index if not exists ai_usage_user_idx on public.ai_usage (user_id);

create table if not exists public.ai_credit (
  only_row boolean primary key default true check (only_row),
  amount_usd numeric(12,4) not null check (amount_usd >= 0),
  set_at timestamptz not null default now()
);

-- RLS on and no policy: the app cannot touch the tables directly.
alter table public.ai_usage enable row level security;
alter table public.ai_credit enable row level security;
revoke all on public.ai_usage, public.ai_credit from public, anon, authenticated;
grant select, insert on public.ai_usage to service_role;
grant select on public.ai_credit to service_role;

create or replace function public.ai_usage_report()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tz text;
  v_month timestamptz;
  v_today timestamptz;
begin
  select coalesce(timezone, 'Europe/Berlin') into v_tz from public.profiles
   where id = auth.uid() and role = 'owner' and status = 'approved';
  if not found then
    raise exception 'owner_required' using errcode = '42501';
  end if;
  if not exists (select 1 from pg_timezone_names where name = v_tz) then
    v_tz := 'Europe/Berlin';
  end if;
  v_month := date_trunc('month', now() at time zone v_tz) at time zone v_tz;
  v_today := date_trunc('day', now() at time zone v_tz) at time zone v_tz;

  return jsonb_build_object(
    'totals', (
      select jsonb_build_object(
        'requests', count(*),
        'input_tokens', coalesce(sum(input_tokens), 0),
        'output_tokens', coalesce(sum(output_tokens), 0),
        'cost_usd', coalesce(sum(cost_usd), 0),
        'unpriced', count(*) filter (where cost_usd is null),
        'month_tokens', coalesce(sum(input_tokens::bigint + output_tokens)
          filter (where created_at >= v_month), 0),
        'month_cost_usd', coalesce(sum(cost_usd) filter (where created_at >= v_month), 0),
        'today_tokens', coalesce(sum(input_tokens::bigint + output_tokens)
          filter (where created_at >= v_today), 0),
        'priced_tokens', coalesce(sum(input_tokens::bigint + output_tokens)
          filter (where cost_usd is not null), 0),
        'first_at', min(created_at))
      from public.ai_usage),
    'credit', (
      select jsonb_build_object(
        'amount_usd', c.amount_usd,
        'set_at', c.set_at,
        'spent_usd', coalesce((select sum(u.cost_usd) from public.ai_usage u
                                where u.created_at >= c.set_at), 0))
      from public.ai_credit c),
    'last_model', (select model from public.ai_usage order by id desc limit 1),
    'users', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.total_tokens desc, r.email)
      from (
        select p.id as user_id, p.name, p.email,
          count(u.id) as requests,
          coalesce(sum(u.input_tokens), 0) as input_tokens,
          coalesce(sum(u.output_tokens), 0) as output_tokens,
          coalesce(sum(u.input_tokens::bigint + u.output_tokens), 0) as total_tokens,
          coalesce(sum(u.input_tokens::bigint + u.output_tokens)
            filter (where u.created_at >= v_month), 0) as month_tokens,
          coalesce(sum(u.cost_usd), 0) as cost_usd,
          max(u.created_at) as last_at
        from public.profiles p
        full join public.ai_usage u on u.user_id = p.id
        group by p.id, p.name, p.email
      ) r), '[]'::jsonb)
  );
end;
$$;

create or replace function public.set_ai_credit(p_amount numeric)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.profiles
     where id = auth.uid() and role = 'owner' and status = 'approved') then
    raise exception 'owner_required' using errcode = '42501';
  end if;
  if p_amount is null or p_amount < 0 or p_amount > 1000000 then
    raise exception 'invalid_amount' using errcode = '22023';
  end if;
  insert into public.ai_credit (only_row, amount_usd, set_at)
  values (true, p_amount, now())
  on conflict (only_row) do update
    set amount_usd = excluded.amount_usd, set_at = excluded.set_at;
end;
$$;

revoke all on function public.ai_usage_report() from public, anon;
revoke all on function public.set_ai_credit(numeric) from public, anon;
grant execute on function public.ai_usage_report() to authenticated;
grant execute on function public.set_ai_credit(numeric) to authenticated;

insert into public.app_meta (key, value)
values ('schema_version','13.21.0'), ('app_version','13.21.0')
on conflict (key) do update set value=excluded.value, updated_at=now();

notify pgrst, 'reload schema';

-- Verify:
--   select value from public.app_meta where key = 'schema_version';  -- 13.21.0
-- FinJournal OS (Supabase Edition) -- v14.3.0 delta (0036):
-- one shared Market price for everybody.
--
-- market_snapshots holds the last IG price snapshot (one row per IG
-- environment: demo / live) and when it may be renewed. The
-- market-prices Edge Function is the only reader and writer
-- (service role), so IG is asked once for all users together.
-- Public market prices only: no user data, no IG login or token.
--
-- Additive only: no existing record or policy is changed.
-- Safe to run again. Run AFTER v13.21.0.

create table if not exists public.market_snapshots (
  id text primary key check (id in ('demo', 'live')),
  body jsonb,
  next_at timestamptz not null default 'epoch',
  lease_until timestamptz not null default 'epoch',
  failures integer not null default 0 check (failures >= 0),
  error jsonb,
  updated_at timestamptz not null default now()
);

-- No policy on purpose: nobody reaches this table from the app.
alter table public.market_snapshots enable row level security;
revoke all on public.market_snapshots from public, anon, authenticated;
grant select, insert, update on public.market_snapshots to service_role;

insert into public.market_snapshots (id) values ('demo'), ('live')
on conflict (id) do nothing;

insert into public.app_meta (key, value)
values ('schema_version','14.3.0'), ('app_version','14.3.0')
on conflict (key) do update set value=excluded.value, updated_at=now();

notify pgrst, 'reload schema';

-- Verify:
--   select value from public.app_meta where key = 'schema_version';  -- 14.3.0
-- FinJournal OS (Supabase Edition) -- v14.5.0 delta (0037):
-- the real size of every user's data for the admin system page.
--
-- user_data_sizes() measures the stored bytes of each user's own rows
-- in every app table that has a user_id. It returns sizes and counts
-- only, never any content, and only to staff, like
-- user_storage_stats(). Files (attachments, personal backups) are
-- measured there. Read only.
--
-- Additive only: no existing record, table or policy is changed.
-- Safe to run again. Run AFTER v14.3.0.

create or replace function public.user_data_sizes()
returns table (user_id uuid, rows_count bigint, data_bytes bigint)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  parts text;
begin
  if not public.is_staff() then
    raise exception 'Staff access required.' using errcode = '42501';
  end if;

  select string_agg(format(
    'select t.user_id, pg_column_size(t.*)::bigint as bytes from public.%I t', c.relname),
    ' union all ')
    into parts
    from pg_class c
    join pg_attribute a on a.attrelid = c.oid
   where c.relnamespace = 'public'::regnamespace
     and c.relkind = 'r'
     and a.attname = 'user_id'
     and a.atttypid = 'uuid'::regtype
     and not a.attisdropped;

  return query execute
    'select p.id, count(r.bytes), coalesce(sum(r.bytes), 0)::bigint
       from public.profiles p left join (' || parts || ') r on r.user_id = p.id
      group by p.id';
end;
$$;
revoke all on function public.user_data_sizes() from public, anon;
grant execute on function public.user_data_sizes() to authenticated, service_role;

insert into public.app_meta (key, value)
values ('schema_version','14.5.0'), ('app_version','14.5.0')
on conflict (key) do update set value=excluded.value, updated_at=now();

notify pgrst, 'reload schema';
