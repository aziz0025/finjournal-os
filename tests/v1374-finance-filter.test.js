import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  accountFilteredMovement, budgetMatchesFinanceFilter,
  debtFilteredMovement, debtMatchesFinanceFilter,
  filterFinanceTransactions, filterFinanceTransfers,
  financeFilterCount, financeFilterFromQuery, financeHierarchyIndex,
  goalFilteredContribution, goalMatchesFinanceFilter,
  normalizeFinanceFilter, receivedPaidTotals, selectedAccountTotals,
  transferBaseMovement, transferCategoryRows, typeTotalsWithTransfers,
} from '../src/lib/finance-filter.js';
import {
  FxContext, financeTotals, serializeAccount, serializeBudget,
} from '../src/lib/compute.js';
import { APP_VERSION } from '../src/utils.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('v13.14.5 version in every copy, no stale 13.7.5', () => {
  assert.equal(APP_VERSION, '15.1.0');
  for (const f of ['src/lib/money.js', 'src/lib/compute.js', 'src/utils.js',
    'package.json', 'package-lock.json',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
    assert.ok(!read(f).includes('13.7.5'), `${f} has no stale version`);
  }
});

/* Fixture: March 2026 (+ one February income/transfer), EUR base. */
const types = [
  { id: 1, name: 'Income', key: 'income' },
  { id: 2, name: 'Expenses', key: 'expenses' },
  { id: 3, name: 'Saving', key: 'saving' },
  { id: 4, name: 'Debt', key: 'debt' },
  { id: 5, name: 'Transfer', key: 'transfer' },
];
const subtypes = [
  { id: 11, type_id: 1, name: 'Fixed', key: 'fixed' },
  { id: 12, type_id: 1, name: 'Variable', key: 'variable' },
  { id: 21, type_id: 2, name: 'Needed', key: 'needed' },
  { id: 22, type_id: 2, name: 'Wanted', key: 'wanted' },
  { id: 31, type_id: 3, name: 'Fixed', key: 'fixed' },
  { id: 32, type_id: 3, name: 'Variable', key: 'variable' },
  { id: 41, type_id: 4, name: 'Debt I Owe', key: 'debt_i_owe' },
  { id: 42, type_id: 4, name: 'Debt Owed To Me', key: 'debt_owed_to_me' },
  { id: 51, type_id: 5, name: 'Internal Transfer', key: 'internal_transfer' },
];
const categories = [
  { id: 101, name: 'Salary', subtype_id: 11, parent_id: null },
  { id: 201, name: 'Groceries', subtype_id: 21, parent_id: null },
  { id: 202, name: 'Groceries — Market', subtype_id: 21, parent_id: 201 },
  { id: 203, name: 'Rent', subtype_id: 21, parent_id: null },
  { id: 301, name: 'Goal saving', subtype_id: 31, parent_id: null },
  { id: 401, name: 'Loan', subtype_id: 41, parent_id: null },
  { id: 501, name: 'Internal Transfer', subtype_id: 51, parent_id: null },
];
const index = financeHierarchyIndex({ types, subtypes, categories });
const vr = { id: 'A', name: 'VR Bank', currency: 'EUR', opening_balance: 1000 };
const cash = { id: 'B', name: 'Cash', currency: 'EUR', opening_balance: 100 };
const accountsById = new Map([[vr.id, vr], [cash.id, cash]]);
const tx = (id, date, type_id, subtype_id, category_id, account_id, direction, amount, extra = {}) => ({
  id, date, type_id, subtype_id, category_id, account_id, direction, amount,
  currency: 'EUR', ...extra,
});
const transactions = [
  tx('t1', '2026-03-01', 1, 11, 101, 'A', 'receive', 3000),
  tx('t2', '2026-03-02', 2, 21, 202, 'A', 'payment', 50),
  tx('t3', '2026-03-03', 2, 22, null, 'B', 'payment', 20),
  tx('t4', '2026-03-04', 3, 31, 301, 'A', 'payment', 200, { goal_id: 'g1' }),
  tx('t5', '2026-03-05', 3, 32, null, 'A', 'receive', 30, { goal_id: 'g1' }),
  tx('t6', '2026-03-06', 4, 41, 401, 'A', 'receive', 500, { debt_id: 'd1', debt_event: 'opening' }),
  tx('t7', '2026-03-07', 4, 41, 401, 'A', 'payment', 100, { debt_id: 'd1', debt_event: 'settlement' }),
  tx('t8', '2026-02-15', 1, 11, 101, 'A', 'receive', 1000),
  tx('t9', '2026-03-08', 2, 21, 203, 'B', 'payment', 700),
];
const transfers = [
  { id: 'x1', date: '2026-03-10', from_account_id: 'A', to_account_id: 'B', category_id: 501, amount: 400, to_amount: 400, fee: 5 },
  { id: 'x2', date: '2026-03-11', from_account_id: 'B', to_account_id: 'A', category_id: null, amount: 100, to_amount: 100, fee: 0 },
  { id: 'x3', date: '2026-02-10', from_account_id: 'A', to_account_id: 'B', category_id: 501, amount: 999, to_amount: 999, fee: 0 },
];
const fx = () => new FxContext('EUR', []);
const ids = (rows) => rows.map((r) => r.id);
const march = normalizeFinanceFilter({ month: '2026-03' });

test('default is no filtering; query parsing merges every dimension', () => {
  const none = normalizeFinanceFilter({});
  assert.deepEqual(none, {
    month: null, typeIds: [], subtypeIds: [], categoryIds: [], accountIds: [],
  });
  assert.equal(financeFilterCount(none), 0);
  assert.equal(filterFinanceTransactions(transactions, none, index).length, 9);
  assert.equal(filterFinanceTransfers(transfers, none, index).length, 3);
  const parsed = financeFilterFromQuery(new URLSearchParams(
    'month=2026-03&type_ids=2,5&subtype_ids=21&category_ids=201&account_ids=B',
  ));
  assert.deepEqual(parsed, {
    month: '2026-03', typeIds: ['2', '5'], subtypeIds: ['21'],
    categoryIds: ['201'], accountIds: ['B'],
  });
  assert.equal(financeFilterCount(parsed), 6);
});

test('transactions match period/type/subtype/category/account exactly (AND)', () => {
  assert.deepEqual(ids(filterFinanceTransactions(transactions, march, index)),
    ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't9']);
  assert.deepEqual(ids(filterFinanceTransactions(transactions,
    { month: '2026-03', typeIds: [2] }, index)), ['t2', 't3', 't9']);
  assert.deepEqual(ids(filterFinanceTransactions(transactions,
    { month: '2026-03', subtypeIds: [21] }, index)), ['t2', 't9']);
  // Selected parent category matches its descendant category.
  assert.deepEqual(ids(filterFinanceTransactions(transactions,
    { month: '2026-03', categoryIds: [201] }, index)), ['t2']);
  assert.deepEqual(ids(filterFinanceTransactions(transactions,
    { month: '2026-03', accountIds: ['B'] }, index)), ['t3', 't9']);
  assert.deepEqual(ids(filterFinanceTransactions(transactions,
    { month: '2026-03', typeIds: [2], categoryIds: [203], accountIds: ['B'] }, index)), ['t9']);
  // Uncategorized never matches a category filter.
  assert.deepEqual(ids(filterFinanceTransactions(transactions,
    { categoryIds: [101, 201, 203, 301, 401] }, index)),
    ['t1', 't2', 't4', 't6', 't7', 't8', 't9']);
});

test('transfers: period + either-side account + category, type/subtype gate', () => {
  assert.deepEqual(ids(filterFinanceTransfers(transfers, march, index)), ['x1', 'x2']);
  assert.deepEqual(ids(filterFinanceTransfers(transfers,
    { month: '2026-03', typeIds: [1] }, index)), []);
  assert.deepEqual(ids(filterFinanceTransfers(transfers,
    { month: '2026-03', typeIds: [1, 5] }, index)), ['x1', 'x2']);
  assert.deepEqual(ids(filterFinanceTransfers(transfers,
    { month: '2026-03', subtypeIds: [51] }, index)), ['x1', 'x2']);
  assert.deepEqual(ids(filterFinanceTransfers(transfers,
    { month: '2026-03', subtypeIds: [11, 21] }, index)), []);
  assert.deepEqual(ids(filterFinanceTransfers(transfers,
    { month: '2026-03', categoryIds: [501] }, index)), ['x1']);
  // Either side selected includes the transfer.
  assert.deepEqual(ids(filterFinanceTransfers(transfers,
    { month: '2026-03', accountIds: ['B'] }, index)), ['x1', 'x2']);
  assert.deepEqual(ids(filterFinanceTransfers(transfers,
    { month: '2026-02', accountIds: ['B'] }, index)), ['x3']);
});

test('KPI totals from filtered transactions; transfers never double-count', () => {
  const filtered = filterFinanceTransactions(transactions, march, index);
  const totals = financeTotals(filtered, index.typesById, index.subtypesById, fx());
  assert.equal(totals.income, 3000);
  assert.equal(totals.expense, 770);
  assert.equal(totals.net, 2230);
  assert.equal(totals.saving, 170);
  assert.equal(totals.debt_received, 500);
  assert.equal(totals.debt_paid, 100);
  assert.deepEqual(receivedPaidTotals(filtered, fx()), {
    received: 3530, paid: 1070, net: 2460, count: 8, fx_excluded_count: 0,
    fx_excluded_currencies: [],
  });
  const marchTransfers = filterFinanceTransfers(transfers, march, index);
  // Both sides: net is only the 5 fee.
  assert.deepEqual(transferBaseMovement(marchTransfers, march, accountsById, fx()), {
    count: 2, receive: 500, payment: 505, net: -5, gross: 1005, fx_excluded_count: 0,
    fx_excluded_currencies: [],
  });
  // One selected account: only that side contributes.
  const onlyB = normalizeFinanceFilter({ month: '2026-03', accountIds: ['B'] });
  assert.deepEqual(transferBaseMovement(marchTransfers, onlyB, accountsById, fx()), {
    count: 2, receive: 400, payment: 100, net: 300, gross: 500, fx_excluded_count: 0,
    fx_excluded_currencies: [],
  });
  const onlyA = normalizeFinanceFilter({ month: '2026-03', accountIds: ['A'] });
  assert.deepEqual(transferBaseMovement(marchTransfers, onlyA, accountsById, fx()), {
    count: 2, receive: 100, payment: 405, net: -305, gross: 505, fx_excluded_count: 0,
    fx_excluded_currencies: [],
  });
});

test('accounts: overall balance helper, filtered movement, overall total', () => {
  const filtered = filterFinanceTransactions(transactions, march, index);
  const marchTransfers = filterFinanceTransfers(transfers, march, index);
  assert.deepEqual(accountFilteredMovement(vr, filtered, marchTransfers, accountsById, fx()), {
    receive: 3630, payment: 755, net: 2875,
    receive_base: 3630, payment_base: 755, net_base: 2875,
    count: 8, fx_excluded_count: 0, fx_excluded_currencies: [],
  });
  assert.deepEqual(accountFilteredMovement(cash, filtered, marchTransfers, accountsById, fx()), {
    receive: 400, payment: 820, net: -420,
    receive_base: 400, payment_base: 820, net_base: -420,
    count: 4, fx_excluded_count: 0, fx_excluded_currencies: [],
  });
  const payloads = [vr, cash].map((a) => serializeAccount(
    a, transactions, transfers, fx(), '2026-03-31',
  ));
  assert.equal(payloads[0].balance, 3876);
  assert.equal(payloads[1].balance, 679); // fee leaves the system
  const selected = selectedAccountTotals(payloads,
    { month: '2026-03', typeIds: [2], accountIds: ['A'] });
  assert.equal(selected.scope, 'selected');
  assert.equal(selected.total_balance_base, 3876);
  assert.deepEqual(selected.total_balance_by_currency, { EUR: 3876 });
  const all = selectedAccountTotals(payloads, march);
  assert.equal(all.scope, 'all');
  assert.equal(all.total_balance_base, 4555);
});

test('types tab totals include the Transfer row, side-aware by account', () => {
  const filtered = filterFinanceTransactions(transactions, march, index);
  const marchTransfers = filterFinanceTransfers(transfers, march, index);
  const { by_type: byType, by_subtype: bySubtype } = typeTotalsWithTransfers(
    filtered, marchTransfers, march, index, accountsById, fx(),
  );
  const row = (rows, name) => rows.find((r) => r.name === name);
  assert.deepEqual(
    (({ receive, payment, net, total, count, transactions_count, transfers_count }) => (
      { receive, payment, net, total, count, transactions_count, transfers_count }))(row(byType, 'Income')),
    { receive: 3000, payment: 0, net: 3000, total: 3000, count: 1, transactions_count: 1, transfers_count: 0 },
  );
  assert.equal(row(byType, 'Expenses').payment, 770);
  assert.equal(row(byType, 'Expenses').net, -770);
  assert.equal(row(byType, 'Saving').net, -170);
  assert.equal(row(byType, 'Debt').net, 400);
  assert.deepEqual(
    (({ receive, payment, net, total, count, transfers_count }) => (
      { receive, payment, net, total, count, transfers_count }))(row(byType, 'Transfer')),
    { receive: 500, payment: 505, net: -5, total: 1005, count: 2, transfers_count: 2 },
  );
  assert.equal(row(bySubtype, 'Internal Transfer').net, -5);
  assert.equal(row(bySubtype, 'Needed').payment, 750);

  const onlyB = normalizeFinanceFilter({ month: '2026-03', accountIds: ['B'] });
  const bTotals = typeTotalsWithTransfers(
    filterFinanceTransactions(transactions, onlyB, index),
    filterFinanceTransfers(transfers, onlyB, index),
    onlyB, index, accountsById, fx(),
  );
  assert.equal(row(bTotals.by_type, 'Transfer').receive, 400);
  assert.equal(row(bTotals.by_type, 'Transfer').payment, 100);
  assert.equal(row(bTotals.by_type, 'Transfer').net, 300);
  assert.equal(row(bTotals.by_type, 'Expenses').payment, 720);

  const catRows = transferCategoryRows(marchTransfers, march, index, accountsById, fx());
  assert.equal(catRows.length, 2);
  const internal = catRows.find((r) => r.category_id === 501);
  assert.equal(internal.receive, 400);
  assert.equal(internal.payment, 405);
  assert.equal(internal.amount, 405);
});

const budgetContext = (rows) => ({
  typesById: index.typesById, subtypesById: index.subtypesById,
  categoriesById: index.categoriesById, categories, transactions: rows, trades: [],
});

test('budgets: overlap + scope (unscoped shown), actual from filtered tx only', () => {
  const today = '2026-03-31';
  const unscoped = {
    id: 'b1', kind: 'expense', period_type: 'month', month: '2026-03',
    planned_amount: 1000, currency: 'EUR', account_id: null, category_id: null,
    type_id: null, subtype_id: null,
  };
  const scoped = {
    id: 'b2', kind: 'category', period_type: 'month', month: '2026-03',
    planned_amount: 300, currency: 'EUR', account_id: 'A', category_id: 201,
    type_id: null, subtype_id: null,
  };
  const yearlyIncome = {
    id: 'b3', kind: 'income', period_type: 'year', year: 2026, month: '2026-01',
    planned_amount: 50000, currency: 'EUR', account_id: null, category_id: null,
    type_id: null, subtype_id: null,
  };
  const customSaving = {
    id: 'b4', kind: 'saving', period_type: 'custom',
    start_date: '2026-02-15', end_date: '2026-03-15', month: '2026-02',
    planned_amount: 500, currency: 'EUR', account_id: null, category_id: null,
    type_id: null, subtype_id: null, goal_id: 'g1',
  };
  assert.equal(budgetMatchesFinanceFilter(unscoped, march, index, today), true);
  assert.equal(budgetMatchesFinanceFilter(unscoped, { month: '2026-02' }, index, today), false);
  assert.equal(budgetMatchesFinanceFilter(unscoped, {}, index, today), true);
  // Implied type: an expense budget hides under an Income-only filter.
  assert.equal(budgetMatchesFinanceFilter(unscoped,
    { month: '2026-03', typeIds: [1] }, index, today), false);
  // Unscoped matches any category/account selection.
  assert.equal(budgetMatchesFinanceFilter(unscoped,
    { month: '2026-03', categoryIds: [201], accountIds: ['B'] }, index, today), true);
  // Scoped: ancestor category scope matches descendant selection.
  assert.equal(budgetMatchesFinanceFilter(scoped,
    { month: '2026-03', categoryIds: [202] }, index, today), true);
  assert.equal(budgetMatchesFinanceFilter(scoped,
    { month: '2026-03', categoryIds: [203] }, index, today), false);
  assert.equal(budgetMatchesFinanceFilter(scoped,
    { month: '2026-03', accountIds: ['B'] }, index, today), false);
  assert.equal(budgetMatchesFinanceFilter(yearlyIncome, march, index, today), true);
  assert.equal(budgetMatchesFinanceFilter(yearlyIncome,
    { month: '2026-03', typeIds: [2] }, index, today), false);
  assert.equal(budgetMatchesFinanceFilter(customSaving, march, index, today), true);
  assert.equal(budgetMatchesFinanceFilter(customSaving,
    { month: '2026-04' }, index, today), false);

  const marchTx = filterFinanceTransactions(transactions, march, index);
  assert.equal(serializeBudget(unscoped, budgetContext(marchTx), fx(), today).actual_amount, 770);
  const groceriesOnly = filterFinanceTransactions(transactions,
    { month: '2026-03', categoryIds: [201] }, index);
  assert.equal(serializeBudget(unscoped, budgetContext(groceriesOnly), fx(), today).actual_amount, 50);
  assert.equal(serializeBudget(scoped, budgetContext(groceriesOnly), fx(), today).actual_amount, 50);
  const accountB = filterFinanceTransactions(transactions,
    { month: '2026-03', accountIds: ['B'] }, index);
  assert.equal(serializeBudget(unscoped, budgetContext(accountB), fx(), today).actual_amount, 720);
});

test('goals: Saving gate, filtered contribution', () => {
  const goal = {
    id: 'g1', name: 'Emergency', target_amount: 1000, current_amount: 500,
    currency: 'EUR', account_id: null,
  };
  assert.equal(goalMatchesFinanceFilter(goal, { typeIds: [1] }, index), false);
  assert.equal(goalMatchesFinanceFilter(goal, { typeIds: [3] }, index), true);
  assert.equal(goalMatchesFinanceFilter(goal, { subtypeIds: [31] }, index), true);
  assert.equal(goalMatchesFinanceFilter(goal, { subtypeIds: [21] }, index), false);
  assert.equal(goalMatchesFinanceFilter(goal, { categoryIds: [201] }, index), true);
  assert.equal(goalMatchesFinanceFilter(goal, { accountIds: ['B'] }, index), true);
  assert.equal(goalMatchesFinanceFilter({ ...goal, account_id: 'A' },
    { accountIds: ['B'] }, index), false);

  const marchTx = filterFinanceTransactions(transactions, march, index);
  assert.deepEqual(goalFilteredContribution(goal, marchTx, index, fx()), {
    contribution: 170, contribution_base: 170, count: 2, fx_excluded_count: 0,
  });
  const accountB = filterFinanceTransactions(transactions,
    { month: '2026-03', accountIds: ['B'] }, index);
  assert.equal(goalFilteredContribution(goal, accountB, index, fx()).contribution, 0);
  const goalCat = filterFinanceTransactions(transactions,
    { month: '2026-03', categoryIds: [301] }, index);
  assert.deepEqual(goalFilteredContribution(goal, goalCat, index, fx()), {
    contribution: 200, contribution_base: 200, count: 1, fx_excluded_count: 0,
  });
});

test('debts: account/type/subtype gate, filtered movement', () => {
  const debt = {
    id: 'd1', name: 'Loan', direction: 'owed_by_me', amount: 500,
    paid_amount: 100, currency: 'EUR', account_id: 'A',
  };
  assert.equal(debtMatchesFinanceFilter(debt, { accountIds: ['B'] }, index), false);
  assert.equal(debtMatchesFinanceFilter(debt, { accountIds: ['A'] }, index), true);
  assert.equal(debtMatchesFinanceFilter(debt, { typeIds: [1] }, index), false);
  assert.equal(debtMatchesFinanceFilter(debt, { subtypeIds: [41] }, index), true);
  assert.equal(debtMatchesFinanceFilter(debt, { subtypeIds: [42] }, index), false);
  assert.equal(debtMatchesFinanceFilter(debt, { categoryIds: [201] }, index), true);
  // Record-only debt (no account) shows under any account selection.
  assert.equal(debtMatchesFinanceFilter(
    { ...debt, id: 'd2', direction: 'owed_to_me', account_id: null },
    { accountIds: ['B'] }, index), true);

  const marchTx = filterFinanceTransactions(transactions, march, index);
  assert.deepEqual(debtFilteredMovement(debt, marchTx, index, fx()), {
    received: 500, paid: 100, net: 400, gross: 600,
    received_base: 500, paid_base: 100, net_base: 400,
    count: 2, fx_excluded_count: 0,
  });
  const febTx = filterFinanceTransactions(transactions, { month: '2026-02' }, index);
  assert.equal(debtFilteredMovement(debt, febTx, index, fx()).count, 0);
  const loanCat = filterFinanceTransactions(transactions,
    { month: '2026-03', categoryIds: [401] }, index);
  assert.equal(debtFilteredMovement(debt, loanCat, index, fx()).net, 400);
});

test('FX: missing rate excluded from base totals, dated rate converts', () => {
  const usdTx = [{
    id: 'u1', date: '2026-03-02', type_id: 1, subtype_id: 11, category_id: 101,
    account_id: 'A', direction: 'receive', amount: 100, currency: 'USD',
  }];
  assert.deepEqual(receivedPaidTotals(usdTx, fx()), {
    received: 0, paid: 0, net: 0, count: 1, fx_excluded_count: 1,
    fx_excluded_currencies: ['USD'],
  });
  const withRate = new FxContext('EUR', [
    { currency: 'USD', base_currency: 'EUR', rate: 2, date: '2026-03-01' },
  ]);
  assert.equal(receivedPaidTotals(usdTx, withRate).received, 50);
});

test('wiring: adapter and UI apply the same filter everywhere', () => {
  const api = read('src/api.js');
  for (const needle of [
    'parseFinanceFilter', "ids('category_ids', 'category_id')",
    "ids('account_ids', 'account_id')", 'filterFinanceTransactions',
    'filterFinanceTransfers', 'cashflow_filtered', 'goals_filtered',
    'debts_filtered', 'budgetMatchesFinanceFilter',
    'accountDisplayAmount', 'accountDisplayTotals', 'overallAccountTotals',
    'typeTotalsWithTransfers', 'transferCategoryRows',
    'entryReceivedPaidTotals', 'filteredCumulativeTrend',
  ]) assert.ok(api.includes(needle), `api.js: ${needle}`);
  const finance = read('src/views/Finance.jsx');
  for (const needle of [
    "'category', 'Category'", "'account', 'Account'", 'Clear all filters',
    'categoryIds', 'accountIds', 'TypesTab', 'filtered_movement',
    'filtered_contribution', 'Selected accounts',
    'Filtered net movement', 'opening balance included',
    'filterQuery={filterQuery}',
  ]) assert.ok(finance.includes(needle), `Finance.jsx: ${needle}`);
  const analytics = read('src/views/FinanceAnalytics.jsx');
  for (const needle of [
    'filterQuery', 'periodMonth', 'All time', 'Custom',
    'Filtered cumulative net movement', 'transfer_net',
  ]) assert.ok(analytics.includes(needle), `FinanceAnalytics.jsx: ${needle}`);
  const helper = read('src/lib/finance-filter.js');
  for (const needle of [
    'NEVER income or expenses', 'filtered net movement',
    'mixed into a filtered Finance figure', 'side-aware',
  ]) assert.ok(helper.toLowerCase().includes(needle.toLowerCase()), `helper doc: ${needle}`);
});
