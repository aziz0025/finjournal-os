/* Trade money in the right currency (v14.8.0).
   A symbol pays in its own currency (XAUUSD in USD, USDJPY in JPY); the
   trade is recorded in the account's currency. The amount is converted
   with the pair's own price when the pair holds that currency, else with
   the user's dated exchange rates. No rate means null, never 1:1. */
import { FxContext } from './compute.js';

/* The trade form names the source of its rate, so the live rows of the
   list stay out: tradeRate() / toolRate() add the Market rate. */
export const ratesContext = (payload) => new FxContext(
  payload?.base_currency, Array.isArray(payload?.rates)
    ? payload.rates.filter((row) => !row.live) : []);

/** How much `target` one unit of the symbol's currency is; null if unknown. */
export function symbolCurrencyRate({ symbol, target, price, date, fx } = {}) {
  const from = String(symbol?.currency || '').toUpperCase();
  const to = String(target || '').toUpperCase();
  if (!from || !to) return null;
  if (from === to) return 1;
  const pair = /^([A-Z]{3})([A-Z]{3})/.exec(String(symbol.name || '').toUpperCase());
  const lead = pair && pair[2] === from ? pair[1] : null;
  const p = Number(price);
  const priced = lead && Number.isFinite(p) && p > 0;
  if (priced && lead === to) return 1 / p;
  const direct = fx ? fx.convertBetween(1, from, to, date || null) : null;
  if (direct !== null) return direct;
  if (!priced || !fx) return null;
  const viaLead = fx.convertBetween(1, lead, to, date || null);
  return viaLead === null ? null : viaLead / p;
}

export const convertAmount = (amount, rate) => (
  amount === null || amount === undefined || rate === null
    ? null : Math.round(amount * rate * 100) / 100);

/** The rate a trade's risk was recorded with: recorded risk ÷ the same risk
    in the symbol's currency. 1:1 is an old unconverted amount, not a rate. */
export function recordedRate(rawRisk, riskAmount) {
  const rate = Number(riskAmount) / Number(rawRisk);
  return Number.isFinite(rate) && rate > 0 && Math.abs(rate - 1) > 1e-6 ? rate : null;
}

/* ---------------- period filter (journal + analytics) ---------------- */

export const ALL_TIME = { mode: 'all', month: '', year: '' };

/** First and last day of the chosen period; null for all time. */
export function periodRange({ mode, month, year } = {}) {
  if (mode === 'month' && /^\d{4}-\d{2}$/.test(month)) {
    const [y, m] = month.split('-').map(Number);
    return { start: `${month}-01`, end: `${month}-${new Date(Date.UTC(y, m, 0)).getUTCDate()}` };
  }
  if (mode === 'year' && /^\d{4}$/.test(String(year))) {
    return { start: `${year}-01-01`, end: `${year}-12-31` };
  }
  return null;
}
