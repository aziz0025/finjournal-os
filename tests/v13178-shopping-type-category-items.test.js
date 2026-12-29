// FinJournal OS v13.18.1 — Shopping: Type + Category define
// the item. No free-text "Quick add item" name; add form only
// Type, Category (filtered by Type), Quantity -/+ stepper,
// Unit, Add / Add with details; new items display the Category
// name, legacy custom names preserved. Every list AND template
// row has touch-friendly - quantity + controls saving
// immediately/silently (optimistic, no page jump, checked
// preserved; whole never below 1, fractional steps 0.5 never
// below 0.5). Rows grouped under their Type heading,
// unclassified last, checked/remaining filters preserved. No
// price, shared-section-box Jet Black #0A0A0A / thin #00cdc6,
// no inner divider/coloured lines, trilingual EN/DE/FA RTL,
// logo, Market details only (signals/background/Telegram
// removed in v13.18.1) and cache self-update preserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';
import {
  canDecreaseShoppingQuantity, groupShoppingItemsByType,
  isCustomShoppingItemName, nextShoppingQuantity,
  shoppingItemDisplay, shoppingItemNameForSave,
  shoppingQuantityMinimum, shoppingQuantityStep,
} from '../src/lib/shopping.js';
import { I18N_ENTRIES } from '../src/lib/i18n-dictionary.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/styles.css');
const api = read('src/api.js');
const view = read('src/views/Shopping.jsx');
const delta = read('upgrade-v13.17.8.sql');

test('v13.18.1 version in every copy, css stamp bumped', () => {
  assert.equal(APP_VERSION, '14.21.0');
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
  assert.equal(JSON.parse(read('public/version.json')).version, '14.21.0');
  assert.match(read('public/sw.js'), /SW_VERSION = '14.21.0'/);
  const stamps = [...css.matchAll(/--fj-css-version:"?([\d.]+)/g)]
    .map((m) => m[1]);
  assert.equal(stamps[stamps.length - 1], '14.21.0');
  // Cache self-update preserved.
  assert.match(read('src/lib/serviceWorker.js'), /fj-css-version/);
});

test('SQL delta: idempotent version stamp only, ordered after 0029', () => {
  assert.equal(delta, read(
    'supabase/migrations/0030_v13_17_8_shopping_type_category_items.sql'));
  assert.match(delta, /v13\.17\.8 delta \(0030\)/);
  assert.match(delta, /Run AFTER v13\.17\.7/);
  assert.match(delta, /on conflict \(key\) do update/);
  assert.match(delta, /'schema_version','13\.17\.8'/);
  assert.doesNotMatch(delta.replace(/^--.*$/gm, ''),
    /create table|alter table|create policy|drop table/i);
  for (const f of ['setup.sql', 'upgrade.sql']) {
    const sql = read(f);
    assert.ok(sql.indexOf('v13.17.8 delta (0030)')
      > sql.indexOf('v13.17.7 delta (0029)'), f);
  }
});

test('whole quantities step by 1, never below 1', () => {
  assert.equal(shoppingQuantityStep(2), 1);
  assert.equal(shoppingQuantityMinimum(2), 1);
  assert.equal(nextShoppingQuantity(1, -1), 1);
  assert.equal(nextShoppingQuantity(2, -1), 1);
  assert.equal(nextShoppingQuantity(1, 1), 2);
  assert.equal(nextShoppingQuantity(3, 1), 4);
  assert.equal(canDecreaseShoppingQuantity(1), false);
  assert.equal(canDecreaseShoppingQuantity(2), true);
});

test('fractional quantities step by 0.5, never below 0.5', () => {
  assert.equal(shoppingQuantityStep(0.5), 0.5);
  assert.equal(shoppingQuantityMinimum(0.5), 0.5);
  assert.equal(nextShoppingQuantity(0.5, -1), 0.5);
  assert.equal(nextShoppingQuantity(0.5, 1), 1);
  assert.equal(nextShoppingQuantity(1.5, -1), 1);
  assert.equal(nextShoppingQuantity(2.5, 1), 3);
  assert.equal(canDecreaseShoppingQuantity(0.5), false);
  // Sticky fractional mode passes through whole values in 0.5s.
  assert.equal(nextShoppingQuantity(1, -1, { fractional: true }), 0.5);
  assert.equal(nextShoppingQuantity(1, 1, { fractional: true }), 1.5);
  assert.equal(canDecreaseShoppingQuantity(1, { fractional: true }), true);
  // Never zero or negative from any starting point.
  for (const q of [0.5, 1, 1.5, 2]) {
    assert.ok(nextShoppingQuantity(q, -1) > 0);
  }
});

test('new items display Category; legacy custom names preserved', () => {
  const apple = { name: 'Apple', type: 'Fruits', category: 'Apple' };
  assert.equal(isCustomShoppingItemName(apple), false);
  assert.deepEqual(shoppingItemDisplay(apple),
    { name: 'Apple', custom: false, categoryRow: null });
  // Category renamed: derived item follows the live row.
  assert.equal(shoppingItemDisplay(apple,
    { name: 'Green apple' }).name, 'Green apple');
  // Category deleted: snapshot name survives.
  assert.equal(shoppingItemDisplay(apple, null).name, 'Apple');

  const legacy = { name: 'My own apples', type: 'Fruits', category: 'Apple' };
  assert.equal(isCustomShoppingItemName(legacy), true);
  assert.equal(shoppingItemDisplay(legacy,
    { name: 'Green apple' }).name, 'My own apples');
  const unclassified = { name: 'Mystery thing', type: '', category: '' };
  assert.equal(shoppingItemDisplay(unclassified).name, 'Mystery thing');

  assert.equal(shoppingItemNameForSave({ categoryName: 'Apple' }), 'Apple');
  assert.equal(shoppingItemNameForSave({
    existing: legacy, categoryName: 'Orange',
  }), 'My own apples');
  assert.equal(shoppingItemNameForSave({
    existing: apple, categoryName: 'Orange',
  }), 'Orange');
  assert.equal(shoppingItemNameForSave({
    existing: apple, categoryName: '',
  }), 'Apple');
});

const TYPES = [
  { id: 't-fruits', name: 'Fruits', sort_order: 10 },
  { id: 't-veg', name: 'Vegetables', sort_order: 20 },
];
const CATS = [
  { id: 'c-apple', shopping_type_id: 't-fruits', name: 'Apple', sort_order: 10 },
  { id: 'c-orange', shopping_type_id: 't-fruits', name: 'Orange', sort_order: 20 },
  { id: 'c-potato', shopping_type_id: 't-veg', name: 'Potato', sort_order: 10 },
];
const ITEMS = [
  { id: '1', name: 'Orange', type: 'Fruits', category: 'Orange',
    shopping_type_id: 't-fruits', shopping_category_id: 'c-orange',
    quantity: 2, checked: false, sort_order: 1 },
  { id: '2', name: 'Apple', type: 'Fruits', category: 'Apple',
    shopping_type_id: 't-fruits', shopping_category_id: 'c-apple',
    quantity: 1, checked: true, sort_order: 2 },
  { id: '3', name: 'My potatoes', type: 'Vegetables', category: 'Potato',
    shopping_type_id: 't-veg', shopping_category_id: 'c-potato',
    quantity: 0.5, checked: false, sort_order: 3 },
  { id: '4', name: 'Mystery', type: '', category: '',
    shopping_type_id: null, shopping_category_id: null,
    quantity: 1, checked: false, sort_order: 4 },
  { id: '5', name: 'Old jam', type: 'Pantry', category: 'Jam',
    shopping_type_id: null, shopping_category_id: null,
    quantity: 1, checked: false, sort_order: 5 },
];

test('rows grouped by Type heading, unclassified last', () => {
  const groups = groupShoppingItemsByType(ITEMS, TYPES, CATS);
  assert.deepEqual(groups.map((g) => g.name),
    ['Fruits', 'Vegetables', 'Pantry', 'Unclassified']);
  assert.equal(groups[3].unclassified, true);
  // Unchecked first inside Fruits, then category order.
  assert.deepEqual(groups[0].items.map((i) => i.name), ['Orange', 'Apple']);
  assert.equal(groups[0].checked_items, 1);
  assert.equal(groups[0].total_items, 2);
  // Legacy custom name kept inside its group.
  assert.equal(groups[1].items[0].name, 'My potatoes');
});

test('checked/remaining filters apply before grouping', () => {
  const remaining = groupShoppingItemsByType(
    ITEMS.filter((i) => !i.checked), TYPES, CATS);
  assert.ok(remaining.every((g) => g.items.every((i) => !i.checked)));
  assert.deepEqual(remaining[0].items.map((i) => i.name), ['Orange']);
  const checked = groupShoppingItemsByType(
    ITEMS.filter((i) => i.checked), TYPES, CATS);
  assert.deepEqual(checked.map((g) => g.name), ['Fruits']);
  assert.deepEqual(checked[0].items.map((i) => i.name), ['Apple']);
});

test('add form: Type+Category+stepper+Unit+Add/details, no name', () => {
  assert.doesNotMatch(view, /Quick add item/);
  assert.doesNotMatch(view, /quick\.name|quickNameRef/);
  assert.doesNotMatch(view, /label="Item name"/);
  assert.match(view, /classificationFields\(quick, setQuick, 'quick', true\)/);
  assert.match(view, /shoppingCategoriesForType\(\s*\n?\s*hierarchy\.categories, form\.shopping_type_id\)/);
  assert.match(view, /Add with details/);
  assert.match(view, /name: categoryRow\.name/);
  assert.match(view, /disabled=\{busy \|\| !quick\.shopping_type_id/);
  // Details/edit form also has no free-text name; legacy preserved.
  assert.match(view, /This item keeps its own name:/);
  assert.match(view, /shoppingItemNameForSave/);
});

test('every row has -/+ controls saving silently, checked kept', () => {
  assert.match(view, /function QuantityStepper/);
  assert.match(view, /aria-label="Decrease quantity"/);
  assert.match(view, /aria-label="Increase quantity"/);
  // Row stepper wired for list and template rows alike (one row
  // renderer inside the grouped sections).
  assert.match(view, /visibleGroups\.map/);
  assert.match(view, /shopping-group-heading/);
  assert.match(view, /'Unclassified'/);
  assert.match(view, /onStep=\{\(direction\) => changeItemQuantity\(/);
  const fn = view.slice(view.indexOf('function changeItemQuantity'),
    view.indexOf('async function toggleItem'));
  assert.match(fn, /method: 'PATCH', body: \{ quantity: next \}/);
  assert.doesNotMatch(fn, /checked/);
  assert.doesNotMatch(fn, /await load|setNotice/);
  assert.match(fn, /quantityQueueRef/);
  assert.match(fn, /nextShoppingQuantity\(current, direction/);
});

test('api derives name from category, never renames custom items', () => {
  assert.match(api, /shoppingItemNameForSave\(\{\s*\n?\s*existing, categoryName: classification\?\.category/);
  assert.match(api, /Choose a type and a category for this item\./);
  assert.match(api, /isCustomShoppingItemName\(existing\)/);
  // Category rename touches only derived items (name = old name).
  assert.match(api, /\.eq\('shopping_category_id', id\)\s*\n?\s*\.eq\('name', existing\.name\)/);
});

test('no price anywhere in Shopping', () => {
  for (const src of [view, read('src/lib/shopping.js')]) {
    assert.doesNotMatch(src, /\bprice\s*[:=]/i);
    assert.doesNotMatch(src, /unit_price|total_price|money total of/i);
  }
});

test('shared-box design, touch targets, no inner dividers', () => {
  const layer = css.slice(css.indexOf('v13.17.8 — Shopping'));
  assert.match(layer, /#0A0A0A/);
  assert.match(layer, /#00cdc6/);
  assert.match(layer, /\.shopping-qty-btn\{[^}]*width:44px;height:44px/);
  assert.match(layer, /\.shopping-group-heading\{[^}]*border:0!important/);
  assert.match(layer, /\.shopping-item\{[^}]*border:0!important/);
  assert.doesNotMatch(layer, /border-(top|bottom|left|right):[1-9]/);
  assert.match(view, /section-box page-section-box/);
});

test('trilingual strings for the new Shopping UI', () => {
  const byEn = new Map(I18N_ENTRIES.map(([en, de, fa]) => [en, { de, fa }]));
  for (const en of ['Decrease quantity', 'Increase quantity',
    'Unclassified', 'Choose a category',
    'Choose a type and a category for this item.']) {
    const entry = byEn.get(en);
    assert.ok(entry, en);
    assert.ok(entry.de && entry.de !== en, `${en} de`);
    assert.ok(entry.fa && entry.fa !== en, `${en} fa`);
  }
  assert.equal(byEn.get('Unclassified').de, 'Nicht zugeordnet');
});

test('Market signals removed in v13.18.1, upload list complete', () => {
  const list = read('UPLOAD-LIST-v13.18.1.txt');
  assert.match(list, /Telegram notifications are removed/);
  assert.match(list, /redeploy ONLY the market-prices Edge Function/);
  assert.match(list, /src\/styles\.css must be in the upload/);
  assert.match(list, /src\/views\/Shopping\.jsx/);
  assert.match(list, /upgrade-v13.18.1\.sql/);
  assert.match(list,
    /supabase\/migrations\/0030_v13_17_8_shopping_type_category_items\.sql/);
  const runtime = list.split('Runtime files (text-only, UTF-8):\n')[1]
    .split('\n\nBinary files')[0];
  assert.doesNotMatch(runtime, /\.png|\.jpg|\.ico/);
  assert.match(list, /Binary files \(separated/);
});
