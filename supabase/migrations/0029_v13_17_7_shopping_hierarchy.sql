-- ============================================================================
-- FinJournal OS (Supabase Edition) -- v13.17.7 delta (0029): Shopping
-- Types -> Categories hierarchy
-- ============================================================================
-- Run AFTER v13.17.6. Back up first (Settings -> My backup, keep the
-- file off the site). Idempotent: safe to run again; the one-time
-- legacy migration + preset seeding for existing accounts is guarded
-- by an app_meta marker, so re-running never resurrects a type or
-- category the user deleted and never re-files an item.
--
-- What changes:
--   * New per-user tables shopping_types and shopping_categories:
--     editable Shopping Types, each containing editable Categories
--     inside it, like the Finance hierarchy. Every existing account
--     is seeded once with the presets (Fruits with Apple / Orange /
--     Pomegranate / Banana / ..., Vegetables, Liquids / Drinks, Meat
--     & Fish, Dairy & Eggs, Bakery, Pantry, Frozen, Snacks & Sweets,
--     Household, Cleaning, Personal Care, Health & Pharmacy, Baby &
--     Children, Pet, Other); new accounts are seeded by the sign-up
--     trigger. Presets are then fully the user's own: rename, delete
--     and reorder them in Shopping -> Shopping types & categories.
--     preset_key remembers which rows started as presets so the app
--     can translate untouched preset labels EN/DE/FA while showing
--     renamed / user-entered names exactly as typed.
--   * shopping_items.shopping_type_id / shopping_category_id link an
--     item to its type and to a category inside that type (guard
--     triggers enforce same-user + category-inside-type at the
--     database level; deleting a type/category sets the link null
--     and the item keeps its text type/category snapshot, so no
--     item ever loses its classification label).
--   * Existing lists, templates and items are preserved and filed
--     into the hierarchy from their old free-text type/subtype/
--     category (deterministic mapping, mirrored in
--     src/lib/shopping.js mapLegacyShoppingClassification): a
--     specific old type wins, generic Food lets the subtype name the
--     type, Fruit & vegetables resolves by item name (Apple ->
--     Fruits / Apple), custom labels become custom types/categories
--     verbatim, and an unclassified item stays unclassified. The old
--     subtype text is kept on the item as a legacy snapshot.
--   * Still a checklist only: no price columns, no money totals.
--   * Strict per-user isolation: RLS owner-only + approved on both
--     new tables, no staff/admin policy, exactly like
--     shopping_lists/items. No signal, candle, cron, Telegram,
--     logo, language or calculation change: strict M5 XAUUSD/EURUSD
--     RR>=1:3 background signals are preserved exactly.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Tables
-- ----------------------------------------------------------------------------
create table if not exists public.shopping_types (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null default '',
  -- Set only on seeded preset rows (fruits, vegetables, ...); null
  -- for user-entered types. Renaming a preset keeps the key, and the
  -- app then shows the user's name untranslated.
  preset_key text,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

create table if not exists public.shopping_categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  shopping_type_id uuid not null
    references public.shopping_types (id) on delete cascade,
  name text not null default '',
  preset_key text,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

-- Converge a partially-created table (re-runs / manual experiments).
alter table public.shopping_types
  add column if not exists name text not null default '',
  add column if not exists preset_key text,
  add column if not exists sort_order integer not null default 0,
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();
alter table public.shopping_categories
  add column if not exists name text not null default '',
  add column if not exists preset_key text,
  add column if not exists sort_order integer not null default 0,
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();

alter table public.shopping_items
  add column if not exists shopping_type_id uuid
    references public.shopping_types (id) on delete set null,
  add column if not exists shopping_category_id uuid
    references public.shopping_categories (id) on delete set null;

comment on table public.shopping_types is
  'Per-user editable Shopping Types (v13.17.7), each containing shopping_categories. No prices.';
comment on table public.shopping_categories is
  'Per-user editable Shopping Categories inside one shopping_type (v13.17.7). No prices.';
comment on column public.shopping_items.shopping_type_id is
  'Linked Shopping Type; text type column keeps the name snapshot.';
comment on column public.shopping_items.shopping_category_id is
  'Linked Shopping Category inside shopping_type_id; text category keeps the name snapshot.';

create unique index if not exists shopping_types_user_preset_uidx
  on public.shopping_types (user_id, preset_key)
  where preset_key is not null;
create unique index if not exists shopping_categories_user_preset_uidx
  on public.shopping_categories (user_id, preset_key)
  where preset_key is not null;
create index if not exists shopping_types_user_order_idx
  on public.shopping_types (user_id, sort_order, created_at);
create index if not exists shopping_categories_type_order_idx
  on public.shopping_categories (shopping_type_id, sort_order, created_at);
create index if not exists shopping_categories_user_idx
  on public.shopping_categories (user_id);
create index if not exists shopping_items_hierarchy_idx
  on public.shopping_items (user_id, shopping_type_id, shopping_category_id);

drop trigger if exists set_updated_at on public.shopping_types;
create trigger set_updated_at before update on public.shopping_types
  for each row execute function public.set_updated_at();
drop trigger if exists set_updated_at on public.shopping_categories;
create trigger set_updated_at before update on public.shopping_categories
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. Same-user / category-inside-type guards. RLS already scopes every
--    row to its owner; these triggers also make pointing a category
--    or an item at another user's type/category (or at a category of
--    a different type) impossible at the database level.
-- ----------------------------------------------------------------------------
create or replace function public.shopping_category_parent_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.shopping_types t
    where t.id = new.shopping_type_id and t.user_id = new.user_id
  ) then
    raise exception 'A shopping category must belong to a shopping type of the same user.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists shopping_category_parent_guard
  on public.shopping_categories;
create trigger shopping_category_parent_guard
  before insert or update of shopping_type_id, user_id
  on public.shopping_categories
  for each row execute function public.shopping_category_parent_guard();

create or replace function public.shopping_item_hierarchy_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_category_type uuid;
begin
  -- Deleting a type cascades to its categories and sets the item
  -- links null in an order this trigger can observe mid-flight
  -- (type link nulled while the category link still points at a
  -- category being cascade-deleted). That referential set-null is
  -- not a user pointing an item at someone else's category, so let
  -- it through; any real assignment changes the category link.
  if tg_op = 'UPDATE'
     and new.shopping_type_id is null
     and old.shopping_type_id is not null
     and new.shopping_category_id is not distinct from old.shopping_category_id
     and new.user_id = old.user_id then
    return new;
  end if;
  if new.shopping_category_id is not null then
    select c.shopping_type_id into v_category_type
    from public.shopping_categories c
    where c.id = new.shopping_category_id and c.user_id = new.user_id;
    if v_category_type is null then
      raise exception 'A shopping item category must belong to the same user.'
        using errcode = '42501';
    end if;
    if new.shopping_type_id is null then
      new.shopping_type_id := v_category_type;
    elsif new.shopping_type_id <> v_category_type then
      raise exception 'A shopping item category must be inside its shopping type.'
        using errcode = '42501';
    end if;
  end if;
  if new.shopping_type_id is not null and not exists (
    select 1 from public.shopping_types t
    where t.id = new.shopping_type_id and t.user_id = new.user_id
  ) then
    raise exception 'A shopping item type must belong to the same user.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists shopping_item_hierarchy_guard
  on public.shopping_items;
create trigger shopping_item_hierarchy_guard
  before insert or update of shopping_type_id, shopping_category_id, user_id
  on public.shopping_items
  for each row execute function public.shopping_item_hierarchy_guard();

-- ----------------------------------------------------------------------------
-- 3. Row Level Security: owner-only + approved, no staff policy.
-- ----------------------------------------------------------------------------
alter table public.shopping_types enable row level security;
alter table public.shopping_categories enable row level security;

drop policy if exists shopping_types_owner_all on public.shopping_types;
create policy shopping_types_owner_all on public.shopping_types
  for all to authenticated
  using (auth.uid() = user_id and public.is_approved())
  with check (auth.uid() = user_id and public.is_approved());

drop policy if exists shopping_categories_owner_all
  on public.shopping_categories;
create policy shopping_categories_owner_all on public.shopping_categories
  for all to authenticated
  using (auth.uid() = user_id and public.is_approved())
  with check (auth.uid() = user_id and public.is_approved());

revoke all on public.shopping_types, public.shopping_categories
  from public, anon;
grant select, insert, update, delete
  on public.shopping_types, public.shopping_categories to authenticated;
grant all on public.shopping_types, public.shopping_categories
  to service_role;

-- ----------------------------------------------------------------------------
-- 4. Preset seeding (idempotent, matched by preset_key, so a renamed
--    preset is never duplicated and re-seeding is a no-op). The app
--    calls this only for a brand-new account (sign-up trigger below)
--    or to self-heal a restore of a pre-v13.17.7 backup; it is never
--    called over a hierarchy the user has edited.
-- ----------------------------------------------------------------------------
create or replace function public.seed_shopping_hierarchy(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and auth.uid() <> p_user_id
     and not public.is_admin() then
    raise exception 'You can only seed your own shopping types.'
      using errcode = '42501';
  end if;

  insert into public.shopping_types (user_id, name, preset_key, sort_order)
  select p_user_id, v.name, v.preset_key, v.sort_order
  from (values
    ('fruits', 'Fruits', 10),
    ('vegetables', 'Vegetables', 20),
    ('liquids-drinks', 'Liquids / Drinks', 30),
    ('meat-fish', 'Meat & Fish', 40),
    ('dairy-eggs', 'Dairy & Eggs', 50),
    ('bakery', 'Bakery', 60),
    ('pantry', 'Pantry', 70),
    ('frozen', 'Frozen', 80),
    ('snacks-sweets', 'Snacks & Sweets', 90),
    ('household', 'Household', 100),
    ('cleaning', 'Cleaning', 110),
    ('personal-care', 'Personal Care', 120),
    ('health-pharmacy', 'Health & Pharmacy', 130),
    ('baby-children', 'Baby & Children', 140),
    ('pet', 'Pet', 150),
    ('other', 'Other', 160)
  ) as v(preset_key, name, sort_order)
  on conflict (user_id, preset_key) where preset_key is not null
  do nothing;

  insert into public.shopping_categories
    (user_id, shopping_type_id, name, preset_key, sort_order)
  select p_user_id, t.id, v.name, v.preset_key, v.sort_order
  from (values
    ('fruits', 'fruits.apple', 'Apple', 10),
    ('fruits', 'fruits.orange', 'Orange', 20),
    ('fruits', 'fruits.pomegranate', 'Pomegranate', 30),
    ('fruits', 'fruits.banana', 'Banana', 40),
    ('fruits', 'fruits.grapes', 'Grapes', 50),
    ('fruits', 'fruits.pear', 'Pear', 60),
    ('fruits', 'fruits.peach', 'Peach', 70),
    ('fruits', 'fruits.melon', 'Melon', 80),
    ('fruits', 'fruits.berries', 'Berries', 90),
    ('fruits', 'fruits.lemon', 'Lemon', 100),
    ('fruits', 'fruits.other', 'Other fruits', 110),
    ('vegetables', 'vegetables.potato', 'Potato', 10),
    ('vegetables', 'vegetables.onion', 'Onion', 20),
    ('vegetables', 'vegetables.tomato', 'Tomato', 30),
    ('vegetables', 'vegetables.cucumber', 'Cucumber', 40),
    ('vegetables', 'vegetables.carrot', 'Carrot', 50),
    ('vegetables', 'vegetables.pepper', 'Pepper', 60),
    ('vegetables', 'vegetables.garlic', 'Garlic', 70),
    ('vegetables', 'vegetables.leafy-greens', 'Leafy greens', 80),
    ('vegetables', 'vegetables.herbs', 'Herbs', 90),
    ('vegetables', 'vegetables.other', 'Other vegetables', 100),
    ('liquids-drinks', 'liquids-drinks.water', 'Water', 10),
    ('liquids-drinks', 'liquids-drinks.milk', 'Milk', 20),
    ('liquids-drinks', 'liquids-drinks.juice', 'Juice', 30),
    ('liquids-drinks', 'liquids-drinks.soft-drinks', 'Soft drinks', 40),
    ('liquids-drinks', 'liquids-drinks.tea', 'Tea', 50),
    ('liquids-drinks', 'liquids-drinks.coffee', 'Coffee', 60),
    ('liquids-drinks', 'liquids-drinks.yogurt-drink', 'Yogurt drink', 70),
    ('liquids-drinks', 'liquids-drinks.other', 'Other drinks', 80),
    ('meat-fish', 'meat-fish.beef', 'Beef', 10),
    ('meat-fish', 'meat-fish.chicken', 'Chicken', 20),
    ('meat-fish', 'meat-fish.lamb', 'Lamb', 30),
    ('meat-fish', 'meat-fish.fish', 'Fish', 40),
    ('meat-fish', 'meat-fish.minced-meat', 'Minced meat', 50),
    ('meat-fish', 'meat-fish.sausages', 'Sausages', 60),
    ('meat-fish', 'meat-fish.other', 'Other meat & fish', 70),
    ('dairy-eggs', 'dairy-eggs.milk', 'Milk', 10),
    ('dairy-eggs', 'dairy-eggs.cheese', 'Cheese', 20),
    ('dairy-eggs', 'dairy-eggs.yogurt', 'Yogurt', 30),
    ('dairy-eggs', 'dairy-eggs.butter', 'Butter', 40),
    ('dairy-eggs', 'dairy-eggs.cream', 'Cream', 50),
    ('dairy-eggs', 'dairy-eggs.eggs', 'Eggs', 60),
    ('dairy-eggs', 'dairy-eggs.other', 'Other dairy & eggs', 70),
    ('bakery', 'bakery.bread', 'Bread', 10),
    ('bakery', 'bakery.flatbread', 'Flatbread', 20),
    ('bakery', 'bakery.rolls', 'Rolls', 30),
    ('bakery', 'bakery.cake-pastries', 'Cake & pastries', 40),
    ('bakery', 'bakery.other', 'Other bakery', 50),
    ('pantry', 'pantry.rice', 'Rice', 10),
    ('pantry', 'pantry.pasta', 'Pasta', 20),
    ('pantry', 'pantry.flour', 'Flour', 30),
    ('pantry', 'pantry.sugar', 'Sugar', 40),
    ('pantry', 'pantry.salt', 'Salt', 50),
    ('pantry', 'pantry.oil', 'Oil', 60),
    ('pantry', 'pantry.spices', 'Spices', 70),
    ('pantry', 'pantry.beans-lentils', 'Beans & lentils', 80),
    ('pantry', 'pantry.canned-food', 'Canned food', 90),
    ('pantry', 'pantry.other', 'Other pantry', 100),
    ('frozen', 'frozen.vegetables', 'Frozen vegetables', 10),
    ('frozen', 'frozen.meat', 'Frozen meat', 20),
    ('frozen', 'frozen.ready-meals', 'Ready meals', 30),
    ('frozen', 'frozen.ice-cream', 'Ice cream', 40),
    ('frozen', 'frozen.other', 'Other frozen', 50),
    ('snacks-sweets', 'snacks-sweets.biscuits', 'Biscuits', 10),
    ('snacks-sweets', 'snacks-sweets.chocolate', 'Chocolate', 20),
    ('snacks-sweets', 'snacks-sweets.nuts-dried-fruit', 'Nuts & dried fruit', 30),
    ('snacks-sweets', 'snacks-sweets.crisps', 'Crisps', 40),
    ('snacks-sweets', 'snacks-sweets.other', 'Other snacks & sweets', 50),
    ('household', 'household.kitchen', 'Kitchen', 10),
    ('household', 'household.laundry', 'Laundry', 20),
    ('household', 'household.paper-goods', 'Paper goods', 30),
    ('household', 'household.storage', 'Storage', 40),
    ('household', 'household.batteries-bulbs', 'Batteries & bulbs', 50),
    ('household', 'household.other', 'Other household', 60),
    ('cleaning', 'cleaning.dishwashing', 'Dishwashing', 10),
    ('cleaning', 'cleaning.laundry-detergent', 'Laundry detergent', 20),
    ('cleaning', 'cleaning.bathroom-cleaning', 'Bathroom cleaning', 30),
    ('cleaning', 'cleaning.floor-care', 'Floor care', 40),
    ('cleaning', 'cleaning.rubbish-bags', 'Rubbish bags', 50),
    ('cleaning', 'cleaning.other', 'Other cleaning', 60),
    ('personal-care', 'personal-care.hair', 'Hair', 10),
    ('personal-care', 'personal-care.skin', 'Skin', 20),
    ('personal-care', 'personal-care.dental', 'Dental', 30),
    ('personal-care', 'personal-care.hygiene', 'Hygiene', 40),
    ('personal-care', 'personal-care.shaving', 'Shaving', 50),
    ('personal-care', 'personal-care.other', 'Other personal care', 60),
    ('health-pharmacy', 'health-pharmacy.medicine', 'Medicine', 10),
    ('health-pharmacy', 'health-pharmacy.vitamins', 'Vitamins', 20),
    ('health-pharmacy', 'health-pharmacy.first-aid', 'First aid', 30),
    ('health-pharmacy', 'health-pharmacy.other', 'Other health', 40),
    ('baby-children', 'baby-children.nappies-wipes', 'Nappies & wipes', 10),
    ('baby-children', 'baby-children.baby-food', 'Baby food', 20),
    ('baby-children', 'baby-children.childrens-items', 'Children''s items', 30),
    ('baby-children', 'baby-children.other', 'Other baby & children', 40),
    ('pet', 'pet.pet-food', 'Pet food', 10),
    ('pet', 'pet.pet-care', 'Pet care', 20),
    ('pet', 'pet.other', 'Other pet', 30),
    ('other', 'other.other', 'Other', 10)
  ) as v(type_key, preset_key, name, sort_order)
  join public.shopping_types t
    on t.user_id = p_user_id and t.preset_key = v.type_key
  on conflict (user_id, preset_key) where preset_key is not null
  do nothing;
end;
$$;

revoke all on function public.seed_shopping_hierarchy(uuid)
  from public, anon;
grant execute on function public.seed_shopping_hierarchy(uuid)
  to authenticated, service_role;

-- New accounts also get the shopping presets. Everything else in the
-- trigger is unchanged from v13.17.0 (registration language kept).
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
  perform public.seed_shopping_hierarchy(new.id);
  insert into public.user_settings (user_id) values (new.id)
  on conflict (user_id) do nothing;
  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- 5. One-time migration: seed every existing account, then file every
--    existing item (lists and templates alike) into the hierarchy
--    from its old free-text type/subtype/category. Guarded by the
--    app_meta marker below, so it runs exactly once even though this
--    file is safe to re-run. Nothing is deleted; the old subtype text
--    stays on the item, and type/category text become the linked
--    names. Mapping mirrors mapLegacyShoppingClassification() in
--    src/lib/shopping.js.
-- ----------------------------------------------------------------------------
create or replace function public.shopping_legacy_type_key(p_label text)
returns text
language sql
immutable
as $$
  select case lower(btrim(regexp_replace(coalesce(p_label, ''), '\s+', ' ', 'g')))
    when 'drink' then 'liquids-drinks'
    when 'drinks' then 'liquids-drinks'
    when 'liquid' then 'liquids-drinks'
    when 'liquids' then 'liquids-drinks'
    when 'liquids / drinks' then 'liquids-drinks'
    when 'liquids/drinks' then 'liquids-drinks'
    when 'beverages' then 'liquids-drinks'
    when 'beverage' then 'liquids-drinks'
    when 'fruit' then 'fruits'
    when 'fruits' then 'fruits'
    when 'vegetable' then 'vegetables'
    when 'vegetables' then 'vegetables'
    when 'veg' then 'vegetables'
    when 'meat' then 'meat-fish'
    when 'meat & fish' then 'meat-fish'
    when 'meat and fish' then 'meat-fish'
    when 'fish' then 'meat-fish'
    when 'dairy' then 'dairy-eggs'
    when 'dairy & eggs' then 'dairy-eggs'
    when 'bakery' then 'bakery'
    when 'bread' then 'bakery'
    when 'pantry' then 'pantry'
    when 'frozen' then 'frozen'
    when 'snacks' then 'snacks-sweets'
    when 'snacks & sweets' then 'snacks-sweets'
    when 'sweets' then 'snacks-sweets'
    when 'household' then 'household'
    when 'cleaning' then 'cleaning'
    when 'personal care' then 'personal-care'
    when 'health' then 'health-pharmacy'
    when 'health & pharmacy' then 'health-pharmacy'
    when 'pharmacy' then 'health-pharmacy'
    when 'baby & children' then 'baby-children'
    when 'baby' then 'baby-children'
    when 'children' then 'baby-children'
    when 'pet' then 'pet'
    when 'pets' then 'pet'
    when 'other' then 'other'
    when 'groceries' then 'other'
    when 'grocery' then 'other'
    when 'spices & oils' then 'pantry'
    when 'ready meals' then 'frozen'
    when 'water' then 'liquids-drinks'
    when 'juice' then 'liquids-drinks'
    when 'soft drinks' then 'liquids-drinks'
    when 'tea & coffee' then 'liquids-drinks'
    when 'milk alternatives' then 'liquids-drinks'
    when 'alcohol-free' then 'liquids-drinks'
    when 'other drinks' then 'liquids-drinks'
    when 'kitchen' then 'household'
    when 'laundry' then 'household'
    when 'paper goods' then 'household'
    when 'storage' then 'household'
    when 'tools & repairs' then 'household'
    when 'batteries & bulbs' then 'household'
    when 'other household' then 'household'
    when 'hair' then 'personal-care'
    when 'skin' then 'personal-care'
    when 'dental' then 'personal-care'
    when 'hygiene' then 'personal-care'
    when 'shaving' then 'personal-care'
    when 'cosmetics' then 'personal-care'
    when 'kitchen cleaning' then 'cleaning'
    when 'bathroom cleaning' then 'cleaning'
    when 'laundry detergent' then 'cleaning'
    when 'dishwashing' then 'cleaning'
    when 'floor care' then 'cleaning'
    when 'rubbish bags' then 'cleaning'
    when 'other cleaning' then 'cleaning'
    when 'medicine' then 'health-pharmacy'
    when 'vitamins' then 'health-pharmacy'
    when 'first aid' then 'health-pharmacy'
    when 'other health' then 'health-pharmacy'
    when 'nappies & wipes' then 'baby-children'
    when 'baby food' then 'baby-children'
    when 'other baby & children' then 'baby-children'
    when 'pet food' then 'pet'
    when 'pet care' then 'pet'
    when 'other pet' then 'pet'
    else null
  end;
$$;
revoke all on function public.shopping_legacy_type_key(text)
  from public, anon, authenticated;
grant execute on function public.shopping_legacy_type_key(text)
  to service_role;

do $$
declare
  item record;
  v_t text; v_s text; v_c text;
  v_produce boolean;
  v_type_key text; v_type_name text;
  v_type_id uuid; v_type_label text;
  v_category_id uuid; v_category_label text;
  v_candidate text;
  v_hit_type_key text; v_hit_category_key text;
  v_found_id uuid; v_found_name text;
begin
  if exists (select 1 from public.app_meta
             where key = 'shopping_hierarchy_v13_17_7') then
    return;
  end if;

  -- Seed presets for every existing account.
  for item in select id from public.profiles loop
    perform public.seed_shopping_hierarchy(item.id);
  end loop;

  for item in
    select * from public.shopping_items
    where shopping_type_id is null and shopping_category_id is null
      and (btrim(coalesce(type, '')) <> ''
        or btrim(coalesce(subtype, '')) <> ''
        or btrim(coalesce(category, '')) <> '')
    order by created_at, id
  loop
    v_t := lower(btrim(regexp_replace(coalesce(item.type, ''), '\s+', ' ', 'g')));
    v_s := lower(btrim(regexp_replace(coalesce(item.subtype, ''), '\s+', ' ', 'g')));
    v_c := lower(btrim(regexp_replace(coalesce(item.category, ''), '\s+', ' ', 'g')));
    v_produce := v_t in ('fruit & vegetables', 'fruits & vegetables', 'fruit and vegetables', 'produce')
      or v_s in ('fruit & vegetables', 'fruits & vegetables', 'fruit and vegetables', 'produce') or v_c in ('fruit & vegetables', 'fruits & vegetables', 'fruit and vegetables', 'produce');
    v_type_key := null; v_type_name := null;
    v_type_id := null; v_category_id := null;
    v_type_label := null; v_category_label := null;

    -- Fruit & vegetables resolves by the item name first.
    if v_produce and public.shopping_legacy_type_key(item.type) is null then
      select t.preset_key, c.preset_key into v_hit_type_key, v_hit_category_key
      from public.shopping_categories c
      join public.shopping_types t on t.id = c.shopping_type_id
      where c.user_id = item.user_id and c.preset_key is not null
        and t.preset_key in ('fruits', 'vegetables')
        and lower(c.name) = lower(btrim(coalesce(item.name, '')))
      order by t.sort_order, c.sort_order
      limit 1;
      if v_hit_type_key is not null then
        v_type_key := v_hit_type_key;
        select id, name into v_category_id, v_category_label
        from public.shopping_categories
        where user_id = item.user_id and preset_key = v_hit_category_key;
      end if;
    end if;

    if v_type_key is null then
      v_type_key := public.shopping_legacy_type_key(item.type);
      if v_type_key is null and v_t <> '' and v_t <> 'food'
         and v_t not in ('fruit & vegetables', 'fruits & vegetables', 'fruit and vegetables', 'produce') then
        v_type_name := btrim(item.type);
      end if;
      if v_type_key is null and v_type_name is null then
        if v_produce then
          v_type_key := 'vegetables';
        elsif public.shopping_legacy_type_key(item.subtype) is not null then
          v_type_key := public.shopping_legacy_type_key(item.subtype);
        elsif v_s <> '' and v_s not in ('', 'groceries', 'grocery', 'other', 'food') then
          v_type_name := btrim(item.subtype);
        elsif public.shopping_legacy_type_key(item.category) is not null then
          v_type_key := public.shopping_legacy_type_key(item.category);
        else
          select t.preset_key, c.preset_key
            into v_hit_type_key, v_hit_category_key
          from public.shopping_categories c
          join public.shopping_types t on t.id = c.shopping_type_id
          where c.user_id = item.user_id and c.preset_key is not null
            and lower(c.name) in (v_c, v_s) and lower(c.name) <> ''
          order by case when lower(c.name) = v_c then 0 else 1 end,
            t.sort_order, c.sort_order
          limit 1;
          if v_hit_type_key is not null then
            v_type_key := v_hit_type_key;
            select id, name into v_category_id, v_category_label
            from public.shopping_categories
            where user_id = item.user_id and preset_key = v_hit_category_key;
          elsif v_c <> '' and v_c not in ('', 'groceries', 'grocery', 'other', 'food') then
            v_type_key := 'other';
            v_category_label := btrim(item.category);
          elsif v_s <> '' then
            v_type_key := 'other';
            v_category_label := btrim(item.subtype);
          else
            v_type_key := 'other';
          end if;
        end if;
      end if;
    end if;

    -- Resolve / create the type row.
    if v_type_name is not null then
      select id, name into v_type_id, v_type_label
      from public.shopping_types
      where user_id = item.user_id and lower(name) = lower(v_type_name)
      order by sort_order, created_at limit 1;
      if v_type_id is null then
        insert into public.shopping_types (user_id, name, sort_order)
        values (item.user_id, v_type_name,
          coalesce((select max(sort_order) from public.shopping_types
                    where user_id = item.user_id), 0) + 10)
        returning id, name into v_type_id, v_type_label;
      end if;
      if v_category_label is null then
        v_category_label := case
          when v_c <> '' and v_c not in ('', 'groceries', 'grocery', 'other', 'food')
            then btrim(item.category)
          when lower(v_type_name) = v_s then nullif(btrim(item.category), '')
          when v_s <> '' and v_s not in ('', 'groceries', 'grocery', 'other', 'food')
            then btrim(item.subtype)
          else nullif(btrim(item.category), '')
        end;
        v_category_label := coalesce(v_category_label, 'Other');
      end if;
    else
      select id, name into v_type_id, v_type_label
      from public.shopping_types
      where user_id = item.user_id and preset_key = v_type_key;
    end if;

    -- Resolve / create the category row inside the type.
    if v_category_id is null and v_category_label is null
       and v_type_name is null then
      -- Old category when specific, else old subtype: preset match
      -- inside the type first, then the item-name preset, then the
      -- label verbatim as a custom category, else "Other ...".
      foreach v_candidate in array array[
        case when v_c <> '' and v_c not in ('', 'groceries', 'grocery', 'other', 'food')
          then btrim(item.category) end,
        case when v_s <> '' and v_s not in ('', 'groceries', 'grocery', 'other', 'food')
          then btrim(item.subtype) end,
        case when v_produce then 'Fruit & vegetables' end
      ] loop
        if v_candidate is not null and v_category_id is null then
          select id, name into v_category_id, v_category_label
          from public.shopping_categories
          where user_id = item.user_id and shopping_type_id = v_type_id
            and lower(name) = lower(v_candidate)
          order by sort_order, created_at limit 1;
        end if;
      end loop;
      if v_category_id is null then
        select id, name into v_category_id, v_category_label
        from public.shopping_categories
        where user_id = item.user_id and shopping_type_id = v_type_id
          and preset_key is not null
          and lower(name) = lower(btrim(coalesce(item.name, '')))
        order by sort_order limit 1;
      end if;
      if v_category_id is null then
        foreach v_candidate in array array[
          case when v_c <> '' and v_c not in ('', 'groceries', 'grocery', 'other', 'food')
            then btrim(item.category) end,
          case when v_s <> '' and v_s not in ('', 'groceries', 'grocery', 'other', 'food')
            then btrim(item.subtype) end,
          case when v_produce then 'Fruit & vegetables' end
        ] loop
          if v_candidate is not null and v_category_label is null
             and coalesce(public.shopping_legacy_type_key(v_candidate), '')
                 <> v_type_key then
            v_category_label := v_candidate;
          end if;
        end loop;
      end if;
      if v_category_id is null and v_category_label is null then
        select id, name into v_category_id, v_category_label
        from public.shopping_categories
        where user_id = item.user_id
          and preset_key = v_type_key || '.other';
      end if;
    end if;
    if v_category_id is null then
      -- (Separate target variables: SELECT INTO with no match would
      -- null v_category_label itself before the insert below.)
      v_found_id := null; v_found_name := null;
      select id, name into v_found_id, v_found_name
      from public.shopping_categories
      where user_id = item.user_id and shopping_type_id = v_type_id
        and lower(name) = lower(v_category_label)
      order by sort_order, created_at limit 1;
      if v_found_id is not null then
        v_category_id := v_found_id;
        v_category_label := v_found_name;
      else
        insert into public.shopping_categories
          (user_id, shopping_type_id, name, sort_order)
        values (item.user_id, v_type_id, v_category_label,
          coalesce((select max(sort_order) from public.shopping_categories
                    where shopping_type_id = v_type_id), 0) + 10)
        returning id, name into v_category_id, v_category_label;
      end if;
    end if;

    update public.shopping_items
    set shopping_type_id = v_type_id,
        shopping_category_id = v_category_id,
        type = v_type_label,
        category = v_category_label
    where id = item.id;
  end loop;

  insert into public.app_meta (key, value)
  values ('shopping_hierarchy_v13_17_7', 'done')
  on conflict (key) do nothing;
end;
$$;

-- ----------------------------------------------------------------------------
-- 6. Version marker
-- ----------------------------------------------------------------------------
insert into public.app_meta (key, value)
values ('schema_version', '13.17.7'), ('app_version', '13.17.7')
on conflict (key) do update set value = excluded.value, updated_at = now();

-- Done. Verify with:
--   select value from public.app_meta where key = 'schema_version';  -- 13.17.7
--   select count(*) from public.shopping_types;  -- your types only (RLS)
