/* FinJournal OS v13.17.8 — Market (IG, read-only) pure helpers.
   No React, no network: symbol/timeframe definitions, price
   formatting and candle normalisation shared by the Market page
   and unit tests. Prices themselves come only from the
   `market-prices` Edge Function, which holds the IG secrets. */

/* v13.15.0: Market is XAUUSD + EURUSD only (heavy imported history
   for six symbols bloated the database and timed the Edge Function
   out). The trading journal keeps its own full symbol list; this
   allow-list is Market-only. */
import { getLocale, getNumberLocale } from './i18n.js';

export const MARKET_SYMBOLS = [
  { symbol: 'XAUUSD', name: 'Gold / US Dollar', short: 'Gold', decimals: 2 },
  { symbol: 'EURUSD', name: 'Euro / US Dollar', short: 'Euro', decimals: 5 },
];

/** Hard cap on candles per chart/SMC read: latest N only, never a
 *  full-history scan, however much history is stored. */
export const MARKET_MAX_CANDLES = 300;

export const MARKET_TIMEFRAMES = [
  { id: 'M1', label: '1m', resolution: 'MINUTE' },
  { id: 'M5', label: '5m', resolution: 'MINUTE_5' },
  { id: 'M15', label: '15m', resolution: 'MINUTE_15' },
  { id: 'H1', label: '1h', resolution: 'HOUR' },
  { id: 'H4', label: '4h', resolution: 'HOUR_4' },
  { id: 'D1', label: '1d', resolution: 'DAY' },
];

export const MARKET_SECRET_NAMES = [
  'IG_USERNAME', 'IG_PASSWORD', 'IG_API_KEY', 'IG_ENV',
];

export function marketSymbol(symbol) {
  return MARKET_SYMBOLS.find((s) => s.symbol === symbol) || MARKET_SYMBOLS[0];
}

export function isMarketSymbol(symbol) {
  return MARKET_SYMBOLS.some((s) => s.symbol === symbol);
}

export function isMarketTimeframe(id) {
  return MARKET_TIMEFRAMES.some((t) => t.id === id);
}

/** Price with the symbol's decimals and thousands separators. */
export function formatMarketPrice(value, symbol, { allowZero = false } = {}) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  // 0 is never a real price for these symbols (IG zeroed snapshot);
  // show an em dash instead of a misleading 0.00.
  if (!Number.isFinite(n) || (!allowZero && n === 0)) return '—';
  // A tiny positive price rounds to 0.0 — never show it.
  if (!allowZero && symbol && MARKET_PRICE_RANGES[symbol]
      && !isPlausibleMarketPrice(symbol, n)) return '—';
  const decimals = marketSymbol(symbol).decimals;
  return n.toLocaleString(getNumberLocale(), {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/** Spread in price points (ask − bid), same decimals as the price. */
export function formatSpread(quote) {
  if (!quote) return '—';
  if (!isPlausibleMarketPrice(quote.symbol, quote.bid)
      || !isPlausibleMarketPrice(quote.symbol, quote.ask)) return '—';
  const spread = quote.spread === null || quote.spread === undefined ? NaN : Number(quote.spread);
  if (Number.isFinite(spread)) return formatMarketPrice(spread, quote.symbol, { allowZero: true });
  const bid = Number(quote.bid);
  const ask = Number(quote.ask);
  if (!Number.isFinite(bid) || !Number.isFinite(ask)) return '—';
  return formatMarketPrice(ask - bid, quote.symbol, { allowZero: true });
}

/** Signed day change, e.g. +12.40 (+0.34%). */
export function sanitizeMarketQuote(quote) {
  if (!quote) return quote;
  const clean = { ...quote };
  for (const k of ['bid','ask','mid','last_price','high','low'])
    if (!isPlausibleMarketPrice(clean.symbol, clean[k])) clean[k] = null;
  clean.spread = clean.bid !== null && clean.ask !== null
    ? Number(clean.ask) - Number(clean.bid) : null;
  if (clean.mid === null) {
    clean.price_source = null; clean.available = false;
    clean.change = null; clean.change_percent = null;
  }
  return clean;
}
export function formatChange(quote) {
  if (!quote) return '—';
  if (quote.symbol && quote.mid != null) { quote = sanitizeMarketQuote(quote); if (quote.mid === null) return '—'; }
  const change = quote.change === null || quote.change === undefined ? NaN : Number(quote.change);
  const pct = quote.change_percent === null || quote.change_percent === undefined ? NaN : Number(quote.change_percent);
  if (!Number.isFinite(change) && !Number.isFinite(pct)) return '—';
  const sign = (n) => (n > 0 ? '+' : n < 0 ? '−' : '');
  const parts = [];
  if (Number.isFinite(change)) {
    parts.push(`${sign(change)}${formatMarketPrice(Math.abs(change), quote.symbol, { allowZero: true })}`);
  }
  if (Number.isFinite(pct)) {
    parts.push(`(${sign(pct)}${Math.abs(pct).toFixed(2)}%)`);
  }
  return parts.join(' ');
}

export function changeDirection(quote) {
  const pct = quote?.change_percent === null || quote?.change_percent === undefined ? NaN : Number(quote.change_percent);
  const change = quote?.change === null || quote?.change === undefined ? NaN : Number(quote.change);
  const value = Number.isFinite(pct) ? pct : change;
  if (!Number.isFinite(value) || value === 0) return 'flat';
  return value > 0 ? 'up' : 'down';
}

/**
 * Keep only well-formed candles (finite OHLC, high ≥ low), sorted
 * oldest → newest, de-duplicated by time. The Edge Function already
 * normalises IG prices; this guards the chart against partial data.
 */
export const MARKET_PRICE_RANGES = {
  XAUUSD: [100, 20000],
  EURUSD: [0.2, 5],
};
export function isPlausibleMarketPrice(symbol, value) {
  const range = MARKET_PRICE_RANGES[symbol];
  const n = Number(value);
  return Boolean(range) && Number.isFinite(n) && n >= range[0] && n <= range[1];
}
export function normalizeCandles(candles, symbol) {
  if (!Array.isArray(candles)) return [];
  const byTime = new Map();
  for (const candle of candles) {
    if (!candle) continue;
    const time = String(candle.time || '');
    const open = Number(candle.open);
    const high = Number(candle.high);
    const low = Number(candle.low);
    const close = Number(candle.close);
    if (!time || ![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) continue;
    // Drop mis-scaled legacy rows (EURUSD 0.00011) when symbol known.
    if (symbol && ![open, high, low, close].every((v) => isPlausibleMarketPrice(symbol, v))) continue;
    byTime.set(time, {
      time,
      open,
      high: Math.max(high, open, close),
      low: Math.min(low, open, close),
      close,
    });
  }
  return [...byTime.values()]
    .sort((a, b) => (a.time < b.time ? -1 : 1))
    .slice(-MARKET_MAX_CANDLES);
}

/** Min/max across candles with a small pad so wicks never clip. */
export function candleRange(candles) {
  const rows = normalizeCandles(candles);
  if (!rows.length) return null;
  let min = Infinity;
  let max = -Infinity;
  for (const row of rows) {
    min = Math.min(min, row.low);
    max = Math.max(max, row.high);
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  const pad = max > min ? (max - min) * 0.06 : Math.max(Math.abs(max) * 0.001, 0.0001);
  return { min: min - pad, max: max + pad };
}

/** Short axis label for a candle time at the chosen timeframe. */
export function formatCandleTime(time, timeframe) {
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) return String(time || '');
  if (timeframe === 'D1') {
    return date.toLocaleDateString(getLocale(), { day: '2-digit', month: 'short' });
  }
  if (timeframe === 'H4' || timeframe === 'H1') {
    return date.toLocaleString(getLocale(), {
      day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
      hour12: false,
    });
  }
  return date.toLocaleTimeString(getLocale(), {
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

/** Full date-time for the crosshair / last-updated line. */
export function formatMarketDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString(getLocale(), {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
}

/** True when the price came from the latest candle, not a live quote
 *  (closed/weekend market or an IG zeroed snapshot). */
export function isFallbackQuote(quote) {
  return Boolean(quote?.is_fallback || quote?.price_source === 'last_candle' || quote?.price_source === 'public_fallback');
}

/** Card status text: never claim "Tradeable" for a last-close price. */
export function quoteStatusLabel(quote) {
  if (quote?.price_source === 'public_fallback') return 'Public quote';
  if (isFallbackQuote(quote)) return 'Last close';
  const status = String(quote?.status || '').toUpperCase();
  if (status === 'TRADEABLE') return 'Tradeable';
  if (status) return status.toLowerCase().replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
  return 'Unknown';
}

/** Own-candle aggregation (v13.15.0): UTC epoch-aligned buckets. */
export const MARKET_TIMEFRAME_SECONDS = { M1:60, M5:300, M15:900, H1:3600, H4:14400, D1:86400 };
export function marketBucketStart(observedAt, timeframe) {
  const seconds = MARKET_TIMEFRAME_SECONDS[timeframe];
  const ms = new Date(observedAt).getTime();
  if (!seconds || !Number.isFinite(ms)) return null;
  return new Date(Math.floor(ms / (seconds * 1000)) * seconds * 1000).toISOString();
}
export function aggregateMarketTicks(ticks, timeframe) {
  const byBucket = new Map();
  for (const tick of [...(ticks || [])].sort((a,b)=>String(a.observed_at||a.time).localeCompare(String(b.observed_at||b.time)))) {
    const price = Number(tick.mid ?? tick.price ?? tick.close);
    const at = tick.observed_at || tick.time;
    const bucket = marketBucketStart(at, timeframe);
    if (!bucket || !Number.isFinite(price) || price <= 0) continue;
    const row = byBucket.get(bucket);
    if (!row) byBucket.set(bucket, { time:bucket, open:price, high:price, low:price, close:price,
      bid:tick.bid ?? null, ask:tick.ask ?? null,
      spread:tick.bid != null && tick.ask != null ? Number(tick.ask)-Number(tick.bid) : null, ticks:1 });
    else { row.high=Math.max(row.high,price); row.low=Math.min(row.low,price); row.close=price;
      row.bid=tick.bid ?? row.bid; row.ask=tick.ask ?? row.ask;
      row.spread=row.bid != null && row.ask != null ? Number(row.ask)-Number(row.bid) : row.spread; row.ticks+=1; }
  }
  return [...byBucket.values()];
}
