-- FinJournal OS v15.1.0: "Files" in the menu opens the owner's own file
-- server (Cubby) in a new tab.
--
-- The address (setting CUBBY_URL) is kept in a table no app user can
-- read. files_link() gives it only to the approved Owner and to the
-- approved users the Owner has switched on; everybody else, admins
-- included, gets null. Nobody is switched on by default and there is no
-- address until the Owner enters one. No password is ever stored: an
-- address that contains a user name or password is refused.
-- No existing row is changed. Safe to run more than once.

create table if not exists public.private_settings (
  key text primary key check (key in ('CUBBY_URL')),
  value text not null,
  updated_at timestamptz not null default now()
);
create table if not exists public.files_access (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);
-- Row security without a policy, and no rights: only the functions below.
alter table public.private_settings enable row level security;
alter table public.files_access enable row level security;
revoke all on public.private_settings, public.files_access from public, anon, authenticated;

create or replace function public.files_link()
returns text
language sql stable security definer
set search_path = ''
as $$
  select s.value
    from public.private_settings s
    join public.profiles p on p.id = (select auth.uid())
   where s.key = 'CUBBY_URL' and p.status = 'approved'
     and (p.role = 'owner'
       or exists (select 1 from public.files_access a where a.user_id = p.id));
$$;

-- For the three functions of the Owner. Not callable by app users.
create or replace function public.files_require_owner()
returns void
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles
     where id = auth.uid() and role = 'owner' and status = 'approved') then
    raise exception 'owner_required' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.files_settings()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform public.files_require_owner();
  return jsonb_build_object(
    'url', coalesce((select value from public.private_settings where key = 'CUBBY_URL'), ''),
    'user_ids', coalesce((select jsonb_agg(user_id) from public.files_access), '[]'::jsonb));
end;
$$;

create or replace function public.set_cubby_url(p_url text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_url text := btrim(coalesce(p_url, ''));
begin
  perform public.files_require_owner();
  if v_url = '' then
    delete from public.private_settings where key = 'CUBBY_URL';
  elsif length(v_url) > 500 or v_url !~* '^https?://[^[:space:]/?#@\\]+([/?#][^[:space:]]*)?$' then
    raise exception 'invalid_url' using errcode = '22023';
  else
    insert into public.private_settings (key, value) values ('CUBBY_URL', v_url)
    on conflict (key) do update set value = excluded.value, updated_at = now();
  end if;
  -- The audit log is read by managers too, so the address is not in it.
  insert into public.audit_log (actor_id, actor_email, action, details)
  select id, email, 'files_address_changed', jsonb_build_object('set', v_url <> '')
    from public.profiles where id = auth.uid();
  return public.files_settings();
end;
$$;

create or replace function public.set_files_access(p_user uuid, p_on boolean)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
begin
  perform public.files_require_owner();
  if p_on then
    if not exists (select 1 from public.profiles where id = p_user and status = 'approved') then
      raise exception 'user_not_approved' using errcode = '22023';
    end if;
    insert into public.files_access (user_id) values (p_user) on conflict do nothing;
  else
    delete from public.files_access where user_id = p_user;
  end if;
  insert into public.audit_log (actor_id, actor_email, target_user_id, action, details)
  select me.id, me.email, p_user, 'files_access_changed',
         jsonb_build_object('enabled', coalesce(p_on, false),
           'target_email', (select email from public.profiles where id = p_user))
    from public.profiles me where me.id = auth.uid();
  return public.files_settings();
end;
$$;

revoke all on function public.files_link() from public, anon;
revoke all on function public.files_require_owner() from public, anon, authenticated;
revoke all on function public.files_settings() from public, anon;
revoke all on function public.set_cubby_url(text) from public, anon;
revoke all on function public.set_files_access(uuid, boolean) from public, anon;
grant execute on function public.files_link() to authenticated;
grant execute on function public.files_settings() to authenticated;
grant execute on function public.set_cubby_url(text) to authenticated;
grant execute on function public.set_files_access(uuid, boolean) to authenticated;

insert into public.app_meta (key, value)
values ('schema_version','15.1.0'), ('app_version','15.1.0')
on conflict (key) do update set value=excluded.value, updated_at=now();

notify pgrst, 'reload schema';

-- Verify:
--   select value from public.app_meta where key = 'schema_version';  -- 15.1.0
