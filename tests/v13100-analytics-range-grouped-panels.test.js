import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  dateInAnalyticsWindow, earliestEntryMonth, filterFinanceTransactions,
  filterFinanceTransfers, filteredCumulativeTrend, financeHierarchyIndex,
  intersectAnalyticsRange, normalizeFinanceFilter, parseAnalyticsRangeParams,
  resolveAnalyticsRange,
} from '../src/lib/finance-filter.js';
import { FxContext, financeTotals, overlapsPeriod } from '../src/lib/compute.js';
import { APP_VERSION } from '../src/utils.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('v13.14.5 version in every copy', () => {
  assert.equal(APP_VERSION, '15.1.0');
  for (const f of ['src/lib/money.js', 'src/lib/compute.js', 'src/utils.js',
    'package.json', 'package-lock.json',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
    assert.ok(!read(f).includes('13.9.0'), `${f} has no stale version`);
  }
  assert.ok(read('README.md').includes('## Upgrade to v13.14.5'));
});

test('range params: defaults, months back-compat, all/custom', () => {
  assert.deepEqual(parseAnalyticsRangeParams({}),
    { range: '12', months: 12, from: null, to: null });
  assert.deepEqual(parseAnalyticsRangeParams({ months: '6' }),
    { range: '6', months: 6, from: null, to: null });
  // Legacy months values outside 6/12/24 keep working as before.
  assert.deepEqual(parseAnalyticsRangeParams({ months: 3 }),
    { range: '3', months: 3, from: null, to: null });
  assert.deepEqual(parseAnalyticsRangeParams({ range: 'ALL' }),
    { range: 'all', months: null, from: null, to: null });
  assert.deepEqual(
    parseAnalyticsRangeParams({ range: 'custom', from: '2025-01-15', to: '2025-03-10' }),
    { range: 'custom', months: null, from: '2025-01-15', to: '2025-03-10' });
  // Explicit range wins over a stale months value.
  assert.equal(parseAnalyticsRangeParams({ range: '24', months: '6' }).range, '24');
});

test('range params: invalid range/date/from>to are validation errors', () => {
  assert.throws(() => parseAnalyticsRangeParams({ range: '5' }), /Range must be one of/);
  assert.throws(() => parseAnalyticsRangeParams({ range: 'year' }), /Range must be one of/);
  assert.throws(() => parseAnalyticsRangeParams({ months: '0' }), /Months must be between 1 and 60/);
  assert.throws(() => parseAnalyticsRangeParams({ months: 'abc' }), /Months must be between 1 and 60/);
  assert.throws(
    () => parseAnalyticsRangeParams({ range: 'custom', from: '2025-02-30', to: '2025-03-01' }),
    /From date must be a valid date/);
  assert.throws(
    () => parseAnalyticsRangeParams({ range: 'custom', from: '15/01/2025', to: '2025-03-01' }),
    /From date must be a valid date/);
  assert.throws(
    () => parseAnalyticsRangeParams({ range: 'custom', from: '2025-03-10', to: '2025-01-15' }),
    /From date must be on or before To date/);
  assert.throws(() => parseAnalyticsRangeParams({ range: 'custom', from: '2025-01-15' }),
    /Custom range requires both From and To/);
  assert.throws(() => parseAnalyticsRangeParams({ range: 'custom' }),
    /Custom range requires both From and To/);
});

test('resolve: 6/12/24 windows end at the current month', () => {
  const six = resolveAnalyticsRange(parseAnalyticsRangeParams({ range: '6' }),
    { currentMonth: '2026-12' });
  assert.equal(six.range_from, '2026-07-01');
  assert.equal(six.range_to, '2026-12-31');
  assert.equal(six.range_months, 6);
  assert.deepEqual(six.monthKeys,
    ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
  const twelve = resolveAnalyticsRange(parseAnalyticsRangeParams({}),
    { currentMonth: '2026-02' });
  assert.equal(twelve.range_from, '2025-03-01');
  assert.equal(twelve.range_to, '2026-02-28');
  assert.equal(twelve.monthKeys.length, 12);
});

test('resolve: All time is earliest entry month through current month', () => {
  const all = resolveAnalyticsRange(parseAnalyticsRangeParams({ range: 'all' }),
    { currentMonth: '2026-12', earliestMonth: '2024-12' });
  assert.equal(all.range, 'all');
  assert.equal(all.range_months, null);
  assert.equal(all.range_from, '2024-12-01');
  assert.equal(all.range_to, '2026-12-31');
  assert.equal(all.monthKeys.length, 25);
  // No entries yet: just the current month.
  const empty = resolveAnalyticsRange(parseAnalyticsRangeParams({ range: 'all' }),
    { currentMonth: '2026-12', earliestMonth: null });
  assert.deepEqual(empty.monthKeys, ['2026-12']);
  assert.equal(empty.range_from, '2026-12-01');
  assert.equal(
    earliestEntryMonth([{ date: '2025-05-02' }], [{ date: '2024-12-04' }]),
    '2024-12');
  assert.equal(earliestEntryMonth([], []), null);
});

test('resolve: Custom keeps exact inclusive dates, partial months', () => {
  const custom = resolveAnalyticsRange(
    parseAnalyticsRangeParams({ range: 'custom', from: '2025-01-15', to: '2025-03-10' }),
    { currentMonth: '2026-12' });
  assert.equal(custom.range_from, '2025-01-15');
  assert.equal(custom.range_to, '2025-03-10');
  assert.deepEqual(custom.monthKeys, ['2025-01', '2025-02', '2025-03']);
  const win = intersectAnalyticsRange(custom, normalizeFinanceFilter({}));
  assert.equal(dateInAnalyticsWindow('2025-01-14', win), false);
  assert.equal(dateInAnalyticsWindow('2025-01-15', win), true);
  assert.equal(dateInAnalyticsWindow('2025-03-10', win), true);
  assert.equal(dateInAnalyticsWindow('2025-03-11', win), false);
});

test('range intersects the top filter month; empty intersection is empty', () => {
  const custom = resolveAnalyticsRange(
    parseAnalyticsRangeParams({ range: 'custom', from: '2025-01-15', to: '2025-03-10' }),
    { currentMonth: '2026-12' });
  const feb = intersectAnalyticsRange(custom,
    normalizeFinanceFilter({ month: '2025-02' }));
  assert.deepEqual(feb, {
    from: '2025-02-01', to: '2025-02-28', empty: false, monthKeys: ['2025-02'],
  });
  const outside = intersectAnalyticsRange(custom,
    normalizeFinanceFilter({ month: '2024-12' }));
  assert.equal(outside.empty, true);
  assert.deepEqual(outside.monthKeys, []);
  assert.equal(dateInAnalyticsWindow('2024-12-15', outside), false);
  // Non-month dimensions do not narrow the window itself.
  const typed = intersectAnalyticsRange(custom,
    normalizeFinanceFilter({ typeIds: ['1'], accountIds: ['VR'] }));
  assert.equal(typed.from, '2025-01-15');
  assert.equal(typed.to, '2025-03-10');
  // Filtered trend honours an explicit empty month list.
  assert.deepEqual(filteredCumulativeTrend([], [],
    normalizeFinanceFilter({ month: '2024-12' }), new Map(),
    new FxContext('EUR', []), []), []);
});

/*
 * Intersection arithmetic: Custom 15/Jan/2025–10/Mar/2025 plus an
 * account filter. Only entries inside BOTH count; the filtered
 * trend is cumulative from 0 and ends at the filtered net.
 */
const types = [
  { id: 1, name: 'Income', key: 'income' },
  { id: 2, name: 'Expenses', key: 'expenses' },
  { id: 5, name: 'Transfer', key: 'transfer' },
];
const subtypes = [
  { id: 11, type_id: 1, name: 'Fixed', key: 'fixed' },
  { id: 21, type_id: 2, name: 'Needed', key: 'needed' },
  { id: 51, type_id: 5, name: 'Internal Transfer', key: 'internal_transfer' },
];
const categories = [
  { id: 101, name: 'Salary', subtype_id: 11, parent_id: null },
  { id: 201, name: 'Groceries', subtype_id: 21, parent_id: null },
  { id: 501, name: 'Internal Transfer', subtype_id: 51, parent_id: null },
];
const index = financeHierarchyIndex({ types, subtypes, categories });
const tx = (id, date, type_id, subtype_id, category_id, account_id, direction, amount) => ({
  id, date, type_id, subtype_id, category_id, account_id, direction, amount,
  currency: 'EUR',
});
const transactions = [
  tx('before-from', '2025-01-14', 1, 11, 101, 'VR', 'receive', 999),
  tx('on-from', '2025-01-15', 1, 11, 101, 'VR', 'receive', 1000),
  tx('feb-expense', '2025-02-03', 2, 21, 201, 'VR', 'payment', 200),
  tx('other-account', '2025-02-04', 1, 11, 101, 'CASH', 'receive', 777),
  tx('on-to', '2025-03-10', 2, 21, 201, 'VR', 'payment', 50),
  tx('after-to', '2025-03-11', 1, 11, 101, 'VR', 'receive', 555),
];
const transfers = [{
  id: 'in-range', date: '2025-02-05', from_account_id: 'VR',
  to_account_id: 'CASH', category_id: 501, amount: 300, to_amount: 300, fee: 0,
}, {
  id: 'before-range', date: '2025-01-01', from_account_id: 'VR',
  to_account_id: 'CASH', category_id: 501, amount: 900, to_amount: 900, fee: 0,
}];
const accountsById = new Map([
  ['VR', { id: 'VR', currency: 'EUR' }],
  ['CASH', { id: 'CASH', currency: 'EUR' }],
]);

test('custom range ∩ account filter: exact totals, trend from 0', () => {
  const filter = normalizeFinanceFilter({ accountIds: ['VR'] });
  const win = intersectAnalyticsRange(resolveAnalyticsRange(
    parseAnalyticsRangeParams({ range: 'custom', from: '2025-01-15', to: '2025-03-10' }),
    { currentMonth: '2025-03' }), filter);
  const rows = filterFinanceTransactions(transactions, filter, index)
    .filter((r) => dateInAnalyticsWindow(r.date, win));
  const transferRows = filterFinanceTransfers(transfers, filter, index)
    .filter((r) => dateInAnalyticsWindow(r.date, win));
  assert.deepEqual(rows.map((r) => r.id), ['on-from', 'feb-expense', 'on-to']);
  assert.deepEqual(transferRows.map((r) => r.id), ['in-range']);

  const totals = financeTotals(rows, index.typesById, index.subtypesById,
    new FxContext('EUR', []));
  assert.equal(totals.income, 1000);
  assert.equal(totals.expense, 250);
  assert.equal(totals.net, 750);

  // Cumulative filtered net movement from 0 (opening excluded):
  // Jan +1000, Feb -200 expense -300 transfer side, Mar -50.
  const trend = filteredCumulativeTrend(rows, transferRows, filter,
    accountsById, new FxContext('EUR', []), win.monthKeys);
  assert.deepEqual(trend.map((p) => p.balance), [1000, 500, 450]);
});

test('budget overlap uses the exact custom window', () => {
  const endsBeforeFrom = {
    period_type: 'custom', start_date: '2025-01-01', end_date: '2025-01-14',
  };
  const overlapsFrom = {
    period_type: 'custom', start_date: '2025-01-10', end_date: '2025-01-20',
  };
  assert.equal(overlapsPeriod(endsBeforeFrom, '2025-01-15', '2025-03-10', '2025-03-10'), false);
  assert.equal(overlapsPeriod(overlapsFrom, '2025-01-15', '2025-03-10', '2025-03-10'), true);
});

test('api.js: range params, echo, exact budget window, capped trend', () => {
  const api = read('src/api.js');
  for (const needle of [
    'parseAnalyticsRangeParams({',
    "range: query.get('range'), months: query.get('months')",
    "from: query.get('from'), to: query.get('to')",
    'validationError(e.message)',
    'resolveAnalyticsRange(parsedRange',
    'earliestEntryMonth(transactions, transfers)',
    'intersectAnalyticsRange(rangeWindow, filter)',
    'dateInAnalyticsWindow(tx.date, effective)',
    'range: rangeWindow.range',
    'range_from: rangeWindow.range_from',
    'range_to: rangeWindow.range_to',
    'overlapsPeriod(budget, windowStart, windowEnd, ctx.today)',
    'dateInAnalyticsWindow(date, effective)',
    '...(month === ctx.currentMonth ? [ctx.today] : [])',
  ]) assert.ok(api.includes(needle), `api.js: ${needle}`);
});

test('FinanceAnalytics: All time/Custom, DateInput, never disabled', () => {
  const view = read('src/views/FinanceAnalytics.jsx');
  for (const needle of [
    "['6', '6 months'], ['12', '12 months'], ['24', '24 months']",
    "['all', 'All time'], ['custom', 'Custom']",
    'analytics-range-control', 'analytics-custom-range',
    '<DateInput required value={customFrom} max={customTo || undefined}',
    '<DateInput required value={customTo} min={customFrom || undefined}',
    'customFrom > customTo',
    "params.set('from', customFrom)",
    "params.set('to', customTo)",
    'range and the Finance filters intersect',
    'Filtered cumulative net movement',
  ]) assert.ok(view.includes(needle), `FinanceAnalytics.jsx: ${needle}`);
  assert.ok(!view.includes('disabled={filterActive}'),
    'range selector is not disabled by filters');
  assert.ok(!view.includes('selector paused'));
});

test('grouped panels: screen-only hairline layer, formal identity', () => {
  const css = read('src/styles.css');
  const layer = css.slice(css.indexOf('v13.10.0 — grouped stat panels'), css.indexOf('v13.10.1 — modern borderless'));
  assert.ok(layer.includes('@media screen{'));
  assert.ok(!layer.includes('@media print'), 'print/PDF unchanged');
  for (const selector of ['.kpi-grid', '.analytics-kpis', '.mini-stat-row',
    '.shopping-stats', '.dash-trading-stats', '.report-kpis',
    '.report-kpis-trading', '.strip']) {
    assert.ok(layer.includes(selector), selector);
    assert.ok(layer.includes(`${selector}>*`), `${selector} cells`);
  }
  assert.ok(layer.includes('background:var(--surface);gap:0'));assert.ok(layer.includes('border-right:0.5px solid var(--border)'));assert.ok(layer.includes('.grouped-stats'));
  assert.ok(layer.includes('border:0.5px solid var(--border)'));
  assert.ok(layer.includes('border-radius:var(--radius);overflow:hidden'));
  assert.ok(layer.includes(
    'background:var(--surface);border:0;border-radius:0;box-shadow:none'));
  assert.ok(layer.includes('min-width:0'));
  assert.ok(layer.includes(':hover{background:var(--surface-2)}'));
  // Column counts are not restated: responsive rules stay in charge.
  assert.ok(!layer.includes('grid-template-columns'));
  // Large content cards / chart pairs are not grouped.
  for (const left of ['.system-grid', '.plan-card-grid', '.acct-grid',
    '.chart-pair', '.grid-2']) {
    assert.ok(!layer.includes(left), `${left} left as-is`);
  }
  assert.ok(!/linear-gradient|radial-gradient|backdrop-filter/.test(layer));
  // Analytics range control: wrap on phone, 44px targets.
  assert.ok(layer.includes('.analytics-custom-range'));
  assert.ok(layer.includes('.analytics-range button{min-height:44px'));
  assert.ok(layer.includes('@media(max-width:640px)'));
});
