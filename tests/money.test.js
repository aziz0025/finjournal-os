import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  convert, convertToBase, accountBalance, monthlyFinance, debtChartRow,
  tradeAnalytics, actualForRecord, entryHours, budgetStatus,
} from '../src/lib/money.js';

// Convention: 1 base = rate quote. 1 EUR = 1.0867 USD; 1 EUR = 75.5 AFN.
const rates = [
  { base_currency: 'EUR', quote_currency: 'USD', rate: 1.0867, rate_date: '2026-12-01' },
  { base_currency: 'EUR', quote_currency: 'USD', rate: 1.10, rate_date: '2026-12-10' },
  { base_currency: 'EUR', quote_currency: 'AFN', rate: 75.5, rate_date: '2026-12-01' },
];

test('FX: direct, inverse, dated selection, fallback, missing', () => {
  assert.equal(convertToBase(108.67, 'USD', 'EUR', rates, '2026-12-05'), 100);
  assert.equal(convertToBase(110, 'USD', 'EUR', rates, '2026-12-15'), 100); // newer rate
  assert.ok(Math.abs(convert(100, 'EUR', 'USD', rates, '2026-12-05') - 108.67) < 1e-9);
  // before first rate -> fallback to latest overall (1.10)
  assert.equal(convertToBase(110, 'USD', 'EUR', rates, '2026-11-01'), 100);
  // cross via EUR: 108.67 USD = 100 EUR = 7550 AFN (dated 12-05)
  assert.ok(Math.abs(convert(108.67, 'USD', 'AFN', rates, '2026-12-05') - 7550) < 1e-6);
  assert.equal(convertToBase(10, 'BTC', 'EUR', rates, '2026-12-05'), null); // missing
  assert.equal(convertToBase(42, 'EUR', 'EUR', rates), 42);
});

test('balances: opening + transactions +/- transfers', () => {
  const acc = { id: 'a1', opening_balance: 1000, currency: 'EUR' };
  const txs = [
    { account_id: 'a1', direction: 'receive', amount: 500 },
    { account_id: 'a1', direction: 'payment', amount: 200 },
    { account_id: 'a2', direction: 'receive', amount: 999 },
  ];
  const trs = [
    { from_account_id: 'a1', to_account_id: 'a2', from_amount: 100, to_amount: 108.67 },
    { from_account_id: 'a2', to_account_id: 'a1', from_amount: 50, to_amount: 46 },
  ];
  assert.equal(accountBalance(acc, txs, trs), 1000 + 500 - 200 - 100 + 46);
});

test('monthly finance: debt is a positive magnitude, never negative', () => {
  const types = [
    { id: 't-inc', system_key: 'income', name: 'Income' },
    { id: 't-exp', system_key: 'expenses', name: 'Expenses' },
    { id: 't-debt', system_key: 'debt', name: 'Debt' },
  ];
  const txs = [
    { type_id: 't-inc', direction: 'receive', amount: 2000, currency: 'EUR', occurred_on: '2026-12-02' },
    { type_id: 't-exp', direction: 'payment', amount: 800, currency: 'EUR', occurred_on: '2026-12-03' },
    { type_id: 't-debt', direction: 'payment', amount: 300, currency: 'EUR', occurred_on: '2026-12-04' },
    { type_id: 't-debt', direction: 'receive', amount: 100, currency: 'EUR', occurred_on: '2026-12-05' },
  ];
  const [row] = monthlyFinance(txs, types, 'EUR', rates, ['2026-12']);
  assert.equal(row.income, 2000);
  assert.equal(row.expenses, 800);
  assert.equal(row.debt, 400); // 300 paid + 100 received, positive
  assert.equal(row.debt_paid, 300);
  assert.equal(row.debt_received, 100);
  assert.ok(row.debt >= 0);
  assert.equal(debtChartRow({ debt: -250 }).debt, 250);
  assert.equal(debtChartRow({ debt_paid: 10, debt_received: 5, debt: -5 }).debt, 15);
});

test('trade analytics: win rate, profit factor, drawdown, RR', () => {
  const trades = [
    { status: 'closed', pnl: 100, currency: 'EUR', risk_amount: 50, closed_at: '2026-12-01', strategy: 'A', instrument: 'EURUSD', session: 'London' },
    { status: 'closed', pnl: -50, currency: 'EUR', risk_amount: 50, closed_at: '2026-12-02', strategy: 'A', instrument: 'EURUSD', session: 'London' },
    { status: 'closed', pnl: 200, currency: 'EUR', risk_amount: 100, closed_at: '2026-12-03', strategy: 'B', instrument: 'XAUUSD', session: 'New York' },
    { status: 'closed', pnl: -150, currency: 'EUR', risk_amount: 100, closed_at: '2026-12-04', strategy: 'B', instrument: 'XAUUSD', session: 'New York' },
    { status: 'open', pnl: null, currency: 'EUR', opened_at: '2026-12-05' },
  ];
  const a = tradeAnalytics(trades, 'EUR', rates);
  assert.equal(a.closedCount, 4);
  assert.equal(a.winRate, 50);
  assert.equal(a.netPnl, 100);
  assert.equal(a.profitFactor, 300 / 200);
  // equity: 100, 50, 250, 100 -> max drawdown 150
  assert.equal(a.maxDrawdown, 150);
  assert.equal(a.avgRR, (2 + 1 + 2 + 1.5) / 4);
  assert.equal(a.byStrategy.find((g) => g.name === 'A').net_pnl, 50);
});

test('budget actuals: kind matching, filters, linked transactions', () => {
  const types = [{ id: 't-exp', system_key: 'expenses', name: 'Expenses' }];
  const txs = [
    { id: 'x1', type_id: 't-exp', direction: 'payment', amount: 120, currency: 'EUR', occurred_on: '2026-12-05', category_id: 'c1' },
    { id: 'x2', type_id: 't-exp', direction: 'payment', amount: 80, currency: 'EUR', occurred_on: '2026-12-20', category_id: 'c2' },
    { id: 'x3', type_id: 't-exp', direction: 'payment', amount: 999, currency: 'EUR', occurred_on: '2026-11-20', category_id: 'c1' },
  ];
  const rec = { kind: 'expense', period_start: '2026-12-01', period_end: '2026-12-31' };
  assert.equal(actualForRecord(rec, { transactions: txs, types, base: 'EUR', rates }).actual, 200);
  assert.equal(actualForRecord({ ...rec, category_id: 'c1' }, { transactions: txs, types, base: 'EUR', rates }).actual, 120);
  // v11.1: linked transactions determine the actual; automatic/category
  // matching applies only when a plan has no links.
  assert.equal(actualForRecord({ ...rec, category_id: 'c1' },
    { transactions: txs, types, base: 'EUR', rates, linkedTxIds: ['x3'] }).actual, 999);
  assert.deepEqual(budgetStatus(95, 100, 90), { pct: 95, status: 'near' });
  assert.equal(budgetStatus(101, 100).status, 'exceeded');
});

test('work hours: breaks and overnight shifts', () => {
  assert.equal(entryHours({ kind: 'shift', start_time: '09:00', end_time: '17:30', break_minutes: 30 }), 8);
  assert.equal(entryHours({ kind: 'shift', start_time: '22:00', end_time: '06:00', break_minutes: 0 }), 8);
  assert.equal(entryHours({ kind: 'holiday', start_time: '09:00', end_time: '17:00' }), 0);
});
