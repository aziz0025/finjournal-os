// FinJournal OS v13.18.1 — Market details only. At the user's
// explicit request the Market chart, SMC robot, signals/signal
// history, candle collection/import, background evaluator and
// Telegram notifications are removed because the chart slowed
// the app. Market is exactly 10 symbols with live price, bid,
// ask, spread, daily change %, high, low, updated time/status,
// green/red ticks, in one shared section box, responsive.
// IG read-only via existing secret names only, shared cache,
// labelled public fallback, bid/ask never fabricated, correct
// scaling/sanity. SQL drops market-only objects idempotently
// and preserves all user financial/trading-journal data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  MARKET_PRICE_RANGES, MARKET_SECRET_NAMES, MARKET_SYMBOLS,
  changeDirection, formatChange, formatChangePercent,
  formatMarketPrice, formatSpread, isFallbackQuote,
  isMarketSymbol, isPlausibleMarketPrice, quoteStatusLabel,
  sanitizeMarketQuote,
} from '../src/lib/market.js';
import { I18N_ENTRIES } from '../src/lib/i18n-dictionary.js';
import { GUIDE_SECTIONS } from '../src/lib/guideContent.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const view = read('src/views/Market.jsx');
const api = read('src/api.js');
const css = read('src/styles.css');
const edge = read('supabase/functions/market-prices/index.ts');
const bundle = read('edge-functions/market-prices.ts');
const delta = read('upgrade-v13.18.0.sql');
const EXPECTED = ['XAUUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF',
  'XAGUSD', 'BTCUSD', 'US30', 'NAS100', 'USOIL'];

test('exactly 10 symbols, exact order, decimals and sanity ranges', () => {
  assert.deepEqual(MARKET_SYMBOLS.map((s) => s.symbol), EXPECTED);
  assert.deepEqual(MARKET_SYMBOLS.map((s) => s.decimals),
    [2, 5, 5, 3, 5, 3, 2, 2, 2, 2]);
  assert.deepEqual(Object.keys(MARKET_PRICE_RANGES), EXPECTED);
  assert.deepEqual(MARKET_PRICE_RANGES.EURUSD, [0.2, 5]);
  assert.deepEqual(MARKET_PRICE_RANGES.BTCUSD, [1000, 2000000]);
  for (const s of EXPECTED) assert.ok(isMarketSymbol(s), s);
  assert.equal(isMarketSymbol('ETHUSD'), false);
  assert.deepEqual(MARKET_SECRET_NAMES,
    ['IG_USERNAME', 'IG_PASSWORD', 'IG_API_KEY', 'IG_ENV']);
  // Edge function carries the same 10 symbols in the same order.
  const edgeSymbols = [...edge.matchAll(/symbol: "([A-Z0-9]+)"/g)]
    .map((m) => m[1]);
  assert.deepEqual(edgeSymbols, EXPECTED);
  for (const epic of ['CS.D.CFDGOLD.CFD.IP', 'CS.D.EURUSD.TODAY.IP',
    'CS.D.GBPUSD.TODAY.IP', 'CS.D.USDJPY.TODAY.IP',
    'CS.D.USDCHF.TODAY.IP', 'CS.D.USCSI.TODAY.IP',
    'CS.D.BITCOIN.TODAY.IP', 'IX.D.DOW.DAILY.IP',
    'IX.D.NASDAQ.CASH.IP', 'CC.D.CL.USS.IP']) {
    assert.ok(edge.includes(epic), epic);
  }
});

test('formatting per symbol; implausible/zero never displays', () => {
  assert.equal(formatMarketPrice(3653.5, 'XAUUSD'), '3,653.50');
  assert.equal(formatMarketPrice(1.06814, 'EURUSD'), '1.06814');
  assert.equal(formatMarketPrice(161.668, 'USDJPY'), '161.668');
  assert.equal(formatMarketPrice(41.24, 'XAGUSD'), '41.240');
  assert.equal(formatMarketPrice(46253.5, 'BTCUSD'), '46,253.50');
  assert.equal(formatMarketPrice(0, 'XAUUSD'), '—');
  assert.equal(formatMarketPrice(10681.45, 'EURUSD'), '—'); // undivided points
  assert.equal(formatMarketPrice(0.00011, 'EURUSD'), '—'); // mis-scaled
  assert.equal(isPlausibleMarketPrice('USOIL', 78.5), true);
  assert.equal(isPlausibleMarketPrice('USOIL', 78500), false);
});

test('sanitize: spread only from real bid/ask; fallback never fabricates', () => {
  const q = sanitizeMarketQuote({ symbol: 'EURUSD', bid: 1.06810,
    ask: 1.06824, mid: 1.06817, price_source: 'snapshot', available: true });
  assert.ok(Math.abs(q.spread - 0.00014) < 1e-9);
  assert.equal(formatSpread(q), '0.00014');
  const pub = sanitizeMarketQuote({ symbol: 'BTCUSD', bid: null, ask: null,
    mid: 46253.5, spread: 999, price_source: 'public_fallback',
    is_fallback: true, available: true });
  assert.equal(pub.bid, null);
  assert.equal(pub.ask, null);
  assert.equal(pub.spread, null);
  assert.equal(formatSpread(pub), '—');
  assert.equal(isFallbackQuote(pub), true);
  assert.equal(quoteStatusLabel(pub), 'Public quote');
  const bad = sanitizeMarketQuote({ symbol: 'XAUUSD', bid: 0, ask: 0,
    mid: 0, change: 5, change_percent: 1, price_source: 'snapshot',
    available: true });
  assert.equal(bad.mid, null);
  assert.equal(bad.price_source, null);
  assert.equal(bad.available, false);
  assert.equal(bad.change, null);
  assert.equal(formatChange(bad), '—');
});

test('daily change formatting and direction', () => {
  const up = { symbol: 'XAUUSD', mid: 3653.5, change: 12.4, change_percent: 0.34 };
  assert.equal(formatChange(up), '+12.40 (+0.34%)');
  assert.equal(formatChangePercent(up), '+0.34%');
  assert.equal(changeDirection(up), 'up');
  const down = { symbol: 'EURUSD', mid: 1.06817, change: -0.0012, change_percent: -0.11 };
  assert.equal(changeDirection(down), 'down');
  assert.match(formatChange(down), /^−0\.00120 \(−0\.11%\)$/);
});

test('Market page: one shared box, all detail labels, no removed UI', () => {
  assert.match(view, /card section-box market-section/);
  assert.equal((view.match(/section-box market-section/g) || []).length, 1);
  // Status shows once (badge) and daily change once (with its %);
  // the duplicate DetailRows are gone.
  for (const label of ['Bid', 'Ask', 'Spread', 'Daily change',
    'High', 'Low', 'Updated']) {
    assert.ok(view.includes(label), label);
  }
  assert.doesNotMatch(view, /DetailRow label="Status"|DetailRow label="Daily change"|DetailRow label="Change %"/);
  assert.match(view, /MARKET_SYMBOLS\.map/);
  assert.match(view, /Public quote — no bid\/ask from IG right now\./);
  const viewCode = view.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(viewCode,
    /market-chart|analyzeSmc|Import history|Telegram|background_evaluate|timeframe/i);
  assert.doesNotMatch(api,
    /fetchMarketSignals|recordMarketSignal|fetchTelegramStatus|runMarketBackgroundEvaluation|saveMarketPushSubscription/);
  assert.match(api, /fetchMarketPrices/);
});

test('heavy Market code deleted from the bundle inputs', () => {
  for (const f of ['src/lib/smc.js', 'src/lib/signals.js',
    'src/lib/chartViewport.js', 'src/lib/mtImport.js',
    'supabase/functions/_shared/market-smc.ts',
    'scripts/build-market-shared.py',
    'BACKGROUND-EVALUATOR-SETUP-v13.15.2.md',
    'BACKGROUND-EVALUATOR-SETUP-v13.15.3.md']) {
    assert.equal(existsSync(new URL(`../${f}`, import.meta.url)), false, f);
  }
  assert.doesNotMatch(css, /\.smc-|\.signal-|\.market-chart|\.market-import/);
  const sw = read('public/sw.js');
  assert.doesNotMatch(sw, /addEventListener\('push'|notificationclick/);
});

test('edge: snapshot only, read-only IG, scaling, cache, fallback', () => {
  for (const src of [edge, bundle]) {
    assert.match(src, /action !== "snapshot"/);
    assert.match(src, /invalid_action/);
    // Only IG read endpoints: session login + markets snapshot/search.
    assert.match(src, /"\/session"/);
    assert.match(src, /\/markets\?epics=/);
    assert.match(src, /filter=SNAPSHOT_ONLY/);
    assert.match(src, /searchTerm=/);
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code,
      /\/positions|\/working-orders|\/accounts|\/prices|api\.telegram|TELEGRAM_|market_signals|market_candles|background_evaluate|x-market-cron-secret/);
    // Existing secret names only.
    assert.match(src,
      /SECRET_NAMES = \["IG_USERNAME", "IG_PASSWORD", "IG_API_KEY", "IG_ENV"\]/);
    // Scaling: FX points /10000, JPY+silver /100, rest real.
    assert.match(src, /symbol: "EURUSD"[^}]*scale: 10_000/);
    assert.match(src, /symbol: "GBPUSD"[^}]*scale: 10_000/);
    assert.match(src, /symbol: "USDCHF"[^}]*scale: 10_000/);
    assert.match(src, /symbol: "USDJPY"[^}]*scale: 100,/);
    assert.match(src, /symbol: "XAGUSD"[^}]*scale: 100,/);
    assert.match(src, /symbol: "BTCUSD"[^}]*scale: 1,/);
    assert.match(src, /divisors = \[1, def\.scale, def\.scale \* 10\]/);
    // Shared cache + backoff + probe throttle + per-user bucket.
    assert.match(src, /await serveMarket\(\{/);
    assert.match(src, /EPIC_PROBE_INTERVAL_MS = 300_000/);
    assert.match(src, /180, 60_000/);
    // Labelled public fallback for all 10, bid/ask stay null.
    assert.match(src, /public_fallback/);
    assert.match(src, /MARKET_PUBLIC_FALLBACK/);
    for (const t of ['xauusd', 'eurusd', 'gbpusd', 'usdjpy', 'usdchf',
      'xagusd', 'btc.v', '^dji', '^ndx', 'cl.f']) {
      assert.ok(src.includes(`stooq: "${t}"`), t);
    }
    // Only the shared price snapshot is stored (v14.3.0).
    assert.doesNotMatch(code, /client\.from\(|\.rpc\(/);
    assert.deepEqual([...code.matchAll(/svc\.from\("(\w+)"\)/g)].map((m) => m[1])
      .filter((t) => /market/.test(t)), ['market_snapshots']);
  }
});

test('SQL delta: cron unschedule, market-only drops, no CASCADE, user data safe', () => {
  assert.equal(delta, read(
    'supabase/migrations/0032_v13_18_0_market_details_only.sql'));
  assert.match(delta, /finjournal-market-background-every-minute/);
  assert.match(delta, /pg_extension where extname = 'pg_cron'/);
  assert.match(delta, /cron\.unschedule/);
  for (const t of ['market_signal_notifications', 'market_background_runs',
    'market_push_subscriptions', 'market_notification_prefs',
    'market_signals', 'market_candles']) {
    assert.match(delta, new RegExp(`drop table if exists public\\.${t};`), t);
  }
  for (const fn of ['invoke_market_background_evaluator',
    'upsert_market_signal', 'import_market_candles',
    'record_market_quotes', 'prune_market_candles']) {
    assert.match(delta, new RegExp(`drop function if exists public\\.${fn}\\(`), fn);
  }
  const body = delta.replace(/^--.*$/gm, '');
  assert.doesNotMatch(body, /cascade/i);
  assert.doesNotMatch(body,
    /drop table if exists public\.(profiles|accounts|transactions|transfers|budgets|plans|work_entries|shopping_lists|debts|trading_accounts|trades)\b/);
  assert.match(delta, /'schema_version','13.18.0'/);
  for (const f of ['setup.sql', 'upgrade.sql']) {
    const sql = read(f);
    assert.ok(sql.indexOf('v13.18.0 delta (0032)')
      > sql.indexOf('v13.17.9 delta (0031)'), f);
    assert.ok(sql.includes('13.18.1'), f);
  }
});

test('Guide + i18n: Market details, 10 symbols, EN/DE/FA', () => {
  const market = GUIDE_SECTIONS.find((s) => s.id === 'market')
    || GUIDE_SECTIONS.find((s) => /Market/.test(s.title || ''));
  assert.ok(market, 'market guide section');
  const text = JSON.stringify(market);
  assert.match(text, /Market details/);
  for (const s of EXPECTED) assert.ok(text.includes(s), s);
  assert.match(text, /no chart/i);
  const byEn = new Map(I18N_ENTRIES.map(([en, de, fa]) => [en, { de, fa }]));
  for (const en of ['Market details', 'Daily change', 'Change %', 'High',
    'Low', 'Updated', 'Public quote — no bid/ask from IG right now.',
    'Live details for 10 symbols — price, bid, ask, spread, daily change, high and low. Read-only; nothing here can trade.']) {
    const entry = byEn.get(en);
    assert.ok(entry, en);
    assert.ok(entry.de && entry.de !== en, `${en} de`);
    assert.ok(entry.fa && entry.fa !== en, `${en} fa`);
  }
});

test('CSS: shared box, responsive grid, tick flash, no coloured side lines', () => {
  const layer = css.slice(css.indexOf('v13.18.1 — Market details only'),
    css.indexOf('v13.17.3 — Guide'));
  assert.match(layer, /#0A0A0A/);
  assert.match(layer, /#00cdc6/);
  assert.match(layer, /market-quotes/);
  assert.match(layer, /@media/);
  assert.doesNotMatch(layer, /border-(left|right):[1-9]/);
  const ticks = css.slice(css.indexOf('v13.18.1 — Market details live ticks'));
  assert.match(ticks, /market-tick-flash-up/);
  assert.match(ticks, /market-tick-flash-down/);
  assert.match(ticks, /prefers-reduced-motion:reduce/);
});
