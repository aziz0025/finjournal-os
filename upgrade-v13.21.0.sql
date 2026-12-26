-- FinJournal OS (Supabase Edition) -- v13.21.0 delta (0035):
-- AI token usage, visible to the Owner only.
--
-- 1. ai_usage: one row per answered AI question (who, which model,
--    how many tokens, estimated cost). Never the question, the
--    answer or any financial figure. Written only by the
--    ai-assistant Edge Function (service role).
-- 2. ai_credit: the credit balance the Owner copied from the Claude
--    Console and when. Claude has no API that reports the balance,
--    so the app subtracts the measured usage since that moment.
-- 3. ai_usage_report() / set_ai_credit(): the only way to read or
--    change this from the app; both refuse everybody but the Owner.
--
-- Additive only: no existing record or policy is changed.
-- Safe to run again. Run AFTER v13.20.3.

create table if not exists public.ai_usage (
  id bigint generated always as identity primary key,
  -- Kept (without a name) when the account is deleted, so the
  -- totals still match what was spent.
  user_id uuid references public.profiles (id) on delete set null,
  model text not null,
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  -- NULL = the price of this model is not known to the app.
  cost_usd numeric(14,8) check (cost_usd >= 0),
  created_at timestamptz not null default now()
);
create index if not exists ai_usage_created_idx on public.ai_usage (created_at);
create index if not exists ai_usage_user_idx on public.ai_usage (user_id);

create table if not exists public.ai_credit (
  only_row boolean primary key default true check (only_row),
  amount_usd numeric(12,4) not null check (amount_usd >= 0),
  set_at timestamptz not null default now()
);

-- RLS on and no policy: the app cannot touch the tables directly.
alter table public.ai_usage enable row level security;
alter table public.ai_credit enable row level security;
revoke all on public.ai_usage, public.ai_credit from public, anon, authenticated;
grant select, insert on public.ai_usage to service_role;
grant select on public.ai_credit to service_role;

create or replace function public.ai_usage_report()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tz text;
  v_month timestamptz;
  v_today timestamptz;
begin
  select coalesce(timezone, 'Europe/Berlin') into v_tz from public.profiles
   where id = auth.uid() and role = 'owner' and status = 'approved';
  if not found then
    raise exception 'owner_required' using errcode = '42501';
  end if;
  if not exists (select 1 from pg_timezone_names where name = v_tz) then
    v_tz := 'Europe/Berlin';
  end if;
  v_month := date_trunc('month', now() at time zone v_tz) at time zone v_tz;
  v_today := date_trunc('day', now() at time zone v_tz) at time zone v_tz;

  return jsonb_build_object(
    'totals', (
      select jsonb_build_object(
        'requests', count(*),
        'input_tokens', coalesce(sum(input_tokens), 0),
        'output_tokens', coalesce(sum(output_tokens), 0),
        'cost_usd', coalesce(sum(cost_usd), 0),
        'unpriced', count(*) filter (where cost_usd is null),
        'month_tokens', coalesce(sum(input_tokens::bigint + output_tokens)
          filter (where created_at >= v_month), 0),
        'month_cost_usd', coalesce(sum(cost_usd) filter (where created_at >= v_month), 0),
        'today_tokens', coalesce(sum(input_tokens::bigint + output_tokens)
          filter (where created_at >= v_today), 0),
        'priced_tokens', coalesce(sum(input_tokens::bigint + output_tokens)
          filter (where cost_usd is not null), 0),
        'first_at', min(created_at))
      from public.ai_usage),
    'credit', (
      select jsonb_build_object(
        'amount_usd', c.amount_usd,
        'set_at', c.set_at,
        'spent_usd', coalesce((select sum(u.cost_usd) from public.ai_usage u
                                where u.created_at >= c.set_at), 0))
      from public.ai_credit c),
    'last_model', (select model from public.ai_usage order by id desc limit 1),
    'users', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.total_tokens desc, r.email)
      from (
        select p.id as user_id, p.name, p.email,
          count(u.id) as requests,
          coalesce(sum(u.input_tokens), 0) as input_tokens,
          coalesce(sum(u.output_tokens), 0) as output_tokens,
          coalesce(sum(u.input_tokens::bigint + u.output_tokens), 0) as total_tokens,
          coalesce(sum(u.input_tokens::bigint + u.output_tokens)
            filter (where u.created_at >= v_month), 0) as month_tokens,
          coalesce(sum(u.cost_usd), 0) as cost_usd,
          max(u.created_at) as last_at
        from public.profiles p
        full join public.ai_usage u on u.user_id = p.id
        group by p.id, p.name, p.email
      ) r), '[]'::jsonb)
  );
end;
$$;

create or replace function public.set_ai_credit(p_amount numeric)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.profiles
     where id = auth.uid() and role = 'owner' and status = 'approved') then
    raise exception 'owner_required' using errcode = '42501';
  end if;
  if p_amount is null or p_amount < 0 or p_amount > 1000000 then
    raise exception 'invalid_amount' using errcode = '22023';
  end if;
  insert into public.ai_credit (only_row, amount_usd, set_at)
  values (true, p_amount, now())
  on conflict (only_row) do update
    set amount_usd = excluded.amount_usd, set_at = excluded.set_at;
end;
$$;

revoke all on function public.ai_usage_report() from public, anon;
revoke all on function public.set_ai_credit(numeric) from public, anon;
grant execute on function public.ai_usage_report() to authenticated;
grant execute on function public.set_ai_credit(numeric) to authenticated;

insert into public.app_meta (key, value)
values ('schema_version','13.21.0'), ('app_version','13.21.0')
on conflict (key) do update set value=excluded.value, updated_at=now();

notify pgrst, 'reload schema';

-- Verify:
--   select value from public.app_meta where key = 'schema_version';  -- 13.21.0
