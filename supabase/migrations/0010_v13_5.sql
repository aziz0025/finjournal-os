-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.5.0 delta (0010): Shopping
-- types/subtypes and reusable templates
-- ============================================================================
-- Run AFTER the v13.4.0 schema (setup.sql / upgrade.sql already contain
-- this delta at the end; this file is the delta on its own for the live
-- project, also shipped as upgrade-v13.5.sql):
--   1. Back up first (Settings -> My backup -> create/download, keep
--      the file off the site).
--   2. Dashboard -> SQL Editor -> New query, paste, Run.
--      Expect "Success. No rows returned". Safe to run twice.
--   3. Verify:  select value from public.app_meta
--                where key = 'schema_version';          -- 13.5.0
--   4. Upload the changed GitHub files and hard-refresh
--      (version 13.5.0). No Edge Function change is needed.
--
-- What changes (additive only -- every existing list and item is kept
-- exactly as it is):
--   * shopping_items.type and shopping_items.subtype (free text,
--     default ''): each item can carry an editable Type (Food, Drink,
--     Household, Personal care, ...), Subtype and the existing
--     Category. The app offers sensible defaults and remembers any
--     custom value the user types. Existing items keep their category
--     and simply start with empty type/subtype until edited.
--   * shopping_lists.is_template (boolean, default false): a reusable
--     template is an ordinary list with this flag set. Existing lists
--     stay regular lists (false). Save a list as a template, create a
--     fresh unchecked list from a template, duplicate any list, or
--     reset (uncheck) a list for the next shop -- all in the app.
--   * Still a checklist only: no price columns, no money totals.
--   * Row Level Security is unchanged: owner-only + approved on both
--     tables, no staff/admin policy, so staff stay blind to other
--     users' shopping lists and templates. The policies are restated
--     below verbatim so a partially-created table converges.
--   * app_meta schema_version / app_version set to 13.5.0.
-- Idempotent and additive: no tables/columns dropped, no data deleted.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. New columns (existing rows keep their data; defaults apply)
-- ----------------------------------------------------------------------------
alter table public.shopping_lists
  add column if not exists is_template boolean not null default false;
alter table public.shopping_items
  add column if not exists type text not null default '',
  add column if not exists subtype text not null default '';

comment on column public.shopping_lists.is_template is
  'Reusable shopping template when true; a regular list when false.';
comment on column public.shopping_items.type is
  'Editable item type, free text (Food, Drink, Household, ...). No prices.';
comment on column public.shopping_items.subtype is
  'Editable item subtype, free text. No prices.';

create index if not exists shopping_lists_user_template_idx
  on public.shopping_lists (user_id, is_template, list_date desc, created_at desc);
create index if not exists shopping_items_classification_idx
  on public.shopping_items (user_id, type, subtype, category);

-- ----------------------------------------------------------------------------
-- 2. Row Level Security: unchanged (owner-only + approved, no staff
--    policy), restated verbatim from v13.4.0 for convergence.
-- ----------------------------------------------------------------------------
alter table public.shopping_lists enable row level security;
alter table public.shopping_items enable row level security;

drop policy if exists shopping_lists_owner_all on public.shopping_lists;
create policy shopping_lists_owner_all on public.shopping_lists
  for all to authenticated
  using (auth.uid() = user_id and public.is_approved())
  with check (auth.uid() = user_id and public.is_approved());

drop policy if exists shopping_items_owner_all on public.shopping_items;
create policy shopping_items_owner_all on public.shopping_items
  for all to authenticated
  using (auth.uid() = user_id and public.is_approved())
  with check (auth.uid() = user_id and public.is_approved());

revoke all on public.shopping_lists, public.shopping_items from public, anon;
grant select, insert, update, delete
  on public.shopping_lists, public.shopping_items to authenticated;
grant all on public.shopping_lists, public.shopping_items to service_role;

-- ----------------------------------------------------------------------------
-- 3. Version marker
-- ----------------------------------------------------------------------------
insert into public.app_meta (key, value)
values ('schema_version', '13.5.0'), ('app_version', '13.5.0')
on conflict (key) do update set value = excluded.value, updated_at = now();

-- Done. Verify with:
--   select value from public.app_meta where key = 'schema_version';  -- 13.5.0
--   select count(*) from public.shopping_lists;  -- your lists only (RLS)
