import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SHOPPING_CATEGORIES, SHOPPING_SUBTYPES, SHOPPING_SUBTYPES_BY_TYPE,
  SHOPPING_TYPES, classificationLabel, classificationOptions,
  groupShoppingItemsBy, isTemplateList, listNameFromTemplate,
  templateListName,
} from '../src/lib/shopping.js';
import {
  applyRestoreDefaults, pruneRestoreValues, sanitizeRestoreRow,
  RESTORE_TABLE_COLUMNS,
} from '../src/lib/restore-sanitize.js';
import { buildReportPdfBlob } from '../src/lib/adapter-pdf.js';
import { APP_VERSION } from '../src/utils.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

const ITEMS = [
  { id: '1', name: 'Milk', quantity: 2, unit: 'l', type: 'Food', subtype: 'Dairy & eggs', category: 'Groceries', checked: true, sort_order: 0 },
  { id: '2', name: 'Rice', quantity: 1, unit: 'kg', type: 'Food', subtype: 'Pantry', category: 'Groceries', checked: false, sort_order: 1 },
  { id: '3', name: 'Soap', quantity: 3, unit: 'pcs', type: 'Personal care', subtype: 'Hygiene', category: 'Personal care', checked: false, sort_order: 2 },
  { id: '4', name: 'Seeds', quantity: 1, unit: 'pack', type: 'Garden', subtype: 'Spring sowing', category: 'Garden centre', checked: false, sort_order: 3 },
];

test('v13.14.5 version in every copy', () => {
  assert.equal(APP_VERSION, '15.0.1');
  for (const f of ['src/lib/money.js', 'src/lib/compute.js', 'src/utils.js',
    'package.json', 'package-lock.json',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
    assert.ok(!read(f).includes('13.5.0'), `${f} has no stale version`);
  }
});

test('sensible default types/subtypes/categories, custom values kept', () => {
  for (const type of ['Food', 'Drink', 'Household', 'Personal care']) {
    assert.ok(SHOPPING_TYPES.includes(type), type);
    assert.ok(SHOPPING_SUBTYPES_BY_TYPE[type].length >= 3, `${type} subtypes`);
  }
  assert.ok(SHOPPING_SUBTYPES.includes('Dairy & eggs'));
  assert.ok(SHOPPING_CATEGORIES.includes('Groceries'));
  // Defaults first, then the user's own custom values, de-duplicated.
  const types = classificationOptions('type', ITEMS);
  assert.deepEqual(types.slice(0, SHOPPING_TYPES.length), SHOPPING_TYPES);
  assert.equal(types.at(-1), 'Garden');
  assert.equal(types.filter((t) => t === 'Food').length, 1);
  // Subtype suggestions follow the chosen type, customs still offered.
  const foodSubtypes = classificationOptions('subtype', ITEMS, 'Food');
  assert.ok(foodSubtypes.includes('Bakery'));
  assert.ok(foodSubtypes.includes('Spring sowing'));
  assert.ok(!foodSubtypes.includes('Hygiene')
    || foodSubtypes.indexOf('Hygiene') > foodSubtypes.indexOf('Bakery'));
  const categories = classificationOptions('category', ITEMS);
  assert.equal(categories.at(-1), 'Garden centre');
  assert.equal(classificationLabel(ITEMS[0]), 'Food / Dairy & eggs / Groceries');
  assert.equal(classificationLabel({ category: 'Groceries' }), 'Groceries');
  assert.equal(classificationLabel({}), '');
});

test('template detection and naming never collide', () => {
  assert.equal(isTemplateList({ is_template: true }), true);
  assert.equal(isTemplateList({ is_template: false }), false);
  assert.equal(isTemplateList({}), false, 'existing lists stay regular');
  assert.equal(templateListName('Weekly shop', ['Weekly shop']),
    'Weekly shop template');
  assert.equal(templateListName('Weekly shop',
    ['Weekly shop', 'Weekly shop template']), 'Weekly shop template 2');
  assert.equal(templateListName('Weekly shop template',
    ['Weekly shop template']), 'Weekly shop template 2');
  assert.equal(listNameFromTemplate('Weekly shop template', []), 'Weekly shop');
  assert.equal(listNameFromTemplate('Weekly shop template', ['Weekly shop']),
    'Weekly shop (copy)');
  assert.equal(listNameFromTemplate('Monthly essentials', []),
    'Monthly essentials');
});

test('grouping by type/subtype/category for reports', () => {
  assert.deepEqual(groupShoppingItemsBy(ITEMS, 'type')
    .map((g) => [g.name, g.type, g.total_items, g.checked_items]),
  [['Food', 'Food', 2, 1], ['Personal care', 'Personal care', 1, 0],
    ['Garden', 'Garden', 1, 0]]);
  assert.deepEqual(groupShoppingItemsBy(ITEMS, 'subtype')
    .map((g) => g.name),
  ['Pantry', 'Hygiene', 'Spring sowing', 'Dairy & eggs']);
  assert.deepEqual(groupShoppingItemsBy([{ name: 'X' }], 'type')
    .map((g) => g.name), ['Other']);
});

test('no price fields anywhere in the v13.5 shopping surface', () => {
  for (const f of ['src/lib/shopping.js', 'src/views/Shopping.jsx',
    'supabase/migrations/0010_v13_5.sql', 'upgrade-v13.5.sql']) {
    const src = read(f);
    assert.ok(!/estimated_price|actual_price|price_total|estimated_total|actual_total/i.test(src),
      `${f} has no price fields`);
  }
  const view = read('src/views/Shopping.jsx');
  assert.ok(!/fmtMoney|CurrencySelect/.test(view), 'shopping UI shows no money');
  for (const label of ['Save as template', 'Create list from template',
    'Reset (uncheck all)', 'Duplicate', 'Clear checked',
    'label="Shopping type"', 'label="Category"',
    'shoppingCategoriesForType', 'Shopping types &amp; categories',
    'Reusable template', 'Templates']) {
    assert.ok(view.includes(label), `Shopping view has ${label}`);
  }
});

test('adapter API: templates, reset, type/subtype, report breakdowns', () => {
  const api = read('src/api.js');
  for (const route of ["'save-as-template'", "'create-from-template'",
    "'reset'", "'uncheck-all'", "'duplicate'", "'clear-checked'"]) {
    assert.ok(api.includes(route), `route ${route}`);
  }
  assert.match(api, /shoppingSaveAsTemplate[\s\S]{0,600}is_template: true/);
  assert.match(api, /shoppingCreateFromTemplate[\s\S]{0,300}is not a template/);
  assert.match(api, /shoppingCreateFromTemplate[\s\S]{0,800}is_template: false/);
  assert.match(api, /shoppingResetList[\s\S]{0,400}checked: false, checked_at: null/);
  // Type/subtype are editable free text, custom values accepted.
  assert.match(api, /type: has\(body, 'type'\)/);
  assert.match(api, /subtype: has\(body, 'subtype'\)/);
  assert.match(api, /is_template: has\(body, 'is_template'\)/);
  // Duplicate/template copies carry the classification across.
  assert.match(api, /type: item\.type \|\| '',\s+subtype: item\.subtype \|\| ''/);
  // Overview + reports exclude templates, break down by all three.
  assert.match(api, /templates_count: templates\.length/);
  assert.match(api, /by_type: breakdown\('type'\)/);
  assert.match(api, /by_subtype: breakdown\('subtype'\)/);
  assert.match(api, /by_category: breakdown\('category'\)/);
  // Backup collections include the new fields.
  assert.match(api, /columns: \['name', 'list_date', 'store', 'notes', 'is_template'\]/);
  assert.match(api, /'quantity', 'unit', 'type', 'subtype', 'category'/);
});

test('SQL delta: additive columns, RLS unchanged, version, idempotent shape', () => {
  const sql = read('supabase/migrations/0010_v13_5.sql');
  assert.equal(read('upgrade-v13.5.sql'), sql,
    'upgrade-v13.5.sql is the 0010 delta verbatim');
  assert.ok(read('setup.sql').includes(sql.trim().slice(0, 200)),
    'setup.sql contains the v13.5.0 delta');
  assert.ok(read('upgrade.sql').includes('is_template'),
    'upgrade.sql contains the template flag');
  assert.match(sql, /alter table public\.shopping_lists\s+add column if not exists is_template boolean not null default false/);
  assert.match(sql, /add column if not exists type text not null default ''/);
  assert.match(sql, /add column if not exists subtype text not null default ''/);
  assert.ok(!/drop table|drop column|delete from|truncate/i.test(sql),
    'delta deletes nothing; existing lists are preserved');
  for (const table of ['shopping_lists', 'shopping_items']) {
    assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security`));
    assert.match(sql, new RegExp(`create policy ${table}_owner_all`));
  }
  assert.match(sql, /using \(auth\.uid\(\) = user_id and public\.is_approved\(\)\)/);
  assert.ok(!/is_staff\(\)|is_admin\(\)/.test(sql), 'no staff policy added');
  assert.match(sql, /values \('schema_version', '13\.5\.0'\), \('app_version', '13\.5\.0'\)/);
  // build-sql assembles the new delta and emits the upgrade file.
  const build = read('scripts/build-sql.py');
  assert.ok(build.includes('0010_v13_5.sql'));
  assert.ok(build.includes('upgrade-v13.5.sql'));
});

test('backup/restore sanitising covers templates and classification', () => {
  const template = sanitizeRestoreRow('shopping_lists', {
    name: ' Weekly template ', is_template: 'true',
  });
  assert.equal(template.is_template, true);
  assert.equal(template.name, 'Weekly template');
  const legacy = applyRestoreDefaults('shopping_lists', { name: 'Old list' });
  sanitizeRestoreRow('shopping_lists', legacy);
  assert.equal(legacy.is_template, false, 'old backups restore as regular lists');
  const item = sanitizeRestoreRow('shopping_items', {
    list_id: 'abc', name: 'Seeds', quantity: 1, type: ' Garden ',
    subtype: 'Spring sowing', category: 'Garden centre',
  });
  assert.deepEqual([item.type, item.subtype, item.category],
    ['Garden', 'Spring sowing', 'Garden centre']);
  const legacyItem = applyRestoreDefaults('shopping_items',
    { list_id: 'abc', name: 'Rice', quantity: 1 });
  sanitizeRestoreRow('shopping_items', legacyItem);
  assert.deepEqual([legacyItem.type, legacyItem.subtype], ['', '']);
  assert.ok(RESTORE_TABLE_COLUMNS.shopping_lists.includes('is_template'));
  assert.ok(RESTORE_TABLE_COLUMNS.shopping_items.includes('type'));
  assert.ok(RESTORE_TABLE_COLUMNS.shopping_items.includes('subtype'));
  const pruned = { id: 'x', user_id: 'u', list_id: 'l', type: 'Food', bogus: 1 };
  assert.deepEqual(pruneRestoreValues('shopping_items', pruned), ['bogus']);
  assert.equal(pruned.type, 'Food');
});

test('report PDF shows shopping type/category and breakdowns', async () => {
  const report = {
    scope: 'combined', scope_label: 'Combined', base_currency: 'EUR',
    period: { label: 'December 2026', start: '2026-12-01', end: '2026-12-31' },
    prepared_for: { name: 'Test User' },
    finance: null, trading: null, budgets: null, planning: null, work: null,
    shopping: {
      lists_count: 1, templates_count: 1, total_items: 4, checked_items: 1,
      remaining_items: 3, progress_percent: 25,
      lists: [{
        id: 'l1', name: 'Weekly shop', date: '2026-12-19', store: 'Supermarket',
        is_template: false,
        total_items: 4, checked_items: 1, remaining_items: 3, items: ITEMS,
      }],
      by_type: [
        { name: 'Food', total_items: 2, checked_items: 1, remaining_items: 1 },
        { name: 'Personal care', total_items: 1, checked_items: 0, remaining_items: 1 },
        { name: 'Garden', total_items: 1, checked_items: 0, remaining_items: 1 },
      ],
      by_category: [
        { name: 'Groceries', total_items: 2, checked_items: 1, remaining_items: 1 },
      ],
    },
  };
  const blob = buildReportPdfBlob(report, null);
  const text = Buffer.from(await blob.arrayBuffer()).toString('latin1');
  for (const expected of ['Shopping', 'Weekly shop', 'Type',
    'Category', 'Food', 'Personal care', 'Garden',
    'By type', 'By category']) {
    assert.ok(text.includes(expected), `PDF contains ${expected}`);
  }
  // Reports preview + CSV wiring.
  const reports = read('src/views/Reports.jsx');
  assert.match(reports, /'Shopping by type', 'Type'/);
  assert.match(reports, /'Shopping by category', 'Category'/);
  assert.doesNotMatch(reports, /Shopping by subtype/);
  assert.match(reports, /!list\.is_template/);
});
