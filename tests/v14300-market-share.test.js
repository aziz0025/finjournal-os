/* v14.3.0 — one shared Market price: 5 s while open, the last price
 * while closed, a real pause when IG refuses. Runs the real server
 * code against a clock and a store that behave like the database. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { isClosedQuote, quoteStatusLabel, MARKET_LIVE_POLL_MS } from '../src/lib/market.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const { code } = transformSync(read('supabase/functions/_shared/market-share.ts'), { loader: 'ts', format: 'esm' });
const { serveMarket, keepLastWhenClosed, failureWaitMs } = await import(
  `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

const T0 = Date.UTC(2026, 11, 28, 9);
const priced = (over = {}) => ({
  symbol: 'XAUUSD', mid: 3600, change: 12, price_source: 'snapshot', status: 'TRADEABLE', ...over,
});

function world({ quote = () => priced(), fallback = null } = {}) {
  const w = { now: T0, calls: 0, refuse: false, row: { body: null, nextAt: 0, failures: 0, error: null }, lease: 0 };
  const store = {
    read: async () => structuredClone(w.row),
    claim: async (now, until) => {
      if (w.row.nextAt > now || w.lease > now) return false;
      w.lease = until; return true;
    },
    save: async (row) => { w.row = structuredClone(row); w.lease = 0; },
  };
  w.ask = () => serveMarket({
    store, clock: () => w.now, sleep: async (ms) => { w.now += ms; await null; },
    load: async (last) => {
      w.calls += 1;
      await null;
      if (w.refuse) throw Object.assign(new Error('x'), { ig: { status: 403, code: 'error.public-api.exceeded-api-key-allowance' } });
      const old = last?.quotes?.[0];
      return { ok: true, fetched_at: new Date(w.now).toISOString(),
        quotes: [keepLastWhenClosed(quote(w), old, Date.parse(last?.fetched_at || '') || 0, w.now)] };
    },
    loadFallback: async () => fallback,
    toError: (err) => err.ig || null,
    makeError: (error) => Object.assign(new Error(error.code), { ig: error }),
  });
  return w;
}

test('many users for ten minutes: at most 12 IG calls a minute together', async () => {
  const w = world();
  for (let s = 0; s < 600; s += 1) {
    w.now = T0 + s * 1000;
    // eslint-disable-next-line no-await-in-loop
    const all = await Promise.all([w.ask(), w.ask(), w.ask(), w.ask()]);
    assert.ok(all.every((b) => b.quotes[0].mid === 3600));
  }
  assert.ok(w.calls <= 121 && w.calls >= 110, String(w.calls));
});

test('IG refuses: the last price stays, and IG is left alone 1, 2, then 5 minutes', async () => {
  const w = world();
  await w.ask(); w.refuse = true; w.now += 6000; w.calls = 0;
  for (let s = 0; s < 1200; s += 5) {
    // eslint-disable-next-line no-await-in-loop
    const body = await w.ask();
    assert.equal(body.quotes[0].mid, 3600);
    assert.equal(body.delayed, true);
    assert.equal(body.fetched_at, new Date(T0).toISOString(), 'the real time, not a new one');
    assert.ok(body.poll_after_ms >= 1500 && body.poll_after_ms <= 60_000);
    w.now += 5000;
  }
  assert.ok(w.calls <= 6, String(w.calls));
  w.refuse = false; w.now += 300_000;
  assert.equal((await w.ask()).delayed, false);
  assert.equal(failureWaitMs(1, { status: 502, code: 'ig_unreachable' }), 10_000);
});

test('a closed market keeps its last price until it opens; IG is asked once a minute', async () => {
  let status = 'TRADEABLE'; let mid = 3600; let change = 12;
  const w = world({ quote: () => priced({ status, mid, change }) });
  await w.ask();
  status = 'EDITS_ONLY'; mid = 3599; change = 0; // what IG shows at the weekend
  w.now += 5000; w.calls = 0;
  for (let m = 0; m < 60; m += 1) {
    // eslint-disable-next-line no-await-in-loop
    const [q] = (await w.ask()).quotes;
    assert.deepEqual([q.mid, q.change, q.market_closed], [3600, 12, true]);
    w.now += 60_000;
  }
  assert.ok(w.calls <= 60);
  status = 'TRADEABLE'; mid = 3650;
  const [opened] = (await w.ask()).quotes;
  assert.deepEqual([opened.mid, opened.market_closed], [3650, false]);
});

test('nobody watched the close: IG\'s own closing price is used, then kept', () => {
  const closed = priced({ status: 'CLOSED', mid: 3610 });
  const first = keepLastWhenClosed(closed, priced(), T0 - 5 * 3600_000, T0);
  assert.equal(first.mid, 3610);
  const empty = priced({ status: 'OFFLINE', mid: null, price_source: null });
  assert.equal(keepLastWhenClosed(empty, first, T0, T0 + 60_000).mid, 3610);
  assert.equal(keepLastWhenClosed(empty, priced(), T0 - 5 * 3600_000, T0).mid, 3600);
  // Never keep a public stand-in as if it were the closing price.
  const publicOne = priced({ price_source: 'public_fallback', mid: 1 });
  assert.equal(keepLastWhenClosed(closed, publicOne, T0, T0).mid, 3610);
});

test('first start: one loads, the others wait for it; a refusal is reported', async () => {
  const w = world();
  const all = await Promise.all([w.ask(), w.ask(), w.ask()]);
  assert.equal(w.calls, 1);
  assert.ok(all.every((b) => b.quotes.length === 1));
  const broken = world(); broken.refuse = true;
  await assert.rejects(broken.ask()); await assert.rejects(broken.ask());
  assert.equal(broken.calls, 1);
  const helped = world({ fallback: { fallback: true, quotes: [priced({ price_source: 'public_fallback' })] } });
  helped.refuse = true;
  assert.equal((await helped.ask()).fallback, true);
});

test('the app: 5 seconds, "Closed" instead of an alarm, no error box over prices', () => {
  assert.equal(MARKET_LIVE_POLL_MS, 5000);
  assert.equal(quoteStatusLabel(priced({ status: 'EDITS_ONLY' })), 'Closed');
  assert.equal(isClosedQuote(priced()), false);
  assert.match(read('src/views/Market.jsx'), /error && !hasQuotes \? <ErrorBox/);
});

test('SQL 0036: verbatim, additive, out of reach of the app', () => {
  const sql = read('supabase/migrations/0036_v14_3_0_market_snapshots.sql');
  assert.equal(read('upgrade-v14.3.0.sql'), sql);
  assert.ok(read('setup.sql').includes(sql) && read('upgrade.sql').includes(sql));
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on public\.market_snapshots from public, anon, authenticated/);
  assert.doesNotMatch(sql, /drop |delete from|create policy/i);
});
