/* FinJournal OS v14.0.1 — rounding that knows the currency.
 * EUR, USD and AFN amounts are kept to 2 decimals. A crypto amount can
 * be far below 0.01 (200 EUR is about 0.0043 BTC), so it is kept to 8.
 */
export const CRYPTO_DECIMALS = { BTC: 8, ETH: 6, SOL: 4, XRP: 4 };
const isCryptoCurrency = (currency) => Object.hasOwn(CRYPTO_DECIMALS, String(currency || ''));

export const moneyDigits = (currency) => (isCryptoCurrency(currency) ? 8 : 2);

/** Round an amount held in `currency`; -0 becomes 0. */
export function roundMoney(value, currency) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const factor = 10 ** moneyDigits(currency);
  const rounded = Math.round((n + Number.EPSILON * Math.sign(n)) * factor) / factor;
  return rounded === 0 ? 0 : rounded;
}

/** Half the smallest amount shown: below this nothing is left. */
export const moneyTolerance = (currency) => (
  0.5 / 10 ** (isCryptoCurrency(currency) ? CRYPTO_DECIMALS[currency] : 2)
);

/** A number as plain digits for an input field: never "2.1e-7". */
export function plainNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  const text = String(n);
  if (!text.includes('e')) return text;
  return n.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 20 });
}
