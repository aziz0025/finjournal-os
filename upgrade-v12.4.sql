-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v12.4.0 roles delta (0007)
-- ============================================================================
-- Five roles: owner (exactly one, the creator), admin, manager,
-- support (Support / Moderator, read-only staff) and user.
--
-- Run AFTER 0005_v11_1.sql + 0006_v11_2.sql (CLI: supabase db push
-- applies migrations in order). setup.sql / upgrade.sql contain the
-- 0005 + 0006 bodies followed by this file verbatim;
-- upgrade-v12.4.sql is this file on its own for the live project:
--   1. Back up first (Settings -> Personal backup -> export, keep the
--      file off the site).
--   2. Dashboard -> SQL Editor -> New query, paste, Run.
--      Expect "Success. No rows returned". Safe to run twice.
--   3. Verify:  select value from public.app_meta
--               where key = 'schema_version';            -- 12.4.0
--               select email, role from public.profiles
--               where role = 'owner';   -- your account (see below)
--   4. Redeploy the Edge Functions admin-actions, delete-account and
--      send-email from the edge-functions/ single files (Verify JWT
--      ON), then upload the changed GitHub files and hard-refresh.
--
-- The earliest approved admin becomes the Owner automatically (only
-- when no owner exists yet), so the creator account is protected from
-- then on: nobody -- not even another admin through the Edge
-- Functions (service_role) -- can block, demote, restrict the modules
-- of, or delete the owner. Ownership moves only through the
-- password-confirmed Transfer ownership action, which calls
-- public.transfer_ownership() (service_role only).
--
-- Idempotent and additive: no tables/columns dropped, no data deleted.
-- Privacy unchanged: staff see profiles/status and aggregate counts
-- only; NO staff role gets a policy on any financial table.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Widen the profiles.role CHECK to the five roles.
--    The original inline check (0001/0005) is unnamed in the source, so
--    Postgres named it profiles_role_check; find every CHECK constraint
--    on profiles that mentions role (whatever its name) and replace it
--    with one canonical constraint. Re-running drops and re-adds the
--    same constraint, which is a no-op for the data.
-- ----------------------------------------------------------------------------
do $$
declare
  names text[];
  n text;
begin
  select coalesce(array_agg(conname), '{}')
    into names
    from pg_constraint
   where conrelid = 'public.profiles'::regclass
     and contype = 'c'
     and pg_get_constraintdef(oid) ilike '%role%';
  foreach n in array names loop
    execute format('alter table public.profiles drop constraint %I', n);
  end loop;
end;
$$;

-- Defensive: any unexpected legacy value becomes a plain user before
-- the canonical constraint is added (owner/admin/manager/support/user
-- rows are untouched).
update public.profiles
   set role = 'user'
 where role not in ('owner', 'admin', 'manager', 'support', 'user');

alter table public.profiles
  add constraint profiles_role_check
  check (role in ('owner', 'admin', 'manager', 'support', 'user'));

-- ----------------------------------------------------------------------------
-- 2. Promote the earliest approved admin to Owner (once only).
--    Runs before the owner-protection trigger below is created, and is
--    a no-op whenever an owner already exists -- including after an
--    ownership transfer, so re-running this file can never steal or
--    duplicate ownership. On a fresh install with no users yet this
--    does nothing; the setup.sql header tells the first user to set
--    role='owner' directly in the SQL Editor instead.
-- ----------------------------------------------------------------------------
update public.profiles
   set role = 'owner'
 where id = (
   select id from public.profiles
    where role = 'admin' and status = 'approved'
    order by created_at asc, id asc
    limit 1
 )
   and not exists (select 1 from public.profiles where role = 'owner');

-- Exactly one owner, enforced by the database itself.
create unique index if not exists profiles_one_owner_idx
  on public.profiles (role) where role = 'owner';

-- ----------------------------------------------------------------------------
-- 3. Role helpers (security definer so RLS policies/RPCs can check the
--    caller without recursing into profiles policies). All require an
--    approved account: a blocked/pending staff account has no powers.
--      is_admin()       owner or admin   (module bypass, settings)
--      is_staff()       owner/admin/manager/support (users + system)
--      can_view_audit() owner/admin/manager
-- ----------------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid()
      and role in ('owner', 'admin') and status = 'approved'
  );
$$;

create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid()
      and role in ('owner', 'admin', 'manager', 'support')
      and status = 'approved'
  );
$$;

create or replace function public.can_view_audit()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid()
      and role in ('owner', 'admin', 'manager') and status = 'approved'
  );
$$;

revoke all on function public.is_admin() from public, anon;
revoke all on function public.is_staff() from public, anon;
revoke all on function public.can_view_audit() from public, anon;
grant execute on function public.is_admin() to authenticated, service_role;
grant execute on function public.is_staff() to authenticated, service_role;
grant execute on function public.can_view_audit() to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 4. Policies: staff read all profiles (account management only, still
--    no financial tables); audit log readable by owner/admin/manager.
-- ----------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.audit_log enable row level security;

drop policy if exists profiles_select_admin on public.profiles;
drop policy if exists profiles_select_staff on public.profiles;
create policy profiles_select_staff on public.profiles
  for select to authenticated using (public.is_staff());

drop policy if exists audit_log_select_admin on public.audit_log;
drop policy if exists audit_log_select_audit on public.audit_log;
create policy audit_log_select_audit on public.audit_log
  for select to authenticated using (public.can_view_audit());

-- ----------------------------------------------------------------------------
-- 5. Privileged profile columns: direct client updates of role/status/
--    modules (and email/email_verified/approved_*) are blocked for
--    EVERYONE, staff included -- account changes go through the
--    admin-actions Edge Function (service_role), which enforces the
--    role matrix, or the SQL Editor (postgres). Own-profile fields
--    (name, base_currency, timezone, presence) stay editable.
--    Security invoker on purpose so current_user is the real caller;
--    security-definer helpers (heartbeat, email-confirmed hook) run as
--    postgres and are unaffected.
-- ----------------------------------------------------------------------------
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
     and (new.role is distinct from old.role
          or new.status is distinct from old.status
          or new.modules is distinct from old.modules
          or new.email is distinct from old.email
          or new.email_verified is distinct from old.email_verified
          or new.approved_at is distinct from old.approved_at
          or new.approved_by is distinct from old.approved_by) then
    raise exception 'Role, status and module access can only be changed through the admin actions.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists protect_profile_privileges on public.profiles;
create trigger protect_profile_privileges
  before update on public.profiles
  for each row execute function public.protect_profile_privileges();

-- ----------------------------------------------------------------------------
-- 6. Owner protection: the creator cannot be removed by admins.
--    Changing the owner's role/status/modules, or deleting the owner
--    row, raises for every caller -- including service_role (the Edge
--    Functions) and the SQL Editor -- unless the transaction-local
--    flag app.transfer_ownership='1' is set, which only
--    public.transfer_ownership() below does, inside its own
--    transaction. Ordinary owner profile edits (name, timezone,
--    base_currency, presence) are unaffected.
-- ----------------------------------------------------------------------------
create or replace function public.protect_owner_profile()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(current_setting('app.transfer_ownership', true), '') = '1' then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.role = 'owner' then
      raise exception 'The owner account cannot be deleted. Transfer ownership first.'
        using errcode = '42501';
    end if;
    return old;
  end if;

  if old.role = 'owner'
     and (new.role is distinct from old.role
          or new.status is distinct from old.status
          or new.modules is distinct from old.modules) then
    raise exception 'The owner account cannot be blocked, demoted or restricted. Transfer ownership first.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists protect_owner_profile on public.profiles;
create trigger protect_owner_profile
  before update or delete on public.profiles
  for each row execute function public.protect_owner_profile();

-- ----------------------------------------------------------------------------
-- 7. Atomic ownership transfer. Called ONLY by the admin-actions Edge
--    Function (service_role) after it has verified the caller is the
--    owner and re-checked the owner's password. The old owner becomes
--    admin, the new owner must already be approved + email-verified.
--    The transaction-local flag lets the swap pass the owner
--    protection trigger; it is cleared again before returning so no
--    later statement in the same transaction inherits it.
-- ----------------------------------------------------------------------------
create or replace function public.transfer_ownership(p_old uuid, p_new uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  old_role text;
  new_role text;
  new_status text;
  new_verified boolean;
begin
  if p_old is null or p_new is null or p_old = p_new then
    raise exception 'Ownership cannot be transferred to the same account.'
      using errcode = '22023';
  end if;

  select role into old_role
    from public.profiles where id = p_old for update;
  if not found or old_role <> 'owner' then
    raise exception 'Only the current owner can transfer ownership.'
      using errcode = '42501';
  end if;

  select role, status, email_verified
    into new_role, new_status, new_verified
    from public.profiles where id = p_new for update;
  if not found then
    raise exception 'The new owner account was not found.'
      using errcode = '22023';
  end if;
  if new_role = 'owner' then
    raise exception 'That account is already the owner.'
      using errcode = '22023';
  end if;
  if new_status <> 'approved' or not coalesce(new_verified, false) then
    raise exception 'The new owner must be an approved, email-verified user.'
      using errcode = '42501';
  end if;

  perform set_config('app.transfer_ownership', '1', true);
  -- Old owner first, so the one-owner unique index never sees two.
  update public.profiles set role = 'admin' where id = p_old;
  update public.profiles set role = 'owner' where id = p_new;
  perform set_config('app.transfer_ownership', '', true);
end;
$$;

revoke all on function public.transfer_ownership(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.transfer_ownership(uuid, uuid)
  to service_role;

-- ----------------------------------------------------------------------------
-- 8. System statistics RPCs: staff (owner/admin/manager/support) may
--    view users + system status. Bodies identical to 0005 except the
--    guard: is_staff() instead of is_admin(). Counts/sizes only,
--    never contents; staff still cannot read financial tables.
-- ----------------------------------------------------------------------------
-- Staff RPC: whole-project statistics. Counts/sizes only, never contents.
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

-- Staff RPC: per-user storage consumption (sizes only, no file contents).
create or replace function public.user_storage_stats()
returns table (
  user_id uuid,
  email text,
  name text,
  attachment_count bigint,
  attachment_bytes bigint,
  backup_count bigint,
  backup_bytes bigint,
  total_bytes bigint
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
      count(*) filter (where o.bucket_id = 'personal-backups') as bak_count,
      coalesce(sum(case when o.bucket_id = 'personal-backups'
                         and o.metadata ->> 'size' ~ '^[0-9]+$'
                        then (o.metadata ->> 'size')::bigint else 0 end), 0)::bigint as bak_bytes
    from storage.objects o
    where o.bucket_id in ('trade-attachments', 'personal-backups')
    group by (storage.foldername(o.name))[1]
  )
  select
    p.id, p.email, p.name,
    coalesce(u.att_count, 0)::bigint,
    coalesce(u.att_bytes, 0)::bigint,
    coalesce(u.bak_count, 0)::bigint,
    coalesce(u.bak_bytes, 0)::bigint,
    (coalesce(u.att_bytes, 0) + coalesce(u.bak_bytes, 0))::bigint
  from public.profiles p
  left join per_user u on u.owner_folder = p.id::text
  order by coalesce(u.att_bytes, 0) + coalesce(u.bak_bytes, 0) desc, p.email;
end;
$$;

revoke all on function public.user_storage_stats() from public, anon;
grant execute on function public.user_storage_stats() to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 9. Version marker
-- ----------------------------------------------------------------------------
insert into public.app_meta (key, value)
values ('schema_version', '12.4.0'), ('app_version', '12.4.0')
on conflict (key) do update set value = excluded.value, updated_at = now();

-- Done. Verify with:
--   select value from public.app_meta where key = 'schema_version';  -- 12.4.0
--   select email, role, status from public.profiles where role = 'owner';
