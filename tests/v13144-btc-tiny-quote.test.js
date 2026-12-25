import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatMarketPrice, formatSpread, formatChange, sanitizeMarketQuote } from '../src/lib/market.js';
const read=(p)=>readFileSync(new URL(`../${p}`,import.meta.url),'utf8');
const edge=read('supabase/functions/market-prices/index.ts');
test('tiny positive quote never displays as 0.0; BTCUSD valid since v13.18.1',()=>{
  const q=sanitizeMarketQuote({symbol:'EURUSD',bid:0.04,ask:0.05,mid:0.045,spread:0.01,change:0,change_percent:0.76,price_source:'snapshot',available:true});
  assert.equal(q.bid,null); assert.equal(q.ask,null); assert.equal(q.mid,null);
  assert.equal(q.spread,null); assert.equal(q.price_source,null);
  assert.equal(formatMarketPrice(0.04,'EURUSD'),'—');
  assert.equal(formatMarketPrice(0,'EURUSD'),'—');
  assert.equal(formatSpread({symbol:'EURUSD',bid:0.04,ask:0.05,spread:0.01}),'—');
  assert.equal(formatChange({symbol:'EURUSD',mid:0.04,change:0,change_percent:0.76}),'—');
  assert.equal(formatMarketPrice(3653.5,'XAUUSD'),'3,653.50');
  assert.equal(sanitizeMarketQuote({symbol:'BTCUSD',bid:46253,ask:46254,mid:46253.5,price_source:'snapshot',available:true}).mid,46253.5);
});
test('IG snapshot/search require plausible price before fallback skip',()=>{
  assert.match(edge,/const bid = plausiblePrice\(def\.symbol, igScaled\(def, rawBid, reference\)\)/);
  assert.match(edge,/plausiblePrice\(def\.symbol, igScaled\(def, priceNum\(market\.offer\)/);
  assert.match(edge,/fallback_attempts = pub\.attempts/);
  assert.doesNotMatch(edge,/coinbase|bitstamp/);
  assert.match(edge,/public fallback failed/);
  assert.doesNotMatch(edge,/gateway\/deal\/prices|igGet\([^)]*\/prices/);
});
