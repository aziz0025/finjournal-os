-- FinJournal OS (Supabase Edition) -- v13.17.0 delta (0022):
-- Trilingual interface: English / Deutsch / فارسی.
-- Adds public.profiles.language ('en' | 'de' | 'fa', default 'en')
-- so each user's UI language is saved on their own account and
-- follows them across devices; the sign-in screen choice is kept
-- on the device and applied at sign-in. Account emails and the
-- owner's Telegram signal alerts use this saved language.
-- No existing policy change is needed: the own-profile update
-- policy already lets a user update their own row, and the
-- protect_profile_privileges trigger only blocks role/status/
-- modules/email changes, so language is own-profile editable
-- while strict per-user isolation is preserved exactly.
-- Records, amounts, dates and calculations are untouched.
-- Strict M5 XAUUSD/EURUSD signals (minimum 1:3 RR, confidence
-- >= 70, kill zone + HTF + sweep + displacement + FVG/OB,
-- 2-hour cooldown, background evaluator every minute, Telegram
-- alerts) are preserved exactly as v13.16.1 left them: no
-- signal, candle, cron or market table change in this delta.
-- Run AFTER v13.16.1. Idempotent: safe to run again. Back up
-- first (Settings -> My backup, keep the file off the site).

alter table public.profiles
  add column if not exists language text not null default 'en';

-- Normalise any null/invalid value left by an earlier partial run.
update public.profiles
set language = 'en'
where language is null or language not in ('en', 'de', 'fa');

alter table public.profiles
  alter column language set default 'en',
  alter column language set not null;

do $$
begin
  alter table public.profiles
    add constraint profiles_language_check
    check (language in ('en', 'de', 'fa'));
exception
  when duplicate_object then null;
end $$;

comment on column public.profiles.language is
  'UI language: en (English), de (Deutsch) or fa (فارسی). '
  'Saved per user; English is the default.';

-- New accounts keep the language chosen on the sign-in screen
-- (sent in auth metadata); anything else falls back to English.
-- Everything else in the trigger is unchanged from v11.2.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles
    (id, email, name, status, email_verified, language)
  values (
    new.id,
    new.email,
    coalesce(nullif(new.raw_user_meta_data ->> 'name', ''), new.email),
    case when new.email_confirmed_at is not null then 'pending'
         else 'unverified' end,
    new.email_confirmed_at is not null,
    case
      when lower(coalesce(new.raw_user_meta_data ->> 'language', ''))
        in ('en', 'de', 'fa')
      then lower(new.raw_user_meta_data ->> 'language')
      else 'en'
    end
  )
  on conflict (id) do nothing;

  perform public.seed_user_types(new.id);
  perform public.seed_user_symbols(new.id);
  insert into public.user_settings (user_id) values (new.id)
  on conflict (user_id) do nothing;
  return new;
end;
$$;

insert into public.app_meta (key, value)
values ('schema_version','13.17.0'), ('app_version','13.17.0')
on conflict (key) do update set value=excluded.value, updated_at=now();
