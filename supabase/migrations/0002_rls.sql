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
