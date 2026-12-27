/* v14.11.0 — a recent trade without a dated rate uses the live Market rate. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { tradeRate } from '../src/lib/marketRates.js';
import { convertAmount, ratesContext, recordedRate } from '../src/lib/tradeFx.js';

const at = '2026-12-27T19:00:00Z';
const snapshot = { fetched_at: at, quotes: [{ symbol: 'EURUSD', mid: 1.09, update_time: at }] };
const gold = { name: 'XAUUSD', currency: 'USD' };
const base = { snapshot, symbol: gold, target: 'EUR', price: 3649.52, date: '2026-12-27', today: '2026-12-28', fx: ratesContext({ base_currency: 'EUR', rates: [] }) };

test('0.02 lots of gold, 2.56 to the stop, risks 4.70 EUR at the live rate', () => {
  const { rate, source } = tradeRate(base);
  assert.equal(source, 'market');
  assert.equal(convertAmount(5.12, rate), 4.7);
});

test('Settings wins, then the recorded rate; an old trade gets no live rate', () => {
  const fx = ratesContext({ base_currency: 'EUR', rates: [{ base_currency: 'EUR', currency: 'USD', rate: 1.25, date: '2026-01-01' }] });
  assert.deepEqual(tradeRate({ ...base, fx, recorded: 0.9 }), { rate: 0.8, source: 'settings', at: null });
  assert.equal(tradeRate({ ...base, recorded: 0.9 }).rate, 0.9);
  assert.equal(tradeRate({ ...base, date: '2026-12-01' }).rate, null);
  assert.equal(tradeRate({ ...base, snapshot: null }).rate, null);
});

test('the recorded rate reproduces the risk; 1:1 is not a rate', () => {
  assert.equal(convertAmount(5.12, recordedRate(5.12, 4.7)), 4.7);
  assert.equal(recordedRate(5.12, 5.12), null);
  assert.equal(recordedRate(5.12, null), null);
  assert.equal(recordedRate(0, 4.7), null);
});

test('zero needs no rate and raises no warning', () => {
  const fx = ratesContext({ base_currency: 'EUR', rates: [] });
  assert.equal(fx.toBaseOrNone(0, 'USD', '2026-12-27'), 0);
  assert.equal(fx.fxMissing, false);
  assert.equal(fx.toBaseOrNone(5, 'USD', '2026-12-27'), null);
  assert.equal(fx.fxMissing, true);
});
