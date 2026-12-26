import test from 'node:test';
import assert from 'node:assert/strict';
import { applyRestoreDefaults, restoreNaturalKey } from '../src/lib/restore-sanitize.js';

// Ubuntu v11.1 backup rows omit Supabase-only columns; restore used to
// insert explicit nulls and fail with Postgres 23502.
test('ubuntu-shaped rows get schema defaults, never explicit null', () => {
  const account = applyRestoreDefaults('accounts', {
    name: 'Main', kind: 'bank', currency: 'EUR', opening_balance: 50,
    archived: null, color: null, icon: null, notes: null,
    sort_order: null, is_default: null,
  });
  assert.equal(account.archived, false);
  assert.equal(account.is_default, false);
  assert.equal(account.sort_order, 0);
  assert.ok(account.color);
  const debt = applyRestoreDefaults('debts', {
    name: 'Nazari', direction: 'owed_by_me', amount: 50, status: null,
  });
  assert.equal(debt.status, 'open');
  const goal = applyRestoreDefaults('goals', { name: 'Car', status: null, archived: null });
  assert.equal(goal.status, 'active');
  const category = applyRestoreDefaults('categories', { name: 'Food', sort_order: null });
  assert.equal(category.sort_order, 0);
  const work = applyRestoreDefaults('work_settings', { currency: null });
  assert.equal(work.contract_hours_week, 40);
  assert.equal(work.currency, 'EUR');
  // Real values are preserved.
  const kept = applyRestoreDefaults('accounts', { archived: true, color: '#12564f' });
  assert.equal(kept.archived, true);
  assert.equal(kept.color, '#12564f');
});

test('natural keys dedupe system types, symbols, fx and plan links', () => {
  assert.equal(restoreNaturalKey('transaction_types', { system_key: 'income' }),
    restoreNaturalKey('transaction_types', { system_key: 'income' }));
  assert.equal(restoreNaturalKey('transaction_types', { system_key: null }), null);
  assert.equal(restoreNaturalKey('trading_symbols', { name: 'EUR/USD' }),
    restoreNaturalKey('trading_symbols', { name: 'eurusd' }));
  assert.equal(
    restoreNaturalKey('exchange_rates', { base_currency: 'EUR', quote_currency: 'USD', rate_date: '2026-03-12' }),
    restoreNaturalKey('exchange_rates', { base_currency: 'EUR', quote_currency: 'USD', rate_date: '2026-03-12' }));
  assert.equal(restoreNaturalKey('accounts', { name: 'Main' }), null);
});

import { sanitizeRestoreRow, sanitizedDbDetail } from '../src/lib/restore-sanitize.js';

// Ubuntu has almost no CHECK constraints; its UI vocabularies (account
// type 'savings', trading account_type 'Real'/'Cent', hyphen session
// labels, legacy trade aliases) violate Supabase checks with 23514.
test('ubuntu vocabularies map to supabase check values, every collection', () => {
  assert.equal(sanitizeRestoreRow('accounts', { kind: 'savings', currency: 'eur' }).kind, 'other');
  assert.equal(sanitizeRestoreRow('accounts', { kind: 'checking', currency: 'GBP' }).kind, 'bank');
  assert.equal(sanitizeRestoreRow('accounts', { kind: 'savings', currency: 'GBP' }).currency, 'EUR');
  assert.equal(sanitizeRestoreRow('subtypes', { default_direction: '' }).default_direction, 'payment');
  assert.equal(sanitizeRestoreRow('transaction_types', { sort_order: 'x' }).sort_order, 0);
  const goal = sanitizeRestoreRow('goals', { target_amount: -5, current_amount: -1, currency: 'xxx', status: 'done' });
  assert.deepEqual([goal.target_amount, goal.current_amount, goal.currency, goal.status], [0, 0, 'EUR', 'completed']);
  const debt = sanitizeRestoreRow('debts', { direction: 'owe', amount: -50, paid_amount: -1, currency: 'afn' });
  assert.deepEqual([debt.direction, debt.kind, debt.amount, debt.currency], ['owed_by_me', 'owe', 0, 'AFN']);
  assert.equal(sanitizeRestoreRow('categories', { sort_order: null }).sort_order, 0);
  const tx = sanitizeRestoreRow('transactions', { amount: -50, direction: 'out', debt_event: 'repayment', currency: 'usd', occurred_on: '2026-02-30' });
  assert.deepEqual([tx.amount, tx.direction, tx.debt_event, tx.currency], [50, 'payment', 'settlement', 'USD']);
  assert.match(tx.occurred_on, /^\d{4}-\d{2}-\d{2}$/);
  const transfer = sanitizeRestoreRow('transfers', { from_account_id: 'a', to_account_id: 'b', from_amount: -10, to_amount: 0, rate: 0, fee: -1 });
  assert.deepEqual([transfer.from_amount, transfer.to_amount, transfer.rate, transfer.fee], [10, null, null, 0]);
  assert.equal(sanitizeRestoreRow('transfers', { from_account_id: 'a', to_account_id: 'a' }), null);
  const budget = sanitizeRestoreRow('budgets', { kind: 'debt', period_type: 'monthly', month: '2026-13', year: 1800, period_start: '2026-02-01', period_end: '2026-01-01', amount: -1, max_risk_percent: 150, alert_threshold: -1, currency: 'BTC' });
  assert.deepEqual([budget.kind, budget.period_type, budget.month, budget.amount, budget.max_risk_percent, budget.alert_threshold],
    ['debt_repayment', 'month', '2026-01', 0, 100, 0]);
  assert.ok(budget.period_end >= budget.period_start);
  const plan = sanitizeRestoreRow('plans', { kind: 'debt_repayment', period_type: 'yearly', month: 'x', planned_amount: -2 });
  assert.deepEqual([plan.kind, plan.period_type, plan.month, plan.planned_amount], ['debt', 'year', null, 0]);
  assert.ok(sanitizeRestoreRow('plan_transaction_links', { plan_id: 'p', transaction_id: 't' }));
  const ta = sanitizeRestoreRow('trading_accounts', { account_type: 'Real', leverage: 0, currency: 'usd' });
  assert.deepEqual([ta.account_type, ta.leverage, ta.currency], ['real', 100, 'USD']);
  assert.equal(sanitizeRestoreRow('trading_accounts', { account_type: 'Cent' }).account_type, 'cent');
  assert.equal(sanitizeRestoreRow('trading_accounts', { account_type: 'ECN' }).account_type, 'ecn');
  assert.equal(sanitizeRestoreRow('trading_cash_movements', { kind: 'withdraw', amount: '100' }).kind, 'withdrawal');
  const sym = sanitizeRestoreRow('trading_symbols', { name: 'XAUUSD', contract_size: 0, pip_size: 0, pip_value_per_lot: -1, digits: 99, currency: 'us$' });
  assert.deepEqual([sym.contract_size, sym.pip_size, sym.pip_value_per_lot, sym.digits, sym.currency],
    [100000, 0.0001, null, 10, 'USD']);
  const trade = sanitizeRestoreRow('trades', {
    direction: 'long', order_type: 'Buy Limit', status: 'planned', result: 'breakeven',
    close_reason: 'tp', entry_price: 0, exit_price: -1, lot_size: 0, risk_amount: -5,
    mae: -1, session: 'London-New York overlap', close_session: 'Asia',
    opened_at: '2026-01-02T10:00:00Z', closed_at: '2026-01-01T10:00:00Z',
  });
  assert.deepEqual([trade.direction, trade.order_type, trade.status, trade.result, trade.close_reason],
    ['buy', 'buy_limit', 'pending', 'break_even', 'take_profit']);
  assert.deepEqual([trade.entry_price, trade.exit_price, trade.lot_size, trade.risk_amount, trade.mae],
    [null, 1, 0.01, null, null]);
  assert.equal(trade.session, 'London–New York overlap');
  assert.equal(trade.close_session, 'Tokyo');
  assert.ok(trade.closed_at >= trade.opened_at);
  assert.equal(sanitizeRestoreRow('trade_attachments', { size_bytes: 999999999 }).size_bytes, 15728640);
  assert.equal(sanitizeRestoreRow('exchange_rates', { base_currency: 'EUR', quote_currency: 'EUR', rate: 1 }), null);
  assert.equal(sanitizeRestoreRow('exchange_rates', { base_currency: 'EUR', quote_currency: 'USD', rate: 0 }), null);
  assert.equal(sanitizeRestoreRow('exchange_rates', { base_currency: 'eur', quote_currency: 'usd', rate: '1.0867' }).rate, 1.0867);
  const work = sanitizeRestoreRow('work_entries', { kind: 'absence_unpaid', paid: true, break_minutes: 9999 });
  assert.deepEqual([work.paid, work.break_minutes], [false, 1440]);
  assert.equal(sanitizeRestoreRow('work_entries', { kind: 'shift' }).kind, 'work');
  const ws = sanitizeRestoreRow('work_settings', { contract_hours_week: 999, contract_hours_month: 9999, daily_overtime_threshold_hours: 99, hourly_wage: -1, currency: 'GBP' });
  assert.deepEqual([ws.contract_hours_week, ws.contract_hours_month, ws.daily_overtime_threshold_hours, ws.hourly_wage, ws.currency],
    [168, 744, 24, null, 'EUR']);
});

test('db detail surfaces code/constraint only, never the failing row', () => {
  const detail = sanitizedDbDetail({
    code: '23514',
    message: 'new row for relation "accounts" violates check constraint "accounts_kind_v112_check"',
    details: 'Failing row contains (secret, 12345).',
  });
  assert.equal(detail, '23514, table accounts, constraint accounts_kind_v112_check');
  assert.ok(!detail.includes('secret'));
  assert.equal(sanitizedDbDetail({ code: '23502', message: 'null value in column "name" of relation "goals"' }),
    '23502, goals.name');
  assert.equal(sanitizedDbDetail(null), '');
});
