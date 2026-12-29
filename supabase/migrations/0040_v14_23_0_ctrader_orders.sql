-- FinJournal OS (Supabase Edition) -- v14.23.0 delta (0040):
-- pending cTrader orders (Limit, Stop) come into the journal too.
--
-- The direct connection sends the list of waiting orders. Each one is
-- a Pending trade; when it fills, the same entry becomes the open or
-- closed trade; when it is cancelled or expires, it becomes Cancelled.
--
-- Additive: no existing record is changed. Safe to run again.
-- Run AFTER v14.22.0 (0039).

create table if not exists public.ctrader_orders (
  user_id uuid not null references public.profiles(id) on delete cascade,
  account_number text not null,
  order_id bigint not null,
  -- null = the user deleted it in the app: it is not added again.
  trade_id uuid references public.trades(id) on delete set null,
  done boolean not null default false,
  primary key (user_id, account_number, order_id)
);
create index if not exists ctrader_orders_trade on public.ctrader_orders (trade_id);
alter table public.ctrader_orders enable row level security;
revoke all on public.ctrader_orders from public, anon, authenticated;

-- The user's symbol for a cTrader name; a new one gets the broker's own
-- contract data.
create or replace function public.ctrader_symbol(p_user uuid, t jsonb)
returns uuid
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  v_name text := left(upper(btrim(t ->> 'symbol')), 64);
  sym uuid;
begin
  select id into sym from public.trading_symbols
   where user_id = p_user and name_normalized = regexp_replace(v_name, '[^A-Z0-9]', '', 'g');
  if sym is null and (t ->> 'pip_size')::numeric > 0 and (t ->> 'lot_units')::numeric > 0
    and (t ->> 'quote') ~ '^[A-Z]{3,10}$'
    and exists (select 1 from public.trading_symbols where user_id = p_user) then
    insert into public.trading_symbols (user_id, name, contract_size, pip_size,
      pip_value_per_lot, digits, currency, sort_order)
    values (p_user, v_name, (t ->> 'lot_units')::numeric, (t ->> 'pip_size')::numeric,
      (t ->> 'lot_units')::numeric * (t ->> 'pip_size')::numeric,
      least(10, greatest(0, (t ->> 'digits')::int)), t ->> 'quote', 999)
    on conflict do nothing returning id into sym;
  end if;
  return sym;
end;
$$;

create or replace function public.ctrader_ingest(p_user uuid, p_data jsonb, p_from timestamptz)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  a jsonb := p_data -> 'account';
  t jsonb;
  num text := p_data -> 'account' ->> 'number';
  acc uuid;
  acc_currency text;
  sym uuid;
  link public.ctrader_trades;
  tid uuid;
  o jsonb;
  ord public.ctrader_orders;
  is_closed boolean;
  v_name text;
  saved int := 0;
  skipped int := 0;
begin
  if num is null or num !~ '^[0-9]{1,20}$'
    or jsonb_typeof(coalesce(p_data -> 'trades', 'null')) <> 'array'
    or jsonb_array_length(p_data -> 'trades') > 200
    or (p_data ? 'orders' and jsonb_typeof(p_data -> 'orders') <> 'array') then
    return jsonb_build_object('ok', false, 'error', 'invalid_data');
  end if;
  -- The robot and the direct connection never work at the same moment.
  perform pg_advisory_xact_lock(hashtextextended('ctrader:' || p_user::text, 0));

  select id, currency into acc, acc_currency from public.trading_accounts
   where user_id = p_user and regexp_replace(account_number, '\D', '', 'g') = num
   order by archived, created_at limit 1;
  if acc is null then
    acc_currency := upper(a ->> 'currency');
    insert into public.trading_accounts (user_id, broker_name, account_number, account_type,
      platform, currency, leverage, initial_balance)
    values (p_user, left(coalesce(a ->> 'broker', ''), 100), num,
      case when (a ->> 'live')::boolean then 'real' else 'demo' end, 'cTrader', acc_currency,
      greatest(1, round((a ->> 'leverage')::numeric)::int),
      round((a ->> 'start_balance')::numeric, 2))
    returning id into acc;
  end if;

  for t in select value from jsonb_array_elements(p_data -> 'trades') loop
    is_closed := (t ->> 'closed_at') is not null;
    if is_closed and (t ->> 'closed_at')::timestamptz < p_from then
      skipped := skipped + 1; continue;
    end if;
    link := null;
    select * into link from public.ctrader_trades
     where user_id = p_user and account_number = num and position_id = (t ->> 'id')::bigint;
    -- Deleted in the app, or already finished there: leave it alone.
    if link.position_id is not null and (link.trade_id is null or link.closed) then
      skipped := skipped + 1; continue;
    end if;

    if link.position_id is null then
      v_name := left(upper(btrim(t ->> 'symbol')), 64);
      sym := public.ctrader_symbol(p_user, t);
      -- It was a pending order here: the same entry goes on, with all
      -- the user wrote in it.
      tid := null;
      update public.ctrader_orders set done = true
       where user_id = p_user and account_number = num
         and order_id = (t ->> 'order_id')::bigint and not done
      returning trade_id into tid;
      if tid is not null then
        update public.trades set
          status = case when is_closed then 'closed' else 'open' end,
          entry_price = (t ->> 'entry')::numeric, exit_price = (t ->> 'exit')::numeric,
          stop_loss = coalesce((t ->> 'sl')::numeric, stop_loss),
          take_profit = coalesce((t ->> 'tp')::numeric, take_profit),
          lot_size = (t ->> 'lots')::numeric,
          risk_amount = coalesce((t ->> 'risk')::numeric, risk_amount),
          pnl = case when is_closed then (t ->> 'pnl')::numeric end,
          open_pnl = case when not is_closed then (t ->> 'pnl')::numeric end,
          close_reason = t ->> 'reason', result = null,
          opened_at = (t ->> 'opened_at')::timestamptz, closed_at = (t ->> 'closed_at')::timestamptz,
          updated_at = now()
         where id = tid and user_id = p_user and status <> 'closed';
        insert into public.ctrader_trades values (p_user, num, (t ->> 'id')::bigint, tid, is_closed);
        saved := saved + 1; continue;
      end if;
      insert into public.trades (user_id, trading_account_id, symbol_id, instrument, direction,
        order_type, status, entry_price, exit_price, stop_loss, take_profit, lot_size,
        risk_amount, pnl, open_pnl, currency, close_reason, opened_at, closed_at, strategy,
        notes, session, source)
      values (p_user, acc, sym, v_name,
        case when t ->> 'order_type' like 'sell%' then 'sell' else 'buy' end, t ->> 'order_type',
        case when is_closed then 'closed' else 'open' end,
        (t ->> 'entry')::numeric, (t ->> 'exit')::numeric, (t ->> 'sl')::numeric,
        (t ->> 'tp')::numeric, (t ->> 'lots')::numeric, (t ->> 'risk')::numeric,
        case when is_closed then (t ->> 'pnl')::numeric end,
        case when not is_closed then (t ->> 'pnl')::numeric end,
        coalesce(upper(a ->> 'currency'), acc_currency), t ->> 'reason',
        (t ->> 'opened_at')::timestamptz, (t ->> 'closed_at')::timestamptz, '', '', 'Other', 'ctrader')
      returning id into tid;
      insert into public.ctrader_trades values (p_user, num, (t ->> 'id')::bigint, tid, is_closed);
    else
      -- Broker facts only. The first stop loss and target stay (the
      -- planned risk), and so does everything the user wrote.
      update public.trades set
        status = case when is_closed then 'closed' else 'open' end,
        exit_price = (t ->> 'exit')::numeric,
        entry_price = (t ->> 'entry')::numeric,
        lot_size = (t ->> 'lots')::numeric,
        risk_amount = case when stop_loss is null or risk_amount is null then (t ->> 'risk')::numeric else risk_amount end,
        stop_loss = coalesce(stop_loss, (t ->> 'sl')::numeric),
        take_profit = coalesce(take_profit, (t ->> 'tp')::numeric),
        pnl = case when is_closed then (t ->> 'pnl')::numeric end,
        open_pnl = case when not is_closed then (t ->> 'pnl')::numeric end,
        close_reason = case when is_closed then t ->> 'reason' end,
        closed_at = (t ->> 'closed_at')::timestamptz,
        source = 'ctrader', updated_at = now()
       where id = link.trade_id and user_id = p_user and status = 'open';
      update public.ctrader_trades set closed = is_closed
       where user_id = p_user and account_number = num and position_id = link.position_id;
    end if;
    saved := saved + 1;
  end loop;

  -- The complete list of pending orders of this account at the broker.
  if p_data ? 'orders' then
    for o in select value from jsonb_array_elements(p_data -> 'orders') loop
      begin
        ord := null;
        select * into ord from public.ctrader_orders
         where user_id = p_user and account_number = num and order_id = (o ->> 'id')::bigint;
        if ord.order_id is null then
          insert into public.trades (user_id, trading_account_id, symbol_id, instrument, direction,
            order_type, status, entry_price, stop_loss, take_profit, lot_size, risk_amount,
            currency, opened_at, strategy, notes, session, source)
          values (p_user, acc, public.ctrader_symbol(p_user, o), left(upper(btrim(o ->> 'symbol')), 64),
            case when o ->> 'order_type' like 'sell%' then 'sell' else 'buy' end, o ->> 'order_type',
            'pending', (o ->> 'entry')::numeric, (o ->> 'sl')::numeric, (o ->> 'tp')::numeric,
            (o ->> 'lots')::numeric, (o ->> 'risk')::numeric,
            coalesce(upper(a ->> 'currency'), acc_currency), (o ->> 'opened_at')::timestamptz,
            '', '', 'Other', 'ctrader')
          returning id into tid;
          insert into public.ctrader_orders values (p_user, num, (o ->> 'id')::bigint, tid, false);
          saved := saved + 1;
        elsif ord.trade_id is not null and not ord.done then
          -- Moved or resized in cTrader. Untouched rows are not written.
          update public.trades set
            entry_price = (o ->> 'entry')::numeric, stop_loss = (o ->> 'sl')::numeric,
            take_profit = (o ->> 'tp')::numeric, lot_size = (o ->> 'lots')::numeric,
            risk_amount = (o ->> 'risk')::numeric, updated_at = now()
           where id = ord.trade_id and user_id = p_user and status = 'pending'
             and (entry_price, coalesce(stop_loss, 0), coalesce(take_profit, 0), lot_size)
               is distinct from ((o ->> 'entry')::numeric, coalesce((o ->> 'sl')::numeric, 0),
                 coalesce((o ->> 'tp')::numeric, 0), (o ->> 'lots')::numeric);
        end if;
      exception when data_exception or integrity_constraint_violation then
        skipped := skipped + 1; -- one odd order must not stop the others
      end;
    end loop;
    -- No longer waiting and never filled: cancelled or expired there.
    -- (If it did fill in this very moment, the next run sets it right.)
    update public.trades set status = 'cancelled', result = 'cancel', updated_at = now()
     where user_id = p_user and status = 'pending' and id in (
       select c.trade_id from public.ctrader_orders c
        where c.user_id = p_user and c.account_number = num and not c.done
          and not exists (select 1 from jsonb_array_elements(p_data -> 'orders') x
                           where x ->> 'id' = c.order_id::text));
  end if;

  return jsonb_build_object('ok', true, 'saved', saved, 'skipped', skipped);
exception
  when data_exception or integrity_constraint_violation then
    return jsonb_build_object('ok', false, 'error', 'invalid_data', 'detail', sqlerrm);
end;
$$;

revoke all on function public.ctrader_symbol(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.ctrader_ingest(uuid, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.ctrader_ingest(uuid, jsonb, timestamptz) to service_role;

insert into public.app_meta (key, value)
values ('schema_version','14.23.0'), ('app_version','14.23.0')
on conflict (key) do update set value=excluded.value, updated_at=now();

notify pgrst, 'reload schema';
