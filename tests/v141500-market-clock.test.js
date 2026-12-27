/* v14.15.0 — the Market Clock follows the real forex week, and a
 * weekend product of IG never stands in for the real symbol. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { forexMarketAt } from '../src/lib/marketHours.js';
import { marketClock, sessionLabelAt } from '../src/lib/compute.js';
import { sessionsAt } from '../src/sessions.js';

const at = (iso) => new Date(iso);
const load = (ts) => import(`data:text/javascript;base64,${Buffer.from(
  transformSync(ts, { loader: 'ts', format: 'esm' }).code).toString('base64')}`);
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('market week: Sunday to Friday 17:00 New York, summer, winter and in between', () => {
  for (const [closed, open] of [
    ['2026-12-06T21:59:59Z', '2026-12-06T22:00:00Z'], // winter
    ['2026-07-05T20:59:59Z', '2026-07-05T21:00:00Z'], // summer
    ['2026-03-08T20:59:59Z', '2026-03-08T21:00:00Z'], // New York's clocks changed today
    ['2026-11-01T21:59:59Z', '2026-11-01T22:00:00Z'], // and back
    ['2026-12-11T22:00:00Z', '2026-12-11T21:59:59Z'], // Friday close
    ['2026-07-10T21:00:00Z', '2026-07-10T20:59:59Z'],
  ]) {
    assert.equal(forexMarketAt(at(closed)).open, false, closed);
    assert.equal(forexMarketAt(at(open)).open, true, open);
  }
  assert.equal(new Date(forexMarketAt(at('2026-12-12T12:00:00Z')).changesAt).toISOString(),
    '2026-12-13T22:00:00.000Z');
});

test('Christmas and New Year are closed, and the next opening skips the weekend', () => {
  const xmas = forexMarketAt(at('2026-12-25T10:00:00Z'));
  assert.deepEqual([xmas.open, xmas.reason, new Date(xmas.changesAt).toISOString()],
    [false, 'christmas', '2026-12-27T22:00:00.000Z']);
  assert.equal(forexMarketAt(at('2026-12-24T21:00:00Z')).open, true);
  assert.equal(forexMarketAt(at('2026-12-31T22:00:00Z')).reason, 'new_year');
  // In the middle of the week it opens again the same evening.
  assert.equal(forexMarketAt(at('2025-12-25T22:00:00Z')).open, true);
  assert.equal(sessionLabelAt(at('2026-12-25T14:00:00Z')), 'Off-hours');
});

test('on Sunday evening Sydney waits for the market, countdown included', () => {
  const sydney = marketClock('Europe/Berlin', at('2026-12-27T20:16:00Z')).sessions[0];
  assert.equal(sydney.is_open, false);
  assert.equal(sydney.opens_at_utc, '2026-12-27T22:00:00.000Z');
  assert.equal(sydney.closes_at_utc, '2026-12-28T05:00:00.000Z');
  assert.equal(sydney.shortened, true);
  assert.equal(marketClock('Europe/Berlin', at('2026-12-27T22:00:00Z')).sessions[0].is_open, true);
});

test('two years, every 15 minutes: open and closed always agree', () => {
  let previous = null;
  for (let ms = Date.parse('2026-01-01T00:00Z'); ms < Date.parse('2028-01-01T00:00Z'); ms += 900_000) {
    const now = new Date(ms);
    const market = forexMarketAt(now).open;
    const { open } = sessionsAt(now);
    // The market is open exactly when at least one session is.
    if (market !== open.length > 0) assert.fail(`${now.toISOString()} market ${market}, open ${open}`);
    if (ms % 10_800_000 === 0) { // the full clock every 3 hours
      const clock = marketClock('UTC', now);
      const next = Date.parse(clock.changes_at_utc);
      assert.ok(next > ms);
      if (previous && ms < previous.next) assert.deepEqual(clock.open_sessions, previous.open);
      for (const s of clock.sessions) {
        const from = Date.parse(s.opens_at_utc);
        assert.equal(s.is_open, from <= ms && ms < Date.parse(s.closes_at_utc), `${s.name} ${now.toISOString()}`);
      }
      previous = { next, open: clock.open_sessions };
    }
  }
});

for (const path of ['supabase/functions/market-prices/index.ts', 'edge-functions/market-prices.ts']) {
  test(`weekend markets are never used: ${path}`, async () => {
    const src = read(path);
    const cut = (from, to) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));
    const { isWeekendMarket, likelyEpic } = await load(
      `${cut('export function isWeekendMarket', 'export function scoreEpicCandidate')}\nexport { likelyEpic };`);
    assert.equal(isWeekendMarket('IX.D.SUNEURUSD.CEA.IP'), true);
    assert.equal(isWeekendMarket('X', 'Weekend EUR/USD'), true);
    for (const epic of ['CS.D.EURUSD.CFD.IP', 'CS.D.CFDGOLD.CFDGC.IP', 'CS.D.BITCOIN.CFD.IP', null]) {
      assert.equal(isWeekendMarket(epic), false);
    }
    const def = { epics: ['CS.D.EURUSD.TODAY.IP', 'CS.D.EURUSD.CFD.IP'] };
    assert.equal(likelyEpic(def, ['CS.D.GBPUSD.CFD.IP']), 'CS.D.EURUSD.CFD.IP');
    assert.equal(likelyEpic(def, [null]), 'CS.D.EURUSD.TODAY.IP');
    assert.match(src, /if \(!epic \|\| isWeekendMarket\(/);
  });
}

test('the time of a closing price is a trading day, never Saturday', async () => {
  const { keepLastWhenClosed } = await load(read('supabase/functions/_shared/market-share.ts'));
  const time = (update_time, symbol = 'GBPUSD') => keepLastWhenClosed(
    { symbol, mid: 1.27, price_source: 'snapshot', status: 'EDITS_ONLY', update_time }, undefined, 0, 0).update_time;
  assert.equal(time('2026-12-12T21:59:00.000Z'), '2026-12-11T21:59:00.000Z');
  assert.equal(time('2026-12-26T21:59:00.000Z'), '2026-12-24T21:59:00.000Z');
  assert.equal(time('2026-12-08T22:30:00.000Z'), '2026-12-08T22:30:00.000Z');
  assert.equal(time('2026-12-12T21:59:00.000Z', 'BTCUSD'), '2026-12-12T21:59:00.000Z');
});
