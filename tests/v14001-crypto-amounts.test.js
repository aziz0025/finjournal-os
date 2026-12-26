/* v14.0.1 — crypto amounts are never rounded to two decimals. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { roundMoney, moneyTolerance, plainNumber } from '../src/lib/roundMoney.js';
import { fmtRate, buildCsv } from '../src/utils.js';
import { formatMoney } from '../src/lib/compute.js';
import { planDebtIncrease, planDebtIncreaseEdit, debtRemaining, debtStatus,
  encodeRecordOnlyIncrease, parseRecordOnlyIncreases } from '../src/lib/debts.js';
import { accountDisplayAmount, accountDisplayTotals, accountFilteredMovement,
  debtDisplayAmounts, goalDisplayAmounts, selectedAccountTotals } from '../src/lib/finance-filter.js';
import * as i18n from '../src/lib/i18n.js';

test('200 EUR at 0.00002168157998 arrives as BTC, not as 0', () => {
  assert.equal(roundMoney(200 * 0.00002168157998, 'BTC'), 0.00433632);
  assert.equal(roundMoney(200 * 1.0867, 'USD'), 217.34);
  assert.equal(roundMoney(1.005, 'EUR'), 1.01);
  assert.equal(roundMoney(-0.001, 'EUR'), 0);
});

test('tiny rates are shown, usual rates look as before', async () => {
  await i18n.setLanguage('en');
  assert.equal(fmtRate(0.00002168157998), '0.00002168');
  assert.equal(fmtRate(1.09), '1.0900');
  assert.equal(fmtRate(0.0132), '0.0132');
  assert.equal(fmtRate(100), '100.00');
});

test('input fields get plain digits, never an exponent', () => {
  assert.equal(plainNumber(2.17e-7), '0.000000217');
  assert.equal(plainNumber(1234.5), '1234.5');
  assert.equal(plainNumber(NaN), '');
});

test('a small BTC debt stays open and grows exactly', () => {
  const debt = { amount: 0.004, paid_amount: 0.001, currency: 'BTC', direction: 'owed_by_me' };
  assert.equal(debtRemaining(debt), 0.003);
  assert.equal(debtStatus(debt).key, 'partially_paid');
  assert.equal(planDebtIncrease(debt, 0.0025).amountAfter, 0.0065);
  assert.equal(planDebtIncreaseEdit(debt, 0.001, 0.002).amountAfter, 0.005);
  const line = encodeRecordOnlyIncrease({ id: 'a', date: '2026-12-26', amount: 0.0025 });
  assert.equal(parseRecordOnlyIncreases(line)[0].amount, 0.0025);
  // Money debts keep their rule: half a cent is settled.
  assert.equal(moneyTolerance('EUR'), 0.005);
  assert.equal(debtStatus({ amount: 300, paid_amount: 299.997, currency: 'EUR' }).key, 'settled');
});

test('filtered movement of a BTC account keeps its digits', () => {
  const accounts = new Map([['1', { id: 1, currency: 'EUR' }], ['2', { id: 2, currency: 'BTC' }]]);
  const fx = { convertBetween: (v) => v, toBaseOrNone: (v, c) => (c === 'BTC' ? v / 0.00002168 : v) };
  const row = accountFilteredMovement({ id: 2, currency: 'BTC' }, [],
    [{ from_account_id: 1, to_account_id: 2, amount: 200, to_amount: 0.00433632, date: '2026-12-26' }], accounts, fx);
  assert.equal(row.receive, 0.00433632);
  assert.equal(row.net, 0.00433632);
});

test('no two-decimal rounding is left in the transfer form', () => {
  assert.doesNotMatch(readFileSync(new URL('../src/views/Finance.jsx', import.meta.url), 'utf8'), /\* 100\) \/ 100/);
});

/* v14.0.2 — the account card and the totals showed 0.00 BTC. */
test('BTC account card and totals show the real balance', () => {
  const account = { id: 2, currency: 'BTC', opening_balance: 0.0001 };
  const payload = { ...account, balance: 0.00226816, balance_base: 104.61 };
  const fx = { convertBetween: (v) => v, toBaseOrNone: (v) => v };
  const card = accountDisplayAmount(account, payload, [], [], new Map(), fx, {});
  assert.equal(card.display_amount, 0.00226816);
  assert.equal(card.opening_balance_included, 0.0001);
  const shown = [{ ...payload, ...card }];
  assert.equal(accountDisplayTotals(shown, {}).total_balance_by_currency.BTC, 0.00226816);
  assert.equal(selectedAccountTotals([payload], {}).total_balance_by_currency.BTC, 0.00226816);
});

test('BTC goal and debt cards show the real amounts', () => {
  const fx = { convertBetween: (v) => v, toBaseOrNone: (v) => v };
  const goal = goalDisplayAmounts({ id: 1, currency: 'BTC', target_amount: 0.01, current_amount: 0.0025 }, [], null, fx, {});
  assert.equal(goal.display_amount, 0.0025);
  assert.equal(goal.display_remaining, 0.0075);
  const debt = debtDisplayAmounts({ id: 1, currency: 'BTC', amount: 0.004, paid_amount: 0.001 }, [], null, fx, {});
  assert.deepEqual([debt.display_amount, debt.display_paid_amount, debt.display_remaining], [0.004, 0.001, 0.003]);
});

test('CSV export and the AI summary keep crypto digits', async () => {
  await i18n.setLanguage('en');
  const csv = buildCsv([{ date: '2026-12-26', description: 'x', direction: 'receive', amount: 0.00216816, currency: 'BTC' },
    { date: '2026-12-26', description: 'y', direction: 'receive', amount: 5, currency: 'EUR' }]);
  assert.equal(csv.match(/0\.00216816/g).length, 2);
  assert.match(csv, /5\.00/);
  assert.equal(formatMoney(0.00216816, 'BTC'), '0.00216816 BTC');
  assert.equal(formatMoney(5, 'EUR'), '5.00 EUR');
});
