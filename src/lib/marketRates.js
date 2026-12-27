/* Live exchange rates for the Trading tools (v14.10.0).
   The Market snapshot quotes the major pairs against the US dollar; any
   two of these currencies convert through it. The user's own dated rates
   (Settings) come next. No rate means null, never 1:1. */
import { rateOnOrBefore } from './compute.js';
import { sanitizeMarketQuote } from './market.js';
import { symbolCurrencyRate } from './tradeFx.js';

/** currency -> [market symbol, true when the quote is "USD per unit"]. */
const DOLLAR_PAIRS = {
  EUR: ['EURUSD', true], GBP: ['GBPUSD', true],
  JPY: ['USDJPY', false], CHF: ['USDCHF', false],
  BTC: ['BTCUSD', true],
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

const daysBetween = (date, today) => (Date.parse(today) - Date.parse(date)) / 86_400_000;

/** The live rate stands in for another day's rate only this long. */
export const LIVE_RATE_DAYS = 7;

/** The tools and trades count money in cents, so not in bitcoin. */
const centRate = (snapshot, from, to) => (
  from === 'BTC' || to === 'BTC' ? null : marketRate(snapshot, from, to));

/** Suggested rate of a transfer between two currencies: the dated rate
    from Settings, else the Market rate for the last days, else the
    nearest rate from Settings (`dated` / `nearest`, null if none). */
export function transferRate({ snapshot, from, to, date, today, dated, nearest }) {
  if (dated) return { rate: dated, source: 'settings', at: null };
  const live = daysBetween(date, today) <= LIVE_RATE_DAYS ? marketRate(snapshot, from, to) : null;
  if (live) return { ...live, source: 'market' };
  return { rate: nearest || null, source: nearest ? 'settings' : null, at: null };
}

/** Live rates as rows of the exchange-rate list, for every currency the
    user has no own rate for in the last days: { currency, base_currency,
    rate, date, live }. A row starts LIVE_RATE_DAYS ago, so a newer own
    rate still wins and older entries are never valued with it. */
export function liveRateRows({ snapshot, base, rates, currencies, today }) {
  const day = Date.parse(today) - LIVE_RATE_DAYS * 86_400_000;
  const date = new Date(day).toISOString().slice(0, 10);
  return currencies.flatMap((currency) => {
    if (currency === base || rateOnOrBefore(rates, base, currency, date) !== null) return [];
    const live = marketRate(snapshot, base, currency);
    // A price that stopped updating is no live price.
    if (!live || (live.at && Date.parse(live.at) < day)) return [];
    return [{ currency, base_currency: base, rate: live.rate, date, live: true }];
  });
}

/** Best rate for 1 `from` in `to`: Market, then Settings, then the
    symbol's own price. `rate` is null when there is none. */
export function toolRate({ snapshot, fx, from, to, symbol, price }) {
  if (from === to) return { rate: 1, source: 'same', at: null };
  const live = centRate(snapshot, from, to);
  if (live) return { ...live, source: 'market' };
  const saved = fx ? fx.convertBetween(1, from, to, null) : null;
  if (saved > 0) return { rate: saved, source: 'settings', at: null };
  const priced = symbolCurrencyRate({
    symbol: { name: symbol, currency: from }, target: to, price, fx,
  });
  return priced > 0
    ? { rate: priced, source: 'price', at: null } : { rate: null, source: null, at: null };
}

/** Rate of a journal trade: the pair's price or the dated rate from
    Settings, then the rate the trade was recorded with, then the Market
    rate for a trade of the last days. */
export function tradeRate({ snapshot, fx, symbol, target, price, date, today, recorded = null }) {
  const dated = symbolCurrencyRate({ symbol, target, price, date, fx });
  if (dated !== null) return { rate: dated, source: 'settings', at: null };
  if (recorded !== null) return { rate: recorded, source: 'recorded', at: null };
  const live = daysBetween(date, today) <= LIVE_RATE_DAYS
    ? centRate(snapshot, String(symbol?.currency || '').toUpperCase(), target) : null;
  return live ? { ...live, source: 'market' } : { rate: null, source: null, at: null };
}
