-- ============================================================================
-- FinJournal OS (Supabase Edition) -- upgrade existing project to v11.2.0
-- ============================================================================
-- For the LIVE project (v11.1.0, or older -- this file contains the full
-- v11.1 body plus the v11.2 delta, both idempotent):
--   1. Back up first: in the app, Settings -> Personal backup ->
--      export/download, and keep the file off the site.
--   2. Dashboard -> SQL Editor -> New query, paste this whole file, Run.
--      Expect "Success. No rows returned". Safe to run twice.
--   3. Verify:  select value from public.app_meta where key='schema_version';
--      -> 11.2.0
--   4. Redeploy the four Edge Functions (admin-actions, delete-account,
--      send-email, ai-assistant) from the edge-functions/ single files:
--      open each function, select all (Ctrl+A), paste (Ctrl+V), keep
--      Verify JWT ON, Deploy.
--   5. Upload the changed GitHub files, wait for the Pages deploy to go
--      green, then hard-refresh the app and check version 11.2.0.
-- Idempotent and additive: no data loss. v11.2 adds email_verified,
-- attachment sort_order, backup safety-snapshot metadata and the debt
-- applied_to_account flag; backfills budget/plan/work vocabulary to the
-- exact Ubuntu values; adds canonical CHECK constraints, indexes, a
-- single-default-account trigger, a heartbeat RPC, and stronger profile
-- privilege protection. RLS stays on every table; admins still cannot
-- read other users' financial data.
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
    check (account_type in ('real', 'demo', 'prop', 'other')),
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
