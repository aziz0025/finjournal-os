/**
 * symbols.js — trading symbols (v9.2): the user's own instrument list
 * from GET /api/trading/symbols, managed in Settings → Trading symbols
 * and used by the trade form and the Trading → Tools calculators.
 *
 * Contract row: { id, name, contract_size, pip_size, pip_value,
 *                 digits, currency, archived, sort_order }
 * pip_value is the value of ONE pip for ONE lot, in `currency`.
 * Auto risk / PnL are:  distance / pip_size × pip_value × lots.
 */
import { api, asList } from './api.js';
import { parseNumber } from './numeric.js';

/**
 * Built-in defaults, used only when the API list is empty or
 * unreachable (tools calculators, first run before seeding).
 * pip_value = contract_size × pip_size for these standard specs.
 */
export const DEFAULT_SYMBOLS = [
  { id: null, name: 'XAUUSD', contract_size: 100, pip_size: 0.1, pip_value: 10, digits: 2, currency: 'USD', archived: false, sort_order: 0 },
  { id: null, name: 'EURUSD', contract_size: 100000, pip_size: 0.0001, pip_value: 10, digits: 5, currency: 'USD', archived: false, sort_order: 1 },
  { id: null, name: 'GBPUSD', contract_size: 100000, pip_size: 0.0001, pip_value: 10, digits: 5, currency: 'USD', archived: false, sort_order: 2 },
  { id: null, name: 'USDJPY', contract_size: 100000, pip_size: 0.01, pip_value: 1000, digits: 3, currency: 'JPY', archived: false, sort_order: 3 },
  { id: null, name: 'BTCUSD', contract_size: 1, pip_size: 1, pip_value: 1, digits: 2, currency: 'USD', archived: false, sort_order: 4 },
  { id: null, name: 'US30', contract_size: 1, pip_size: 1, pip_value: 1, digits: 2, currency: 'USD', archived: false, sort_order: 5 },
  { id: null, name: 'NAS100', contract_size: 1, pip_size: 1, pip_value: 1, digits: 2, currency: 'USD', archived: false, sort_order: 6 },
];

const num = (v, fallback = null) => {
  const n = parseNumber(v);
  return Number.isFinite(n) ? n : fallback;
};

/** Normalise one API row (snake_case or camelCase) to the contract shape. */
export function normalizeSymbol(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name ?? raw.symbol ?? '').trim().toUpperCase();
  if (!name) return null;
  const contractSize = num(raw.contract_size ?? raw.contractSize);
  const pipSize = num(raw.pip_size ?? raw.pipSize);
  let pipValue = num(raw.pip_value ?? raw.pipValue);
  if ((pipValue === null || pipValue <= 0) && contractSize > 0 && pipSize > 0) {
    pipValue = contractSize * pipSize;
  }
  const digits = num(raw.digits);
  return {
    id: raw.id ?? null,
    name,
    contract_size: contractSize,
    pip_size: pipSize,
    pip_value: pipValue,
    digits: digits === null ? null : Math.min(8, Math.max(0, Math.round(digits))),
    currency: String(raw.currency ?? raw.quote_currency ?? raw.quoteCurrency ?? 'USD').toUpperCase(),
    archived: Boolean(raw.archived),
    sort_order: num(raw.sort_order ?? raw.sortOrder, 0),
  };
}

export const normalizeSymbols = (list) => (Array.isArray(list) ? list : [])
  .map(normalizeSymbol)
  .filter(Boolean)
  .sort((a, b) => (a.sort_order - b.sort_order) || a.name.localeCompare(b.name));

/** Fetch + normalise the user's symbols. Throws on API failure. */
export async function fetchSymbols() {
  const data = await api('/trading/symbols');
  const list = Array.isArray(data) ? data : (data?.symbols || asList(data));
  return normalizeSymbols(list);
}

/** Symbols offered in dropdowns: active ones, plus the selected row even if archived. */
export const selectableSymbols = (symbols, selectedId) => (symbols || [])
  .filter((s) => !s.archived || (selectedId != null && String(s.id) === String(selectedId)));

export const findSymbol = (symbols, { id, name } = {}) => {
  const list = symbols || [];
  if (id != null && id !== '') {
    const byId = list.find((s) => String(s.id) === String(id));
    if (byId) return byId;
  }
  if (name) {
    return list.find((s) => s.name === String(name).trim().toUpperCase()) || null;
  }
  return null;
};

/** One-line spec summary, e.g. "contract 100 · pip 0.1 · 10 USD/pip/lot · 2 digits". */
export function symbolSpecLabel(symbol) {
  if (!symbol) return '';
  const trim = (v) => (v === null || v === undefined ? '—' : String(Math.round(Number(v) * 1e8) / 1e8));
  return `contract ${trim(symbol.contract_size)} · pip ${trim(symbol.pip_size)}`
    + ` · ${trim(symbol.pip_value)} ${symbol.currency}/pip/lot`
    + (symbol.digits != null ? ` · ${symbol.digits} digits` : '');
}

/** Payload for POST/PUT /api/trading/symbols (numbers, never strings). */
export function symbolPayload(form) {
  return {
    name: String(form.name || '').trim().toUpperCase(),
    contract_size: num(form.contract_size),
    pip_size: num(form.pip_size),
    pip_value: num(form.pip_value),
    digits: num(form.digits) === null ? null : Math.round(num(form.digits)),
    currency: String(form.currency || 'USD').trim().toUpperCase(),
    archived: Boolean(form.archived),
    sort_order: num(form.sort_order, 0),
  };
}

/* ------------------------------------------------------------------ */
/* Auto risk / PnL from a symbol spec (v9.2 trade form)                */
/* ------------------------------------------------------------------ */

/**
 * Money value of a price distance for a symbol:
 *   |distance| / pip_size × pip_value (per lot) × lots
 * `symbol` is a /trading/symbols row (or preset-shaped equivalent).
 * Returns null when anything needed is missing — never a guessed 0.
 */
export function symbolDistanceValue(symbol, distance, lots) {
  const pipSize = (parseNumber(symbol?.pip_size ?? symbol?.pipSize) > 0 ? parseNumber(symbol?.pip_size ?? symbol?.pipSize) : 0);
  const pipVal = (parseNumber(symbol?.pip_value ?? symbol?.pipValue) > 0 ? parseNumber(symbol?.pip_value ?? symbol?.pipValue) : 0);
  const dist = Math.abs(parseNumber(distance));
  const lotCount = Math.abs(parseNumber(lots));
  if (!(pipSize > 0) || !(pipVal > 0) || !Number.isFinite(dist) || !(lotCount > 0)) return null;
  return Math.round(dist / pipSize * pipVal * lotCount * 100) / 100;
}

/** Auto risk amount: |entry − stop loss| valued through the symbol. */
export function autoRiskAmount({ symbol, entry, stopLoss, lots } = {}) {
  const e = parseNumber(entry); const sl = parseNumber(stopLoss);
  if (!Number.isFinite(e) || !Number.isFinite(sl) || e === sl) return null;
  return symbolDistanceValue(symbol, e - sl, lots);
}

/**
 * Auto PnL suggestion (signed): buy profits when exit > entry,
 * sell when exit < entry. Null when it cannot be computed.
 */
export function autoPnl({ symbol, entry, exit, lots, direction } = {}) {
  const e = parseNumber(entry); const x = parseNumber(exit);
  if (!Number.isFinite(e) || !Number.isFinite(x)) return null;
  const value = symbolDistanceValue(symbol, x - e, lots);
  if (value === null) return null;
  const favourable = direction === 'sell' ? x < e : x > e;
  return x === e ? 0 : (favourable ? value : -value);
}

/**
 * Reward:risk from prices alone (no symbol needed):
 * |take profit − entry| / |entry − stop loss|, signed by whether the
 * target is on the profitable side for the direction. Null if unknown.
 */
export function rewardRiskRatio({ entry, stopLoss, takeProfit, direction } = {}) {
  const e = parseNumber(entry); const sl = parseNumber(stopLoss); const tp = num(takeProfit, NaN);
  if (![e, sl, tp].every(Number.isFinite) || e === sl) return null;
  const sign = direction === 'sell' ? -1 : 1;
  return Math.round((tp - e) * sign / Math.abs(e - sl) * 10000) / 10000;
}

