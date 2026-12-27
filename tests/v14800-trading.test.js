/* v14.8.0 — trade money in the account's currency; one month or year in
 * the journal and the analytics. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  convertAmount, periodRange, ratesContext, symbolCurrencyRate,
} from '../src/lib/tradeFx.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const rate = (currency, value, date = '2026-01-01') => ({ base_currency: 'EUR', currency, rate: value, date });
const fx = ratesContext({ base_currency: 'EUR', rates: [rate('USD', 1.25), rate('JPY', 160), rate('USD', 1.1, '2026-06-01')] });
const gold = { name: 'XAUUSD', currency: 'USD' };
const yen = { name: 'USDJPY', currency: 'JPY' };
const money = (amount, options) => convertAmount(amount, symbolCurrencyRate({ date: '2026-03-01', fx, ...options }));

test('100 USD of gold is not 100 EUR', () => {
  assert.equal(money(100, { symbol: gold, target: 'EUR', price: 2660 }), 80);
  assert.equal(money(-100, { symbol: gold, target: 'EUR', date: '2026-07-01' }), -90.91);
  assert.equal(money(100, { symbol: gold, target: 'USD' }), 100);
});

test('a pair converts with its own price, as the broker does', () => {
  assert.equal(money(15000, { symbol: yen, target: 'USD', price: 150 }), 100);
  assert.equal(money(110, { symbol: { name: 'EURUSD', currency: 'USD' }, target: 'EUR', price: 1.1 }), 100);
  // JPY has no rate here: through USD, never 1:1.
  const usdOnly = ratesContext({ base_currency: 'EUR', rates: [rate('USD', 1.25)] });
  assert.equal(money(15000, { symbol: yen, target: 'EUR', price: 150, fx: usdOnly }), 80);
});

test('no rate gives no amount', () => {
  assert.equal(money(100, { symbol: gold, target: 'GBP' }), null);
  assert.equal(money(100, { symbol: gold, target: 'EUR', date: '2025-12-31' }), null);
  assert.equal(money(100, { symbol: gold, target: 'EUR', fx: null }), null);
  assert.equal(money(null, { symbol: gold, target: 'EUR' }), null);
});

test('periods have real last days', () => {
  assert.deepEqual(periodRange({ mode: 'month', month: '2026-02' }), { start: '2026-02-01', end: '2026-02-28' });
  assert.deepEqual(periodRange({ mode: 'month', month: '2028-02' }), { start: '2028-02-01', end: '2028-02-29' });
  assert.deepEqual(periodRange({ mode: 'year', year: '2026' }), { start: '2026-01-01', end: '2026-12-31' });
  assert.equal(periodRange({ mode: 'all' }), null);
});

test('the journal table has ten columns that fill 100%', () => {
  const head = /<thead><tr><th>Opened.*?<\/thead>/.exec(read('src/views/Trading.jsx'))[0];
  const columns = head.match(/<th>/g).length;
  const css = read('src/design.css').split('v14.8.0 Trading')[1];
  const widths = [...css.matchAll(/td:nth-child\((\d+)\)\{width:([\d.]+)%\}/g)].map((m) => Number(m[2]));
  assert.equal(columns, 10);
  assert.equal(widths.length, columns);
  assert.equal(widths.reduce((a, b) => a + b), 100);
  assert.match(css, /position:static/);
});
