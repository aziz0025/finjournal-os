-- FinJournal OS (Supabase Edition) -- 0003: Storage buckets/policies and
-- admin statistics RPCs.
-- Files live under <user_id>/... paths in private buckets; only the owner
-- folder is reachable, through short-lived signed URLs from the client.
-- Idempotent: buckets use on-conflict, policies are dropped first.

-- ---------------------------------------------------------------------------
-- Private buckets
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values
  ('trade-attachments', 'trade-attachments', false),
  ('personal-backups', 'personal-backups', false)
on conflict (id) do update set public = false;

-- ---------------------------------------------------------------------------
-- Storage object policies: select/insert/update/delete only inside the
-- caller's own top-level folder, per bucket. Admins get no access to
-- other users' files.
-- ---------------------------------------------------------------------------
do $$
declare
  b text;
  op text;
begin
  foreach b in array array['trade-attachments', 'personal-backups']
  loop
    foreach op in array array['select', 'insert', 'update', 'delete']
    loop
      execute format(
        'drop policy if exists %I on storage.objects',
        b || '_owner_' || op);

      if op = 'insert' then
        execute format(
          'create policy %I on storage.objects for insert to authenticated '
          'with check (bucket_id = %L and (storage.foldername(name))[1] = auth.uid()::text)',
          b || '_owner_' || op, b);
      elsif op = 'update' then
        execute format(
          'create policy %I on storage.objects for update to authenticated '
          'using (bucket_id = %L and (storage.foldername(name))[1] = auth.uid()::text) '
          'with check (bucket_id = %L and (storage.foldername(name))[1] = auth.uid()::text)',
          b || '_owner_' || op, b, b);
      else
        execute format(
          'create policy %I on storage.objects for %s to authenticated '
          'using (bucket_id = %L and (storage.foldername(name))[1] = auth.uid()::text)',
          b || '_owner_' || op, op, b);
      end if;
    end loop;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Admin RPC: whole-project statistics as one jsonb document.
-- Counts and sizes only -- never record contents.
-- Shape:
-- {
--   "generated_at": timestamptz,
--   "database_size_bytes": bigint,
--   "users": { "total": n, "by_status": {"approved": n, ...},
--              "by_role": {"admin": n, "user": n} },
--   "tables": { "profiles": n, "accounts": n, ... },
--   "storage": { "total_objects": n, "total_bytes": n,
--                "buckets": { "trade-attachments":
--                               {"objects": n, "bytes": n}, ... } }
-- }
-- ---------------------------------------------------------------------------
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
  if not public.is_admin() then
    raise exception 'Admin access required.'
      using errcode = '42501';
  end if;

  select jsonb_build_object(
    'generated_at', now(),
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
      'personal_backups', (select count(*) from public.personal_backups)
    ),
    'storage', jsonb_build_object(
      'total_objects', (
        select count(*) from storage.objects
        where bucket_id in ('trade-attachments', 'personal-backups')
      ),
      'total_bytes', coalesce((
        select sum(case
                     when metadata ->> 'size' ~ '^[0-9]+$'
                     then (metadata ->> 'size')::bigint
                     else 0
                   end)
        from storage.objects
        where bucket_id in ('trade-attachments', 'personal-backups')
      ), 0),
      'buckets', coalesce((
        select jsonb_object_agg(bucket_id, jsonb_build_object(
                 'objects', objects,
                 'bytes', bytes))
        from (
          select
            bucket_id,
            count(*) as objects,
            coalesce(sum(case
                           when metadata ->> 'size' ~ '^[0-9]+$'
                           then (metadata ->> 'size')::bigint
                           else 0
                         end), 0) as bytes
          from storage.objects
          where bucket_id in ('trade-attachments', 'personal-backups')
          group by bucket_id
        ) s
      ), '{}'::jsonb)
    )
  )
  into result;

  return result;
end;
$$;

revoke all on function public.project_stats() from public, anon;
grant execute on function public.project_stats() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Admin RPC: per-user storage consumption (attachment + backup files),
-- exact bytes from Storage object metadata. Every profile is returned,
-- including users with no files (zeros), largest total first.
-- ---------------------------------------------------------------------------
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
  if not public.is_admin() then
    raise exception 'Admin access required.'
      using errcode = '42501';
  end if;

  return query
  with per_user as (
    select
      (storage.foldername(o.name))[1] as owner_folder,
      count(*) filter (where o.bucket_id = 'trade-attachments') as att_count,
      coalesce(sum(case
                     when o.bucket_id = 'trade-attachments'
                      and o.metadata ->> 'size' ~ '^[0-9]+$'
                     then (o.metadata ->> 'size')::bigint
                     else 0
                   end), 0)::bigint as att_bytes,
      count(*) filter (where o.bucket_id = 'personal-backups') as bak_count,
      coalesce(sum(case
                     when o.bucket_id = 'personal-backups'
                      and o.metadata ->> 'size' ~ '^[0-9]+$'
                     then (o.metadata ->> 'size')::bigint
                     else 0
                   end), 0)::bigint as bak_bytes
    from storage.objects o
    where o.bucket_id in ('trade-attachments', 'personal-backups')
    group by (storage.foldername(o.name))[1]
  )
  select
    p.id,
    p.email,
    p.name,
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
