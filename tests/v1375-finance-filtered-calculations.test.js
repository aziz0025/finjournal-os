import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  accountDisplayAmount, accountDisplayTotals, budgetDisplayAmounts,
  debtDisplayAmounts, directionTotalsWithTransfers,
  entryReceivedPaidTotals, filterFinanceTransactions,
  filterFinanceTransfers, filteredCumulativeTrend, filteredEntryMonths,
  financeCalculationScope, financeHierarchyIndex, goalDisplayAmounts,
  normalizeFinanceFilter, typeTotalsWithTransfers,
} from '../src/lib/finance-filter.js';
import {
  FxContext, financeTotals, serializeAccount, serializeBudget,
} from '../src/lib/compute.js';
import { APP_VERSION } from '../src/utils.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('v13.14.5 version in every copy, no stale 13.7.5', () => {
  assert.equal(APP_VERSION, '15.0.2');
  for (const f of ['src/lib/money.js', 'src/lib/compute.js', 'src/utils.js',
    'package.json', 'package-lock.json',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
    assert.ok(!read(f).includes('13.7.5'), `${f} has no stale version`);
  }
});

/*
 * Photo scenario (Dec 2024, VR Bank + Cash selected):
 *   income 1062.16, expenses 20.99, net 1041.17,
 *   one transfer 500 VR Bank -> Cash.
 * Overall balances in the photo were VR Bank -4.50, Cash 925.50,
 * total 921.00. Opening balances below reproduce exactly those
 * overall figures; November entries net to zero and must be excluded
 * by the December filter.
 */
const types = [
  { id: 1, name: 'Income', key: 'income' },
  { id: 2, name: 'Expenses', key: 'expenses' },
  { id: 3, name: 'Saving', key: 'saving' },
  { id: 4, name: 'Debt', key: 'debt' },
  { id: 5, name: 'Transfer', key: 'transfer' },
];
const subtypes = [
  { id: 11, type_id: 1, name: 'Fixed', key: 'fixed' },
  { id: 21, type_id: 2, name: 'Needed', key: 'needed' },
  { id: 31, type_id: 3, name: 'Fixed', key: 'fixed' },
  { id: 41, type_id: 4, name: 'Debt I Owe', key: 'debt_i_owe' },
  { id: 51, type_id: 5, name: 'Internal Transfer', key: 'internal_transfer' },
];
const categories = [
  { id: 101, name: 'Salary', subtype_id: 11, parent_id: null },
  { id: 201, name: 'Groceries', subtype_id: 21, parent_id: null },
  { id: 301, name: 'Goal saving', subtype_id: 31, parent_id: null },
  { id: 401, name: 'Loan', subtype_id: 41, parent_id: null },
  { id: 501, name: 'Internal Transfer', subtype_id: 51, parent_id: null },
];
const index = financeHierarchyIndex({ types, subtypes, categories });
const vr = {
  id: 'VR', name: 'VR Bank', currency: 'EUR', opening_balance: -545.67,
};
const cash = {
  id: 'CASH', name: 'Cash', currency: 'EUR', opening_balance: 425.50,
};
const accounts = [vr, cash];
const accountsById = new Map(accounts.map((a) => [a.id, a]));
const tx = (id, date, type_id, subtype_id, category_id, account_id, direction, amount, extra = {}) => ({
  id, date, type_id, subtype_id, category_id, account_id, direction, amount,
  currency: 'EUR', ...extra,
});
const transactions = [
  tx('dec-income', '2024-12-02', 1, 11, 101, 'VR', 'receive', 1062.16),
  tx('dec-expense', '2024-12-03', 2, 21, 201, 'VR', 'payment', 20.99),
  // Outside the filtered period; net zero overall.
  tx('nov-income', '2024-11-02', 1, 11, 101, 'VR', 'receive', 100),
  tx('nov-expense', '2024-11-03', 2, 21, 201, 'VR', 'payment', 100),
];
const transfers = [
  {
    id: 'dec-transfer', date: '2024-12-04', from_account_id: 'VR',
    to_account_id: 'CASH', category_id: 501, amount: 500, to_amount: 500, fee: 0,
  },
  {
    id: 'nov-transfer-a', date: '2024-11-04', from_account_id: 'CASH',
    to_account_id: 'VR', category_id: 501, amount: 50, to_amount: 50, fee: 0,
  },
  {
    id: 'nov-transfer-b', date: '2024-11-05', from_account_id: 'VR',
    to_account_id: 'CASH', category_id: 501, amount: 50, to_amount: 50, fee: 0,
  },
];
const fx = () => new FxContext('EUR', []);
const photoFilter = normalizeFinanceFilter({
  month: '2024-12', accountIds: ['VR', 'CASH'],
});
const displayFor = (filter, txRows, transferRows) => accounts.map((account) => {
  const overall = serializeAccount(account, transactions, transfers, fx(), '2024-12-31');
  const display = accountDisplayAmount(
    account, overall, txRows, transferRows, accountsById, fx(), filter,
  );
  return { id: account.id, currency: account.currency, ...display };
});

test('photo: Dec 2024 VR+Cash filtered cards 541.17/500.00, total 1041.17', () => {
  assert.equal(financeCalculationScope(photoFilter), 'filtered');
  const filtered = filterFinanceTransactions(transactions, photoFilter, index);
  const filteredTransfers = filterFinanceTransfers(transfers, photoFilter, index);
  assert.deepEqual(filtered.map((r) => r.id), ['dec-income', 'dec-expense']);
  assert.deepEqual(filteredTransfers.map((r) => r.id), ['dec-transfer']);

  const totals = financeTotals(filtered, index.typesById, index.subtypesById, fx());
  assert.equal(totals.income, 1062.16);
  assert.equal(totals.expense, 20.99);
  assert.equal(totals.net, 1041.17);

  const cards = displayFor(photoFilter, filtered, filteredTransfers);
  assert.equal(cards[0].scope, 'filtered');
  assert.equal(cards[0].opening_included, false);
  assert.equal(cards[0].opening_balance_included, null);
  assert.equal(cards[0].display_amount, 541.17); // 1062.16 - 20.99 - 500
  assert.equal(cards[0].display_receive, 1062.16);
  assert.equal(cards[0].display_payment, 520.99);
  assert.equal(cards[1].display_amount, 500.00);
  assert.equal(cards[1].display_receive, 500);
  assert.equal(cards[1].display_payment, 0);

  const total = accountDisplayTotals(cards, photoFilter);
  assert.equal(total.scope, 'filtered');
  assert.equal(total.account_scope, 'selected');
  assert.equal(total.opening_included, false);
  assert.equal(total.total_balance_base, 1041.17);
  assert.deepEqual(total.total_balance_by_currency, { EUR: 1041.17 });

  // Received/Paid include transfer sides and reconcile with the total.
  const receivedPaid = entryReceivedPaidTotals(
    filtered, filteredTransfers, photoFilter, accountsById, fx(),
  );
  assert.equal(receivedPaid.received, 1562.16);
  assert.equal(receivedPaid.paid, 520.99);
  assert.equal(receivedPaid.net, 1041.17);
  assert.equal(receivedPaid.net, total.total_balance_base);
});

test('photo overall figures only when NO filter: opening included', () => {
  const none = normalizeFinanceFilter({});
  assert.equal(financeCalculationScope(none), 'overall');
  const cards = displayFor(none, transactions, transfers);
  assert.equal(cards[0].opening_included, true);
  assert.equal(cards[0].opening_balance_included, -545.67);
  assert.equal(cards[0].display_amount, -4.50);
  assert.equal(cards[1].opening_balance_included, 425.50);
  assert.equal(cards[1].display_amount, 925.50);
  const total = accountDisplayTotals(cards, none);
  assert.equal(total.scope, 'overall');
  assert.equal(total.opening_included, true);
  assert.equal(total.total_balance_base, 921.00);
  assert.deepEqual(total.total_balance_by_currency, { EUR: 921 });
});

test('any single filter dimension switches to filtered-only amounts', () => {
  const cases = [
    // [filter, VR display, Cash display, total]
    [{ month: '2024-12' }, 541.17, 500, 1041.17],
    [{ accountIds: ['VR'] }, 541.17, 500, 541.17], // only VR listed in total
    [{ typeIds: [2] }, -120.99, 0, -120.99], // transfers gated out
    [{ subtypeIds: [21] }, -120.99, 0, -120.99],
    [{ categoryIds: [201] }, -120.99, 0, -120.99],
    [{ month: '2024-12', typeIds: [1] }, 1062.16, 0, 1062.16],
    [{ month: '2024-12', categoryIds: [501] }, -500, 500, 0],
  ];
  for (const [raw, vrAmount, cashAmount, totalAmount] of cases) {
    const filter = normalizeFinanceFilter(raw);
    const filtered = filterFinanceTransactions(transactions, filter, index);
    const filteredTransfers = filterFinanceTransfers(transfers, filter, index);
    const cards = displayFor(filter, filtered, filteredTransfers);
    assert.equal(cards[0].display_amount, vrAmount, JSON.stringify(raw));
    assert.equal(cards[1].display_amount, cashAmount, JSON.stringify(raw));
    assert.equal(cards[0].opening_included, false, JSON.stringify(raw));
    assert.equal(
      accountDisplayTotals(cards, filter).total_balance_base,
      totalAmount, JSON.stringify(raw),
    );
    const receivedPaid = entryReceivedPaidTotals(
      filtered, filteredTransfers, filter, accountsById, fx(),
    );
    assert.equal(receivedPaid.net, totalAmount, `reconcile ${JSON.stringify(raw)}`);
  }
});

test('types/direction/calendar/analytics amounts are filtered-only', () => {
  const filtered = filterFinanceTransactions(transactions, photoFilter, index);
  const filteredTransfers = filterFinanceTransfers(transfers, photoFilter, index);
  const { by_type: byType } = typeTotalsWithTransfers(
    filtered, filteredTransfers, photoFilter, index, accountsById, fx(),
  );
  const row = (name) => byType.find((r) => r.name === name);
  assert.equal(row('Income').net, 1062.16);
  assert.equal(row('Expenses').net, -20.99);
  assert.equal(row('Transfer').receive, 500);
  assert.equal(row('Transfer').payment, 500);
  assert.equal(row('Transfer').net, 0);

  const direction = directionTotalsWithTransfers(
    filtered, filteredTransfers, photoFilter, accountsById, fx(),
  );
  assert.equal(direction.find((r) => r.direction === 'receive').amount, 1562.16);
  assert.equal(direction.find((r) => r.direction === 'payment').amount, 520.99);

  // Calendar day (2024-12-04 transfer day) net movement, side-aware.
  const day = entryReceivedPaidTotals(
    [], filteredTransfers, photoFilter, accountsById, fx(),
  );
  assert.equal(day.received, 500);
  assert.equal(day.paid, 500);
  assert.equal(day.net, 0);
  const vrOnly = normalizeFinanceFilter({ month: '2024-12', accountIds: ['VR'] });
  assert.equal(entryReceivedPaidTotals(
    [], filteredTransfers, vrOnly, accountsById, fx(),
  ).net, -500);

  // Analytics filtered trend: cumulative from 0, final = filtered total.
  assert.deepEqual(filteredEntryMonths(filtered, filteredTransfers, photoFilter),
    ['2024-12']);
  const trend = filteredCumulativeTrend(
    filtered, filteredTransfers, photoFilter, accountsById, fx(),
  );
  assert.deepEqual(trend, [{
    month: '2024-12', net_movement: 1041.17,
    cumulative_net_movement: 1041.17, balance: 1041.17, balance_base: 1041.17,
  }]);
  // No period: continuous months containing filtered entries only.
  const decJan = [
    tx('jan', '2025-01-05', 1, 11, 101, 'VR', 'receive', 10),
    ...filtered,
  ];
  assert.deepEqual(
    filteredEntryMonths(decJan, [], normalizeFinanceFilter({ typeIds: [1] })),
    ['2024-12', '2025-01'],
  );
});

test('budgets/goals/debts: filtered display, no true progress/remaining', () => {
  const marchTx = [
    tx('g1', '2026-03-04', 3, 31, 301, 'VR', 'payment', 200, { goal_id: 'goal1' }),
    tx('g2', '2026-03-05', 3, 31, 301, 'VR', 'receive', 30, { goal_id: 'goal1' }),
    tx('d1', '2026-03-06', 4, 41, 401, 'VR', 'receive', 500, { debt_id: 'debt1' }),
    tx('d2', '2026-03-07', 4, 41, 401, 'VR', 'payment', 100, { debt_id: 'debt1' }),
    tx('e1', '2026-03-08', 2, 21, 201, 'VR', 'payment', 70),
  ];
  const march = normalizeFinanceFilter({ month: '2026-03' });

  const goal = {
    id: 'goal1', target_amount: 1000, current_amount: 900, currency: 'EUR',
  };
  const goalFiltered = goalDisplayAmounts(goal, marchTx, index, fx(), march);
  assert.equal(goalFiltered.display_amount, 170);
  assert.equal(goalFiltered.display_progress_percent, 17);
  assert.equal(goalFiltered.display_remaining, 830);
  const goalOverall = goalDisplayAmounts(
    goal, marchTx, index, fx(), normalizeFinanceFilter({}),
  );
  assert.equal(goalOverall.display_amount, 900);
  assert.equal(goalOverall.display_progress_percent, 90);
  assert.equal(goalOverall.display_remaining, 100);

  const debt = {
    id: 'debt1', direction: 'owed_by_me', amount: 500,
    paid_amount: 450, currency: 'EUR', account_id: 'VR',
  };
  const debtFiltered = debtDisplayAmounts(debt, marchTx, index, fx(), march);
  assert.equal(debtFiltered.display_received, 500);
  assert.equal(debtFiltered.display_paid, 100);
  assert.equal(debtFiltered.display_net, 400);
  assert.equal(debtFiltered.display_amount, null);
  assert.equal(debtFiltered.display_remaining, null);
  assert.equal(debtFiltered.display_progress_percent, null);
  const debtOverall = debtDisplayAmounts(
    debt, marchTx, index, fx(), normalizeFinanceFilter({}),
  );
  assert.equal(debtOverall.display_amount, 500);
  assert.equal(debtOverall.display_paid_amount, 450);
  assert.equal(debtOverall.display_remaining, 50);
  assert.equal(debtOverall.display_progress_percent, 90);

  const context = {
    typesById: index.typesById, subtypesById: index.subtypesById,
    categoriesById: index.categoriesById, categories,
    transactions: marchTx, trades: [],
  };
  const budget = {
    id: 'b1', kind: 'expense', period_type: 'month', month: '2026-03',
    planned_amount: 100, currency: 'EUR', account_id: null,
    category_id: null, type_id: null, subtype_id: null,
  };
  const payload = serializeBudget(budget, context, fx(), '2026-03-31');
  const budgetFiltered = budgetDisplayAmounts(payload, march);
  assert.equal(budgetFiltered.display_actual, 70);
  assert.equal(budgetFiltered.display_progress_percent, 70);
  assert.equal(budgetFiltered.display_remaining, 30);

  // Trading PnL never enters a filtered Finance budget actual.
  const tradingPayload = {
    kind: 'trading', planned_base: 1000, actual_amount: 250,
    status: 'on_track', alerts: ['x'],
  };
  const tradingFiltered = budgetDisplayAmounts(tradingPayload, march);
  assert.equal(tradingFiltered.trading_excluded, true);
  assert.equal(tradingFiltered.display_actual, 0);
  assert.equal(tradingFiltered.display_progress_percent, 0);
  assert.equal(tradingFiltered.display_remaining, 1000);
  assert.deepEqual(tradingFiltered.display_alerts, []);
  const tradingOverall = budgetDisplayAmounts(
    tradingPayload, normalizeFinanceFilter({}),
  );
  assert.equal(tradingOverall.display_actual, 250);
});

test('FX: filtered base total excludes missing-rate entries, never 1:1', () => {
  const usd = {
    id: 'USD1', name: 'USD wallet', currency: 'USD', opening_balance: 1000,
  };
  const usdAccountsById = new Map([[usd.id, usd], ...accountsById]);
  const rows = [{
    id: 'u1', date: '2024-12-02', type_id: 1, subtype_id: 11,
    category_id: 101, account_id: 'USD1', direction: 'receive',
    amount: 100, currency: 'USD',
  }];
  const filter = normalizeFinanceFilter({ month: '2024-12', accountIds: ['USD1'] });
  const overall = serializeAccount(usd, rows, [], fx(), '2024-12-31');
  const display = accountDisplayAmount(
    usd, overall, rows, [], usdAccountsById, fx(), filter,
  );
  assert.equal(display.display_amount, 100); // own currency, opening excluded
  assert.equal(display.display_amount_base, 0); // excluded, not converted 1:1
  assert.deepEqual(display.fx_excluded_currencies, ['USD']);
  const total = accountDisplayTotals(
    [{ id: usd.id, currency: 'USD', ...display }], filter,
  );
  assert.equal(total.total_balance_base, 0);
  assert.deepEqual(total.total_balance_by_currency, { USD: 100 });
  assert.deepEqual(total.fx_excluded_currencies, ['USD']);
});

test('wiring: Finance displays filtered-only, Dashboard stays overall', () => {
  const api = read('src/api.js');
  for (const needle of [
    'accountDisplayAmount', 'accountDisplayTotals', 'goalDisplayAmounts',
    'debtDisplayAmounts', 'budgetDisplayAmounts', 'filteredCumulativeTrend',
    'entryReceivedPaidTotals', 'directionTotalsWithTransfers',
    'overall_total_balance_base', 'calculation_scope',
    'trades: filterActive ? [] : budgetCtx.trades',
  ]) assert.ok(api.includes(needle), `api.js: ${needle}`);

  const finance = read('src/views/Finance.jsx');
  for (const needle of [
    'Filtered net movement', 'Opening balance excluded while filters are active',
    'opening balance included', 'Filtered contribution',
    'Filtered received', 'Filtered actual', 'filtered remaining vs planned',
    'display_amount', 'display_progress_percent', 'net_movement',
  ]) assert.ok(finance.includes(needle), `Finance.jsx: ${needle}`);
  for (const banned of [
    'Overall balance — not period-filtered',
    'true overall balance (not period-filtered)',
    'Target and saved-so-far are the true overall figures',
    'Amount, paid and remaining are the true overall figures',
    'transfers excluded',
  ]) assert.ok(!finance.includes(banned), `Finance.jsx must not say: ${banned}`);

  const analytics = read('src/views/FinanceAnalytics.jsx');
  for (const needle of [
    'Filtered cumulative net movement', 'Filtered total balance',
    'All time', 'display_actual',
  ]) assert.ok(analytics.includes(needle), `FinanceAnalytics.jsx: ${needle}`);
  assert.ok(!analytics.includes('True overall balance, not period-filtered'));

  const dashboard = read('src/views/Dashboard.jsx');
  assert.ok(dashboard.includes('overall_total_balance_base'));
  assert.ok(dashboard.includes('overall_total_balance_by_currency'));

  const helper = read('src/lib/finance-filter.js');
  for (const needle of [
    '1062.16', '541.17', '1041.17', '-4.50', '925.50', '921.00',
    'mixed into a filtered Finance figure',
  ]) assert.ok(helper.includes(needle), `helper doc: ${needle}`);
});
