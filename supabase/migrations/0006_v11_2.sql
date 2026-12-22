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
