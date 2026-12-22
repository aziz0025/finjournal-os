-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v12.5.0 delta (0008)
-- ============================================================================
-- Run AFTER the v12.4.0 schema (setup.sql / upgrade.sql already contain
-- this delta at the end; this file is the delta on its own for the live
-- project):
--   1. Back up first (Settings -> Personal backup -> export, keep the
--      file off the site).
--   2. Dashboard -> SQL Editor -> New query, paste, Run.
--      Expect "Success. No rows returned". Safe to run twice.
--
-- What changes:
--   * user_storage_stats() also returns per-user record COUNTS only
--     (trades / transactions / budgets / plans / work entries and
--     their sum as records_count, matching the Ubuntu definition of
--     "records") plus personal_backups backup_count and
--     last_backup_at (max created_at). Still security definer +
--     staff-only, still no row contents: staff remain blind to other
--     users' financial data, they only see how many rows exist so the
--     admin panel can show real counts and a DB-size estimate
--     proportional to records instead of nulls.
--   * app_meta schema_version / app_version set to 12.5.0.
--   * trading_accounts.account_type check widened to the real Ubuntu
--     vocabulary: real, demo, cent, standard, ecn, prop, other
--     (previously cent/standard/ecn collapsed to 'other').
-- Idempotent and additive: no tables/columns dropped, no data deleted
-- (the function is dropped and recreated only because Postgres cannot
-- change a function's return type with CREATE OR REPLACE).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Widen trading_accounts.account_type.
--    The original inline check is unnamed in the source, so Postgres
--    named it trading_accounts_account_type_check; find every CHECK
--    constraint on trading_accounts that mentions account_type
--    (whatever its name) and replace it with one canonical constraint.
-- ----------------------------------------------------------------------------
do $$
declare
  names text[];
  n text;
begin
  select coalesce(array_agg(conname), '{}')
    into names
    from pg_constraint
   where conrelid = 'public.trading_accounts'::regclass
     and contype = 'c'
     and pg_get_constraintdef(oid) ilike '%account_type%';
  foreach n in array names loop
    execute format('alter table public.trading_accounts drop constraint %I', n);
  end loop;
end;
$$;

-- Defensive: normalise any legacy capitalised/unknown value before the
-- canonical constraint is added (valid lowercase rows are untouched).
update public.trading_accounts
   set account_type = case
         when lower(trim(account_type)) in
              ('real', 'demo', 'cent', 'standard', 'ecn', 'prop', 'other')
           then lower(trim(account_type))
         when lower(trim(account_type)) = 'pro' then 'prop'
         else 'other'
       end
 where account_type not in
       ('real', 'demo', 'cent', 'standard', 'ecn', 'prop', 'other');

alter table public.trading_accounts
  add constraint trading_accounts_account_type_check
  check (account_type in
         ('real', 'demo', 'cent', 'standard', 'ecn', 'prop', 'other'));

-- ----------------------------------------------------------------------------
-- 2. user_storage_stats(): storage bytes + record counts + backup meta.
--    Counts only, grouped by user_id, across the user tables that make
--    up Ubuntu's "records" (trades + transactions + budgets + plans +
--    work entries). backup_count / last_backup_at come from the
--    personal_backups metadata rows; backup_bytes stays the real
--    storage-object bytes. Staff-only, security definer, exactly like
--    the v12.4 definition it replaces.
-- ----------------------------------------------------------------------------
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
      + coalesce(pc.c, 0) + coalesce(wc.c, 0))::bigint,
    coalesce(tc.c, 0)::bigint,
    coalesce(xc.c, 0)::bigint,
    coalesce(bc.c, 0)::bigint,
    coalesce(pc.c, 0)::bigint,
    coalesce(wc.c, 0)::bigint,
    bm.last_at
  from public.profiles p
  left join per_user u on u.owner_folder = p.id::text
  left join trade_counts tc on tc.user_id = p.id
  left join transaction_counts xc on xc.user_id = p.id
  left join budget_counts bc on bc.user_id = p.id
  left join plan_counts pc on pc.user_id = p.id
  left join work_counts wc on wc.user_id = p.id
  left join backup_meta bm on bm.user_id = p.id
  order by coalesce(u.att_bytes, 0) + coalesce(u.bak_bytes, 0) desc, p.email;
end;
$$;

revoke all on function public.user_storage_stats() from public, anon;
grant execute on function public.user_storage_stats() to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 3. Version marker
-- ----------------------------------------------------------------------------
insert into public.app_meta (key, value)
values ('schema_version', '12.5.0'), ('app_version', '12.5.0')
on conflict (key) do update set value = excluded.value, updated_at = now();

-- Done. Verify with:
--   select value from public.app_meta where key = 'schema_version';  -- 12.5.0
