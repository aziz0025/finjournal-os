/* v14.10.0 — Trading tools count in the account's currency with the live Market rate. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { marketRate, toolRate } from '../src/lib/marketRates.js';
import { ratesContext } from '../src/lib/tradeFx.js';

const at = '2026-12-27T12:00:00Z';
const q = (symbol, mid) => ({ symbol, mid, last_price: mid, update_time: at });
const snapshot = { fetched_at: at, quotes: [q('EURUSD', 1.09), q('GBPUSD', 1.27), q('USDJPY', 155), q('USDCHF', 0.9)] };
const fx = ratesContext({ base_currency: 'EUR', rates: [{ base_currency: 'EUR', currency: 'USD', rate: 2, date: '2026-01-01' }] });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('market rates convert both ways and through the dollar', () => {
  near(marketRate(snapshot, 'USD', 'EUR').rate, 1 / 1.09);
  near(marketRate(snapshot, 'JPY', 'EUR').rate, 1 / 155 / 1.09);
  near(marketRate(snapshot, 'CHF', 'GBP').rate, 1 / 0.9 / 1.27);
  assert.equal(marketRate(snapshot, 'USD', 'EUR').at, at);
  assert.equal(marketRate(snapshot, 'AUD', 'EUR'), null);
  assert.equal(marketRate({ quotes: [q('EURUSD', 10900)] }, 'USD', 'EUR'), null, 'implausible price');
});

test('Market first, then Settings, then the entry price, never 1:1', () => {
  assert.equal(toolRate({ snapshot, fx, from: 'USD', to: 'EUR' }).source, 'market');
  assert.deepEqual(toolRate({ snapshot: null, fx, from: 'USD', to: 'EUR' }), { rate: 0.5, source: 'settings', at: null });
  const own = toolRate({ from: 'USD', to: 'EUR', symbol: 'EURUSD', price: 1.25 });
  assert.equal(own.source, 'price'); near(own.rate, 0.8);
  assert.equal(toolRate({ from: 'USD', to: 'EUR', symbol: 'XAUUSD', price: 2650 }).rate, null);
});

test('0.10 lots of gold, 5.00 to the stop, is 45.87 EUR', () => {
  const { rate } = toolRate({ snapshot, from: 'USD', to: 'EUR' });
  assert.equal(Math.round(0.1 * 100 * 5 * rate * 100) / 100, 45.87);
});

test('no tool amount is printed in the symbol currency', () => {
  const src = readFileSync(new URL('../src/components/TradingTools.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /money\([^\n]*, quote\)/);
  assert.doesNotMatch(src, /form\.planCurrency/);
});
