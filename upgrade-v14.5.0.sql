-- FinJournal OS (Supabase Edition) -- v14.5.0 delta (0037):
-- the real size of every user's data for the admin system page.
--
-- user_data_sizes() measures the stored bytes of each user's own rows
-- in every app table that has a user_id. It returns sizes and counts
-- only, never any content, and only to staff, like
-- user_storage_stats(). Files (attachments, personal backups) are
-- measured there. Read only.
--
-- Additive only: no existing record, table or policy is changed.
-- Safe to run again. Run AFTER v14.3.0.

create or replace function public.user_data_sizes()
returns table (user_id uuid, rows_count bigint, data_bytes bigint)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  parts text;
begin
  if not public.is_staff() then
    raise exception 'Staff access required.' using errcode = '42501';
  end if;

  select string_agg(format(
    'select t.user_id, pg_column_size(t.*)::bigint as bytes from public.%I t', c.relname),
    ' union all ')
    into parts
    from pg_class c
    join pg_attribute a on a.attrelid = c.oid
   where c.relnamespace = 'public'::regnamespace
     and c.relkind = 'r'
     and a.attname = 'user_id'
     and a.atttypid = 'uuid'::regtype
     and not a.attisdropped;

  return query execute
    'select p.id, count(r.bytes), coalesce(sum(r.bytes), 0)::bigint
       from public.profiles p left join (' || parts || ') r on r.user_id = p.id
      group by p.id';
end;
$$;
revoke all on function public.user_data_sizes() from public, anon;
grant execute on function public.user_data_sizes() to authenticated, service_role;

insert into public.app_meta (key, value)
values ('schema_version','14.5.0'), ('app_version','14.5.0')
on conflict (key) do update set value=excluded.value, updated_at=now();

notify pgrst, 'reload schema';
