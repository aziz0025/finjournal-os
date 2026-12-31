-- FinJournal OS v14.26.0: trades may carry the "Sydney–New York overlap".
-- In the northern winter Sydney opens before New York closes. The app
-- names that time correctly, but the table refused it, so a trade in
-- those hours could not be saved or imported. Only the list of allowed
-- names grows; no row is changed. Safe to run more than once.

alter table public.trades
  drop constraint if exists trades_session_v112_check,
  drop constraint if exists trades_close_session_v112_check,
  add constraint trades_session_v112_check check (session in (
    'Sydney','Tokyo','London','New York','Sydney–Tokyo overlap','Tokyo–London overlap',
    'London–New York overlap','Sydney–New York overlap','Off-hours','Overlap','Other')) not valid,
  add constraint trades_close_session_v112_check check (close_session is null or close_session in (
    'Sydney','Tokyo','London','New York','Sydney–Tokyo overlap','Tokyo–London overlap',
    'London–New York overlap','Sydney–New York overlap','Off-hours','Overlap','Other')) not valid;

insert into public.app_meta (key, value)
values ('schema_version','14.26.0'), ('app_version','14.26.0')
on conflict (key) do update set value=excluded.value, updated_at=now();

-- Verify:
--   select value from public.app_meta where key = 'schema_version';  -- 14.26.0
