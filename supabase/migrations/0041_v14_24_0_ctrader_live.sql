-- FinJournal OS (Supabase Edition) -- v14.24.0 delta (0041):
-- an open Trading page follows cTrader every 10 seconds.
--
-- ctrader_status() now also says what the page needs to follow along
-- without loading everything again:
--   sig            changes when a trade or order is added, moved or closed
--   open           floating result of each open cTrader trade
--   link.watching  the server is looking right now
--
-- Additive: no table or record is changed. Safe to run again.
-- Run AFTER v14.23.0 (0040).

create or replace function public.ctrader_status()
returns jsonb
language sql stable security definer
set search_path = pg_catalog, public
as $$
  select jsonb_build_object(
    'sync_from', coalesce(k.sync_from, l.sync_from), 'created_at', coalesce(k.created_at, l.created_at),
    'last_sync_at', greatest(k.last_sync_at, l.last_sync_at), 'last_account', coalesce(k.last_account, ''),
    'trades', c.trades,
    'sig', md5(concat_ws('|', c.trades, c.closed, t.state)),
    'open', coalesce(t.floating, '{}'),
    'robot', case when k.user_id is not null then
      jsonb_build_object('sync_from', k.sync_from, 'last_sync_at', k.last_sync_at) end,
    'link', case when l.user_id is not null then
      jsonb_build_object('sync_from', l.sync_from, 'last_sync_at', l.last_sync_at, 'last_error', l.last_error,
        -- busy = reading, and nothing new on the page yet
        'busy', coalesce(l.busy_until > now(), false) and coalesce(l.last_sync_at < now() - interval '25 seconds', true),
        'watching', coalesce(l.busy_until > now(), false), 'accounts', l.accounts) end)
  from (select auth.uid() as id) u
  left join public.ctrader_keys k on k.user_id = u.id
  left join public.ctrader_links l on l.user_id = u.id
  cross join lateral (
    select count(*) filter (where x.trade_id is not null) as trades, count(*) filter (where x.closed) as closed
      from public.ctrader_trades x where x.user_id = u.id) c
  cross join lateral (
    select string_agg(concat_ws(',', r.id, r.status, r.entry_price, r.stop_loss, r.take_profit, r.lot_size), ';' order by r.id) as state,
      jsonb_object_agg(r.id, r.open_pnl) filter (where r.status = 'open') as floating
      from public.trades r
     where r.user_id = u.id and r.source = 'ctrader' and r.status in ('open', 'pending')) t
  where k.user_id is not null or l.user_id is not null;
$$;

revoke all on function public.ctrader_status() from public, anon;
grant execute on function public.ctrader_status() to authenticated;

insert into public.app_meta (key, value)
values ('schema_version','14.24.0'), ('app_version','14.24.0')
on conflict (key) do update set value=excluded.value, updated_at=now();

notify pgrst, 'reload schema';
