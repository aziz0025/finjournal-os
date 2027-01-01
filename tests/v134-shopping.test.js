import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  duplicateListName, formatQuantity, groupShoppingItems,
  shoppingTotals, sortShoppingItems,
} from '../src/lib/shopping.js';
import { parseHash, hashFor } from '../src/lib/routing.js';
import {
  applyRestoreDefaults, pruneRestoreValues, sanitizeRestoreRow,
  RESTORE_TABLE_COLUMNS,
} from '../src/lib/restore-sanitize.js';
import { buildReportEmail, buildReportPdfBlob } from '../src/lib/adapter-pdf.js';
import { APP_VERSION } from '../src/utils.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

const ITEMS = [
  { id: '1', name: 'Milk', quantity: 2, unit: 'l', category: 'Dairy & eggs', checked: true, sort_order: 0, created_at: '2026-12-18T09:00:00Z' },
  { id: '2', name: 'Rice', quantity: 1, unit: 'kg', category: 'Groceries', checked: false, sort_order: 1, created_at: '2026-12-18T09:01:00Z' },
  { id: '3', name: 'Eggs', quantity: 12, unit: 'pcs', category: 'Dairy & eggs', checked: false, sort_order: 2, created_at: '2026-12-18T09:02:00Z' },
  { id: '4', name: 'Soap', quantity: 3, unit: 'pcs', category: 'Household', checked: true, sort_order: 3, created_at: '2026-12-18T09:03:00Z' },
];

test('v13.14.5 version in every copy', () => {
  assert.equal(APP_VERSION, '15.0.0');
  for (const f of ['src/lib/money.js', 'src/lib/compute.js', 'src/utils.js',
    'package.json', 'package-lock.json',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
    assert.ok(!read(f).includes('13.5.0'), `${f} has no stale version`);
  }
});

test('shopping totals are item counts and progress, never money', () => {
  assert.deepEqual(shoppingTotals(ITEMS), {
    total_items: 4, checked_items: 2, remaining_items: 2,
    unchecked_items: 2, progress_percent: 50, complete: false,
  });
  assert.equal(shoppingTotals([]).progress_percent, 0);
  assert.equal(shoppingTotals(ITEMS.map((i) => ({ ...i, checked: true }))).complete, true);
  assert.equal(formatQuantity({ quantity: 2, unit: 'kg' }), '2 kg');
  assert.equal(formatQuantity({ quantity: 1.5, unit: 'l' }), '1.5 l');
  assert.equal(formatQuantity({ quantity: 3, unit: '' }), '3');
  assert.equal(formatQuantity({}), '1');
});

test('unchecked items sort first, order kept inside each group', () => {
  assert.deepEqual(sortShoppingItems(ITEMS).map((i) => i.name),
    ['Rice', 'Eggs', 'Milk', 'Soap']);
  // Input is not mutated.
  assert.equal(ITEMS[0].name, 'Milk');
  const groups = groupShoppingItems(ITEMS);
  assert.deepEqual(groups.map((g) => [g.category, g.total_items, g.checked_items]),
    [['Groceries', 1, 0], ['Dairy & eggs', 2, 1], ['Household', 1, 1]]);
});

test('duplicate list names never collide', () => {
  assert.equal(duplicateListName('Weekly shop', ['Weekly shop']),
    'Weekly shop (copy)');
  assert.equal(duplicateListName('Weekly shop',
    ['Weekly shop', 'Weekly shop (copy)']), 'Weekly shop (copy 2)');
  assert.equal(duplicateListName('', []), 'Shopping list (copy)');
});

test('shopping route is a real hash route', () => {
  assert.deepEqual(parseHash('#/shopping'), { view: 'shopping', sub: '' });
  assert.equal(hashFor('shopping'), '#/shopping');
  assert.ok(read('src/routing.js').includes("'shopping'"));
});

test('no price fields or money totals in the shopping module', () => {
  for (const f of ['src/lib/shopping.js', 'src/views/Shopping.jsx',
    'supabase/migrations/0009_v13_4.sql', 'upgrade-v13.4.sql']) {
    const src = read(f);
    assert.ok(!/estimated_price|actual_price|price_total|estimated_total|actual_total/i.test(src),
      `${f} has no price fields`);
  }
  const view = read('src/views/Shopping.jsx');
  assert.ok(!/fmtMoney|CurrencySelect/.test(view),
    'shopping UI shows no money');
  assert.doesNotMatch(view, /Quick add item/);
  assert.match(view, /Add with details/);
  assert.match(view, /Clear checked/);
  assert.match(view, /Duplicate/);
});

test('adapter API parity: module gate, CRUD, duplicate, clear, toggle', () => {
  const api = read('src/api.js');
  assert.match(api, /'budget', 'planning', 'work', 'shopping'\]/);
  assert.match(api, /requireContext\(\{ module: 'shopping' \}\)/);
  for (const route of ["'shopping', 'lists'", "'shopping', 'overview'",
    "'duplicate'", "'clear-checked'", "'toggle'"]) {
    assert.ok(api.includes(route), `route ${route}`);
  }
  // Items are only created inside a list the caller owns.
  assert.match(api, /shoppingItemCreate[\s\S]{0,300}getOwned\(ctx, 'shopping_lists'/);
  // Reports + backup/restore include shopping.
  assert.match(api, /moduleEnabled\(ctx, 'shopping'\)[\s\S]{0,120}shoppingReportSection/);
  assert.match(api, /key: 'shopping_lists', table: 'shopping_lists'/);
  assert.match(api, /key: 'shopping_items', table: 'shopping_items',\s+fk: \{ list_id: 'shopping_lists', shopping_type_id: 'shopping_types',\s+shopping_category_id: 'shopping_categories' \}/);
  assert.match(api, /finance, trading, budgets, planning, work, shopping, attachments/);
});

test('admin can toggle shopping; it defaults on everywhere', () => {
  assert.match(read('src/views/Admin.jsx'), /\['shopping', 'Shopping'\]/);
  assert.match(read('src/views/Admin.jsx'),
    /\['budget', 'planning', 'work', 'shopping'\]\.includes\(key\)/);
  assert.match(read('src/App.jsx'), /module: 'shopping'/);
  assert.match(read('src/App.jsx'), /shopping: user\.modules\.shopping !== false/);
  assert.match(read('src/views/Settings.jsx'), /\['shopping', 'Shopping'\]/);
  assert.match(read('src/views/Dashboard.jsx'), /api\('\/shopping\/overview'\)/);
  for (const f of ['supabase/functions/admin-actions/index.ts',
    'edge-functions/admin-actions.ts']) {
    const src = read(f);
    assert.ok(src.includes('"shopping"'), `${f} whitelists shopping`);
    assert.ok(src.includes('shopping: true'), `${f} defaults shopping on`);
  }
});

test('SQL: owner-only RLS, composite FK, module backfill, stats, version', () => {
  const sql = read('supabase/migrations/0009_v13_4.sql');
  assert.equal(read('upgrade-v13.4.sql'), sql,
    'upgrade-v13.4.sql is the 0009 delta verbatim');
  assert.ok(read('setup.sql').includes(sql.trim().slice(0, 200)),
    'setup.sql contains the v13.4.0 delta');
  assert.ok(read('upgrade.sql').includes('shopping_lists'),
    'upgrade.sql contains shopping tables');
  for (const table of ['shopping_lists', 'shopping_items']) {
    assert.match(sql, new RegExp(`create table if not exists public\\.${table}`));
    assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security`));
    assert.match(sql, new RegExp(`create policy ${table}_owner_all`));
  }
  assert.match(sql, /using \(auth\.uid\(\) = user_id and public\.is_approved\(\)\)/);
  assert.ok(!/is_staff\(\)|is_admin\(\)/.test(
    sql.slice(sql.indexOf('create policy shopping_lists_owner_all'),
      sql.indexOf('revoke all on public.shopping_lists'))),
  'no staff policy on shopping tables');
  assert.match(sql, /foreign key \(list_id, user_id\)\s+references public\.shopping_lists \(id, user_id\) on delete cascade/);
  assert.match(sql, /quantity numeric not null default 1 check \(quantity > 0\)/);
  assert.match(sql, /'shopping',\s+coalesce\(\(modules ->> 'shopping'\)::boolean, true\)/);
  assert.match(sql, /"shopping": true/);
  assert.match(sql, /shopping_lists_count bigint/);
  assert.match(sql, /'shopping_items', \(select count\(\*\) from public\.shopping_items\)/);
  assert.match(sql, /values \('schema_version', '13\.4\.0'\), \('app_version', '13\.4\.0'\)/);
});

test('backup/restore sanitising covers shopping rows', () => {
  const list = applyRestoreDefaults('shopping_lists', { name: 'Weekly', store: null });
  assert.equal(list.store, '');
  const item = sanitizeRestoreRow('shopping_items', {
    list_id: 'abc', name: ' Milk ', quantity: -2, checked: 'true',
    checked_at: 'not-a-date', sort_order: 'x',
  });
  assert.deepEqual(
    [item.name, item.quantity, item.checked, item.checked_at, item.sort_order],
    ['Milk', 1, true, null, 0]);
  const unchecked = sanitizeRestoreRow('shopping_items', {
    list_id: 'abc', name: 'Rice', quantity: 2, checked: false,
    checked_at: '2026-12-18T10:00:00Z',
  });
  assert.equal(unchecked.checked_at, null,
    'checked_at is cleared when unchecked (table CHECK)');
  assert.equal(sanitizeRestoreRow('shopping_items', { name: 'Orphan' }), null,
    'item without its list is skipped, never restored loose');
  assert.ok(RESTORE_TABLE_COLUMNS.shopping_lists.includes('list_date'));
  assert.ok(RESTORE_TABLE_COLUMNS.shopping_items.includes('quantity'));
  const pruned = { id: 'x', user_id: 'u', list_id: 'l', name: 'Milk', bogus: 1 };
  assert.deepEqual(pruneRestoreValues('shopping_items', pruned), ['bogus']);
});

test('report PDF + email carry the shopping section (counts only)', async () => {
  const report = {
    scope: 'combined', scope_label: 'Combined', base_currency: 'EUR',
    period: { label: 'December 2026', start: '2026-12-01', end: '2026-12-31' },
    prepared_for: { name: 'Test User' },
    finance: null, trading: null, budgets: null, planning: null, work: null,
    shopping: {
      lists_count: 1, total_items: 4, checked_items: 2,
      remaining_items: 2, progress_percent: 50,
      lists: [{
        id: 'l1', name: 'Weekly shop', date: '2026-12-19', store: 'Supermarket',
        total_items: 4, checked_items: 2, remaining_items: 2,
        items: sortShoppingItems(ITEMS),
      }],
      by_category: [
        { name: 'Dairy & eggs', total_items: 2, checked_items: 1, remaining_items: 1 },
        { name: 'Groceries', total_items: 1, checked_items: 0, remaining_items: 1 },
        { name: 'Household', total_items: 1, checked_items: 1, remaining_items: 0 },
      ],
    },
  };
  const blob = buildReportPdfBlob(report, null);
  const bytes = Buffer.from(await blob.arrayBuffer());
  assert.equal(bytes.subarray(0, 4).toString(), '%PDF');
  const text = bytes.toString('latin1');
  for (const expected of ['Shopping', 'Weekly shop', 'Rice', 'Remaining',
    'ITEMS CHECKED', 'By category']) {
    assert.ok(text.includes(expected), `PDF contains ${expected}`);
  }
  const email = buildReportEmail(report, 'Test User', 'report.pdf');
  assert.match(email.text, /Shopping items checked \/ remaining: 2 of 4 checked, 2 remaining \(1 lists\)/);
  // Reports preview/print + CSV wiring.
  const reports = read('src/views/Reports.jsx');
  assert.match(reports, /ShoppingReportSection/);
  assert.match(reports, /Shopping CSV/);
  assert.ok(!/estimated|actual price/i.test(
    reports.slice(reports.indexOf('function ShoppingReportSection'))));
});
