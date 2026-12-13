-- ============================================================================
-- FinJournal OS (Supabase Edition) -- complete database setup
-- ============================================================================
-- HOW TO USE (one time, about one minute):
--   1. Open your Supabase project dashboard.
--   2. In the left menu, click "SQL Editor", then "New query".
--   3. Paste this whole file into the editor.
--   4. Click "Run". You should see "Success. No rows returned".
--
-- This file is the three files in supabase/migrations/ joined together
-- (0001 schema, 0002 row level security, 0003 storage + admin statistics).
-- Use EITHER this file in the SQL Editor OR "supabase db push" from
-- GitHub Actions -- you do not need both.
--
-- Safe to run again: every statement is idempotent, so re-running this
-- file does not delete or change existing data. It also creates profiles
-- for any auth users who registered before the setup was applied.
--
-- After running it: register your account in the app, verify the email
-- code, then make yourself the first admin with the short SQL snippet in
-- the README (update public.profiles set role='admin', status='approved'
-- where email = 'your email').
-- ============================================================================

-- ============================================================================
-- BEGIN supabase/migrations/0001_schema.sql
-- ============================================================================

-- FinJournal OS (Supabase Edition) -- 0001: core schema
-- Tables, indexes, updated_at triggers, profile creation trigger and the
-- exact seeded Type/Subtype structure.
-- Idempotent where feasible: safe to re-run in the Supabase SQL Editor.
-- Note: "create table if not exists" does not add columns to a table that
-- already exists with an older shape; schema changes after first deploy
-- must ship as new additive migrations.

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

-- ---------------------------------------------------------------------------
-- Profiles (one row per Supabase Auth user)
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  name text,
  role text not null default 'user' check (role in ('admin', 'user')),
  status text not null default 'pending'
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

-- ---------------------------------------------------------------------------
-- Personal finance
-- ---------------------------------------------------------------------------
create table if not exists public.accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text,
  kind text,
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
  system_key text,
  archived boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One row per system type per user; makes seeding idempotent.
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
  subtype_id uuid not null references public.subtypes (id) on delete cascade,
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
  deadline date,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.debts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text,
  counterparty text,
  kind text check (kind in ('owe', 'owed')),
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
  type_id uuid not null references public.transaction_types (id),
  subtype_id uuid not null references public.subtypes (id),
  category_id uuid references public.categories (id) on delete set null,
  goal_id uuid references public.goals (id) on delete set null,
  debt_id uuid references public.debts (id) on delete set null,
  amount numeric not null check (amount > 0),
  currency text not null default 'EUR',
  direction text not null default 'payment' check (direction in ('receive', 'payment')),
  occurred_on date not null default current_date,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.transfers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  from_account_id uuid not null references public.accounts (id),
  to_account_id uuid not null references public.accounts (id),
  from_amount numeric not null check (from_amount > 0),
  to_amount numeric not null check (to_amount > 0),
  rate numeric check (rate > 0),
  occurred_on date not null default current_date,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (from_account_id <> to_account_id)
);

-- ---------------------------------------------------------------------------
-- Budgets and planning
-- ---------------------------------------------------------------------------
create table if not exists public.budgets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text,
  kind text,
  period_type text,
  period_start date,
  period_end date,
  amount numeric check (amount >= 0),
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
  name text,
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

create table if not exists public.plan_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  plan_id uuid not null references public.plans (id) on delete cascade,
  transaction_id uuid not null references public.transactions (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (plan_id, transaction_id)
);

-- ---------------------------------------------------------------------------
-- Work hours
-- ---------------------------------------------------------------------------
create table if not exists public.work_settings (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  contract_hours_week numeric not null default 40 check (contract_hours_week >= 0),
  hourly_wage numeric check (hourly_wage >= 0),
  currency text not null default 'EUR',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.work_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  work_date date not null default current_date,
  start_time time,
  end_time time,
  break_minutes integer not null default 0 check (break_minutes >= 0),
  kind text not null default 'shift' check (kind in ('shift', 'holiday', 'absence')),
  absence_type text,
  shift_name text,
  workplace text,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Trading journal (manual only)
-- ---------------------------------------------------------------------------
create table if not exists public.trades (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  instrument text,
  direction text check (direction in ('long', 'short')),
  status text not null default 'open' check (status in ('open', 'closed')),
  opened_at timestamptz,
  closed_at timestamptz,
  entry_price numeric check (entry_price >= 0),
  exit_price numeric check (exit_price >= 0),
  stop_loss numeric check (stop_loss >= 0),
  take_profit numeric check (take_profit >= 0),
  lot_size numeric check (lot_size > 0),
  risk_amount numeric check (risk_amount >= 0),
  risk_percent numeric check (risk_percent >= 0),
  pnl numeric,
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
  storage_path text,
  file_name text,
  content_type text,
  size_bytes bigint check (size_bytes >= 0),
  caption text,
  label text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Exchange rates. Convention: 1 base_currency = rate quote_currency.
-- Example: base EUR, quote USD, rate 1.0867 means 1 EUR = 1.0867 USD.
-- ---------------------------------------------------------------------------
create table if not exists public.exchange_rates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  base_currency text not null,
  quote_currency text not null,
  rate numeric not null check (rate > 0),
  rate_date date not null default current_date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, base_currency, quote_currency, rate_date)
);

-- ---------------------------------------------------------------------------
-- Audit log (append-only from clients; see RLS migration)
-- ---------------------------------------------------------------------------
create table if not exists public.audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles (id) on delete set null,
  action text not null,
  details jsonb,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Personal backups (metadata; files live in the personal-backups bucket
-- under <user_id>/... paths)
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- Indexes: user_id + date columns, plus foreign keys used in joins/filters
-- ---------------------------------------------------------------------------
create index if not exists profiles_status_idx on public.profiles (status);
create index if not exists profiles_role_status_idx on public.profiles (role, status);

create index if not exists accounts_user_idx on public.accounts (user_id);
create index if not exists transaction_types_user_idx on public.transaction_types (user_id, sort_order);
create index if not exists subtypes_user_idx on public.subtypes (user_id);
create index if not exists subtypes_type_idx on public.subtypes (type_id, sort_order);
create index if not exists categories_user_idx on public.categories (user_id);
create index if not exists categories_subtype_idx on public.categories (subtype_id);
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
create index if not exists plans_user_period_idx on public.plans (user_id, period_start, period_end);
create index if not exists plan_links_user_idx on public.plan_links (user_id);
create index if not exists plan_links_plan_idx on public.plan_links (plan_id);
create index if not exists plan_links_transaction_idx on public.plan_links (transaction_id);

create index if not exists work_entries_user_date_idx on public.work_entries (user_id, work_date desc);

create index if not exists trades_user_opened_idx on public.trades (user_id, opened_at desc);
create index if not exists trades_user_status_idx on public.trades (user_id, status);
create index if not exists trade_attachments_user_idx on public.trade_attachments (user_id);
create index if not exists trade_attachments_trade_idx on public.trade_attachments (trade_id);

create index if not exists exchange_rates_user_date_idx on public.exchange_rates (user_id, rate_date desc);
create index if not exists audit_log_created_idx on public.audit_log (created_at desc);
create index if not exists audit_log_actor_idx on public.audit_log (actor_id, created_at desc);
create index if not exists personal_backups_user_created_idx on public.personal_backups (user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- updated_at triggers on every table that has updated_at
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array[
    'profiles', 'accounts', 'transaction_types', 'subtypes', 'categories',
    'goals', 'debts', 'transactions', 'transfers', 'budgets', 'plans',
    'plan_links', 'work_settings', 'work_entries', 'trades',
    'trade_attachments', 'exchange_rates'
  ]
  loop
    execute format('drop trigger if exists set_updated_at on public.%I', t);
    execute format(
      'create trigger set_updated_at before update on public.%I '
      'for each row execute function public.set_updated_at()', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Admin helper. Security definer so RLS policies and RPCs can check the
-- caller's profile without recursing into profiles policies.
-- ---------------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles
    where id = auth.uid()
      and role = 'admin'
      and status = 'approved'
  );
$$;

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Seed the exact Type/Subtype structure for one user. Idempotent: system
-- types are matched by system_key, subtypes by name under their type.
-- Note: if a user renames a seeded subtype and this is re-run manually,
-- the original subtype name is created again; it is normally only called
-- once, when the profile is created.
-- ---------------------------------------------------------------------------
create or replace function public.seed_user_types(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Authenticated callers may only seed themselves (admins excepted).
  -- Calls with no JWT (auth trigger, service role, SQL Editor) are trusted.
  if auth.uid() is not null and auth.uid() <> p_user_id and not public.is_admin() then
    raise exception 'You can only seed your own transaction types.'
      using errcode = '42501';
  end if;

  insert into public.transaction_types (user_id, name, system_key, sort_order)
  select p_user_id, v.name, v.system_key, v.sort_order
  from (values
    ('Income',   'income',   1),
    ('Expenses', 'expenses', 2),
    ('Saving',   'saving',   3),
    ('Debt',     'debt',     4),
    ('Transfer', 'transfer', 5)
  ) as v(name, system_key, sort_order)
  on conflict (user_id, system_key) where system_key is not null do nothing;

  insert into public.subtypes (user_id, type_id, name, default_direction, sort_order)
  select p_user_id, t.id, v.subtype_name, v.default_direction, v.sort_order
  from (values
    ('income',   'Fixed',             'receive', 1),
    ('income',   'Variable',          'receive', 2),
    ('expenses', 'Needed',            'payment', 1),
    ('expenses', 'Wanted',            'payment', 2),
    ('saving',   'Fixed',             'payment', 1),
    ('saving',   'Variable',          'payment', 2),
    ('debt',     'Debt I Owe',        'payment', 1),
    ('debt',     'Debt Owed To Me',   'receive', 2),
    ('transfer', 'Internal Transfer', 'payment', 1)
  ) as v(system_key, subtype_name, default_direction, sort_order)
  join public.transaction_types t
    on t.user_id = p_user_id
   and t.system_key = v.system_key
  where not exists (
    select 1
    from public.subtypes s
    where s.type_id = t.id
      and s.name = v.subtype_name
  );
end;
$$;

revoke all on function public.seed_user_types(uuid) from public, anon;
grant execute on function public.seed_user_types(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Create the profile (and seed types/subtypes) when an auth user registers.
-- Profile defaults apply: role 'user', status 'pending', all modules on,
-- base currency EUR, timezone Europe/Berlin.
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, name)
  values (
    new.id,
    new.email,
    coalesce(nullif(new.raw_user_meta_data ->> 'name', ''), new.email)
  )
  on conflict (id) do nothing;

  perform public.seed_user_types(new.id);
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Backfill: if this setup is run after some auth users already exist
-- (for example the owner registered before running setup.sql), create
-- their missing profiles and seed their types. Existing profiles are
-- left completely untouched, so re-running setup.sql changes nothing.
do $$
declare
  r record;
begin
  for r in
    insert into public.profiles (id, email, name)
    select
      u.id,
      u.email,
      coalesce(nullif(u.raw_user_meta_data ->> 'name', ''), u.email)
    from auth.users u
    on conflict (id) do nothing
    returning id
  loop
    perform public.seed_user_types(r.id);
  end loop;
end;
$$;

-- ============================================================================
-- BEGIN supabase/migrations/0002_rls.sql
-- ============================================================================

-- FinJournal OS (Supabase Edition) -- 0002: Row Level Security
-- RLS is enabled on EVERY table. User tables are owner-only
-- (auth.uid() = user_id). Admins get NO policy on financial tables;
-- admin statistics come from the aggregate RPCs in 0003. The service
-- role (Edge Functions only) bypasses RLS by design.
-- Idempotent: policies are dropped before being recreated.

-- ---------------------------------------------------------------------------
-- Protect privileged profile columns. A signed-in non-admin can update
-- their own profile (name, base currency, timezone, presence) but can
-- never change role, status or modules. An admin cannot change their
-- own role/status/modules either (self-lockout protection). Admin
-- account actions run through Edge Functions with the service role,
-- and the one-time first-admin SQL runs in the SQL Editor as postgres;
-- both are trusted callers and allowed through. This function is
-- deliberately security invoker so current_user is the real caller
-- role (authenticated / service_role / postgres); the is_admin()
-- helper it calls is security definer, so no policy recursion occurs.
-- ---------------------------------------------------------------------------
create or replace function public.protect_profile_privileges()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.id is distinct from old.id then
    raise exception 'Profile id cannot be changed.'
      using errcode = '42501';
  end if;

  if current_user not in ('postgres', 'service_role', 'supabase_admin')
     and auth.uid() is not null
     and (new.role is distinct from old.role
          or new.status is distinct from old.status
          or new.modules is distinct from old.modules)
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

-- ---------------------------------------------------------------------------
-- Enable RLS on every table
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.accounts enable row level security;
alter table public.transaction_types enable row level security;
alter table public.subtypes enable row level security;
alter table public.categories enable row level security;
alter table public.goals enable row level security;
alter table public.debts enable row level security;
alter table public.transactions enable row level security;
alter table public.transfers enable row level security;
alter table public.budgets enable row level security;
alter table public.plans enable row level security;
alter table public.plan_links enable row level security;
alter table public.work_settings enable row level security;
alter table public.work_entries enable row level security;
alter table public.trades enable row level security;
alter table public.trade_attachments enable row level security;
alter table public.exchange_rates enable row level security;
alter table public.audit_log enable row level security;
alter table public.personal_backups enable row level security;

-- ---------------------------------------------------------------------------
-- Profiles: read/update own row; admins may read all profiles (account
-- management only -- no financial data). No client insert/delete:
-- profiles are created by the auth trigger and deleted by cascade /
-- Edge Functions.
-- ---------------------------------------------------------------------------
drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own
  on public.profiles
  for select
  to authenticated
  using (auth.uid() = id);

drop policy if exists profiles_select_admin on public.profiles;
create policy profiles_select_admin
  on public.profiles
  for select
  to authenticated
  using (public.is_admin());

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own
  on public.profiles
  for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- ---------------------------------------------------------------------------
-- Owner-only policies for every user-owned table.
-- One FOR ALL policy per table: select/insert/update/delete all require
-- auth.uid() = user_id (using for existing rows, with check for new rows,
-- so a row can never be created for, or moved to, another user).
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array[
    'accounts', 'transaction_types', 'subtypes', 'categories', 'goals',
    'debts', 'transactions', 'transfers', 'budgets', 'plans', 'plan_links',
    'work_settings', 'work_entries', 'trades', 'trade_attachments',
    'exchange_rates', 'personal_backups'
  ]
  loop
    execute format('drop policy if exists %I on public.%I', t || '_owner_all', t);
    execute format(
      'create policy %I on public.%I for all to authenticated '
      'using (auth.uid() = user_id) with check (auth.uid() = user_id)',
      t || '_owner_all', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Audit log: a signed-in user may append entries as themselves; only
-- admins may read it. No update/delete policies (append-only).
-- ---------------------------------------------------------------------------
drop policy if exists audit_log_insert_own on public.audit_log;
create policy audit_log_insert_own
  on public.audit_log
  for insert
  to authenticated
  with check (auth.uid() = actor_id);

drop policy if exists audit_log_select_admin on public.audit_log;
create policy audit_log_select_admin
  on public.audit_log
  for select
  to authenticated
  using (public.is_admin());

-- ---------------------------------------------------------------------------
-- Table privileges. The anon role gets nothing. Authenticated users get
-- exactly what the policies above can allow. The service role (Edge
-- Functions only, never in the browser) keeps full access.
-- ---------------------------------------------------------------------------
revoke all on public.profiles, public.accounts, public.transaction_types,
  public.subtypes, public.categories, public.goals, public.debts,
  public.transactions, public.transfers, public.budgets, public.plans,
  public.plan_links, public.work_settings, public.work_entries,
  public.trades, public.trade_attachments, public.exchange_rates,
  public.audit_log, public.personal_backups
  from anon;

grant select, update on public.profiles to authenticated;
grant select, insert on public.audit_log to authenticated;

grant select, insert, update, delete on public.accounts,
  public.transaction_types, public.subtypes, public.categories,
  public.goals, public.debts, public.transactions, public.transfers,
  public.budgets, public.plans, public.plan_links, public.work_settings,
  public.work_entries, public.trades, public.trade_attachments,
  public.exchange_rates, public.personal_backups
  to authenticated;

grant all on public.profiles, public.accounts, public.transaction_types,
  public.subtypes, public.categories, public.goals, public.debts,
  public.transactions, public.transfers, public.budgets, public.plans,
  public.plan_links, public.work_settings, public.work_entries,
  public.trades, public.trade_attachments, public.exchange_rates,
  public.audit_log, public.personal_backups
  to service_role;

-- ============================================================================
-- BEGIN supabase/migrations/0003_storage_rpc.sql
-- ============================================================================

-- FinJournal OS (Supabase Edition) -- 0003: Storage buckets/policies and
-- admin statistics RPCs.
-- Files live under <user_id>/... paths in private buckets; only the owner
-- folder is reachable, through short-lived signed URLs from the client.
-- Idempotent: buckets use on-conflict, policies are dropped first.

-- ---------------------------------------------------------------------------
-- Private buckets
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values
  ('trade-attachments', 'trade-attachments', false),
  ('personal-backups', 'personal-backups', false)
on conflict (id) do update set public = false;

-- ---------------------------------------------------------------------------
-- Storage object policies: select/insert/update/delete only inside the
-- caller's own top-level folder, per bucket. Admins get no access to
-- other users' files.
-- ---------------------------------------------------------------------------
do $$
declare
  b text;
  op text;
begin
  foreach b in array array['trade-attachments', 'personal-backups']
  loop
    foreach op in array array['select', 'insert', 'update', 'delete']
    loop
      execute format(
        'drop policy if exists %I on storage.objects',
        b || '_owner_' || op);

      if op = 'insert' then
        execute format(
          'create policy %I on storage.objects for insert to authenticated '
          'with check (bucket_id = %L and (storage.foldername(name))[1] = auth.uid()::text)',
          b || '_owner_' || op, b);
      elsif op = 'update' then
        execute format(
          'create policy %I on storage.objects for update to authenticated '
          'using (bucket_id = %L and (storage.foldername(name))[1] = auth.uid()::text) '
          'with check (bucket_id = %L and (storage.foldername(name))[1] = auth.uid()::text)',
          b || '_owner_' || op, b, b);
      else
        execute format(
          'create policy %I on storage.objects for %s to authenticated '
          'using (bucket_id = %L and (storage.foldername(name))[1] = auth.uid()::text)',
          b || '_owner_' || op, op, b);
      end if;
    end loop;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Admin RPC: whole-project statistics as one jsonb document.
-- Counts and sizes only -- never record contents.
-- Shape:
-- {
--   "generated_at": timestamptz,
--   "database_size_bytes": bigint,
--   "users": { "total": n, "by_status": {"approved": n, ...},
--              "by_role": {"admin": n, "user": n} },
--   "tables": { "profiles": n, "accounts": n, ... },
--   "storage": { "total_objects": n, "total_bytes": n,
--                "buckets": { "trade-attachments":
--                               {"objects": n, "bytes": n}, ... } }
-- }
-- ---------------------------------------------------------------------------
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
    raise exception 'Admin access required.'
      using errcode = '42501';
  end if;

  select jsonb_build_object(
    'generated_at', now(),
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
      'personal_backups', (select count(*) from public.personal_backups)
    ),
    'storage', jsonb_build_object(
      'total_objects', (
        select count(*) from storage.objects
        where bucket_id in ('trade-attachments', 'personal-backups')
      ),
      'total_bytes', coalesce((
        select sum(case
                     when metadata ->> 'size' ~ '^[0-9]+$'
                     then (metadata ->> 'size')::bigint
                     else 0
                   end)
        from storage.objects
        where bucket_id in ('trade-attachments', 'personal-backups')
      ), 0),
      'buckets', coalesce((
        select jsonb_object_agg(bucket_id, jsonb_build_object(
                 'objects', objects,
                 'bytes', bytes))
        from (
          select
            bucket_id,
            count(*) as objects,
            coalesce(sum(case
                           when metadata ->> 'size' ~ '^[0-9]+$'
                           then (metadata ->> 'size')::bigint
                           else 0
                         end), 0) as bytes
          from storage.objects
          where bucket_id in ('trade-attachments', 'personal-backups')
          group by bucket_id
        ) s
      ), '{}'::jsonb)
    )
  )
  into result;

  return result;
end;
$$;

revoke all on function public.project_stats() from public, anon;
grant execute on function public.project_stats() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Admin RPC: per-user storage consumption (attachment + backup files),
-- exact bytes from Storage object metadata. Every profile is returned,
-- including users with no files (zeros), largest total first.
-- ---------------------------------------------------------------------------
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
    raise exception 'Admin access required.'
      using errcode = '42501';
  end if;

  return query
  with per_user as (
    select
      (storage.foldername(o.name))[1] as owner_folder,
      count(*) filter (where o.bucket_id = 'trade-attachments') as att_count,
      coalesce(sum(case
                     when o.bucket_id = 'trade-attachments'
                      and o.metadata ->> 'size' ~ '^[0-9]+$'
                     then (o.metadata ->> 'size')::bigint
                     else 0
                   end), 0)::bigint as att_bytes,
      count(*) filter (where o.bucket_id = 'personal-backups') as bak_count,
      coalesce(sum(case
                     when o.bucket_id = 'personal-backups'
                      and o.metadata ->> 'size' ~ '^[0-9]+$'
                     then (o.metadata ->> 'size')::bigint
                     else 0
                   end), 0)::bigint as bak_bytes
    from storage.objects o
    where o.bucket_id in ('trade-attachments', 'personal-backups')
    group by (storage.foldername(o.name))[1]
  )
  select
    p.id,
    p.email,
    p.name,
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


-- ===== 0004_status_flow_approved_rls.sql =====
-- ============================================================================
-- FinJournal OS — Supabase Edition
-- 0004: registration status flow + approved-only data access
-- New profiles start 'unverified'; when Supabase Auth confirms the email
-- (6-digit OTP), the profile becomes 'pending' for admin approval.
-- Owner RLS policies on user data additionally require status='approved',
-- so pending/rejected/blocked users cannot use the API directly either.
-- Idempotent: safe to re-run.
-- ============================================================================

alter table public.profiles alter column status set default 'unverified';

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

revoke all on function public.is_approved() from public, anon;
grant execute on function public.is_approved() to authenticated, service_role;

-- Move unverified -> pending when the email is confirmed.
create or replace function public.handle_email_confirmed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.email_confirmed_at is not null
     and (old.email_confirmed_at is null) then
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

-- Profiles created before this migration whose email is already confirmed
-- but who are still unverified become pending (approved etc. untouched).
update public.profiles p
   set status = 'pending'
  from auth.users u
 where u.id = p.id
   and p.status = 'unverified'
   and u.email_confirmed_at is not null;

-- Approved-only owner policies on every user-owned data table.
do $$
declare
  t text;
begin
  foreach t in array array[
    'accounts', 'transaction_types', 'subtypes', 'categories', 'goals',
    'debts', 'transactions', 'transfers', 'budgets', 'plans', 'plan_links',
    'work_settings', 'work_entries', 'trades', 'trade_attachments',
    'exchange_rates', 'personal_backups'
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
