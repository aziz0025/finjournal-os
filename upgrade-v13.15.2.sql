-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.15.2 delta (0018):
-- Background Market evaluator: pg_cron + pg_net every minute ->
-- market-prices Edge Function (collect XAUUSD/EURUSD, rolling
-- latest 300 candles, strict M15 SMC signals, Telegram alerts
-- with the app closed)
-- ============================================================================
-- Run AFTER v13.15.1. Idempotent: safe to run again (the cron job
-- is replaced, never duplicated). Back up first (Settings ->
-- Personal backup, plus a database backup if you have one), then
-- run this whole file once in the Supabase SQL Editor. Expect
-- "Success. No rows returned" (notices about extensions/secrets
-- are guidance, not errors -- see below).
--
-- WHAT THIS CREATES (shared Market data only -- never user
-- financial records, trades or journal data; nothing is deleted
-- except background run logs older than the newest 10,080):
--   * market_background_runs -- one row per evaluator run
--     (running/success/partial/error, trigger, sanitized details).
--     A partial unique index allows exactly one 'running' row, so
--     overlapping minute ticks can never evaluate twice.
--   * market_signal_notifications -- exactly-once Telegram claim
--     per (signal, event): new/triggered/tp/sl are claimed
--     atomically before sending, failures are retried by the
--     background evaluator, successes are never resent.
--   * invoke_market_background_evaluator() -- called by pg_cron
--     every minute; reads the internal secret, the Edge Function
--     URL and the publishable anon key from Supabase Vault BY NAME
--     at call time and POSTs {action:"background_evaluate"} via
--     pg_net with an x-market-cron-secret header.
--   * the pg_cron job 'finjournal-market-background-every-minute'
--     with schedule '* * * * *' (when pg_cron + pg_net exist).
--
-- SECRETS: no secret VALUE is in this file, the repo or the cron
-- job command. Before/after running this file you must create
-- (values only in the Dashboard, never in SQL/GitHub/chat):
--   * Edge Function secret MARKET_CRON_SECRET (a long random
--     value you generate, at least 16 characters, 32+ advised);
--   * Vault secret market_cron_secret = the SAME value;
--   * Vault secret market_edge_function_url =
--     https://YOUR-PROJECT-REF.supabase.co/functions/v1/market-prices
--   * Vault secret market_supabase_anon_key = your publishable
--     anon key (lets pg_net pass the platform Verify JWT check;
--     it is the public key, NOT the service-role key -- the
--     service-role key is never sent over HTTP).
-- Full step-by-step: BACKGROUND-EVALUATOR-SETUP-v13.15.2.md.
-- Until the Vault secrets exist the minute tick is a harmless
-- no-op (notice in the cron log) and the Market page shows
-- "Waiting for the first background check".
--
-- EXTENSIONS: this file tries to enable pg_cron / pg_net /
-- supabase_vault and never fails if it cannot (some projects must
-- enable them in Dashboard -> Database -> Extensions first). If
-- the notice says extensions are missing, enable pg_cron and
-- pg_net there, then run this file again to create the job.
-- ============================================================================

-- 1. Extensions (best-effort; guidance notice instead of failure).
do $$
begin
  begin
    execute 'create extension if not exists pg_cron with schema pg_catalog';
  exception when others then
    raise notice 'pg_cron not enabled here (%). Enable it in Dashboard -> Database -> Extensions, then re-run this file.', sqlerrm;
  end;
  begin
    execute 'create extension if not exists pg_net';
  exception when others then
    raise notice 'pg_net not enabled here (%). Enable it in Dashboard -> Database -> Extensions, then re-run this file.', sqlerrm;
  end;
  begin
    execute 'create extension if not exists supabase_vault';
  exception when others then
    raise notice 'supabase_vault not enabled here (%). Vault is normally preinstalled; check Dashboard -> Database -> Extensions.', sqlerrm;
  end;
end;
$$;

-- 2. Background run log + overlap claim. Service-role only, like
-- market_candles / market_signals: RLS on, no client policy.
create table if not exists public.market_background_runs (
  id uuid primary key default gen_random_uuid(),
  trigger text not null default 'cron'
    check (trigger in ('cron', 'manual')),
  status text not null default 'running'
    check (status in ('running', 'success', 'partial', 'error')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  error_code text,
  details jsonb not null default '{}'::jsonb
    check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists market_background_runs_started_idx
  on public.market_background_runs (started_at desc);
-- Exactly one run may be 'running' at a time, database-enforced:
-- a minute tick that arrives while the previous run is still
-- working is skipped, never queued or doubled.
create unique index if not exists market_background_runs_one_running_idx
  on public.market_background_runs ((true))
  where status = 'running';
comment on table public.market_background_runs is
  'Background Market evaluator run log (v13.15.2): one row per pg_cron/manual run, exactly one running at a time, sanitized details only (never secrets). Edge Function (service role) is the sole reader/writer; Market UI shows the last check via the market-prices function.';

alter table public.market_background_runs enable row level security;
revoke all on public.market_background_runs from public, anon, authenticated;
grant all on public.market_background_runs to service_role;

drop trigger if exists set_updated_at on public.market_background_runs;
create trigger set_updated_at before update
  on public.market_background_runs
  for each row execute function public.set_updated_at();

-- 3. Exactly-once Telegram notification claims.
create table if not exists public.market_signal_notifications (
  signal_id uuid not null
    references public.market_signals (id) on delete cascade,
  event text not null check (event in ('new', 'triggered', 'tp', 'sl')),
  status text not null default 'claimed'
    check (status in ('claimed', 'sent', 'failed', 'not_configured', 'skipped')),
  attempts integer not null default 0 check (attempts >= 0),
  claimed_at timestamptz,
  sent_at timestamptz,
  http_status integer,
  last_error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (signal_id, event)
);
create index if not exists market_signal_notifications_pending_idx
  on public.market_signal_notifications (status, updated_at);
comment on table public.market_signal_notifications is
  'Exactly-once Telegram alert claims per signal/event (v13.15.2): claimed atomically before sending, failed/not-configured attempts retried by the background evaluator, sent alerts never resent. Service-role only.';

alter table public.market_signal_notifications enable row level security;
revoke all on public.market_signal_notifications
  from public, anon, authenticated;
grant all on public.market_signal_notifications to service_role;

drop trigger if exists set_updated_at on public.market_signal_notifications;
create trigger set_updated_at before update
  on public.market_signal_notifications
  for each row execute function public.set_updated_at();

-- 4. Claim one background run. Serializes claimants with an
-- advisory transaction lock, marks a run abandoned for over
-- 10 minutes (Edge Function died mid-run) as error so the next
-- tick can proceed, and prunes the log to the newest 10,080 runs
-- (about a week of minute ticks). Returns claimed=false plus the
-- current running row when a run is already in progress.
create or replace function public.claim_market_background_run(
  p_trigger text default 'cron')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  row_out public.market_background_runs;
begin
  if coalesce(p_trigger, '') not in ('cron', 'manual') then
    raise exception 'invalid trigger';
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('finjournal_market_background', 0));
  update public.market_background_runs
  set status = 'error', finished_at = now(),
      error_code = 'stale_run_timeout'
  where status = 'running'
    and started_at < now() - interval '10 minutes';
  begin
    insert into public.market_background_runs (trigger, status)
    values (p_trigger, 'running')
    returning * into row_out;
  exception when unique_violation then
    select * into row_out from public.market_background_runs
    where status = 'running'
    order by started_at desc
    limit 1;
    return jsonb_build_object(
      'claimed', false, 'reason', 'already_running',
      'run', to_jsonb(row_out));
  end;
  delete from public.market_background_runs
  where id in (
    select id from public.market_background_runs
    order by started_at desc
    offset 10080
  );
  return jsonb_build_object(
    'claimed', true, 'run', to_jsonb(row_out));
end;
$$;
revoke all on function public.claim_market_background_run(text)
  from public, anon, authenticated;
grant execute on function public.claim_market_background_run(text)
  to service_role;

-- 5. Finish a claimed run (only the running row can finish;
-- finishing twice is a harmless no-op returning the stored row).
create or replace function public.finish_market_background_run(
  p_run_id uuid, p_status text,
  p_details jsonb default '{}'::jsonb, p_error_code text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  row_out public.market_background_runs;
begin
  if coalesce(p_status, '') not in ('success', 'partial', 'error') then
    raise exception 'invalid run status';
  end if;
  update public.market_background_runs
  set status = p_status, finished_at = now(),
      details = coalesce(p_details, '{}'::jsonb),
      error_code = p_error_code
  where id = p_run_id and status = 'running'
  returning * into row_out;
  if row_out.id is null then
    select * into row_out from public.market_background_runs
    where id = p_run_id;
    return jsonb_build_object(
      'changed', false, 'run', to_jsonb(row_out));
  end if;
  return jsonb_build_object(
    'changed', true, 'run', to_jsonb(row_out));
end;
$$;
revoke all on function public.finish_market_background_run(
    uuid, text, jsonb, text)
  from public, anon, authenticated;
grant execute on function public.finish_market_background_run(
    uuid, text, jsonb, text)
  to service_role;

-- 6. Claim one Telegram alert. First claim wins; a failed or
-- not-configured attempt may be reclaimed (retry), a claim
-- abandoned for over 10 minutes may be reclaimed, and a sent
-- alert can never be claimed again.
create or replace function public.claim_market_signal_notification(
  p_signal_id uuid, p_event text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  row_out public.market_signal_notifications;
begin
  if coalesce(p_event, '') not in ('new', 'triggered', 'tp', 'sl') then
    raise exception 'invalid notification event';
  end if;
  insert into public.market_signal_notifications as n
    (signal_id, event, status, attempts, claimed_at)
  values (p_signal_id, p_event, 'claimed', 1, now())
  on conflict (signal_id, event) do update set
    status = 'claimed',
    attempts = n.attempts + 1,
    claimed_at = now(),
    updated_at = now()
  where n.status in ('failed', 'not_configured')
     or (n.status = 'claimed'
         and n.claimed_at < now() - interval '10 minutes')
  returning * into row_out;
  if row_out.signal_id is null then
    select * into row_out from public.market_signal_notifications
    where signal_id = p_signal_id and event = p_event;
    return jsonb_build_object(
      'claimed', false, 'notification', to_jsonb(row_out));
  end if;
  return jsonb_build_object(
    'claimed', true, 'notification', to_jsonb(row_out));
end;
$$;
revoke all on function public.claim_market_signal_notification(uuid, text)
  from public, anon, authenticated;
grant execute on function public.claim_market_signal_notification(uuid, text)
  to service_role;

-- 7. Record a claimed alert's outcome.
create or replace function public.finish_market_signal_notification(
  p_signal_id uuid, p_event text, p_status text,
  p_http_status integer default null, p_error_code text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  row_out public.market_signal_notifications;
begin
  if coalesce(p_status, '') not in ('sent', 'failed', 'not_configured') then
    raise exception 'invalid notification status';
  end if;
  update public.market_signal_notifications
  set status = p_status,
      sent_at = case when p_status = 'sent' then now() else sent_at end,
      http_status = p_http_status,
      last_error_code = p_error_code
  where signal_id = p_signal_id and event = p_event
    and status = 'claimed'
  returning * into row_out;
  if row_out.signal_id is null then
    select * into row_out from public.market_signal_notifications
    where signal_id = p_signal_id and event = p_event;
    return jsonb_build_object(
      'changed', false, 'notification', to_jsonb(row_out));
  end if;
  return jsonb_build_object(
    'changed', true, 'notification', to_jsonb(row_out));
end;
$$;
revoke all on function public.finish_market_signal_notification(
    uuid, text, text, integer, text)
  from public, anon, authenticated;
grant execute on function public.finish_market_signal_notification(
    uuid, text, text, integer, text)
  to service_role;

-- 8. Alerts due a retry, with their signal row: failed after
-- 1 minute, not-configured after 15 minutes (so a project without
-- Telegram secrets does not churn every tick), abandoned claims
-- after 10 minutes. Capped at 50 attempts per alert.
create or replace function public.list_pending_market_signal_notifications(
  p_limit integer default 10)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  result jsonb;
begin
  select coalesce(jsonb_agg(item order by item_updated_at), '[]'::jsonb)
  into result
  from (
    select n.updated_at as item_updated_at,
           jsonb_build_object(
             'signal_id', n.signal_id,
             'event', n.event,
             'status', n.status,
             'attempts', n.attempts,
             'signal', to_jsonb(s)) as item
    from public.market_signal_notifications n
    join public.market_signals s on s.id = n.signal_id
    where n.attempts < 50
      and ((n.status = 'failed'
            and n.updated_at < now() - interval '1 minute')
        or (n.status = 'not_configured'
            and n.updated_at < now() - interval '15 minutes')
        or (n.status = 'claimed'
            and n.claimed_at < now() - interval '10 minutes'))
    order by n.updated_at asc
    limit least(greatest(coalesce(p_limit, 10), 1), 20)
  ) pending;
  return result;
end;
$$;
revoke all on function public.list_pending_market_signal_notifications(integer)
  from public, anon, authenticated;
grant execute on function public.list_pending_market_signal_notifications(integer)
  to service_role;

-- 9. The pg_cron target. Reads Vault secrets BY NAME at call time
-- (values never appear in SQL, the cron job command or logs),
-- then POSTs the background_evaluate action via pg_net. Returns
-- the pg_net request id, or null (with a notice) when setup is
-- incomplete -- a harmless no-op tick, never an error storm.
-- Only the job owner (postgres, via pg_cron) can execute this:
-- no anon/authenticated/service-role grant.
create or replace function public.invoke_market_background_evaluator()
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_secret text;
  v_url text;
  v_anon_key text;
  v_headers jsonb;
  v_request_id bigint;
begin
  begin
    select decrypted_secret into v_secret
    from vault.decrypted_secrets
    where name = 'market_cron_secret';
    select decrypted_secret into v_url
    from vault.decrypted_secrets
    where name = 'market_edge_function_url';
    select decrypted_secret into v_anon_key
    from vault.decrypted_secrets
    where name = 'market_supabase_anon_key';
  exception when others then
    raise notice 'FinJournal background evaluator: Vault is not readable (%). Finish BACKGROUND-EVALUATOR-SETUP-v13.15.2.md.', sqlerrm;
    return null;
  end;
  if v_secret is null or length(v_secret) < 16 then
    raise notice 'FinJournal background evaluator: Vault secret market_cron_secret is missing or too short; tick skipped.';
    return null;
  end if;
  if v_url is null
     or (v_url not like 'https://%/functions/v1/market-prices'
         and v_url not like 'https://%/functions/v1/market-prices/') then
    raise notice 'FinJournal background evaluator: Vault secret market_edge_function_url is missing or not a market-prices function URL; tick skipped.';
    return null;
  end if;
  v_headers := jsonb_build_object(
    'Content-Type', 'application/json',
    'x-market-cron-secret', v_secret);
  -- Publishable anon key (public, RLS-protected) so the platform
  -- Verify JWT check passes; the internal secret above is the
  -- actual background credential. Never the service-role key.
  if v_anon_key is not null and v_anon_key <> '' then
    v_headers := v_headers || jsonb_build_object(
      'Authorization', 'Bearer ' || v_anon_key,
      'apikey', v_anon_key);
  end if;
  begin
    select net.http_post(
      url := v_url,
      headers := v_headers,
      body := jsonb_build_object(
        'action', 'background_evaluate', 'trigger', 'cron'),
      timeout_milliseconds := 60000
    ) into v_request_id;
  exception when others then
    raise notice 'FinJournal background evaluator: pg_net call failed (%). Is pg_net enabled?', sqlerrm;
    return null;
  end;
  return v_request_id;
end;
$$;
revoke all on function public.invoke_market_background_evaluator()
  from public, anon, authenticated, service_role;
comment on function public.invoke_market_background_evaluator() is
  'pg_cron target (v13.15.2): reads market_cron_secret / market_edge_function_url / market_supabase_anon_key from Vault by name and POSTs background_evaluate to market-prices via pg_net with the x-market-cron-secret header. No secret value in SQL.';

-- 10. Schedule every minute (idempotent: replace any existing job
-- with the same name). Skips with a notice when the extensions
-- are not enabled yet; re-run this file after enabling them.
do $$
declare
  v_jobid bigint;
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from pg_extension where extname = 'pg_net') then
    execute 'select jobid from cron.job where jobname = $1'
      into v_jobid
      using 'finjournal-market-background-every-minute';
    if v_jobid is not null then
      execute 'select cron.unschedule($1)' using v_jobid;
    end if;
    execute 'select cron.schedule($1, $2, $3)'
      into v_jobid
      using 'finjournal-market-background-every-minute',
            '* * * * *',
            'select public.invoke_market_background_evaluator();';
    raise notice 'FinJournal background evaluator scheduled every minute (pg_cron job %).', v_jobid;
  else
    raise notice 'FinJournal background evaluator NOT scheduled: enable pg_cron and pg_net in Dashboard -> Database -> Extensions, then re-run this file.';
  end if;
exception when others then
  raise notice 'FinJournal background evaluator could not be scheduled (%). Enable pg_cron and pg_net in Dashboard -> Database -> Extensions, then re-run this file.', sqlerrm;
end;
$$;

insert into public.app_meta (key, value)
values ('schema_version','13.15.2'), ('app_version','13.15.2')
on conflict (key) do update set value=excluded.value, updated_at=now();
