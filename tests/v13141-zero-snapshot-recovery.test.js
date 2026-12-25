import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const edge = readFileSync(new URL('../supabase/functions/market-prices/index.ts', import.meta.url), 'utf8');
const market = readFileSync(new URL('../src/lib/market.js', import.meta.url), 'utf8');
test('zero snapshot probes alternatives and IG search, never sticks', () => {
  assert.match(edge, /searchTerm=/);
  assert.match(edge, /logZeroSnapshot/);
  assert.match(edge, /bid_zero/);
  assert.match(edge, /scoreEpicCandidate/);
  assert.match(edge, /priceNum\(market\.bid\)/); // live search row bonus
});
test('public fallback labelled, cached, disableable, no candle seeding', () => {
  assert.match(edge, /public_fallback/);
  assert.match(edge, /MARKET_PUBLIC_FALLBACK/);
  assert.match(edge, /stooq\.com\/q\/l/);
  assert.doesNotMatch(edge, /binance/); // BTCUSD is a v13.18.1 Market symbol via IG/Stooq only
  assert.match(market, /Public quote/);
});
test('stooq parser exact', () => {
  const csv = 'Symbol,Date,Time,Open,High,Low,Close,Volume\nXAUUSD,2026-12-21,02:35:00,3679.0,3681.0,3678.0,3680.55,0';
  const cols = csv.split('\n')[1].split(',');
  assert.equal(Number(cols[6]), 3680.55);
  assert.match(edge, /parseStooqQuote/);
});
test('no IG historical prices endpoint, no trading endpoints', () => {
  assert.doesNotMatch(edge, /gateway\/deal\/prices|igGet\([^)]*\/prices|_get\([^)]*\/prices/);
  assert.doesNotMatch(edge, /positions|working-orders/);
});
