-- FinJournal OS (Supabase Edition) -- v14.21.0 delta (0038):
-- one-way trade sync from the user's own cTrader (cBot -> journal).
--
-- The cBot holds a random key made in Settings > cTrader. Only the
-- SHA-256 of the key is stored. The key can do one thing: add or
-- update trades of its own user through ctrader_sync(). It reads
-- nothing back and can never sign in, trade or delete.
--
-- Additive only: no existing record, table or policy is changed.
-- Safe to run again. Run AFTER v14.5.0 (0037).

create table if not exists public.ctrader_keys (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  key_hash text not null unique,
  sync_from timestamptz not null,
  created_at timestamptz not null default now(),
  last_sync_at timestamptz,
  last_account text not null default ''
);
-- Which cTrader position is which trade. trade_id turns null when the
-- user deletes the trade; the position is then never added again.
create table if not exists public.ctrader_trades (
  user_id uuid not null references public.profiles(id) on delete cascade,
  account_number text not null,
  position_id bigint not null,
  trade_id uuid references public.trades(id) on delete set null,
  closed boolean not null default false,
  primary key (user_id, account_number, position_id)
);
create index if not exists ctrader_trades_trade_idx on public.ctrader_trades(trade_id);

-- No policies on purpose: only the functions below touch these tables.
alter table public.ctrader_keys enable row level security;
alter table public.ctrader_trades enable row level security;
revoke all on public.ctrader_keys, public.ctrader_trades from public, anon, authenticated;

-- Makes a new key (the old one stops working) and shows it once.
create or replace function public.ctrader_connect(p_from timestamptz)
returns text
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  k text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and status = 'approved') then
    raise exception 'approval_required' using errcode = '42501';
  end if;
  insert into public.ctrader_keys (user_id, key_hash, sync_from)
  values (auth.uid(), encode(sha256(convert_to(k, 'UTF8')), 'hex'), coalesce(p_from, now()))
  on conflict (user_id) do update set key_hash = excluded.key_hash,
    sync_from = excluded.sync_from, created_at = now(), last_sync_at = null, last_account = '';
  -- A new start: trades deleted in the app may be sent again.
  delete from public.ctrader_trades where user_id = auth.uid() and trade_id is null;
  return k;
end;
$$;

create or replace function public.ctrader_disconnect()
returns void
language sql security definer
set search_path = pg_catalog, public
as $$ delete from public.ctrader_keys where user_id = auth.uid(); $$;

create or replace function public.ctrader_status()
returns jsonb
language sql stable security definer
set search_path = pg_catalog, public
as $$
  select jsonb_build_object('sync_from', k.sync_from, 'created_at', k.created_at,
    'last_sync_at', k.last_sync_at, 'last_account', k.last_account,
    'trades', (select count(*) from public.ctrader_trades t
                where t.user_id = k.user_id and t.trade_id is not null))
  from public.ctrader_keys k where k.user_id = auth.uid();
$$;

-- Called by the cBot with the public API key and the user's own key.
create or replace function public.ctrader_sync(p_key text, p_data jsonb)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  k public.ctrader_keys;
  a jsonb := p_data -> 'account';
  t jsonb;
  num text;
  acc uuid;
  acc_currency text;
  sym uuid;
  link public.ctrader_trades;
  tid uuid;
  is_closed boolean;
  v_name text;
  saved int := 0;
  skipped int := 0;
begin
  if p_key is null or length(p_key) <> 64 then
    return jsonb_build_object('ok', false, 'error', 'invalid_key');
  end if;
  select c.* into k from public.ctrader_keys c
    join public.profiles p on p.id = c.user_id and p.status = 'approved'
   where c.key_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex')
   for update of c;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'invalid_key');
  end if;
  num := a ->> 'number';
  if num is null or num !~ '^[0-9]{1,20}$'
    or jsonb_typeof(coalesce(p_data -> 'trades', '[]')) <> 'array'
    or jsonb_array_length(coalesce(p_data -> 'trades', '[]')) > 200 then
    return jsonb_build_object('ok', false, 'error', 'invalid_data');
  end if;
  -- First call: the cBot only asks from when on it should send.
  if not (p_data ? 'trades') then
    return jsonb_build_object('ok', true, 'from', k.sync_from);
  end if;

  select id, currency into acc, acc_currency from public.trading_accounts
   where user_id = k.user_id and regexp_replace(account_number, '\D', '', 'g') = num
   order by archived, created_at limit 1;
  if acc is null then
    acc_currency := upper(a ->> 'currency');
    insert into public.trading_accounts (user_id, broker_name, account_number, account_type,
      platform, currency, leverage, initial_balance)
    values (k.user_id, left(coalesce(a ->> 'broker', ''), 100), num,
      case when (a ->> 'live')::boolean then 'real' else 'demo' end, 'cTrader', acc_currency,
      greatest(1, round((a ->> 'leverage')::numeric)::int),
      round((a ->> 'start_balance')::numeric, 2))
    returning id into acc;
  end if;

  for t in select value from jsonb_array_elements(p_data -> 'trades') loop
    is_closed := (t ->> 'closed_at') is not null;
    if is_closed and (t ->> 'closed_at')::timestamptz < k.sync_from then
      skipped := skipped + 1; continue;
    end if;
    link := null;
    select * into link from public.ctrader_trades
     where user_id = k.user_id and account_number = num and position_id = (t ->> 'id')::bigint;
    -- Deleted in the app, or already finished there: leave it alone.
    if link.position_id is not null and (link.trade_id is null or link.closed) then
      skipped := skipped + 1; continue;
    end if;

    if link.position_id is null then
      v_name := left(upper(btrim(t ->> 'symbol')), 64);
      sym := null;
      select id into sym from public.trading_symbols
       where user_id = k.user_id and name_normalized = regexp_replace(v_name, '[^A-Z0-9]', '', 'g');
      -- A new symbol gets the broker's own contract data.
      if sym is null and (t ->> 'pip_size')::numeric > 0 and (t ->> 'lot_units')::numeric > 0
        and (t ->> 'quote') ~ '^[A-Z]{3,10}$'
        and exists (select 1 from public.trading_symbols where user_id = k.user_id) then
        insert into public.trading_symbols (user_id, name, contract_size, pip_size,
          pip_value_per_lot, digits, currency, sort_order)
        values (k.user_id, v_name, (t ->> 'lot_units')::numeric, (t ->> 'pip_size')::numeric,
          (t ->> 'lot_units')::numeric * (t ->> 'pip_size')::numeric,
          least(10, greatest(0, (t ->> 'digits')::int)), t ->> 'quote', 999)
        on conflict do nothing returning id into sym;
      end if;
      insert into public.trades (user_id, trading_account_id, symbol_id, instrument, direction,
        order_type, status, entry_price, exit_price, stop_loss, take_profit, lot_size,
        risk_amount, pnl, open_pnl, currency, close_reason, opened_at, closed_at, strategy,
        notes, session, source)
      values (k.user_id, acc, sym, v_name,
        case when t ->> 'order_type' like 'sell%' then 'sell' else 'buy' end, t ->> 'order_type',
        case when is_closed then 'closed' else 'open' end,
        (t ->> 'entry')::numeric, (t ->> 'exit')::numeric, (t ->> 'sl')::numeric,
        (t ->> 'tp')::numeric, (t ->> 'lots')::numeric, (t ->> 'risk')::numeric,
        case when is_closed then (t ->> 'pnl')::numeric end,
        case when not is_closed then (t ->> 'pnl')::numeric end,
        coalesce(upper(a ->> 'currency'), acc_currency), t ->> 'reason',
        (t ->> 'opened_at')::timestamptz, (t ->> 'closed_at')::timestamptz, '', '', 'Other', 'ctrader')
      returning id into tid;
      insert into public.ctrader_trades values (k.user_id, num, (t ->> 'id')::bigint, tid, is_closed);
    else
      -- Broker facts only. The first stop loss and target stay (the
      -- planned risk), and so does everything the user wrote.
      update public.trades set
        status = case when is_closed then 'closed' else 'open' end,
        exit_price = (t ->> 'exit')::numeric,
        entry_price = (t ->> 'entry')::numeric,
        lot_size = (t ->> 'lots')::numeric,
        risk_amount = case when stop_loss is null then (t ->> 'risk')::numeric else risk_amount end,
        stop_loss = coalesce(stop_loss, (t ->> 'sl')::numeric),
        take_profit = coalesce(take_profit, (t ->> 'tp')::numeric),
        pnl = case when is_closed then (t ->> 'pnl')::numeric end,
        open_pnl = case when not is_closed then (t ->> 'pnl')::numeric end,
        close_reason = case when is_closed then t ->> 'reason' end,
        closed_at = (t ->> 'closed_at')::timestamptz,
        source = 'ctrader', updated_at = now()
       where id = link.trade_id and user_id = k.user_id and status = 'open';
      update public.ctrader_trades set closed = is_closed
       where user_id = k.user_id and account_number = num and position_id = link.position_id;
    end if;
    saved := saved + 1;
  end loop;

  update public.ctrader_keys set last_sync_at = now(), last_account = num where user_id = k.user_id;
  return jsonb_build_object('ok', true, 'saved', saved, 'skipped', skipped);
exception
  when data_exception or integrity_constraint_violation then
    return jsonb_build_object('ok', false, 'error', 'invalid_data', 'detail', sqlerrm);
end;
$$;

revoke all on function public.ctrader_connect(timestamptz) from public, anon;
revoke all on function public.ctrader_disconnect() from public, anon;
revoke all on function public.ctrader_status() from public, anon;
revoke all on function public.ctrader_sync(text, jsonb) from public;
grant execute on function public.ctrader_connect(timestamptz) to authenticated;
grant execute on function public.ctrader_disconnect() to authenticated;
grant execute on function public.ctrader_status() to authenticated;
grant execute on function public.ctrader_sync(text, jsonb) to anon, authenticated;

insert into public.app_meta (key, value)
values ('schema_version','14.21.0'), ('app_version','14.21.0')
on conflict (key) do update set value=excluded.value, updated_at=now();

notify pgrst, 'reload schema';
