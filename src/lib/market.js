/* FinJournal OS v13.18.0 — Market details only (IG, read-only).
   No chart, no SMC robot, no signals, no candle collection/import,
   no background evaluator and no Telegram alerts: Market is one
   fast shared-section box listing exactly 10 symbols with live
   price / bid / ask / spread / daily change / high / low /
   updated time + status. Prices come only from the
   `market-prices` Edge Function, which holds the IG secrets. */
import { getLocale, getNumberLocale } from './i18n.js';

export const MARKET_SYMBOLS = [
  { symbol: 'XAUUSD', name: 'Gold / US Dollar', short: 'Gold', decimals: 2 },
  { symbol: 'EURUSD', name: 'Euro / US Dollar', short: 'Euro', decimals: 5 },
  { symbol: 'GBPUSD', name: 'Pound / US Dollar', short: 'Pound', decimals: 5 },
  { symbol: 'USDJPY', name: 'US Dollar / Japanese Yen', short: 'Yen', decimals: 3 },
  { symbol: 'USDCHF', name: 'US Dollar / Swiss Franc', short: 'Franc', decimals: 5 },
  { symbol: 'XAGUSD', name: 'Silver / US Dollar', short: 'Silver', decimals: 3 },
  { symbol: 'BTCUSD', name: 'Bitcoin / US Dollar', short: 'Bitcoin', decimals: 2 },
  { symbol: 'US30', name: 'Dow Jones 30', short: 'Dow', decimals: 2 },
  { symbol: 'NAS100', name: 'Nasdaq 100', short: 'Nasdaq', decimals: 2 },
  { symbol: 'USOIL', name: 'US Crude Oil', short: 'Oil', decimals: 2 },
];

export const MARKET_SECRET_NAMES = [
  'IG_USERNAME', 'IG_PASSWORD', 'IG_API_KEY', 'IG_ENV',
];

/** Sanity ranges per symbol. A mis-scaled FX price (0.00011), a
 *  zero/tiny snapshot or a points quote that was not divided must
 *  never be displayed as a price. Ranges are deliberately wide so
 *  real market moves stay inside them for years. */
export const MARKET_PRICE_RANGES = {
  XAUUSD: [100, 20000],
  EURUSD: [0.2, 5],
  GBPUSD: [0.2, 5],
  USDJPY: [20, 500],
  USDCHF: [0.2, 5],
  XAGUSD: [1, 1000],
  BTCUSD: [1000, 2000000],
  US30: [1000, 300000],
  NAS100: [1000, 300000],
  USOIL: [1, 1000],
};

export function marketSymbol(symbol) {
  return MARKET_SYMBOLS.find((s) => s.symbol === symbol) || MARKET_SYMBOLS[0];
}

export function isMarketSymbol(symbol) {
  return MARKET_SYMBOLS.some((s) => s.symbol === symbol);
}

export function isPlausibleMarketPrice(symbol, value) {
  const range = MARKET_PRICE_RANGES[symbol];
  const n = Number(value);
  return Boolean(range) && Number.isFinite(n) && n >= range[0] && n <= range[1];
}

/** Price with the symbol's decimals and thousands separators.
 *  Implausible/zero prices render as an em dash, never a number. */
export function formatMarketPrice(value, symbol, { allowZero = false } = {}) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (!Number.isFinite(n) || (!allowZero && n === 0)) return '—';
  if (!allowZero && symbol && MARKET_PRICE_RANGES[symbol]
      && !isPlausibleMarketPrice(symbol, n)) return '—';
  const decimals = marketSymbol(symbol).decimals;
  return n.toLocaleString(getNumberLocale(), {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/** Last line of defence: no zero/implausible price reaches the UI,
 *  and bid/ask/spread are never fabricated — a public-fallback
 *  quote keeps bid/ask/spread null and stays labelled. */
export function sanitizeMarketQuote(quote) {
  if (!quote) return quote;
  const clean = { ...quote };
  for (const k of ['bid', 'ask', 'mid', 'last_price', 'high', 'low']) {
    if (!isPlausibleMarketPrice(clean.symbol, clean[k])) clean[k] = null;
  }
  clean.spread = clean.bid !== null && clean.ask !== null
    ? Number(clean.ask) - Number(clean.bid) : null;
  if (clean.mid === null) {
    clean.price_source = null;
    clean.available = false;
    clean.change = null;
    clean.change_percent = null;
  }
  return clean;
}

/** Spread (ask − bid) with the symbol's decimals, or an em dash
 *  when there is no real two-way quote. */
export function formatSpread(quote) {
  if (!quote) return '—';
  const clean = sanitizeMarketQuote(quote);
  if (clean.spread === null || !Number.isFinite(Number(clean.spread))) return '—';
  return formatMarketPrice(clean.spread, clean.symbol, { allowZero: true });
}

/** Signed daily change, e.g. +12.40 (+0.34%). */
export function formatChange(quote) {
  if (!quote) return '—';
  const clean = sanitizeMarketQuote(quote);
  if (clean.mid === null) return '—';
  const change = clean.change === null || clean.change === undefined
    ? NaN : Number(clean.change);
  const pct = clean.change_percent === null || clean.change_percent === undefined
    ? NaN : Number(clean.change_percent);
  if (!Number.isFinite(change) && !Number.isFinite(pct)) return '—';
  const sign = (n) => (n > 0 ? '+' : n < 0 ? '−' : '');
  const parts = [];
  if (Number.isFinite(change)) {
    parts.push(`${sign(change)}${formatMarketPrice(Math.abs(change), clean.symbol, { allowZero: true })}`);
  }
  if (Number.isFinite(pct)) {
    parts.push(`(${sign(pct)}${Math.abs(pct).toFixed(2)}%)`);
  }
  return parts.join(' ');
}

/** Daily change % only, e.g. +0.34% (the details list shows the
 *  absolute change and the percent in separate fields). */
export function formatChangePercent(quote) {
  if (!quote) return '—';
  const clean = sanitizeMarketQuote(quote);
  if (clean.mid === null) return '—';
  const pct = clean.change_percent === null || clean.change_percent === undefined
    ? NaN : Number(clean.change_percent);
  if (!Number.isFinite(pct)) return '—';
  const sign = pct > 0 ? '+' : pct < 0 ? '−' : '';
  return `${sign}${Math.abs(pct).toFixed(2)}%`;
}

export function changeDirection(quote) {
  const pct = quote?.change_percent === null || quote?.change_percent === undefined
    ? NaN : Number(quote.change_percent);
  const change = quote?.change === null || quote?.change === undefined
    ? NaN : Number(quote.change);
  const value = Number.isFinite(pct) ? pct : change;
  if (!Number.isFinite(value) || value === 0) return 'flat';
  return value > 0 ? 'up' : 'down';
}

/** Full date-time for the updated/last-update line. */
export function formatMarketDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString(getLocale(), {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
}

/** True when the price is the labelled public fallback, not an IG
 *  two-way quote (bid/ask/spread stay empty for it). */
export function isFallbackQuote(quote) {
  return Boolean(quote?.is_fallback || quote?.price_source === 'public_fallback');
}

/** Card status text: never claim "Tradeable" for a fallback price. */
export function quoteStatusLabel(quote) {
  if (quote?.price_source === 'public_fallback') return 'Public quote';
  const status = String(quote?.status || '').toUpperCase();
  if (status === 'TRADEABLE') return 'Tradeable';
  if (status) {
    return status.toLowerCase().replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return 'Unknown';
}

/* ---- Live details ticks (v13.18.0) ----
   While Market is open, Live is on and the tab is visible, the
   browser polls the shared snapshot every MARKET_LIVE_POLL_MS
   (2s) and each symbol's price/bid/ask flashes green up / red
   down on a real received move. The Edge Function serves every
   signed-in user from one shared in-memory cache (1.5s), so IG
   sees at most one bulk snapshot call per cache window no matter
   how many users/tabs are watching (~30 IG calls/minute worst
   case, and nothing at all while Market is closed — there is no
   background evaluator any more). Polling pauses while the tab
   is hidden and backs off on errors (longer on HTTP 429). */
export const MARKET_LIVE_POLL_MS = 2_000;
export const MARKET_LIVE_CACHE_MS = 1_500;
/** A snapshot older than this (5 missed 2s ticks) is labelled
 *  stale in the UI instead of being presented as live. */
export const MARKET_STALE_AFTER_MS = 10_000;

/** Tick direction of a real quote move: 'up' | 'down' | 'flat'. */
export function tickDirection(previous, next) {
  const a = Number(previous);
  const b = Number(next);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a === b) return 'flat';
  return b > a ? 'up' : 'down';
}

/** Delay before the next snapshot poll after `failures` errors.
 *  Success cadence is MARKET_LIVE_POLL_MS; errors back off
 *  4s -> 8s -> 16s -> 30s cap, and a rate-limit (429) answer
 *  starts at 15s so a throttled account is never hammered. */
export function snapshotBackoffMs(failures, { rateLimited = false } = {}) {
  const n = Math.max(1, Math.floor(Number(failures) || 1));
  const base = rateLimited ? 15_000 : MARKET_LIVE_POLL_MS * 2;
  return Math.min(30_000, base * 2 ** (n - 1));
}

/** True when a snapshot timestamp is too old to call live. */
export function isSnapshotStale(fetchedAt, nowMs = Date.now()) {
  const at = new Date(fetchedAt || '').getTime();
  if (!Number.isFinite(at)) return true;
  return nowMs - at > MARKET_STALE_AFTER_MS;
}
