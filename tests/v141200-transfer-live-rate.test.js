/* v14.12.0 — a transfer between two currencies uses the live Market rate. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { FxContext } from '../src/lib/compute.js';
import { ratesContext } from '../src/lib/tradeFx.js';
import { liveRateRows, marketRate, toolRate, transferRate } from '../src/lib/marketRates.js';
import { roundMoney } from '../src/lib/roundMoney.js';

const at = '2026-12-27T19:00:00Z';
const snapshot = { fetched_at: at, quotes: [['EURUSD', 1.09], ['BTCUSD', 97000]].map(([symbol, mid]) => ({ symbol, mid, update_time: at })) };
const base = { snapshot, from: 'EUR', to: 'BTC', date: '2026-12-27', today: '2026-12-27', dated: null, nearest: null };

test('100 EUR arrive as 0.00112371 BTC, and back', () => {
  const { rate, source } = transferRate(base);
  assert.equal(source, 'market');
  assert.equal(roundMoney(100 * rate, 'BTC'), 0.00112371);
  assert.ok(Math.abs(marketRate(snapshot, 'BTC', 'EUR').rate * rate - 1) < 1e-12);
});

test('Settings wins; an old transfer or a missing price gets no live rate', () => {
  assert.equal(transferRate({ ...base, dated: 0.00002 }).source, 'settings');
  assert.equal(transferRate({ ...base, date: '2026-11-01' }).rate, null);
  assert.equal(transferRate({ ...base, date: '2026-11-01', nearest: 0.00003 }).rate, 0.00003);
  assert.equal(transferRate({ ...base, to: 'AFN' }).rate, null);
  assert.equal(transferRate({ ...base, snapshot: null }).rate, null);
});

test('the tools never count bitcoin in cents', () => {
  assert.equal(toolRate({ snapshot, from: 'USD', to: 'BTC' }).rate, null);
});

const today = '2026-12-27';
const rows = (rates, extra = {}) => liveRateRows({ snapshot, base: 'EUR', rates, currencies: ['EUR', 'USD', 'AFN', 'BTC'], today, ...extra });

test('live rates value the last 7 days only', () => {
  const fx = new FxContext('EUR', rows([]));
  assert.equal(fx.convertBetween(109, 'USD', 'EUR', today).toFixed(6), '100.000000');
  assert.ok(fx.convertBetween(1, 'BTC', 'EUR', '2026-12-20') > 88000);
  assert.equal(fx.convertBetween(1, 'USD', 'EUR', '2026-12-19'), null);
  assert.equal(fx.convertBetween(1, 'AFN', 'EUR', today), null);
});

test('own rates win, old or new', () => {
  const own = (date) => [{ base_currency: 'EUR', currency: 'USD', rate: 1.2, date }];
  assert.deepEqual(rows(own('2026-01-01')).map((r) => r.currency), ['BTC']);
  const recent = own('2026-12-25');
  assert.equal(new FxContext('EUR', [...recent, ...rows(recent)]).convertBetween(1.2, 'USD', 'EUR', today), 1);
});

test('no Market or a price that stopped gives no rate; trades name their own source', () => {
  assert.deepEqual(rows([], { snapshot: null }), []);
  assert.deepEqual(rows([], { today: '2027-02-01' }), []);
  assert.equal(ratesContext({ base_currency: 'EUR', rates: rows([]) }).convertBetween(1, 'USD', 'EUR', today), null);
});
