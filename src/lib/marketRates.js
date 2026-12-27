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
