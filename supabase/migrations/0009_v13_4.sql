-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.4.0 delta (0009): Shopping lists
-- ============================================================================
-- Run AFTER the v12.5.0 schema (setup.sql / upgrade.sql already contain
-- this delta at the end; this file is the delta on its own for the live
-- project, also shipped as upgrade-v13.4.sql):
--   1. Back up first (Settings -> My backup -> create/download, keep
--      the file off the site).
--   2. Dashboard -> SQL Editor -> New query, paste, Run.
--      Expect "Success. No rows returned". Safe to run twice.
--   3. Verify:  select value from public.app_meta
--                where key = 'schema_version';          -- 13.4.0
--   4. Redeploy the admin-actions Edge Function from the
--      edge-functions/ single file (Verify JWT ON) so the Admin
--      module toggle can switch Shopping on/off per user, then upload
--      the changed GitHub files and hard-refresh (version 13.4.0).
--
-- What changes:
--   * New per-user tables shopping_lists (name / date / store / notes)
--     and shopping_items (name / quantity / unit / category / note /
--     checked). A checklist only: no price columns, no money totals.
--   * Strict per-user isolation, exactly like every other user table:
--     RLS owner-only + approved, no staff/admin policy, so staff stay
--     blind to other users' shopping lists. A composite foreign key
--     (list_id, user_id) also makes an item pointing at another
--     user's list impossible at the database level.
--   * The `shopping` module flag: default ON for new accounts and
--     backfilled ON where absent (an explicit false set by an admin
--     is kept), so existing users see Shopping and the owner/admin
--     can disable it per user in Admin -> Users.
--   * project_stats() / user_storage_stats() count the new tables
--     (counts only, still staff-only, still no row contents).
--   * app_meta schema_version / app_version set to 13.4.0.
-- Idempotent and additive: no tables/columns dropped, no data deleted.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Tables
-- ----------------------------------------------------------------------------
create table if not exists public.shopping_lists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null default '',
  list_date date,                  -- the planned shopping day (optional)
  store text not null default '',
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Target of the composite FK from shopping_items: an item can only
  -- ever belong to a list owned by the same user.
  unique (id, user_id)
);

create table if not exists public.shopping_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  list_id uuid not null,
  name text not null default '',
  quantity numeric not null default 1 check (quantity > 0),
  unit text not null default '',        -- pcs, kg, l, pack, ... (free text)
  category text not null default '',    -- Groceries, Household, ... (free text)
  note text not null default '',
  checked boolean not null default false,
  checked_at timestamptz,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (list_id, user_id)
    references public.shopping_lists (id, user_id) on delete cascade,
  check (checked or checked_at is null)
);

-- Converge a partially-created table (re-runs / manual experiments).
alter table public.shopping_lists
  add column if not exists name text not null default '',
  add column if not exists list_date date,
  add column if not exists store text not null default '',
  add column if not exists notes text not null default '',
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();
alter table public.shopping_items
  add column if not exists name text not null default '',
  add column if not exists quantity numeric not null default 1,
  add column if not exists unit text not null default '',
  add column if not exists category text not null default '',
  add column if not exists note text not null default '',
  add column if not exists checked boolean not null default false,
  add column if not exists checked_at timestamptz,
  add column if not exists sort_order integer not null default 0,
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();

create index if not exists shopping_lists_user_date_idx
  on public.shopping_lists (user_id, list_date desc, created_at desc);
create index if not exists shopping_items_list_idx
  on public.shopping_items (list_id, checked, sort_order, created_at);
create index if not exists shopping_items_user_idx
  on public.shopping_items (user_id);

-- updated_at maintenance (public.set_updated_at() exists since 0005).
drop trigger if exists set_updated_at on public.shopping_lists;
create trigger set_updated_at before update on public.shopping_lists
  for each row execute function public.set_updated_at();
drop trigger if exists set_updated_at on public.shopping_items;
create trigger set_updated_at before update on public.shopping_items
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. Row Level Security: owner-only + approved, no staff policy.
-- ----------------------------------------------------------------------------
alter table public.shopping_lists enable row level security;
alter table public.shopping_items enable row level security;

drop policy if exists shopping_lists_owner_all on public.shopping_lists;
create policy shopping_lists_owner_all on public.shopping_lists
  for all to authenticated
  using (auth.uid() = user_id and public.is_approved())
  with check (auth.uid() = user_id and public.is_approved());

drop policy if exists shopping_items_owner_all on public.shopping_items;
create policy shopping_items_owner_all on public.shopping_items
  for all to authenticated
  using (auth.uid() = user_id and public.is_approved())
  with check (auth.uid() = user_id and public.is_approved());

revoke all on public.shopping_lists, public.shopping_items from public, anon;
grant select, insert, update, delete
  on public.shopping_lists, public.shopping_items to authenticated;
grant all on public.shopping_lists, public.shopping_items to service_role;

-- ----------------------------------------------------------------------------
-- 3. Module flag: shopping defaults ON; backfill where absent, keep an
--    explicit false. The owner row is included, so the update runs
--    inside one DO block with the owner-protection bypass flag set
--    transaction-locally (the same flag transfer_ownership() uses);
--    only the missing `shopping` key is added, nothing is restricted.
-- ----------------------------------------------------------------------------
alter table public.profiles
  alter column modules set default
    '{"finance": true, "trading": true, "ai": true, "reports": true, "budget": true, "budgets": true, "planning": true, "work": true, "shopping": true}'::jsonb;

do $$
begin
  perform set_config('app.transfer_ownership', '1', true);
  update public.profiles
     set modules = coalesce(modules, '{}'::jsonb)
                   || jsonb_build_object(
                        'shopping',
                        coalesce((modules ->> 'shopping')::boolean, true))
   where modules is null or not (modules ? 'shopping');
  perform set_config('app.transfer_ownership', '', true);
end;
$$;

-- ----------------------------------------------------------------------------
-- 4. Staff statistics count the new tables (counts only, no contents).
--    project_stats body = v12.4.0 (0007) + shopping_lists/items.
-- ----------------------------------------------------------------------------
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
  if not public.is_staff() then
    raise exception 'Staff access required.' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'generated_at', now(),
    'schema_version', (select value from public.app_meta where key = 'schema_version'),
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
      'shopping_lists', (select count(*) from public.shopping_lists),
      'shopping_items', (select count(*) from public.shopping_items),
      'trades', (select count(*) from public.trades),
      'trade_attachments', (select count(*) from public.trade_attachments),
      'exchange_rates', (select count(*) from public.exchange_rates),
      'audit_log', (select count(*) from public.audit_log),
      'personal_backups', (select count(*) from public.personal_backups),
      'trading_accounts', (select count(*) from public.trading_accounts),
      'trading_cash_movements', (select count(*) from public.trading_cash_movements),
      'trading_symbols', (select count(*) from public.trading_symbols),
      'user_settings', (select count(*) from public.user_settings)
    ),
    'storage', jsonb_build_object(
      'total_objects', (
        select count(*) from storage.objects
        where bucket_id in ('trade-attachments', 'personal-backups')
      ),
      'total_bytes', coalesce((
        select sum(case when metadata ->> 'size' ~ '^[0-9]+$'
                        then (metadata ->> 'size')::bigint else 0 end)
        from storage.objects
        where bucket_id in ('trade-attachments', 'personal-backups')
      ), 0),
      'buckets', coalesce((
        select jsonb_object_agg(bucket_id, jsonb_build_object(
                 'objects', objects, 'bytes', bytes))
        from (
          select bucket_id, count(*) as objects,
                 coalesce(sum(case when metadata ->> 'size' ~ '^[0-9]+$'
                                   then (metadata ->> 'size')::bigint
                                   else 0 end), 0) as bytes
          from storage.objects
          where bucket_id in ('trade-attachments', 'personal-backups')
          group by bucket_id
        ) s
      ), '{}'::jsonb)
    )
  ) into result;

  return result;
end;
$$;

revoke all on function public.project_stats() from public, anon;
grant execute on function public.project_stats() to authenticated, service_role;

-- user_storage_stats body = v12.5.0 (0008) + shopping counts, which
-- also join records_count. Dropped first: the return type changes.
drop function if exists public.user_storage_stats();

create function public.user_storage_stats()
returns table (
  user_id uuid,
  email text,
  name text,
  attachment_count bigint,
  attachment_bytes bigint,
  backup_count bigint,
  backup_bytes bigint,
  total_bytes bigint,
  records_count bigint,
  trades_count bigint,
  transactions_count bigint,
  budgets_count bigint,
  plans_count bigint,
  work_entries_count bigint,
  shopping_lists_count bigint,
  shopping_items_count bigint,
  last_backup_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_staff() then
    raise exception 'Staff access required.' using errcode = '42501';
  end if;

  return query
  with per_user as (
    select
      (storage.foldername(o.name))[1] as owner_folder,
      count(*) filter (where o.bucket_id = 'trade-attachments') as att_count,
      coalesce(sum(case when o.bucket_id = 'trade-attachments'
                         and o.metadata ->> 'size' ~ '^[0-9]+$'
                        then (o.metadata ->> 'size')::bigint else 0 end), 0)::bigint as att_bytes,
      coalesce(sum(case when o.bucket_id = 'personal-backups'
                         and o.metadata ->> 'size' ~ '^[0-9]+$'
                        then (o.metadata ->> 'size')::bigint else 0 end), 0)::bigint as bak_bytes
    from storage.objects o
    where o.bucket_id in ('trade-attachments', 'personal-backups')
    group by (storage.foldername(o.name))[1]
  ),
  trade_counts as (
    select t.user_id, count(*) as c from public.trades t group by t.user_id
  ),
  transaction_counts as (
    select t.user_id, count(*) as c from public.transactions t group by t.user_id
  ),
  budget_counts as (
    select b.user_id, count(*) as c from public.budgets b group by b.user_id
  ),
  plan_counts as (
    select p.user_id, count(*) as c from public.plans p group by p.user_id
  ),
  work_counts as (
    select w.user_id, count(*) as c from public.work_entries w group by w.user_id
  ),
  shopping_list_counts as (
    select s.user_id, count(*) as c from public.shopping_lists s group by s.user_id
  ),
  shopping_item_counts as (
    select s.user_id, count(*) as c from public.shopping_items s group by s.user_id
  ),
  backup_meta as (
    select b.user_id, count(*) as c, max(b.created_at) as last_at
      from public.personal_backups b
     group by b.user_id
  )
  select
    p.id, p.email, p.name,
    coalesce(u.att_count, 0)::bigint,
    coalesce(u.att_bytes, 0)::bigint,
    coalesce(bm.c, 0)::bigint,
    coalesce(u.bak_bytes, 0)::bigint,
    (coalesce(u.att_bytes, 0) + coalesce(u.bak_bytes, 0))::bigint,
    (coalesce(tc.c, 0) + coalesce(xc.c, 0) + coalesce(bc.c, 0)
      + coalesce(pc.c, 0) + coalesce(wc.c, 0)
      + coalesce(slc.c, 0) + coalesce(sic.c, 0))::bigint,
    coalesce(tc.c, 0)::bigint,
    coalesce(xc.c, 0)::bigint,
    coalesce(bc.c, 0)::bigint,
    coalesce(pc.c, 0)::bigint,
    coalesce(wc.c, 0)::bigint,
    coalesce(slc.c, 0)::bigint,
    coalesce(sic.c, 0)::bigint,
    bm.last_at
  from public.profiles p
  left join per_user u on u.owner_folder = p.id::text
  left join trade_counts tc on tc.user_id = p.id
  left join transaction_counts xc on xc.user_id = p.id
  left join budget_counts bc on bc.user_id = p.id
  left join plan_counts pc on pc.user_id = p.id
  left join work_counts wc on wc.user_id = p.id
  left join shopping_list_counts slc on slc.user_id = p.id
  left join shopping_item_counts sic on sic.user_id = p.id
  left join backup_meta bm on bm.user_id = p.id
  order by coalesce(u.att_bytes, 0) + coalesce(u.bak_bytes, 0) desc, p.email;
end;
$$;

revoke all on function public.user_storage_stats() from public, anon;
grant execute on function public.user_storage_stats() to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 5. Version marker
-- ----------------------------------------------------------------------------
insert into public.app_meta (key, value)
values ('schema_version', '13.4.0'), ('app_version', '13.4.0')
on conflict (key) do update set value = excluded.value, updated_at = now();

-- Done. Verify with:
--   select value from public.app_meta where key = 'schema_version';  -- 13.4.0
--   select count(*) from public.shopping_lists;  -- your lists only (RLS)
