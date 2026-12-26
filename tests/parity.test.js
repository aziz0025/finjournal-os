import test from 'node:test';
import assert from 'node:assert/strict';
import { APP_VERSION, SEEDED_STRUCTURE, dailySpending, convertToBase, monthlyFinance } from '../src/lib/money.js';
import { parseHash, hashFor } from '../src/lib/routing.js';
import { sessionForDateTime } from '../src/lib/sessions.js';
import { ORDER_TYPES, TRADE_STATUSES, directionOfOrderType, movementSignedAmount, matchesResultFilter } from '../src/lib/tradingMeta.js';
import { autoRiskAmount, rewardRiskRatio, DEFAULT_SYMBOLS, findSymbol } from '../src/lib/symbols.js';
import { positionSize } from '../src/lib/tradingTools.js';
import { offlineAnswer } from '../src/lib/offlineAi.js';
import { parseNumber } from '../src/lib/numeric.js';

test('v13.11.1 parity: version, exact types, hash routing', () => {
  assert.equal(APP_VERSION, '13.19.10');
  assert.deepEqual(SEEDED_STRUCTURE, [
    ['Income', ['Fixed', 'Variable']],
    ['Expenses', ['Needed', 'Wanted']],
    ['Saving', ['Fixed', 'Variable']],
    ['Debt', ['Debt I Owe', 'Debt Owed To Me']],
    ['Transfer', ['Internal Transfer']],
  ]);
  assert.deepEqual(parseHash('#/trading/journal'), { view: 'trading', sub: 'journal' });
  assert.equal(hashFor('finance', 'calendar'), '#/finance/calendar');
  assert.deepEqual(parseHash('#/junk'), { view: 'dashboard', sub: '' });
});

test('trading vocabulary: 6 order types, 4 statuses, outcomes', () => {
  assert.deepEqual(ORDER_TYPES.map(([, l]) => l),
    ['Buy', 'Buy Limit', 'Buy Stop', 'Sell', 'Sell Limit', 'Sell Stop']);
  assert.deepEqual(TRADE_STATUSES.map(([, l]) => l), ['Pending', 'Open', 'Closed', 'Cancelled']);
  assert.equal(directionOfOrderType('sell_stop'), 'sell');
  assert.equal(movementSignedAmount({ kind: 'withdrawal', amount: 50 }), -50);
  assert.equal(movementSignedAmount({ kind: 'deposit', amount: 50 }), 50);
  assert.equal(matchesResultFilter(
    { status: 'closed', close_reason: 'manual_close', pnl: 10 }, 'manual_close'), true);
  assert.equal(matchesResultFilter({ status: 'cancelled' }, 'cancel'), true);
});

test('auto risk / RR / session from entry, SL, times + timezone', () => {
  const xau = findSymbol(DEFAULT_SYMBOLS, { name: 'XAUUSD' });
  // |2380.5-2375.5| / 0.1 pip * 10 USD * 0.05 lots = 25
  assert.equal(autoRiskAmount({ symbol: xau, entry: 2380.5, stopLoss: 2375.5, lots: 0.05 }), 25);
  assert.equal(rewardRiskRatio({ entry: 100, stopLoss: 95, takeProfit: 110, direction: 'buy' }), 2);
  const s = sessionForDateTime('2026-12-14T10:00', 'Europe/Berlin'); // Monday
  assert.equal(s.primary, 'London');
});

test('FX missing rate is never silent 1:1; debt never negative', () => {
  assert.equal(convertToBase(100, 'USD', 'EUR', []), null);
  const types = [{ id: 'd', system_key: 'debt', name: 'Debt' }];
  const rows = monthlyFinance([
    { type_id: 'd', direction: 'payment', amount: 30, currency: 'EUR', occurred_on: '2026-12-03' },
    { type_id: 'd', direction: 'receive', amount: 50, currency: 'EUR', occurred_on: '2026-12-04' },
  ], types, 'EUR', [], ['2026-12']);
  assert.equal(rows[0].debt, 80);
  assert.equal(rows[0].debt_paid, 30);
  assert.equal(rows[0].debt_received, 50);
});

test('spending heatmap, calculators, numeric parsing, offline AI list format', () => {
  const types = [{ id: 'e', system_key: 'expenses', name: 'Expenses' }];
  const heat = dailySpending([
    { type_id: 'e', direction: 'payment', amount: 40, currency: 'EUR', occurred_on: '2026-12-05' },
    { type_id: 'e', direction: 'payment', amount: 10, currency: 'USD', occurred_on: '2026-12-05' },
  ], types, 'EUR', [], '2026-12');
  assert.equal(heat.get(5).amount, 40);
  assert.deepEqual(heat.get(5).missing, ['USD']);
  const size = positionSize({ balance: 10000, riskPct: 1, entry: 2650, stopLoss: 2645, contractSize: 100, pipSize: 0.1 });
  assert.equal(size.lots, 0.2);
  assert.equal(parseNumber('1,5'), 1.5);
  const answer = offlineAnswer('list my trading results', {
    base_currency: 'EUR', latest_month: {},
    trading: { closed: 3, win_rate: 66.7, net_pnl: 60, profit_factor: 2, max_drawdown: 15, by_strategy: [] },
  });
  assert.match(answer, /- Closed trades: 3/);
});
