// FinJournal OS v13.18.1 — Market live price movement, details
// only: 2s snapshot polling while Market is open, Live is on and
// the tab is visible; exactly 10 symbols with price/bid/ask/
// spread/daily change/high/low/status/updated, green up / red
// down tick flash from real received quotes only. No chart, SMC
// robot, signals, candle collection/import, background evaluator
// or Telegram. Server: one shared 1.5s snapshot cache for all
// users, failure backoff (10s, 30s on IG 429), once-a-minute
// epic probing, per-user polling bucket 180/min. Stale (>10s)
// is labelled, never live. Trilingual EN/DE/FA RTL, logo,
// shared-section-box Jet Black #0A0A0A / thin #00cdc6 and cache
// self-update preserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';
import {
  MARKET_LIVE_POLL_MS, MARKET_STALE_AFTER_MS,
  isSnapshotStale, snapshotBackoffMs, tickDirection,
} from '../src/lib/market.js';
import { I18N_ENTRIES } from '../src/lib/i18n-dictionary.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/styles.css');
const view = read('src/views/Market.jsx');
const edge = read('supabase/functions/market-prices/index.ts');
const bundle = read('edge-functions/market-prices.ts');
const delta = read('upgrade-v13.18.0.sql');

test('v13.18.1 version in every copy, css stamp bumped', () => {
  assert.equal(APP_VERSION, '14.14.0');
  for (const f of ['package.json', 'package-lock.json', 'src/utils.js',
    'src/lib/money.js', 'src/lib/compute.js', 'index.html',
    'public/sw.js', 'public/version.json', '.env.example',
    'setup.sql', 'upgrade.sql', 'upgrade-v13.18.1.sql',
    'supabase/migrations/0033_v13_18_1_market_usoil_time.sql',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts',
    'edge-functions/market-prices.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|14\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
  }
  assert.equal(JSON.parse(read('public/version.json')).version, '14.14.0');
  assert.match(read('public/sw.js'), /SW_VERSION = '14.14.0'/);
  const stamps = [...css.matchAll(/--fj-css-version:"?([\d.]+)/g)]
    .map((m) => m[1]);
  assert.equal(stamps[stamps.length - 1], '14.14.0');
  assert.match(read('src/lib/serviceWorker.js'), /fj-css-version/);
});

test('SQL delta: market-only cleanup, ordered after 0031', () => {
  assert.equal(delta, read(
    'supabase/migrations/0032_v13_18_0_market_details_only.sql'));
  assert.match(delta, /finjournal-market-background-every-minute/);
  assert.match(delta, /'schema_version','13.18.0'/);
  for (const f of ['setup.sql', 'upgrade.sql']) {
    const sql = read(f);
    assert.ok(sql.indexOf('v13.18.0 delta (0032)')
      > sql.indexOf('v13.17.9 delta (0031)'), f);
  }
});

test('live cadence constants: 5s poll, 20s delayed (v14.3.0)', () => {
  assert.equal(MARKET_LIVE_POLL_MS, 5_000);
  assert.equal(MARKET_STALE_AFTER_MS, 20_000);
  assert.ok(Math.ceil(60_000 / MARKET_LIVE_POLL_MS) <= 12);
});

test('tick direction + backoff (longer on 429, capped)', () => {
  assert.equal(tickDirection(2600, 2600.5), 'up');
  assert.equal(tickDirection(2600.5, 2600), 'down');
  assert.equal(tickDirection(2600, 2600), 'flat');
  assert.equal(tickDirection(undefined, 2600), 'flat');
  assert.equal(snapshotBackoffMs(1), 10_000);
  assert.equal(snapshotBackoffMs(2), 20_000);
  assert.equal(snapshotBackoffMs(3), 30_000);
  assert.equal(snapshotBackoffMs(9), 30_000);
  assert.equal(snapshotBackoffMs(1, { rateLimited: true }), 15_000);
  assert.equal(snapshotBackoffMs(2, { rateLimited: true }), 30_000);
  assert.equal(snapshotBackoffMs(9, { rateLimited: true }), 30_000);
});

test('stale detection: >20s old or missing timestamp is stale', () => {
  const now = Date.parse('2026-12-22T10:00:30.000Z');
  assert.equal(isSnapshotStale('2026-12-22T10:00:18.000Z', now), false);
  assert.equal(isSnapshotStale('2026-12-22T10:00:10.000Z', now), false);
  assert.equal(isSnapshotStale('2026-12-22T10:00:09.000Z', now), true);
  assert.equal(isSnapshotStale(null, now), true);
  assert.equal(isSnapshotStale('not-a-date', now), true);
});

test('frontend scheduler: 5s, visible-only, backoff, dedupe, in-flight guard', () => {
  assert.match(view, /SNAPSHOT_REFRESH_MS = MARKET_LIVE_POLL_MS/);
  assert.match(view, /visibilitychange/);
  assert.match(view, /if \(!autoRefresh \|\| !documentVisible\) return undefined/);
  assert.match(view, /snapshotBackoffMs\(result\?\.failures \|\| 1/);
  assert.match(view, /rateLimited: Boolean\(result\?\.rateLimited\)/);
  assert.match(view, /err\?\.status === 429/);
  assert.match(view, /if \(inFlight\.current\) return \{ ok: false, skipped: true \}/);
  assert.match(view, /const duplicate = result\?\.fetched_at/);
  assert.match(view, /poll_after_ms/);
  // No chart/candle/SMC/signal code paths remain in the page.
  assert.doesNotMatch(view, /applyLiveQuoteToCandles|analyzeSmc|market-chart|Import history/);
  assert.match(view, /market-stale-badge">Delayed</);
  assert.match(view, /market-stale-badge">Closed</);
  assert.match(view, /market-tick is-\$\{tick\?\.direction/);
  assert.match(view, /Prices update every 5 seconds while a market is open/);
});

test('edge: shared snapshot, poll hint, failure pause, probe throttle, 180/min', () => {
  for (const src of [edge, bundle]) {
    // Timing itself is tested by running it: v14300-market-share.
    assert.match(src, /await serveMarket\(\{/);
    assert.match(src, /EPIC_PROBE_INTERVAL_MS = 300_000/);
    assert.match(src, /epicProbeDue\(def\.symbol\)/);
    assert.match(src, /rateLimitOk\(`market-prices:\$\{caller\.id\}`, 180, 60_000\)/);
    assert.doesNotMatch(src, /igGet\([^)]*\/prices/);
    assert.match(src, /\/markets\?epics=/);
  }
  const config = read('supabase/config.toml');
  assert.match(config, /\[functions\.market-prices\]\nverify_jwt = false/);
  assert.equal((config.match(/verify_jwt = true/g) || []).length, 4);
});

test('CSS: tick flash, live/stale badges, shared box preserved', () => {
  const layer = css.slice(css.indexOf('v13.18.1 — Market details live ticks'));
  assert.match(layer, /market-tick-flash-up/);
  assert.match(layer, /market-tick-flash-down/);
  assert.match(layer, /\.market-live-badge/);
  assert.match(layer, /\.market-stale-badge/);
  assert.match(layer, /prefers-reduced-motion:reduce/);
  assert.doesNotMatch(layer, /market-chart|market-price-label/);
  const box = css.slice(css.indexOf('v13.18.1 — Market details only'));
  assert.match(box, /#0A0A0A/);
  assert.match(box, /#00cdc6/);
});

test('trilingual strings for the live-tick UI', () => {
  const byEn = new Map(I18N_ENTRIES.map(([en, de, fa]) => [en, { de, fa }]));
  for (const en of ['Delayed', 'Closed',
    'Prices update every 5 seconds while a market is open. A closed market keeps its last price until it opens again.']) {
    const entry = byEn.get(en);
    assert.ok(entry, en);
    assert.ok(entry.de && entry.fa, en);
  }
  assert.match(read('src/lib/guideContent.js'),
    /prices update every 5 seconds/);
});

test('chart/SMC/signals/background/Telegram removed, upload list complete', () => {
  for (const f of ['src/lib/smc.js', 'src/lib/signals.js',
    'src/lib/chartViewport.js', 'src/lib/mtImport.js',
    'supabase/functions/_shared/market-smc.ts',
    'scripts/build-market-shared.py']) {
    assert.equal(existsSync(new URL(`../${f}`, import.meta.url)), false, f);
  }
  const list = read('UPLOAD-LIST-v13.18.1.txt');
  assert.match(list, /redeploy ONLY the market-prices Edge Function/);
  assert.match(list, /Verify JWT OFF for market-prices only/);
  assert.match(list, /src\/styles\.css must be in the upload/);
  assert.match(list, /src\/views\/Market\.jsx/);
  assert.match(list, /upgrade-v13.18.1\.sql/);
  assert.match(list,
    /supabase\/migrations\/0032_v13_18_0_market_details_only\.sql/);
  const runtime = list.split('Runtime files (text-only, UTF-8):\n')[1]
    .split('\n\nBinary files')[0];
  assert.doesNotMatch(runtime, /\.png|\.jpg|\.ico/);
  assert.match(list, /Binary files \(separated/);
});
