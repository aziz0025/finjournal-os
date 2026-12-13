-- ============================================================================
-- FinJournal OS — Supabase Edition
-- 0004: registration status flow + approved-only data access
-- New profiles start 'unverified'; when Supabase Auth confirms the email
-- (6-digit OTP), the profile becomes 'pending' for admin approval.
-- Owner RLS policies on user data additionally require status='approved',
-- so pending/rejected/blocked users cannot use the API directly either.
-- Idempotent: safe to re-run.
-- ============================================================================

alter table public.profiles alter column status set default 'unverified';

create or replace function public.is_approved()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and status = 'approved'
  );
$$;

revoke all on function public.is_approved() from public, anon;
grant execute on function public.is_approved() to authenticated, service_role;

-- Move unverified -> pending when the email is confirmed.
create or replace function public.handle_email_confirmed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.email_confirmed_at is not null
     and (old.email_confirmed_at is null) then
    update public.profiles
       set status = 'pending'
     where id = new.id and status = 'unverified';
  end if;
  return new;
end;
$$;

drop trigger if exists on_auth_user_email_confirmed on auth.users;
create trigger on_auth_user_email_confirmed
  after update of email_confirmed_at on auth.users
  for each row execute function public.handle_email_confirmed();

-- Profiles created before this migration whose email is already confirmed
-- but who are still unverified become pending (approved etc. untouched).
update public.profiles p
   set status = 'pending'
  from auth.users u
 where u.id = p.id
   and p.status = 'unverified'
   and u.email_confirmed_at is not null;

-- Approved-only owner policies on every user-owned data table.
do $$
declare
  t text;
begin
  foreach t in array array[
    'accounts', 'transaction_types', 'subtypes', 'categories', 'goals',
    'debts', 'transactions', 'transfers', 'budgets', 'plans', 'plan_links',
    'work_settings', 'work_entries', 'trades', 'trade_attachments',
    'exchange_rates', 'personal_backups'
  ]
  loop
    execute format('drop policy if exists %I on public.%I', t || '_owner_all', t);
    execute format(
      'create policy %I on public.%I for all to authenticated '
      'using (auth.uid() = user_id and public.is_approved()) '
      'with check (auth.uid() = user_id and public.is_approved())',
      t || '_owner_all', t);
  end loop;
end;
$$;
