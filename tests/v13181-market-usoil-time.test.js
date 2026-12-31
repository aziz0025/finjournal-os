// FinJournal OS v13.18.1 — Market USOIL + updated-time fix.
// Live bug 1: USOIL blank despite Tradeable. IG quotes US
// crude in cents (8623.5 = $86.24/barrel); v13.18.0 used
// scale 1, so the [1,1000] sanity range rejected every live
// IG oil quote. Fix: scale 100 + magnitude detection, extra
// epic/search terms, Brent/weekend hard-reject, Yahoo CL=F
// labelled public fallback after Stooq cl.f (bid/ask never
// fabricated). Live bug 2: card Updated times 1h behind the
// header in Berlin (CET) because IG's naive local updateTime
// was parsed as user-local. Fix: Edge normalises quote times
// to ISO UTC (updateTimeUTC preferred, naive = Europe/London
// wall time); frontend formats header + cards in the user's
// Settings timezone and reads legacy naive times as London.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  formatMarketDateTime, formatMarketPrice, isPlausibleMarketPrice,
  parseMarketDateTime, sanitizeMarketQuote,
} from '../src/lib/market.js';
import { APP_VERSION } from '../src/utils.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const edge = read('supabase/functions/market-prices/index.ts');
const bundle = read('edge-functions/market-prices.ts');
const view = read('src/views/Market.jsx');
const delta = read('upgrade-v13.18.1.sql');

test('v13.18.1 schema/edge copies; frontend moved to v13.18.2', () => {
  assert.equal(APP_VERSION, '14.26.0');
  for (const f of [
    'package.json', 'package-lock.json', 'index.html',
    'public/version.json', 'public/sw.js', 'src/styles.css',
    'README.md', 'UPLOAD-LIST-v14.26.0.txt',
  ]) assert.ok(read(f).includes('14.26.0'), f);
  for (const f of [
    'setup.sql', 'upgrade.sql', 'upgrade-v13.18.1.sql',
    'supabase/migrations/0033_v13_18_1_market_usoil_time.sql',
    'edge-functions/market-prices.ts', 'UPLOAD-LIST-v13.18.1.txt',
  ]) assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|14\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
  assert.equal(JSON.parse(read('public/version.json')).version, '14.26.0');
  assert.match(read('public/sw.js'), /SW_VERSION = '14\.26\.0'/);
  assert.match(read('index.html'), /name="app-version" content="14\.26\.0"/);
  const stamps = [...read('src/styles.css')
    .matchAll(/--fj-css-version:"?([\d.]+)/g)].map((m) => m[1]);
  assert.equal(stamps[stamps.length - 1], '14.26.0');
  assert.ok(bundle.startsWith(
    '// FinJournal OS v14.3.0 — market-prices (single-file paste bundle)'));
});

test('USOIL: IG cents scale 100, epics, search terms, hard rejects', () => {
  // The cents quote itself: rejected raw, plausible scaled.
  assert.equal(isPlausibleMarketPrice('USOIL', 8623.5), false);
  assert.equal(isPlausibleMarketPrice('USOIL', 8623.5 / 100), true);
  assert.equal(formatMarketPrice(8623.5 / 100, 'USOIL'), '86.24');
  assert.equal(formatMarketPrice(8623.5, 'USOIL'), '—');
  for (const src of [edge, bundle]) {
    assert.match(src, /symbol: "USOIL"[^}]*scale: 100,/);
    for (const epic of ['CC.D.CL.USS.IP', 'CC.D.CL.BMU.IP',
      'EN.D.CL.Month1.IP', 'CC.D.CL.CFD.IP']) {
      assert.ok(src.includes(epic), epic);
    }
    assert.match(src,
      /searches: \["Oil - US Crude", "US Crude", "Crude Oil"\]/);
    // Brent / Weekend Oil can never fill in for WTI.
    assert.match(src, /name\.includes\("brent"\) \|\| name\.includes\("weekend"\)\)\) return -1000/);
    // Magnitude detection preserved: real-price rows undivided.
    assert.match(src, /divisors = \[1, def\.scale, def\.scale \* 10\]/);
    // Stooq cl.f first, Yahoo CL=F second, both labelled public.
    assert.match(src, /stooq: "cl\.f"/);
    assert.match(src, /yahoo_cl_f/);
    assert.match(src, /chart\/CL%3DF/);
    assert.match(src, /export function parseYahooQuote/);
    assert.match(src, /regularMarketPrice/);
    // Fallback never fabricates bid/ask/spread.
    assert.match(src, /quote\.bid = null; quote\.ask = null; quote\.spread = null;/);
  }
  // A scaled IG oil quote sanitizes to a real two-way price:
  // bid 8623.5c, ask 8629.5c, change -77.0c, high/low in cents.
  const q = sanitizeMarketQuote({
    symbol: 'USOIL', bid: 8623.5 / 100, ask: 8629.5 / 100,
    mid: (8623.5 + 8629.5) / 200, high: 8761.5 / 100,
    low: 8613.5 / 100, change: -77.0 / 100, change_percent: -0.88,
    price_source: 'snapshot', status: 'TRADEABLE', available: true,
  });
  assert.equal(formatMarketPrice(q.mid, 'USOIL'), '86.27');
  assert.ok(Math.abs(q.spread - 0.06) < 1e-9);
  assert.equal(q.change, -0.77);
});

test('updated times: ISO UTC + Settings timezone, header = cards', () => {
  // Winter (CET, UTC+1): header fetched_at and card update_time
  // for the same instant must render identically in Berlin.
  const fetched = '2026-12-22T20:19:05.000Z';
  assert.equal(formatMarketDateTime(fetched, 'Europe/Berlin'),
    '22 Dec 2026, 21:19:05');
  assert.equal(formatMarketDateTime('2026-12-22T20:19:05.000Z', 'Europe/Berlin'),
    formatMarketDateTime(fetched, 'Europe/Berlin'));
  // Legacy naive IG local (London) times from an older function:
  // winter GMT = UTC, summer BST = UTC+1; both land 1h ahead in
  // Berlin, matching the header instead of trailing it.
  assert.equal(formatMarketDateTime('2026/12/22 20:19:05', 'Europe/Berlin'),
    '22 Dec 2026, 21:19:05');
  assert.equal(formatMarketDateTime('2026-07-22 20:19:05', 'Europe/Berlin'),
    '22 Jul 2026, 21:19:05');
  assert.equal(parseMarketDateTime('2026-07-22 20:19:05').toISOString(),
    '2026-07-22T19:19:05.000Z');
  assert.equal(parseMarketDateTime('22/12/2026 20:19:05').toISOString(),
    '2026-12-22T20:19:05.000Z');
  // Epoch ms / s and explicit offsets are instants as-is.
  assert.equal(parseMarketDateTime(Date.parse(fetched)).toISOString(), fetched);
  assert.equal(parseMarketDateTime(Date.parse(fetched) / 1000).toISOString(),
    fetched);
  assert.equal(parseMarketDateTime('2026-12-22T21:19:05+01:00').toISOString(),
    fetched);
  // A different Settings timezone is honoured for both lines.
  assert.equal(formatMarketDateTime(fetched, 'Europe/London'),
    '22 Dec 2026, 20:19:05');
  assert.equal(formatMarketDateTime(fetched, 'Not/AZone'),
    formatMarketDateTime(fetched));
  // Edge: UTC field preferred, naive read as Europe/London,
  // fallback stamp becomes the card updated time.
  for (const src of [edge, bundle]) {
    assert.match(src, /igUpdateTimeIso\(snapshot\.updateTimeUTC, snapshot\.updateTime\)/);
    assert.match(src, /igUpdateTimeIso\(row\.updateTimeUTC, row\.updateTime\)/);
    assert.match(src, /"Europe\/London"/);
    assert.match(src, /quote\.update_time = quote\.fallback_time/);
    assert.doesNotMatch(src,
      /update_time: typeof (snapshot|row)\.updateTime === "string"/);
  }
  // Frontend: user Settings timezone threaded to header + cards.
  assert.match(view, /export default function Market\(\{ user \}\)/);
  assert.match(view, /const timeZone = user\?\.timezone/);
  assert.match(view, /formatMarketDateTime\(snapshot\.fetched_at, timeZone\)/);
  assert.match(view, /formatMarketDateTimeShort\(updated, timeZone\)/);
  assert.match(view, /timeZone=\{timeZone\}/);
});

test('SQL delta 0033: stamp only, ordered after 0032, data safe', () => {
  assert.equal(delta, read(
    'supabase/migrations/0033_v13_18_1_market_usoil_time.sql'));
  assert.match(delta, /v13\.18\.1 delta \(0033\)/);
  assert.match(delta, /'schema_version','13\.18\.1'/);
  const body = delta.replace(/^--.*$/gm, '');
  assert.doesNotMatch(body,
    /create table|alter table|drop table|drop function|delete from|create policy|cascade/i);
  for (const f of ['setup.sql', 'upgrade.sql']) {
    const sql = read(f);
    assert.ok(sql.indexOf('v13.18.1 delta (0033)')
      > sql.indexOf('v13.18.0 delta (0032)'), f);
  }
});

test('upload list + README: deploy order, styles.css, deletions', () => {
  const list = read('UPLOAD-LIST-v13.18.1.txt');
  assert.match(list, /redeploy ONLY the market-prices Edge Function/);
  assert.match(list, /src\/styles\.css must be in the upload/);
  assert.match(list, /upgrade-v13\.18\.1\.sql/);
  assert.match(list, /0033_v13_18_1_market_usoil_time\.sql/);
  assert.match(list, /Telegram notifications are removed/);
  assert.match(list, /Delete from the GitHub repo/);
  assert.match(list, /src\/lib\/smc\.js/);
  assert.match(read('README.md'),
    /## Upgrade to v13\.18\.1 \(Market USOIL \+ updated-time fix\)/);
});
