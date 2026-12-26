// FinJournal OS v13.19.2 — Market public fallback on IG outage.
// Live bug: IG HTTP 403
// error.public-api.exceeded-api-key-allowance (API-key allowance
// exhausted) at login/bulk snapshot returned 502 with no quotes,
// so Market showed only the error and no cards. Root cause: the
// labelled public fallback only filled a symbol IG was not
// quoting AFTER a successful bulk call; an IG upstream failure
// threw before any quote existed. Fix: the Edge Function serves
// an all-10-symbols labelled public-fallback snapshot on any IG
// upstream failure (bid/ask/spread stay null, never fabricated),
// cached/polled at 60s so the allowance is not hammered; if
// every public source also fails, the original IG error is
// rethrown (honest error + Retry, not 10 empty cards). Auth is
// unchanged: fallback only after signed-in approved-user checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MARKET_SYMBOLS, isFallbackQuote, quoteStatusLabel,
  sanitizeMarketQuote,
} from '../src/lib/market.js';
import { APP_VERSION } from '../src/utils.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const edge = read('supabase/functions/market-prices/index.ts');
const bundle = read('edge-functions/market-prices.ts');
const view = read('src/views/Market.jsx');

test('v13.19.9 version stamps; market-prices bundle regenerated', () => {
  assert.equal(APP_VERSION, '13.19.12');
  assert.equal(JSON.parse(read('public/version.json')).version, '13.19.12');
  assert.ok(bundle.startsWith(
    '// FinJournal OS v13.19.2 — market-prices (single-file paste bundle)'));
  assert.ok(read('UPLOAD-LIST-v13.19.6.txt').includes('13.19.6'));
});

test('allowance-403 upstream failure engages all-symbols fallback', () => {
  for (const src of [edge, bundle]) {
    // Wrapper: IG snapshot failure -> public fallback snapshot.
    assert.match(src, /async function fetchSnapshot\(config: IgConfig\)/);
    assert.match(src, /return await fetchIgSnapshot\(config\);/);
    assert.match(src, /if \(!isIgUpstreamFailure\(err\)\) throw err;/);
    assert.match(src, /return fetchPublicFallbackSnapshot\(config, err as IgError\);/);
    assert.match(src, /exceeded-api-key-allowance/);
    // All 10 symbols built from empty quotes + public fill.
    assert.match(src, /const quotes: Quote\[\] = SYMBOLS\.map\(\(def\) => toQuote\(def, null\)\);/);
    assert.match(src, /applyPublicFallback\(quote, pub\);/);
    // Labelled, with sanitized IG error, 60s cache + poll.
    assert.match(src, /fallback: true,/);
    assert.match(src, /source: "Public fallback \(IG unavailable\)"/);
    assert.match(src, /ig_error: \{ status: igError\.status, code \}/);
    assert.match(src, /poll_after_ms: FALLBACK_POLL_AFTER_MS,/);
    assert.match(src, /cache_ms: FALLBACK_SNAPSHOT_CACHE_MS,/);
    assert.match(src, /FALLBACK_SNAPSHOT_CACHE_MS = 60_000/);
    assert.match(src, /FALLBACK_POLL_AFTER_MS = 60_000/);
    // Every public source failed -> honest original IG error.
    assert.match(src, /if \(!quotes\.some\(\(quote\) => quote\.mid !== null\)\) throw igError;/);
    // Cache honours the declared 60s fresh window.
    assert.match(src, /hit\.freshMs \?\? freshMs/);
    assert.match(src, /freshMs: bodyFreshMs/);
  }
});

test('fallback quotes: priced, labelled, no fabricated bid/ask/spread', () => {
  // Shape the Edge fallback builder emits per symbol.
  const prices = {
    XAUUSD: 2650.5, EURUSD: 1.0688, GBPUSD: 1.2712, USDJPY: 161.66,
    USDCHF: 0.8845, XAGUSD: 41.24, BTCUSD: 97400, US30: 44100,
    NAS100: 21300, USOIL: 86.24,
  };
  assert.equal(MARKET_SYMBOLS.length, 10);
  for (const def of MARKET_SYMBOLS) {
    const clean = sanitizeMarketQuote({
      symbol: def.symbol, name: def.name, bid: null, ask: null,
      spread: null, mid: prices[def.symbol],
      last_price: prices[def.symbol], high: null, low: null,
      change: null, change_percent: null,
      price_source: 'public_fallback', is_fallback: true,
      fallback_time: '2026-12-26T00:00:00.000Z',
      update_time: '2026-12-26T00:00:00.000Z',
      status: null, available: true,
    });
    assert.equal(clean.mid, prices[def.symbol], def.symbol);
    assert.equal(clean.bid, null, def.symbol);
    assert.equal(clean.ask, null, def.symbol);
    assert.equal(clean.spread, null, def.symbol);
    assert.equal(isFallbackQuote(clean), true, def.symbol);
    assert.equal(quoteStatusLabel(clean), 'Public quote', def.symbol);
  }
  // applyPublicFallback itself nulls bid/ask/spread in the Edge fn.
  for (const src of [edge, bundle]) {
    assert.match(src, /quote\.bid = null; quote\.ask = null; quote\.spread = null;/);
  }
});

test('auth not weakened: fallback only after approved-user checks', () => {
  for (const src of [edge, bundle]) {
    const caller = src.indexOf('const caller = await getCaller(svc, req);');
    const approved = src.indexOf('profile.status !== "approved"');
    const snapshot = src.indexOf('() => fetchSnapshot(config)');
    assert.ok(caller > -1 && approved > caller && snapshot > approved);
    assert.match(src, /return errorJson\(req, 401, "unauthorized", "Please sign in again\."\);/);
  }
});

test('frontend labels fallback Public, never Live IG; fa/de present', () => {
  assert.match(view, /const publicFallback = Boolean\(snapshot\?\.fallback\);/);
  assert.match(view, /market-stale-badge">Public<\/span>/);
  assert.match(view, /IG is unavailable right now — showing labelled public quotes\./);
  for (const f of ['src/lib/i18n-fa.js', 'src/lib/i18n-de.js']) {
    assert.ok(read(f).includes(
      'IG is unavailable right now — showing labelled public quotes. '
      + 'Bid, ask and spread stay empty; they are never invented.'), f);
    assert.ok(read(f).includes('["Public",'), f);
  }
});
