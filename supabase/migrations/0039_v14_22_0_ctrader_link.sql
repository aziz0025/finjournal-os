-- FinJournal OS (Supabase Edition) -- v14.22.0 delta (0039):
-- direct cTrader connection (Open API, view only), without a computer.
--
-- The Edge Function ctrader-link reads the user's own accounts and adds
-- the trades with ctrader_ingest(), the same code the robot's
-- ctrader_sync() now uses. So a trade is never added twice, whichever
-- way it came. The tokens are stored encrypted by the function.
--
-- Additive: no existing record is changed. Safe to run again.
-- Run AFTER v14.21.0 (0038).

create table if not exists public.ctrader_links (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  tokens text not null,
  expires_at timestamptz not null,
  sync_from timestamptz not null,
  fn_url text not null,
  created_at timestamptz not null default now(),
  next_at timestamptz not null default now(),
  busy_until timestamptz,
  last_sync_at timestamptz,
  last_error text not null default '',
  accounts jsonb not null default '[]',
  cursors jsonb not null default '{}'
);
alter table public.ctrader_links enable row level security;
revoke all on public.ctrader_links from public, anon, authenticated;
grant select, insert, update, delete on public.ctrader_links to service_role;

-- Adds or updates one user's trades of one account. Internal.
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
  is_closed boolean;
  v_name text;
  saved int := 0;
  skipped int := 0;
begin
  if num is null or num !~ '^[0-9]{1,20}$'
    or jsonb_typeof(coalesce(p_data -> 'trades', 'null')) <> 'array'
    or jsonb_array_length(p_data -> 'trades') > 200 then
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
      sym := null;
      select id into sym from public.trading_symbols
       where user_id = p_user and name_normalized = regexp_replace(v_name, '[^A-Z0-9]', '', 'g');
      -- A new symbol gets the broker's own contract data.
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

  return jsonb_build_object('ok', true, 'saved', saved, 'skipped', skipped);
exception
  when data_exception or integrity_constraint_violation then
    return jsonb_build_object('ok', false, 'error', 'invalid_data', 'detail', sqlerrm);
end;
$$;

-- The robot's door, unchanged from outside.
create or replace function public.ctrader_sync(p_key text, p_data jsonb)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  k public.ctrader_keys;
  num text := p_data -> 'account' ->> 'number';
  answer jsonb;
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
  if num is null or num !~ '^[0-9]{1,20}$' then
    return jsonb_build_object('ok', false, 'error', 'invalid_data');
  end if;
  -- First call: the cBot only asks from when on it should send.
  if not (p_data ? 'trades') then
    return jsonb_build_object('ok', true, 'from', k.sync_from);
  end if;
  answer := public.ctrader_ingest(k.user_id, p_data, k.sync_from);
  if (answer ->> 'ok')::boolean then
    update public.ctrader_keys set last_sync_at = now(), last_account = num where user_id = k.user_id;
  end if;
  return answer;
end;
$$;

-- Positions the journal already has, so they are not asked for again.
create or replace function public.ctrader_known(p_user uuid, p_number text)
returns jsonb
language sql stable security definer
set search_path = pg_catalog, public
as $$
  select jsonb_build_object(
    'done', coalesce(jsonb_agg(position_id) filter (where closed or trade_id is null), '[]'),
    'open', coalesce(jsonb_agg(position_id) filter (where not closed and trade_id is not null), '[]'))
  from public.ctrader_trades where user_id = p_user and account_number = p_number;
$$;

-- Hands out the links that are due, each to one run at a time.
create or replace function public.ctrader_claim(p_user uuid default null)
returns setof public.ctrader_links
language sql security definer
set search_path = pg_catalog, public
as $$
  update public.ctrader_links l
     set busy_until = now() + interval '3 minutes', next_at = now() + interval '150 seconds'
    from public.profiles p
   where p.id = l.user_id and p.status = 'approved'
     and (l.busy_until is null or l.busy_until < now())
     and case when p_user is null then l.next_at <= now() else l.user_id = p_user end
  returning l.*;
$$;

create or replace function public.ctrader_unlink()
returns void
language sql security definer
set search_path = pg_catalog, public
as $$ delete from public.ctrader_links where user_id = auth.uid(); $$;

create or replace function public.ctrader_status()
returns jsonb
language sql stable security definer
set search_path = pg_catalog, public
as $$
  select jsonb_build_object(
    'sync_from', coalesce(k.sync_from, l.sync_from), 'created_at', coalesce(k.created_at, l.created_at),
    'last_sync_at', greatest(k.last_sync_at, l.last_sync_at), 'last_account', coalesce(k.last_account, ''),
    'trades', (select count(*) from public.ctrader_trades t where t.user_id = u.id and t.trade_id is not null),
    'robot', case when k.user_id is not null then
      jsonb_build_object('sync_from', k.sync_from, 'last_sync_at', k.last_sync_at) end,
    'link', case when l.user_id is not null then
      jsonb_build_object('sync_from', l.sync_from, 'last_sync_at', l.last_sync_at, 'last_error', l.last_error,
        'busy', coalesce(l.busy_until > now(), false), 'accounts', l.accounts) end)
  from (select auth.uid() as id) u
  left join public.ctrader_keys k on k.user_id = u.id
  left join public.ctrader_links l on l.user_id = u.id
  where k.user_id is not null or l.user_id is not null;
$$;

-- Every three minutes: wake the Edge Function if a link is due.
create or replace function public.ctrader_tick()
returns void
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  u text;
begin
  select fn_url into u from public.ctrader_links
   where next_at <= now() and (busy_until is null or busy_until < now()) limit 1;
  if u is not null then
    perform net.http_post(url := u, body := '{"action":"tick"}'::jsonb, timeout_milliseconds := 5000);
  end if;
  -- Keep the schedule's own history short.
  delete from cron.job_run_details d using cron.job j
   where j.jobid = d.jobid and j.jobname = 'finjournal-ctrader' and d.end_time < now() - interval '1 day';
end;
$$;

revoke all on function public.ctrader_ingest(uuid, jsonb, timestamptz) from public, anon, authenticated;
revoke all on function public.ctrader_known(uuid, text) from public, anon, authenticated;
revoke all on function public.ctrader_claim(uuid) from public, anon, authenticated;
revoke all on function public.ctrader_tick() from public, anon, authenticated;
revoke all on function public.ctrader_unlink() from public, anon;
grant execute on function public.ctrader_ingest(uuid, jsonb, timestamptz) to service_role;
grant execute on function public.ctrader_known(uuid, text) to service_role;
grant execute on function public.ctrader_claim(uuid) to service_role;
grant execute on function public.ctrader_unlink() to authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.schedule('finjournal-ctrader', '*/3 * * * *', 'select public.ctrader_tick()');
  else
    raise notice 'cTrader schedule NOT created: enable pg_cron and pg_net, then run this file again.';
  end if;
end;
$$;

insert into public.app_meta (key, value)
values ('schema_version','14.22.0'), ('app_version','14.22.0')
on conflict (key) do update set value=excluded.value, updated_at=now();

notify pgrst, 'reload schema';
