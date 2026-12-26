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
