/* Live exchange rates for the Trading tools (v14.10.0).
   The Market snapshot quotes the major pairs against the US dollar; any
   two of these currencies convert through it. The user's own dated rates
   (Settings) come next. No rate means null, never 1:1. */
import { sanitizeMarketQuote } from './market.js';
import { symbolCurrencyRate } from './tradeFx.js';

/** currency -> [market symbol, true when the quote is "USD per unit"]. */
const DOLLAR_PAIRS = {
  EUR: ['EURUSD', true], GBP: ['GBPUSD', true],
  JPY: ['USDJPY', false], CHF: ['USDCHF', false],
};

function dollarsPerUnit(snapshot, currency) {
  if (currency === 'USD') return { value: 1, at: null };
  const pair = DOLLAR_PAIRS[currency];
  const quote = pair && sanitizeMarketQuote(
    (snapshot?.quotes || []).find((q) => q.symbol === pair[0]));
  const mid = Number(quote?.mid);
  if (!(mid > 0)) return null;
  return {
    value: pair[1] ? mid : 1 / mid,
    at: quote.update_time || quote.fallback_time || snapshot.fetched_at || null,
  };
}

/** { rate, at } for 1 `from` in `to` from the Market prices; null if unknown. */
export function marketRate(snapshot, from, to) {
  const a = dollarsPerUnit(snapshot, from);
  const b = dollarsPerUnit(snapshot, to);
  return a && b ? { rate: a.value / b.value, at: a.at || b.at } : null;
}

/** Best rate for 1 `from` in `to`: Market, then Settings, then the
    symbol's own price. `rate` is null when there is none. */
export function toolRate({ snapshot, fx, from, to, symbol, price }) {
  if (from === to) return { rate: 1, source: 'same', at: null };
  const live = marketRate(snapshot, from, to);
  if (live) return { ...live, source: 'market' };
  const saved = fx ? fx.convertBetween(1, from, to, null) : null;
  if (saved > 0) return { rate: saved, source: 'settings', at: null };
  const priced = symbolCurrencyRate({
    symbol: { name: symbol, currency: from }, target: to, price, fx,
  });
  return priced > 0
    ? { rate: priced, source: 'price', at: null } : { rate: null, source: null, at: null };
}

/** The live rate stands in for a trade's own day only this long. */
export const LIVE_RATE_DAYS = 7;

/** Rate of a journal trade: the pair's price or the dated rate from
    Settings, then the rate the trade was recorded with, then the Market
    rate for a trade of the last days. */
export function tradeRate({ snapshot, fx, symbol, target, price, date, today, recorded = null }) {
  const dated = symbolCurrencyRate({ symbol, target, price, date, fx });
  if (dated !== null) return { rate: dated, source: 'settings', at: null };
  if (recorded !== null) return { rate: recorded, source: 'recorded', at: null };
  const age = (Date.parse(today) - Date.parse(date)) / 86_400_000;
  const live = age <= LIVE_RATE_DAYS
    ? marketRate(snapshot, String(symbol?.currency || '').toUpperCase(), target) : null;
  return live ? { ...live, source: 'market' } : { rate: null, source: null, at: null };
}
