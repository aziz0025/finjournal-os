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
