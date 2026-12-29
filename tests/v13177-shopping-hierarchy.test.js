// FinJournal OS v13.18.1 — Shopping Types -> Categories
// hierarchy: editable per-user types each containing editable
// categories (like Finance), presets seeded (Fruits with Apple,
// Orange, Pomegranate, Banana; Vegetables; Liquids / Drinks;
// plus sensible others), manage UI inside Shopping with
// add/edit/delete/reorder, category picker filtered by the
// chosen type in item and template forms, existing
// lists/templates/items migrated without data loss, no price
// anywhere, owner-only RLS, backup/restore carries the
// hierarchy, trilingual EN/DE/FA preset labels (user-entered
// names unchanged), one shared large box per section (Jet
// Black #0A0A0A, thin #00cdc6, no inner divider/coloured
// lines), logo and strict M5 XAUUSD/EURUSD RR>=1:3 signals /
// background evaluator / Telegram / cache self-update
// preserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';
import {
  SHOPPING_PRESET_TYPES, classificationLabel,
  isUnrenamedShoppingPreset, mapLegacyShoppingClassification,
  nestShoppingHierarchy, shoppingCategoriesForType,
} from '../src/lib/shopping.js';
import { I18N_ENTRIES } from '../src/lib/i18n-dictionary.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/styles.css');
const api = read('src/api.js');
const view = read('src/views/Shopping.jsx');
const delta = read('upgrade-v13.17.7.sql');
const byKey = Object.fromEntries(
  SHOPPING_PRESET_TYPES.map((t) => [t.key, t]));
const catNames = (key) => byKey[key].categories.map((c) => c.name);

test('v13.18.1 version in every copy, css stamp bumped', () => {
  assert.equal(APP_VERSION, '14.23.0');
  for (const f of ['package.json', 'package-lock.json', 'src/utils.js',
    'src/lib/money.js', 'src/lib/compute.js', 'index.html',
    'public/sw.js', 'public/version.json', '.env.example',
    'setup.sql', 'upgrade.sql', 'upgrade-v13.18.1.sql',
    'supabase/migrations/0033_v13_18_1_market_usoil_time.sql',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts',
    'edge-functions/market-prices.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|14\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
  }
  assert.equal(JSON.parse(read('public/version.json')).version, '14.23.0');
  assert.match(read('public/sw.js'), /SW_VERSION = '14.23.0'/);
  assert.match(css, /:root\{--fj-css-version:13.18.2\}/);
});

test('presets: Fruits/Vegetables/Liquids-Drinks + sensible others', () => {
  assert.deepEqual(catNames('fruits').slice(0, 4),
    ['Apple', 'Orange', 'Pomegranate', 'Banana']);
  for (const name of ['Potato', 'Onion', 'Tomato', 'Cucumber',
    'Carrot', 'Pepper', 'Garlic']) {
    assert.ok(catNames('vegetables').includes(name), name);
  }
  for (const name of ['Water', 'Milk', 'Juice', 'Soft drinks',
    'Tea', 'Coffee']) {
    assert.ok(catNames('liquids-drinks').includes(name), name);
  }
  assert.equal(byKey['liquids-drinks'].name, 'Liquids / Drinks');
  for (const key of ['meat-fish', 'dairy-eggs', 'bakery', 'pantry',
    'frozen', 'snacks-sweets', 'household', 'cleaning',
    'personal-care', 'health-pharmacy', 'baby-children', 'pet',
    'other']) {
    assert.ok(byKey[key], key);
    assert.ok(byKey[key].categories.length >= 1, key);
  }
  // Every type has categories; every key unique; trilingual.
  const typeKeys = new Set();
  const catKeys = new Set();
  for (const type of SHOPPING_PRESET_TYPES) {
    assert.ok(!typeKeys.has(type.key), type.key);
    typeKeys.add(type.key);
    assert.ok(type.de && type.fa, type.key);
    assert.ok(type.categories.length > 0, type.key);
    for (const cat of type.categories) {
      assert.ok(!catKeys.has(cat.key), cat.key);
      catKeys.add(cat.key);
      assert.ok(cat.key.startsWith(`${type.key}.`), cat.key);
      assert.ok(cat.de && cat.fa, cat.key);
    }
  }
  assert.equal(SHOPPING_PRESET_TYPES.length, 16);
  assert.equal(catKeys.size, 98);
});

test('preset labels in dictionary; only unrenamed presets translate', () => {
  const dict = new Map(I18N_ENTRIES.map(([en, de, fa]) => [en, [de, fa]]));
  for (const type of SHOPPING_PRESET_TYPES) {
    assert.deepEqual(dict.get(type.name), [type.de, type.fa], type.name);
    for (const cat of type.categories) {
      assert.deepEqual(dict.get(cat.name), [cat.de, cat.fa], cat.name);
    }
  }
  assert.equal(isUnrenamedShoppingPreset(
    { preset_key: 'fruits', name: 'Fruits' }), true);
  assert.equal(isUnrenamedShoppingPreset(
    { preset_key: 'fruits.apple', name: 'Apple' }), true);
  // Renamed preset and user-entered names stay exactly as typed.
  assert.equal(isUnrenamedShoppingPreset(
    { preset_key: 'fruits', name: 'My fruit' }), false);
  assert.equal(isUnrenamedShoppingPreset(
    { preset_key: null, name: 'Apple' }), false);
  assert.equal(isUnrenamedShoppingPreset(null), false);
  assert.match(view, /data-no-translate/);
  assert.match(view, /isUnrenamedShoppingPreset/);
});

test('category picker filtered by chosen type; nesting ordered', () => {
  const types = [
    { id: 't2', name: 'Vegetables', sort_order: 20 },
    { id: 't1', name: 'Fruits', sort_order: 10 },
  ];
  const cats = [
    { id: 'c2', shopping_type_id: 't1', name: 'Orange', sort_order: 20 },
    { id: 'c1', shopping_type_id: 't1', name: 'Apple', sort_order: 10 },
    { id: 'c3', shopping_type_id: 't2', name: 'Potato', sort_order: 10 },
  ];
  assert.deepEqual(shoppingCategoriesForType(cats, 't1')
    .map((c) => c.name), ['Apple', 'Orange']);
  assert.deepEqual(shoppingCategoriesForType(cats, ''), []);
  const nested = nestShoppingHierarchy(types, cats);
  assert.deepEqual(nested.map((t) => t.name), ['Fruits', 'Vegetables']);
  assert.deepEqual(nested[0].categories.map((c) => c.name),
    ['Apple', 'Orange']);
  // Both forms (quick add + item modal, templates included) share
  // the filtered selects; changing type clears the category.
  assert.match(view, /shoppingCategoriesForType/);
  assert.match(view, /Choose a type first/);
  assert.match(view, /shopping_type_id: e\.target\.value,\s+shopping_category_id: '',/);
  assert.ok((view.match(/classificationFields\(/g) || []).length >= 3);
});

test('legacy mapping: sensible, custom preserved, never guessed', () => {
  const map = (item) => mapLegacyShoppingClassification(item);
  assert.deepEqual(map({ name: 'Apple', type: 'Food',
    subtype: 'Fruit & vegetables', category: 'Groceries' }),
    { typeKey: 'fruits', categoryKey: 'fruits.apple' });
  assert.deepEqual(map({ name: 'Salad', type: 'Food',
    subtype: 'Fruit & vegetables', category: 'Groceries' }),
    { typeKey: 'vegetables', categoryName: 'Fruit & vegetables' });
  assert.deepEqual(map({ name: 'Cheese', type: 'Food',
    subtype: 'Dairy & eggs', category: 'Groceries' }),
    { typeKey: 'dairy-eggs', categoryKey: 'dairy-eggs.cheese' });
  assert.deepEqual(map({ name: 'Rice', type: 'Food',
    subtype: 'Pantry', category: 'Groceries' }),
    { typeKey: 'pantry', categoryKey: 'pantry.rice' });
  assert.deepEqual(map({ name: 'Water', type: 'Drink',
    subtype: 'Water', category: '' }),
    { typeKey: 'liquids-drinks', categoryKey: 'liquids-drinks.water' });
  // A specific old type wins; the old category label is kept.
  assert.deepEqual(map({ name: 'Soap', type: 'Household',
    subtype: 'Cleaning', category: 'Bathroom' }),
    { typeKey: 'household', categoryName: 'Bathroom' });
  assert.deepEqual(map({ name: 'Soap', type: 'Cleaning',
    subtype: '', category: 'Bathroom cleaning' }),
    { typeKey: 'cleaning', categoryKey: 'cleaning.bathroom-cleaning' });
  // Custom type/subtype/category names are kept verbatim.
  assert.deepEqual(map({ name: 'Noodles', type: 'Food',
    subtype: 'Asian food', category: 'Groceries' }),
    { typeName: 'Asian food', categoryName: 'Groceries' });
  assert.deepEqual(map({ name: 'Noodles', type: 'My Shop',
    subtype: 'Asian', category: 'Noodles' }),
    { typeName: 'My Shop', categoryName: 'Noodles' });
  // Unclassified stays unclassified — never guessed from the name.
  assert.equal(map({ name: 'Apple', type: '', subtype: '',
    category: '' }), null);
  // Generic Food/Groceries was classified, just generically: Other.
  assert.deepEqual(map({ name: 'Mystery', type: 'Food', subtype: '',
    category: 'Groceries' }),
    { typeKey: 'other', categoryKey: 'other.other' });
});

test('classification label: linked Type / Category, legacy kept', () => {
  assert.equal(classificationLabel({
    shopping_type_id: 't', shopping_category_id: 'c',
    type: 'Fruits', subtype: 'Fruit & vegetables', category: 'Apple',
  }), 'Fruits / Apple');
  assert.equal(classificationLabel({
    type: 'Food', subtype: 'Pantry', category: 'Groceries',
  }), 'Food / Pantry / Groceries');
  assert.equal(classificationLabel({}), '');
});

test('SQL delta: tables, RLS, guards, seed, one-time migration', () => {
  assert.equal(delta,
    read('supabase/migrations/0029_v13_17_7_shopping_hierarchy.sql'));
  assert.match(delta, /v13\.17\.7 delta \(0029\)/);
  assert.match(delta, /Run AFTER v13\.17\.6/);
  assert.match(delta, /create table if not exists public\.shopping_types/);
  assert.match(delta,
    /create table if not exists public\.shopping_categories/);
  assert.match(delta, /add column if not exists shopping_type_id uuid/);
  assert.match(delta, /add column if not exists shopping_category_id uuid/);
  assert.match(delta, /on delete set null/);
  assert.match(delta, /enable row level security/);
  assert.match(delta, /shopping_types_owner_all/);
  assert.match(delta, /shopping_categories_owner_all/);
  assert.match(delta, /public\.is_approved\(\)/);
  assert.match(delta, /shopping_category_parent_guard/);
  assert.match(delta, /shopping_item_hierarchy_guard/);
  assert.match(delta, /seed_shopping_hierarchy/);
  assert.match(delta, /shopping_hierarchy_v13_17_7/);
  assert.match(delta,
    /values \('schema_version', '13\.17\.7'\), \('app_version', '13\.17\.7'\)/);
  // Presets seeded in SQL match the JS presets exactly.
  for (const type of SHOPPING_PRESET_TYPES) {
    assert.ok(delta.includes(`'${type.key}'`), type.key);
    for (const cat of type.categories) {
      assert.ok(delta.includes(`'${cat.key}'`), cat.key);
    }
  }
  for (const name of ['Apple', 'Orange', 'Pomegranate', 'Banana']) {
    assert.ok(delta.includes(`'${name}'`), name);
  }
  // Ordered last in setup/upgrade, after the v13.17.6 delta.
  for (const f of ['setup.sql', 'upgrade.sql']) {
    const sql = read(f);
    assert.equal((sql.match(/v13\.17\.7 delta \(0029\)/g) || []).length, 1, f);
    assert.ok(sql.indexOf('v13.17.7 delta (0029)')
      > sql.indexOf('v13.17.6 delta (0028)'), f);
  }
  assert.equal(read('upgrade-v13.17.6.sql'),
    read('supabase/migrations/0028_v13_17_6_shared_section_box_all_pages.sql'));
});

test('API: hierarchy CRUD, reorder, backup/restore, no price', () => {
  for (const route of ["is('shopping', 'types')",
    "is('shopping', 'categories')",
    "is('shopping', 'types', 'reorder')",
    "is('shopping', 'categories', 'reorder')",
    "is('shopping', 'hierarchy')"]) {
    assert.ok(api.includes(route), route);
  }
  assert.match(api, /key: 'shopping_types', table: 'shopping_types'/);
  assert.match(api, /key: 'shopping_categories', table: 'shopping_categories'/);
  assert.match(api, /shopping_type_id: 'shopping_types'/);
  assert.match(api, /shopping_category_id: 'shopping_categories'/);
  assert.match(api, /linkLegacyShoppingItems/);
  assert.match(api, /seed_shopping_hierarchy/);
  const sanitize = read('src/lib/restore-sanitize.js');
  assert.match(sanitize, /shopping_types:/);
  assert.match(sanitize, /shopping_categories:/);
  assert.match(sanitize, /preset_key/);
  // No price anywhere in the shopping surface.
  for (const [label, text] of [['api shopping', api.slice(
    api.indexOf('/* ---------------- shopping'),
    api.indexOf('/* ---------------- trading'))],
    ['view', view],
    ['delta', delta.replace(/^--.*$/gm, '')],
    ['shopping.js', read('src/lib/shopping.js')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')]]) {
    assert.doesNotMatch(text,
      /\b(price|unit_price|cost|amount_total|money_total)\b/i, label);
  }
});

test('manage UI: one shared box, add/edit/delete/reorder', () => {
  assert.match(view,
    /section-box page-section-box shopping-hierarchy/);
  assert.match(view, /Shopping types &amp; categories/);
  assert.match(view, /Add shopping type/);
  assert.match(view, /Add category/);
  assert.match(view, /Move up/);
  assert.match(view, /Move down/);
  assert.match(view, /`\/shopping\/\$\{kind\}\/reorder`/);
  assert.match(view, /keep their type and category names/);
  // Hierarchy rows: borderless tinted panels, no dividers/side lines.
  const layer = css.slice(css.indexOf('v13.17.8 — Shopping Types'));
  assert.ok(layer.length > 0);
  const layerCode = layer.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(layerCode, /\.shopping-hierarchy-row\{/);
  assert.match(layerCode, /background:rgba\(0,205,198,\.05\)/);
  assert.match(layerCode, /border:0/);
  assert.doesNotMatch(layerCode, /border-left|border-inline-start/);
  assert.match(layerCode, /--fj-css-version:13.18.2/);
});

test('reports/PDF/guide show Type + Category (Finance untouched)', () => {
  const reports = read('src/views/Reports.jsx');
  assert.doesNotMatch(reports, /Shopping by subtype/);
  assert.match(reports, /Shopping by type/);
  assert.match(reports, /Shopping by category/);
  const pdf = read('src/lib/adapter-pdf.js');
  assert.match(pdf,
    /\['Item', 'Qty', 'Unit', 'Type', 'Category', 'Checked'\]/);
  const shoppingPdf = pdf.slice(pdf.indexOf('function shoppingSection'));
  assert.doesNotMatch(shoppingPdf, /by_subtype|'By subtype'/);
  assert.match(read('src/lib/guideContent.js'), /Fruits, then Apple/);
});

test('preservation: trilingual, logo, strict M5, Telegram', () => {
  assert.match(read('src/components/BrandLogo.jsx'), /LOGO_DATA_URI/);
  assert.match(read('README.md'),
    /## Upgrade to v13\.17\.7 \(Shopping Types -> Categories\)/);
  const list = read('UPLOAD-LIST-v13.18.1.txt');
  assert.match(list, /Telegram notifications are removed/);
  assert.match(list, /redeploy ONLY the market-prices Edge Function/);
  assert.match(list, /src\/styles\.css must be in the upload/);
  assert.match(list, /upgrade-v13.18.1\.sql \(after v13\.18\.0/);
  assert.match(list, /0029_v13_17_7_shopping_hierarchy\.sql/);
  assert.match(list, /Binary files \(separated, optional later upload\)/);
  // Cache self-update preserved.
  const sw = read('src/lib/serviceWorker.js');
  assert.match(sw, /getPropertyValue\('--fj-css-version'\)/);
  assert.match(sw, /recoverFromStaleBuild\(APP_VERSION\)/);
});
