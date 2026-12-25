import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const edge = read('supabase/functions/market-prices/index.ts');

test('v13.14.5 IG upstream errors: sanitized log, 502, exact code', () => {
  assert.ok(edge.includes('console.error("market-prices IG upstream error"'));
  assert.ok(edge.includes('upstream_status: status'));
  assert.ok(edge.includes('error_code: code'));
  // log carries status+code only: no credential/token/body fields
  const logFn = edge.slice(edge.indexOf('console.error("market-prices'), edge.indexOf('console.error("market-prices') + 130);
  assert.ok(!/password|apiKey|token|headers|data/i.test(logFn));
  // catch maps every upstream IG failure to 502 and surfaces exact code
  assert.ok(edge.includes('errorCode: ${code}'));
  const catchBlock = edge.slice(edge.indexOf('err instanceof IgError'));
  assert.ok(catchBlock.includes('502,'));
  assert.ok(!catchBlock.includes('err.status >= 400'));
});

test('client payload matches edge contract', () => {
  const view = read('src/views/Market.jsx');
  assert.ok(view.includes("{ action: 'snapshot' }"));
  assert.doesNotMatch(view, /action: 'candles'/);
  assert.ok(edge.includes('action !== "snapshot"'));
});

test('IG login headers/version/env and epics unchanged', () => {
  assert.ok(edge.includes('igFetch(config, "/session", "2"'));
  assert.ok(edge.includes('"X-IG-API-KEY": config.apiKey'));
  assert.ok(edge.includes('demo: "https://demo-api.ig.com/gateway/deal"'));
  assert.ok(edge.includes('live: "https://api.ig.com/gateway/deal"'));
  for (const epic of ['CS.D.CFDGOLD.CFD.IP','CS.D.EURUSD.TODAY.IP'])
    assert.ok(edge.includes(epic), epic);
});
