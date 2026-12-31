-- FinJournal OS (Supabase Edition) -- v14.25.0 delta (0042):
-- transfers between bank accounts and trading accounts, and trading
-- accounts in the total balance.
--
-- A transfer stays ONE row: each side is either a money account or a
-- trading account, so both balances always change together. The trading
-- side is read from the same row as a deposit or withdrawal.
--
-- No existing row is changed. Safe to run again.
-- Run AFTER v14.24.0 (0041).

alter table public.transfers
  add column if not exists from_trading_account_id uuid references public.trading_accounts(id),
  add column if not exists to_trading_account_id uuid references public.trading_accounts(id),
  alter column from_account_id drop not null,
  alter column to_account_id drop not null;
alter table public.transfers drop constraint if exists transfers_one_account_per_side;
alter table public.transfers add constraint transfers_one_account_per_side check (
  num_nonnulls(from_account_id, from_trading_account_id) = 1
  and num_nonnulls(to_account_id, to_trading_account_id) = 1
  and (from_trading_account_id <> to_trading_account_id) is not false);
create index if not exists transfers_from_trading_idx
  on public.transfers (from_trading_account_id) where from_trading_account_id is not null;
create index if not exists transfers_to_trading_idx
  on public.transfers (to_trading_account_id) where to_trading_account_id is not null;

-- Nobody can point a transfer at another person's account.
drop trigger if exists enforce_same_user on public.transfers;
create trigger enforce_same_user before insert or update on public.transfers
  for each row execute function public.enforce_same_user(
    'from_account_id', 'accounts', 'to_account_id', 'accounts',
    'category_id', 'categories', 'from_trading_account_id', 'trading_accounts',
    'to_trading_account_id', 'trading_accounts');

-- Count this trading account in the total balance? null = automatic:
-- yes, except demo and prop accounts (not the user's own money).
alter table public.trading_accounts add column if not exists in_total_balance boolean;

-- Same function as 0034 with one difference: trading accounts are
-- restored before the transfers that may point at them.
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
    'transaction_types', 'subtypes', 'accounts', 'trading_accounts',
    'goals', 'debts', 'categories', 'transactions', 'transfers',
    'budgets', 'plans', 'plan_links', 'shopping_types',
    'shopping_categories', 'shopping_lists', 'shopping_items',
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

revoke all on function public.restore_user_data(jsonb, jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.restore_user_data(jsonb, jsonb, jsonb, jsonb) to authenticated, service_role;

insert into public.app_meta (key, value)
values ('schema_version','14.25.0'), ('app_version','14.25.0')
on conflict (key) do update set value=excluded.value, updated_at=now();

notify pgrst, 'reload schema';

-- Verify:
--   select value from public.app_meta where key = 'schema_version';  -- 14.25.0
