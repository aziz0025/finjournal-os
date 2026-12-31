/* =====================================================================
 * FinJournal OS — pure computed logic (Supabase edition).
 *
 * Ported from the FastAPI backend (services.py, v4.py, fx.py,
 * reports.py, sessions.py, trading_symbols.py) so the Supabase site
 * produces exactly the same numbers as the server edition.
 *
 * FX rule (task/audit decision, intentionally stricter than the
 * backend fx.py helper): rateOnOrBefore only — never a future rate —
 * conversion only through the user's base currency (no cross rates),
 * and amounts with no applicable rate are EXCLUDED from base totals
 * and flagged, never converted 1:1.
 *
 * Normalized input shapes (server field names):
 *   transaction {id, account_id, category_id, type_id, subtype_id,
 *     type (legacy slug), direction, goal_id, debt_id, debt_event,
 *     amount, currency, date, description, notes}
 *   type {id, name, key, color, icon, archived, sort_order, is_system}
 *   subtype {id, type_id, name, key, default_direction, ...}
 *   category {id, name, type (legacy), subtype_id, parent_id, color...}
 *   account {id, name, type, currency, opening_balance}
 *   transfer {id, from_account_id, to_account_id, category_id, amount,
 *     to_amount, exchange_rate, fee, date, description}
 *   budget/plan {id, kind, name/title, period_type, month, year,
 *     start_date, end_date, planned_amount, currency, type_id,
 *     subtype_id, category_id, account_id, goal_id, debt_id, ...}
 *   trade {id, trading_account_id, instrument, symbol_id, direction,
 *     order_type, status, result, close_reason, entry_price,
 *     exit_price, stop_loss, take_profit, lot_size, risk_amount,
 *     profit_loss, open_profit_loss, currency, strategy, session,
 *     opened_at, closed_at, commission, swap, ...}
 *   rate {id, currency (quote), base_currency, rate, date, note}
 *     convention: 1 base_currency = rate * currency
 *   work entry {id, date, start_time, end_time, break_minutes,
 *     entry_type, shift_name, workplace, notes, paid}
 * ===================================================================== */

import { moneyDigits, roundMoney } from './roundMoney.js';
import { getNumberLocale } from './i18n.js';
import { forexMarketAt, openPart } from './marketHours.js';
import { SESSION_DEFS, sessionsAt } from './sessions.js';

export const APP_VERSION = '14.26.0';
export const SUPPORTED_CURRENCIES = ['EUR', 'USD', 'AFN', 'BTC', 'ETH', 'SOL', 'XRP'];

/* ---------------- numbers ---------------- */

export function num(value, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}
export function numOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
export function roundTo(value, digits) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const factor = 10 ** digits;
  const rounded = Math.round((n + Number.EPSILON * Math.sign(n)) * factor) / factor;
  return rounded === 0 ? 0 : rounded; // normalize -0
}
export const r2 = (v) => roundTo(v, 2);
export const r4 = (v) => roundTo(v, 4);
export const r8 = (v) => roundTo(v, 8);
export const sameId = (a, b) => a !== null && a !== undefined && b !== null && b !== undefined
  && String(a) === String(b);

/* ---------------- dates ---------------- */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isValidDateStr(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
export function parseMonth(month) {
  if (typeof month !== 'string') return null;
  const match = /^(\d{4})-(\d{2})$/.exec(month.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const mon = Number(match[2]);
  if (year < 1900 || year > 2200 || mon < 1 || mon > 12) return null;
  return { year, month: mon, key: `${match[1]}-${match[2]}` };
}
export const monthKeyOf = (dateStr) => String(dateStr || '').slice(0, 7);
export function monthBounds(month) {
  const parsed = parseMonth(month);
  if (!parsed) return null;
  const start = `${parsed.key}-01`;
  const next = new Date(Date.UTC(parsed.year, parsed.month, 1));
  const end = new Date(next.getTime() - 86400000);
  return { start, end: end.toISOString().slice(0, 10) };
}
export function shiftMonth(month, delta) {
  const parsed = parseMonth(month);
  if (!parsed) return month;
  const total = parsed.year * 12 + (parsed.month - 1) + delta;
  const year = Math.floor(total / 12);
  const mon = (total % 12) + 1;
  return `${String(year).padStart(4, '0')}-${String(mon).padStart(2, '0')}`;
}
export function monthRange(startMonth, endMonth) {
  const keys = [];
  let current = startMonth;
  let guard = 0;
  while (current <= endMonth && guard < 600) {
    keys.push(current);
    current = shiftMonth(current, 1);
    guard += 1;
  }
  return keys;
}
export function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
export function daysBetween(start, end) {
  const a = Date.parse(`${start}T00:00:00Z`);
  const b = Date.parse(`${end}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}
/* Month names are always their first three letters (v13.20.3). */
export const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function monthLabel(month) {
  const parsed = parseMonth(month);
  return parsed ? `${MONTH_NAMES[parsed.month - 1]} ${parsed.year}` : String(month || '');
}

/* ---------------- timezone helpers (Intl based) ---------------- */

export function isValidTimeZone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
const dtfCache = new Map();
function dtf(tz, options) {
  const key = `${tz}|${JSON.stringify(options)}`;
  if (!dtfCache.has(key)) dtfCache.set(key, new Intl.DateTimeFormat('en-GB', { timeZone: tz, ...options }));
  return dtfCache.get(key);
}
/** Wall-clock parts of an instant in a timezone. weekday: 0=Mon..6=Sun. */
export function zonedParts(instant, tz) {
  const date = instant instanceof Date ? instant : new Date(instant);
  const parts = {};
  for (const part of dtf(tz, {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
    minute: '2-digit', second: '2-digit', hourCycle: 'h23', weekday: 'short',
  }).formatToParts(date)) {
    parts[part.type] = part.value;
  }
  const weekdays = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour: Number(parts.hour) % 24, minute: Number(parts.minute), second: Number(parts.second),
    weekday: weekdays[parts.weekday] ?? 0,
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${String(Number(parts.hour) % 24).padStart(2, '0')}:${parts.minute}`,
  };
}
export function todayInTz(tz) {
  return zonedParts(new Date(), isValidTimeZone(tz) ? tz : 'UTC').date;
}
export function currentMonthInTz(tz) {
  return todayInTz(tz).slice(0, 7);
}
/** Offset (ms) of tz at the given UTC instant: local = utc + offset. */
export function tzOffsetMs(instantMs, tz) {
  const p = zonedParts(new Date(instantMs), tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instantMs / 1000) * 1000;
}
/** Convert a wall-clock date+time in tz to a UTC ISO instant string. */
export function zonedTimeToUtcISO(dateStr, timeStr, tz) {
  const zone = isValidTimeZone(tz) ? tz : 'UTC';
  const [y, mo, d] = dateStr.split('-').map(Number);
  const [h, mi, s] = String(timeStr || '00:00').split(':').map((v) => Number(v) || 0);
  let utc = Date.UTC(y, mo - 1, d, h, mi, s || 0);
  // Iterate twice to settle DST transitions.
  for (let i = 0; i < 2; i += 1) utc = Date.UTC(y, mo - 1, d, h, mi, s || 0) - tzOffsetMs(utc, zone);
  return new Date(utc).toISOString();
}
/**
 * Parse a client datetime the way the backend does: aware ISO keeps its
 * instant; a naive wall-clock value is interpreted in the profile
 * timezone. Returns a UTC ISO string, or null when unparseable.
 */
export function parseDateTimeInput(value, tz) {
  if (!value || typeof value !== 'string') return null;
  const text = value.trim();
  const naive = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)$/.exec(text);
  if (naive) {
    if (!isValidDateStr(naive[1])) return null;
    return zonedTimeToUtcISO(naive[1], naive[2], tz);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return isValidDateStr(text) ? zonedTimeToUtcISO(text, '00:00', tz) : null;
  }
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}
export function isoInTz(instant, tz) {
  const zone = isValidTimeZone(tz) ? tz : 'UTC';
  const date = instant instanceof Date ? instant : new Date(instant);
  const p = zonedParts(date, zone);
  const offsetMin = Math.round(tzOffsetMs(date.getTime(), zone) / 60000);
  const sign = offsetMin < 0 ? '-' : '+';
  const abs = Math.abs(offsetMin);
  const offset = `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  return `${p.date}T${p.time}:${String(p.second).padStart(2, '0')}${offset}`;
}
export function tzAbbreviation(instant, tz) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, timeZoneName: 'short' })
      .formatToParts(instant instanceof Date ? instant : new Date(instant));
    return parts.find((p) => p.type === 'timeZoneName')?.value || tz;
  } catch {
    return tz;
  }
}

/* ---------------- finance type structure ---------------- */

export const TYPE_STRUCTURE = [
  {
    name: 'Income', key: 'income', color: '#34c795', icon: '+',
    subtypes: [
      { name: 'Fixed', key: 'fixed', color: '#34c795', icon: '+', default_direction: 'receive' },
      { name: 'Variable', key: 'variable', color: '#34c795', icon: '+', default_direction: 'receive' },
    ],
  },
  {
    name: 'Expenses', key: 'expenses', color: '#f26d85', icon: '−',
    subtypes: [
      { name: 'Needed', key: 'needed', color: '#f26d85', icon: '−', default_direction: 'payment' },
      { name: 'Wanted', key: 'wanted', color: '#f26d85', icon: '−', default_direction: 'payment' },
    ],
  },
  {
    name: 'Saving', key: 'saving', color: '#00cdc6', icon: 'S',
    subtypes: [
      { name: 'Fixed', key: 'fixed', color: '#00cdc6', icon: 'S', default_direction: 'payment' },
      { name: 'Variable', key: 'variable', color: '#00cdc6', icon: 'S', default_direction: 'payment' },
    ],
  },
  {
    name: 'Debt', key: 'debt', color: '#64748b', icon: 'D',
    subtypes: [
      { name: 'Debt I Owe', key: 'debt_i_owe', color: '#64748b', icon: 'D', default_direction: 'payment' },
      { name: 'Debt Owed To Me', key: 'debt_owed_to_me', color: '#64748b', icon: 'D', default_direction: 'receive' },
    ],
  },
  {
    name: 'Transfer', key: 'transfer', color: '#94a3b8', icon: '⇄',
    subtypes: [
      { name: 'Internal Transfer', key: 'internal_transfer', color: '#94a3b8', icon: '⇄', default_direction: 'payment' },
    ],
  },
];

export const LEGACY_TO_TYPE_KEY = {
  income: 'income', expense: 'expenses', expenses: 'expenses',
  saving: 'saving', debt: 'debt', transfer: 'transfer',
};
export const TYPE_KEY_TO_LEGACY = {
  income: 'income', expenses: 'expense', saving: 'saving', debt: 'debt', transfer: 'transfer',
};
export function normalizeLegacyType(value) {
  const text = String(value || '').trim().toLowerCase();
  if (text === 'expenses') return 'expense';
  return ['income', 'expense', 'saving', 'debt', 'transfer'].includes(text) ? text : null;
}

export function defaultSubtypeKey(legacyType, categoryName) {
  const name = String(categoryName || '').toLowerCase();
  switch (normalizeLegacyType(legacyType)) {
    case 'income':
      return /salary|wage|payroll|pension/.test(name) ? 'fixed' : 'variable';
    case 'expense':
      return /entertainment|dining|restaurant|shopping|travel|holiday|vacation|hobby|hobbies|leisure|gaming|movie|cinema|gift|fun/.test(name)
        ? 'wanted' : 'needed';
    case 'saving': return 'fixed';
    case 'debt': return 'debt_i_owe';
    case 'transfer': return 'internal_transfer';
    default: return null;
  }
}

export const DEFAULT_CATEGORIES = [
  { name: 'Salary', type: 'income', color: '#34c795', icon: '+' },
  { name: 'Business', type: 'income', color: '#34c795', icon: '+' },
  { name: 'Trading Profit', type: 'income', color: '#34c795', icon: '+' },
  { name: 'Other Income', type: 'income', color: '#34c795', icon: '+' },
  { name: 'Housing', type: 'expense', color: '#f26d85', icon: '−' },
  { name: 'Groceries', type: 'expense', color: '#f26d85', icon: '−' },
  { name: 'Transport', type: 'expense', color: '#f26d85', icon: '−' },
  { name: 'Utilities', type: 'expense', color: '#f26d85', icon: '−' },
  { name: 'Healthcare', type: 'expense', color: '#f26d85', icon: '−' },
  { name: 'Education', type: 'expense', color: '#f26d85', icon: '−' },
  { name: 'Entertainment', type: 'expense', color: '#f26d85', icon: '−' },
  { name: 'Other Expense', type: 'expense', color: '#f26d85', icon: '−' },
  { name: 'Internal Transfer', type: 'transfer', color: '#94a3b8', icon: '⇄' },
  { name: 'Savings Transfer', type: 'transfer', color: '#94a3b8', icon: '⇄' },
  { name: 'Investment Transfer', type: 'transfer', color: '#94a3b8', icon: '⇄' },
  { name: 'Cash Transfer', type: 'transfer', color: '#94a3b8', icon: '⇄' },
];

/* ---------------- FX ---------------- */

/**
 * Effective rate for `currency` against `base` on `onDate`:
 * 1 base = rate * currency. Direct pair (base_currency=base,
 * quote=currency) is preferred; an inverse pair is used as 1/rate.
 * Only rates dated on or before onDate apply — never a future rate.
 * Returns null when no applicable rate exists.
 */
export function rateOnOrBefore(rates, base, currency, onDate) {
  if (!currency || currency === base) return 1;
  const date = onDate || '9999-12-31';
  let direct = null;
  let inverse = null;
  for (const row of rates || []) {
    const rate = numOrNull(row.rate);
    if (!rate || rate <= 0) continue;
    const rowDate = String(row.date || '');
    if (!rowDate || rowDate > date) continue;
    if (row.base_currency === base && row.currency === currency) {
      if (!direct || rowDate > direct.date) direct = { date: rowDate, rate };
    } else if (row.base_currency === currency && row.currency === base) {
      if (!inverse || rowDate > inverse.date) inverse = { date: rowDate, rate };
    }
  }
  if (direct) return direct.rate;
  if (inverse) return 1 / inverse.rate;
  return null;
}

export class FxContext {
  constructor(baseCurrency, rates) {
    this.base_currency = baseCurrency || 'EUR';
    this.rates = rates || [];
    this.missing = new Set();
    this.excluded = new Map(); // currency -> {count, amount}
    this.excludedTransactions = new Map();
  }

  rate(currency, onDate) {
    return rateOnOrBefore(this.rates, this.base_currency, currency, onDate);
  }

  /** Convert amount in `currency` to base; null when no rate applies. */
  toBaseOrNone(amount, currency, onDate) {
    if (amount === null || amount === undefined) return null;
    if (num(amount) === 0) return 0; // zero needs no rate (v14.11.0)
    if (!currency || currency === this.base_currency) return num(amount);
    const rate = this.rate(currency, onDate);
    if (rate === null) {
      this.missing.add(currency);
      return null;
    }
    return num(amount) / rate;
  }

  /** Convert a base amount into `currency`; null when no rate applies. */
  fromBaseOrNone(amount, currency, onDate) {
    if (amount === null || amount === undefined) return null;
    if (num(amount) === 0) return 0; // zero needs no rate (v14.11.0)
    if (!currency || currency === this.base_currency) return num(amount);
    const rate = this.rate(currency, onDate);
    if (rate === null) {
      this.missing.add(currency);
      return null;
    }
    return num(amount) * rate;
  }

  /**
   * Convert between two currencies through the base currency only.
   * Returns null when either leg has no applicable rate.
   */
  convertBetween(amount, fromCurrency, toCurrency, onDate) {
    if (amount === null || amount === undefined) return null;
    if (fromCurrency === toCurrency) return num(amount);
    const baseAmount = this.toBaseOrNone(amount, fromCurrency, onDate);
    if (baseAmount === null) return null;
    return this.fromBaseOrNone(baseAmount, toCurrency, onDate);
  }

  recordExcluded(currency, amount, isTransaction = false) {
    if (!currency || currency === this.base_currency) return;
    this.missing.add(currency);
    const map = isTransaction ? this.excludedTransactions : this.excluded;
    const entry = map.get(currency) || { count: 0, amount: 0 };
    entry.count += 1;
    entry.amount += Math.abs(num(amount));
    map.set(currency, entry);
  }

  get fxMissing() {
    return this.missing.size > 0;
  }

  get missingCurrencies() {
    return [...this.missing].sort();
  }

  excludedPayload() {
    return [...this.excluded.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, entry]) => ({
        currency, count: entry.count, trades: entry.count, amount: roundMoney(entry.amount, currency),
      }));
  }

  excludedTransactionsPayload() {
    return [...this.excludedTransactions.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, entry]) => ({
        currency, count: entry.count, transactions: entry.count, amount: roundMoney(entry.amount, currency),
      }));
  }

  /** Merge another context's missing/excluded bookkeeping into this one. */
  absorb(other) {
    if (!other) return;
    for (const currency of other.missing) this.missing.add(currency);
    for (const [currency, entry] of other.excluded) {
      const mine = this.excluded.get(currency) || { count: 0, amount: 0 };
      mine.count += entry.count;
      mine.amount += entry.amount;
      this.excluded.set(currency, mine);
    }
    for (const [currency, entry] of other.excludedTransactions) {
      const mine = this.excludedTransactions.get(currency) || { count: 0, amount: 0 };
      mine.count += entry.count;
      mine.amount += entry.amount;
      this.excludedTransactions.set(currency, mine);
    }
  }

  payload() {
    return {
      base_currency: this.base_currency,
      fx_missing: this.fxMissing,
      fx_missing_currencies: this.missingCurrencies,
      fx_excluded: this.excludedPayload(),
      fx_excluded_transactions: this.excludedTransactionsPayload(),
    };
  }
}

/* ---------------- finance totals ---------------- */

export const signedAmount = (tx) => (tx.direction === 'receive' ? num(tx.amount) : -num(tx.amount));

/** Effective type row for a transaction (subtype parent wins). */
export function effectiveType(tx, typesById, subtypesById) {
  const subtype = tx.subtype_id != null ? subtypesById.get(String(tx.subtype_id)) : null;
  if (subtype && subtype.type_id != null) {
    const parent = typesById.get(String(subtype.type_id));
    if (parent) return parent;
  }
  return tx.type_id != null ? typesById.get(String(tx.type_id)) || null : null;
}
/** Kind key: system key of effective type, else legacy slug mapped. */
export function txKind(tx, typesById, subtypesById) {
  const type = effectiveType(tx, typesById, subtypesById);
  if (type?.key) return type.key;
  const legacy = normalizeLegacyType(tx.type);
  return legacy ? LEGACY_TO_TYPE_KEY[legacy] : 'custom';
}

function emptyDetail() {
  return { receive: 0, payment: 0, net: 0, count: 0 };
}
function finishDetail(detail) {
  return {
    receive: r2(detail.receive), payment: r2(detail.payment),
    net: r2(detail.net), count: detail.count,
  };
}

/**
 * Direction-aware finance totals in base currency.
 * income = signed income (receive − payment); expenses = −signed
 * expenses (payment − receive); net = income − expenses. Saving and
 * debt are separate; debt is reported gross received/paid and net
 * movement, never as a negative chart value. Transactions without an
 * applicable FX rate are excluded from every total and flagged.
 */
export function financeTotals(transactions, typesById, subtypesById, fx) {
  let income = 0;
  let expenses = 0;
  let saving = 0;
  let debtReceived = 0;
  let debtPaid = 0;
  let included = 0;
  let excludedCount = 0;
  const details = { saving: emptyDetail(), debt: emptyDetail(), transfer: emptyDetail() };

  for (const tx of transactions) {
    const baseAmount = fx.toBaseOrNone(num(tx.amount), tx.currency, tx.date);
    if (baseAmount === null) {
      excludedCount += 1;
      fx.recordExcluded(tx.currency, tx.amount, true);
      continue;
    }
    included += 1;
    const signed = tx.direction === 'receive' ? baseAmount : -baseAmount;
    const kind = txKind(tx, typesById, subtypesById);
    if (kind === 'income') income += signed;
    else if (kind === 'expenses') expenses -= signed;
    else if (kind === 'saving') saving -= signed;
    if (kind === 'debt') {
      if (tx.direction === 'receive') debtReceived += baseAmount;
      else debtPaid += baseAmount;
    }
    if (details[kind]) {
      const detail = details[kind];
      if (tx.direction === 'receive') detail.receive += baseAmount;
      else detail.payment += baseAmount;
      detail.net += signed;
      detail.count += 1;
    }
  }

  const debtNet = debtReceived - debtPaid;
  const debtGross = debtReceived + debtPaid;
  const debtDetail = {
    ...finishDetail(details.debt),
    received: r2(debtReceived), paid: r2(debtPaid),
    gross: r2(debtGross), movement: r2(debtNet),
  };
  return {
    income: r2(income),
    expenses: r2(expenses),
    expense: r2(expenses),
    net: r2(income - expenses),
    saving: r2(saving),
    debt_received: r2(debtReceived),
    debt_paid: r2(debtPaid),
    debt_net: r2(debtNet),
    debt_movement: r2(debtNet),
    debt_gross: r2(debtGross),
    debt: r2(Math.abs(debtNet)),
    debt_movement_abs: r2(Math.abs(debtNet)),
    debt_direction: debtNet > 0 ? 'received' : debtNet < 0 ? 'paid' : 'none',
    debt_label: debtNet > 0 ? 'Net debt received' : debtNet < 0 ? 'Net debt paid' : 'Debt movement',
    saving_detail: finishDetail(details.saving),
    debt_detail: debtDetail,
    transfer_detail: finishDetail(details.transfer),
    transactions_count: transactions.length,
    included_transactions_count: included,
    fx_excluded_count: excludedCount,
    fx_missing: fx.fxMissing,
    fx_missing_currencies: fx.missingCurrencies,
  };
}

function breakdownEntry(name, extra = {}) {
  return {
    name, label: name, receive: 0, payment: 0, net: 0, amount: 0,
    total: 0, count: 0, transactions_count: 0, fx_excluded_count: 0, ...extra,
  };
}
function addToBreakdown(entry, tx, baseAmount) {
  if (baseAmount === null) {
    entry.fx_excluded_count += 1;
    return;
  }
  if (tx.direction === 'receive') entry.receive += baseAmount;
  else entry.payment += baseAmount;
  entry.net += tx.direction === 'receive' ? baseAmount : -baseAmount;
  entry.total += baseAmount;
  entry.count += 1;
  entry.transactions_count += 1;
}
function finishBreakdown(entries) {
  return entries
    .map((entry) => ({
      ...entry,
      receive: r2(entry.receive), payment: r2(entry.payment),
      net: r2(entry.net), amount: r2(entry.net), total: r2(entry.total),
    }))
    .sort((a, b) => b.total - a.total);
}

export function financeBreakdowns(transactions, typesById, subtypesById, fx) {
  const byType = new Map();
  const bySubtype = new Map();
  const byDirection = {
    receive: breakdownEntry('Receive', { direction: 'receive' }),
    payment: breakdownEntry('Payment', { direction: 'payment' }),
  };
  for (const tx of transactions) {
    const baseAmount = fx.toBaseOrNone(num(tx.amount), tx.currency, tx.date);
    if (baseAmount === null) fx.recordExcluded(tx.currency, tx.amount, true);
    const type = effectiveType(tx, typesById, subtypesById);
    const subtype = tx.subtype_id != null ? subtypesById.get(String(tx.subtype_id)) : null;
    const typeKey = type ? String(type.id) : `legacy:${tx.type || 'custom'}`;
    if (!byType.has(typeKey)) {
      byType.set(typeKey, breakdownEntry(type?.name || tx.type || 'Other', {
        type_id: type?.id ?? null, key: type?.key ?? null, color: type?.color || '#63f1e3',
      }));
    }
    addToBreakdown(byType.get(typeKey), tx, baseAmount);
    const subtypeKey = subtype ? String(subtype.id) : `${typeKey}:none`;
    if (!bySubtype.has(subtypeKey)) {
      bySubtype.set(subtypeKey, breakdownEntry(
        subtype?.name || `${type?.name || tx.type || 'Other'} (no subtype)`,
        {
          subtype_id: subtype?.id ?? null, type_id: type?.id ?? null,
          key: subtype?.key ?? null, color: subtype?.color || type?.color || '#63f1e3',
        },
      ));
    }
    addToBreakdown(bySubtype.get(subtypeKey), tx, baseAmount);
    addToBreakdown(byDirection[tx.direction === 'receive' ? 'receive' : 'payment'], tx, baseAmount);
  }
  const directionRows = Object.values(byDirection).map((entry) => ({
    ...entry,
    receive: r2(entry.receive), payment: r2(entry.payment),
    net: r2(entry.net), amount: r2(entry.total), total: r2(entry.total),
  }));
  return {
    by_type: finishBreakdown([...byType.values()]),
    by_subtype: finishBreakdown([...bySubtype.values()]),
    by_direction: directionRows,
  };
}

export function categoryBreakdown(transactions, context, fx) {
  const { typesById, subtypesById, categoriesById } = context;
  const groups = new Map();
  for (const tx of transactions) {
    const category = tx.category_id != null ? categoriesById.get(String(tx.category_id)) : null;
    const subtype = tx.subtype_id != null ? subtypesById.get(String(tx.subtype_id))
      : category?.subtype_id != null ? subtypesById.get(String(category.subtype_id)) : null;
    const type = effectiveType(tx, typesById, subtypesById)
      || (subtype ? typesById.get(String(subtype.type_id)) : null);
    const kind = type?.key || (normalizeLegacyType(tx.type)
      ? LEGACY_TO_TYPE_KEY[normalizeLegacyType(tx.type)] : 'custom');
    const key = [category?.id ?? '', subtype?.id ?? '', type?.id ?? '', kind].join('|');
    if (!groups.has(key)) {
      groups.set(key, {
        category_id: category?.id ?? null,
        category_name: category?.name || 'Uncategorized',
        name: category?.name || 'Uncategorized',
        subtype_id: subtype?.id ?? null,
        subtype_name: subtype?.name || null,
        subtype_key: subtype?.key || null,
        type_id: type?.id ?? null,
        type_name: type?.name || null,
        type_key: type?.key || kind,
        kind,
        color: category?.color || subtype?.color || type?.color || '#63f1e3',
        receive: 0, payment: 0, net: 0, count: 0, fx_excluded_count: 0,
      });
    }
    const group = groups.get(key);
    const baseAmount = fx.toBaseOrNone(num(tx.amount), tx.currency, tx.date);
    if (baseAmount === null) {
      group.fx_excluded_count += 1;
      fx.recordExcluded(tx.currency, tx.amount, true);
      continue;
    }
    if (tx.direction === 'receive') group.receive += baseAmount;
    else group.payment += baseAmount;
    group.net += tx.direction === 'receive' ? baseAmount : -baseAmount;
    group.count += 1;
  }
  return [...groups.values()].map((group) => {
    let amount;
    if (group.kind === 'expenses' || group.kind === 'saving') amount = group.payment - group.receive;
    else if (group.kind === 'debt') amount = Math.abs(group.net);
    else amount = group.receive - group.payment;
    return {
      ...group,
      receive: r2(group.receive), payment: r2(group.payment),
      net: r2(group.net), amount: r2(amount), total: r2(amount),
    };
  }).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
}

export function spendingByCategory(transactions, context, fx) {
  return categoryBreakdown(
    transactions.filter((tx) => txKind(tx, context.typesById, context.subtypesById) === 'expenses'),
    context, fx,
  ).filter((row) => row.amount > 0);
}

export function monthlyFinanceEntries(transactions, monthKeys, typesById, subtypesById, fx) {
  return monthKeys.map((month) => {
    const rows = transactions.filter((tx) => monthKeyOf(tx.date) === month);
    const totals = financeTotals(rows, typesById, subtypesById, fx);
    return { month, label: monthLabel(month), ...totals };
  });
}

/** The same figures per day, for a report of one month (v14.6.0). */
export function dailyFinanceEntries(transactions, days, typesById, subtypesById, fx) {
  const byDay = new Map(days.map((day) => [day, []]));
  for (const tx of transactions) byDay.get(String(tx.date).slice(0, 10))?.push(tx);
  return days.map((date) => ({
    date, month: date.slice(0, 7),
    ...financeTotals(byDay.get(date), typesById, subtypesById, fx),
  }));
}

/* ---------------- account balances / goal & debt effects ---------------- */

/**
 * Account balance in its own currency: opening + signed transactions
 * converted into the account currency at each transaction date
 * (missing rate => excluded and flagged) + transfers in
 * coalesce(to_amount, amount) − transfers out amount − fees.
 * Transfer amounts are already in the respective account currencies.
 */
export function accountBalance(account, transactions, transfers, fx) {
  let balance = num(account.opening_balance);
  const missingCurrencies = new Set();
  for (const tx of transactions) {
    if (!sameId(tx.account_id, account.id)) continue;
    const converted = fx.convertBetween(num(tx.amount), tx.currency, account.currency, tx.date);
    if (converted === null) {
      missingCurrencies.add(tx.currency);
      fx.recordExcluded(tx.currency, tx.amount, true);
      continue;
    }
    balance += tx.direction === 'receive' ? converted : -converted;
  }
  for (const transfer of transfers) {
    if (sameId(transfer.to_account_id, account.id)) {
      balance += num(transfer.to_amount ?? transfer.amount);
    }
    if (sameId(transfer.from_account_id, account.id)) {
      balance -= num(transfer.amount) + num(transfer.fee);
    }
  }
  return { balance, missingCurrencies: [...missingCurrencies].sort() };
}

export function serializeAccount(account, transactions, transfers, fx, today) {
  const { balance, missingCurrencies } = accountBalance(account, transactions, transfers, fx);
  const balanceBase = fx.toBaseOrNone(balance, account.currency, today);
  if (balanceBase === null) fx.recordExcluded(account.currency, balance);
  return {
    id: account.id,
    name: account.name,
    type: account.type || 'bank',
    currency: account.currency,
    opening_balance: r8(account.opening_balance),
    balance: r8(balance),
    balance_base: balanceBase === null ? null : r2(balanceBase),
    base_currency: fx.base_currency,
    fx_missing: balanceBase === null || missingCurrencies.length > 0,
    fx_missing_currencies: [...new Set([
      ...missingCurrencies,
      ...(balanceBase === null ? [account.currency] : []),
    ])].sort(),
    archived: Boolean(account.archived),
    color: account.color || '#63f1e3',
    icon: account.icon || '',
    is_default: Boolean(account.is_default),
    sort_order: num(account.sort_order),
  };
}

/** Effect of a linked transaction on a goal's current_amount. */
export function goalContribution(tx, goal, fx) {
  const converted = fx.convertBetween(num(tx.amount), tx.currency, goal.currency, tx.date);
  if (converted === null) return 0;
  return tx.direction === 'payment' ? converted : -converted;
}

/**
 * Effect of a linked transaction on a debt's paid_amount. The opening
 * transaction never changes paid_amount; settlements/manual payments
 * do. owed_to_me: receive +, payment −. owed_by_me: payment +,
 * receive −.
 */
export function debtContribution(tx, debt, fx) {
  if (tx.debt_event === 'opening') return 0;
  const converted = fx.convertBetween(num(tx.amount), tx.currency, debt.currency, tx.date);
  if (converted === null) return 0;
  if (debt.direction === 'owed_to_me') return tx.direction === 'receive' ? converted : -converted;
  return tx.direction === 'payment' ? converted : -converted;
}

export function serializeGoal(goal, fx, today) {
  const targetBase = fx.toBaseOrNone(num(goal.target_amount), goal.currency, today);
  const currentBase = fx.toBaseOrNone(num(goal.current_amount), goal.currency, today);
  const fxMissing = targetBase === null || currentBase === null;
  if (fxMissing) fx.recordExcluded(goal.currency, goal.target_amount);
  return {
    id: goal.id,
    name: goal.name,
    target_amount: roundMoney(goal.target_amount, goal.currency),
    current_amount: roundMoney(goal.current_amount, goal.currency),
    target_amount_base: targetBase === null ? null : r2(targetBase),
    current_amount_base: currentBase === null ? null : r2(currentBase),
    currency: goal.currency,
    base_currency: fx.base_currency,
    fx_missing: fxMissing,
    fx_missing_currencies: fxMissing ? [goal.currency] : [],
    target_date: goal.target_date || null,
    status: goal.status || 'active',
    notes: goal.notes || '',
    color: goal.color || '#63f1e3',
    icon: goal.icon || '',
    archived: Boolean(goal.archived),
  };
}

export function serializeDebt(debt, fx, today, accountName = null) {
  const amount = num(debt.amount);
  const paid = num(debt.paid_amount);
  const remaining = amount - paid;
  const amountBase = fx.toBaseOrNone(amount, debt.currency, today);
  const paidBase = fx.toBaseOrNone(paid, debt.currency, today);
  const remainingBase = fx.toBaseOrNone(remaining, debt.currency, today);
  const fxMissing = amountBase === null;
  if (fxMissing) fx.recordExcluded(debt.currency, amount);
  return {
    id: debt.id,
    name: debt.name,
    counterparty: debt.counterparty || '',
    direction: debt.direction,
    amount: roundMoney(amount, debt.currency),
    paid_amount: roundMoney(paid, debt.currency),
    remaining_amount: roundMoney(remaining, debt.currency),
    amount_base: amountBase === null ? null : r2(amountBase),
    paid_amount_base: paidBase === null ? null : r2(paidBase),
    remaining_amount_base: remainingBase === null ? null : r2(remainingBase),
    currency: debt.currency,
    base_currency: fx.base_currency,
    fx_missing: fxMissing,
    fx_missing_currencies: fxMissing ? [debt.currency] : [],
    due_date: debt.due_date || null,
    notes: debt.notes || '',
    account_id: debt.account_id ?? null,
    account_name: accountName,
    start_date: debt.start_date || null,
    record_only: Boolean(debt.record_only),
    opening_transaction_id: debt.opening_transaction_id ?? null,
    applied_to_account: Boolean(debt.opening_transaction_id),
    status: debt.status || 'open',
  };
}

/* ---------------- budgets & planning ---------------- */

export const BUDGET_KINDS = ['expense', 'income', 'saving', 'investment', 'debt_repayment', 'trading', 'category', 'monthly', 'yearly'];
export const PLAN_KINDS = ['income', 'expense', 'saving', 'investment', 'debt', 'trading', 'monthly', 'yearly'];
export const BUDGET_TARGET_KINDS = ['income', 'saving', 'investment', 'debt_repayment'];
export const PLAN_EXPENSE_KINDS = ['expense', 'monthly', 'yearly'];

export function periodBounds(item, today) {
  const periodType = item.period_type || 'month';
  if (periodType === 'custom' && item.start_date) {
    return { start: item.start_date, end: item.end_date || item.start_date };
  }
  if (periodType === 'year') {
    const year = num(item.year) || Number(String(item.month || today).slice(0, 4));
    return { start: `${year}-01-01`, end: `${year}-12-31` };
  }
  const month = parseMonth(item.month) ? item.month : String(today).slice(0, 7);
  return monthBounds(month);
}
export function overlapsPeriod(item, start, end, today) {
  const bounds = periodBounds(item, today);
  return bounds.start <= end && bounds.end >= start;
}

export function categoryDescendantIds(categoryId, categories) {
  const ids = new Set([String(categoryId)]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const category of categories) {
      if (category.parent_id != null && ids.has(String(category.parent_id))
        && !ids.has(String(category.id))) {
        ids.add(String(category.id));
        changed = true;
      }
    }
  }
  return ids;
}

const isInvestmentCategory = (category) => /invest/i.test(category?.name || '');

/**
 * Filter matching shared by budgets and plans. A category filter is
 * authoritative: a transaction in the category (or a descendant)
 * matches regardless of type/subtype filters; a transaction with a
 * different category never matches; an uncategorized transaction
 * matches only when its subtype is the category's subtype and the
 * subtype name equals the category name (case-insensitive).
 */
export function matchesItemFilters(item, tx, context) {
  const { typesById, subtypesById, categoriesById, categories } = context;
  if (item.account_id != null && !sameId(tx.account_id, item.account_id)) return false;
  if (item.category_id != null) {
    const category = categoriesById.get(String(item.category_id));
    if (tx.category_id != null) {
      return categoryDescendantIds(item.category_id, categories).has(String(tx.category_id));
    }
    if (!category || category.subtype_id == null || !sameId(tx.subtype_id, category.subtype_id)) {
      return false;
    }
    const subtype = subtypesById.get(String(category.subtype_id));
    return Boolean(subtype) && subtype.name.trim().toLowerCase() === category.name.trim().toLowerCase();
  }
  if (item.subtype_id != null && !sameId(tx.subtype_id, item.subtype_id)) return false;
  if (item.type_id != null) {
    const type = effectiveType(tx, typesById, subtypesById);
    if (!type || !sameId(type.id, item.type_id)) return false;
  }
  return true;
}

function inBounds(date, bounds) {
  return date >= bounds.start && date <= bounds.end;
}

/** Signed base contribution of one transaction to a budget, or null. */
function budgetTxContribution(budget, tx, context, fx) {
  const kind = budget.kind || 'monthly';
  const txKindKey = txKind(tx, context.typesById, context.subtypesById);
  let sign = null;
  if (['expense', 'category', 'monthly', 'yearly'].includes(kind)) {
    if (txKindKey === 'expenses') sign = -1;
  } else if (kind === 'income') {
    if (txKindKey === 'income') sign = 1;
  } else if (kind === 'saving') {
    if (txKindKey === 'saving' && (budget.goal_id == null || sameId(tx.goal_id, budget.goal_id))) sign = -1;
  } else if (kind === 'investment') {
    const category = tx.category_id != null
      ? context.categoriesById.get(String(tx.category_id)) : null;
    // A chosen category was already matched (subcategories included).
    if (budget.category_id != null || isInvestmentCategory(category)) sign = -1;
  } else if (kind === 'debt_repayment') {
    if (txKindKey === 'debt' && tx.direction === 'payment' && tx.debt_event !== 'opening'
      && (budget.debt_id == null || sameId(tx.debt_id, budget.debt_id))) sign = -1;
  }
  if (sign === null) return null;
  const baseAmount = fx.toBaseOrNone(num(tx.amount), tx.currency, tx.date);
  if (baseAmount === null) return { missing: true };
  const signed = tx.direction === 'receive' ? baseAmount : -baseAmount;
  return { value: sign * signed };
}

/** v14.26.0: what a closed trade really brought: the price result plus
 *  commission and swap (both negative when they were paid). Everywhere
 *  in the app `profit_loss` is this net amount; `gross_profit_loss` is
 *  the part without the costs, as it is stored and typed. */
export function netProfitLoss(gross, commission, swap) {
  const value = numOrNull(gross);
  return value === null ? null
    : Math.round((value + num(commission) + num(swap)) * 1e8) / 1e8 + 0; // never -0
}
export function tradeEffectiveDate(trade) {
  const stamp = trade.closed_at || trade.opened_at;
  return stamp ? String(stamp).slice(0, 10) : null;
}
export function tradeStatus(trade) {
  const raw = String(trade.status || '').toLowerCase();
  if (raw === 'planned') return 'pending';
  if (['pending', 'open', 'closed', 'cancelled'].includes(raw)) return raw;
  return trade.profit_loss === null || trade.profit_loss === undefined ? 'open' : 'closed';
}
export function tradeResult(trade) {
  const status = tradeStatus(trade);
  if (status === 'cancelled') return 'cancel';
  if (status !== 'closed') return null;
  if (['win', 'loss', 'break_even'].includes(trade.result)) return trade.result;
  const pnl = numOrNull(trade.profit_loss);
  if (pnl === null) return null;
  return pnl > 0 ? 'win' : pnl < 0 ? 'loss' : 'break_even';
}

function tradingBudgetActual(budget, trades, fx, bounds) {
  let netPnl = 0;
  let excluded = 0;
  for (const trade of trades) {
    if (tradeStatus(trade) !== 'closed') continue;
    const date = tradeEffectiveDate(trade);
    if (!date || !inBounds(date, bounds)) continue;
    const pnl = numOrNull(trade.profit_loss);
    if (pnl === null) continue;
    const basePnl = fx.toBaseOrNone(pnl, trade.currency, date);
    if (basePnl === null) {
      excluded += 1;
      fx.recordExcluded(trade.currency, pnl);
      continue;
    }
    netPnl += basePnl;
  }
  return { actual: Math.max(0, -netPnl), netPnl, excluded };
}

export function budgetActualDetail(budget, context, fx, today) {
  const bounds = periodBounds(budget, today);
  if ((budget.kind || '') === 'trading') {
    const { actual, excluded } = tradingBudgetActual(budget, context.trades || [], fx, bounds);
    return { actual, fx_excluded_count: excluded };
  }
  let actual = 0;
  let excluded = 0;
  for (const tx of context.transactions) {
    if (!inBounds(tx.date, bounds)) continue;
    if (!matchesItemFilters(budget, tx, context)) continue;
    const contribution = budgetTxContribution(budget, tx, context, fx);
    if (contribution === null) continue;
    if (contribution.missing) {
      excluded += 1;
      fx.recordExcluded(tx.currency, tx.amount, true);
      continue;
    }
    actual += contribution.value;
  }
  return { actual, fx_excluded_count: excluded };
}

export function tradingBudgetAlerts(budget, trades, fx, today) {
  const alerts = [];
  const bounds = periodBounds(budget, today);
  const limitInBase = (value) => {
    const amount = numOrNull(value);
    if (amount === null) return null;
    return fx.toBaseOrNone(amount, budget.currency, today);
  };
  const capital = limitInBase(budget.capital_amount);
  const maxRiskPercent = numOrNull(budget.max_risk_percent);
  const dailyLimit = limitInBase(budget.daily_loss_limit);
  const weeklyLimit = limitInBase(budget.weekly_loss_limit);
  const closedInPeriod = (trades || []).filter((trade) => {
    const date = tradeEffectiveDate(trade);
    return tradeStatus(trade) === 'closed' && date && inBounds(date, bounds)
      && numOrNull(trade.profit_loss) !== null;
  });
  if (capital !== null && maxRiskPercent !== null) {
    const maxRisk = (capital * maxRiskPercent) / 100;
    for (const trade of trades || []) {
      const date = tradeEffectiveDate(trade);
      if (!date || !inBounds(date, bounds) || tradeStatus(trade) === 'cancelled') continue;
      const risk = numOrNull(trade.risk_amount);
      if (risk === null) continue;
      const riskBase = fx.toBaseOrNone(risk, trade.currency, date);
      if (riskBase !== null && riskBase > maxRisk) {
        alerts.push(`Trade ${trade.instrument || ''} risk ${r2(riskBase)} ${fx.base_currency} exceeds the maximum risk per trade (${r2(maxRisk)} ${fx.base_currency}).`);
      }
    }
  }
  const lossByKey = (keyFn) => {
    const map = new Map();
    for (const trade of closedInPeriod) {
      const date = tradeEffectiveDate(trade);
      const pnlBase = fx.toBaseOrNone(num(trade.profit_loss), trade.currency, date);
      if (pnlBase === null) continue;
      const key = keyFn(date);
      map.set(key, (map.get(key) || 0) + pnlBase);
    }
    return map;
  };
  if (dailyLimit !== null) {
    for (const [day, pnl] of [...lossByKey((d) => d).entries()].sort()) {
      if (pnl < -dailyLimit) {
        alerts.push(`Daily loss limit exceeded on ${day}: lost ${r2(-pnl)} ${fx.base_currency} (limit ${r2(dailyLimit)} ${fx.base_currency}).`);
      }
    }
  }
  if (weeklyLimit !== null) {
    const weekKey = (dateStr) => {
      const [y, m, d] = dateStr.split('-').map(Number);
      const date = new Date(Date.UTC(y, m - 1, d));
      const mondayOffset = (date.getUTCDay() + 6) % 7;
      return addDays(dateStr, -mondayOffset);
    };
    for (const [week, pnl] of [...lossByKey(weekKey).entries()].sort()) {
      if (pnl < -weeklyLimit) {
        alerts.push(`Weekly loss limit exceeded in the week of ${week}: lost ${r2(-pnl)} ${fx.base_currency} (limit ${r2(weeklyLimit)} ${fx.base_currency}).`);
      }
    }
  }
  if (capital !== null) {
    let cumulative = 0;
    const sorted = [...closedInPeriod].sort((a, b) => String(tradeEffectiveDate(a)).localeCompare(String(tradeEffectiveDate(b))));
    for (const trade of sorted) {
      const pnlBase = fx.toBaseOrNone(num(trade.profit_loss), trade.currency, tradeEffectiveDate(trade));
      if (pnlBase === null) continue;
      cumulative += pnlBase;
      if (cumulative < -capital) {
        alerts.push(`Cumulative trading loss ${r2(-cumulative)} ${fx.base_currency} exceeds the allocated capital (${r2(capital)} ${fx.base_currency}).`);
        break;
      }
    }
  }
  return alerts;
}

export function serializeBudget(budget, context, fx, today) {
  const bounds = periodBounds(budget, today);
  const plannedBase = fx.toBaseOrNone(num(budget.planned_amount), budget.currency, today);
  const { actual, fx_excluded_count: excluded } = budgetActualDetail(budget, context, fx, today);
  const kind = budget.kind || 'monthly';
  const alerts = kind === 'trading'
    ? tradingBudgetAlerts(budget, context.trades || [], fx, today) : [];
  // The budget's own alert threshold (DB default 80) decides when it
  // counts as near the limit; a legacy null row falls back to 80.
  const alertThreshold = numOrNull(budget.alert_threshold) ?? 80;
  let status;
  let progress = null;
  if (plannedBase === null) {
    status = 'fx_missing';
    fx.recordExcluded(budget.currency, budget.planned_amount);
  } else {
    progress = plannedBase === 0 ? (actual > 0 ? 100 : 0) : (actual / plannedBase) * 100;
    if (BUDGET_TARGET_KINDS.includes(kind)) {
      // Coming close to a target is good news, never "near the limit".
      status = progress >= 100 ? 'target_reached' : 'on_track';
    } else if (actual > plannedBase) {
      status = 'exceeded';
      alerts.push('Budget exceeded.');
    } else if (progress >= alertThreshold) {
      status = 'near_limit';
      alerts.push('Close to the budget limit.');
    } else {
      status = 'on_track';
    }
  }
  const category = budget.category_id != null
    ? context.categoriesById.get(String(budget.category_id)) : null;
  return {
    id: budget.id,
    kind,
    name: budget.name || '',
    period_type: budget.period_type || 'month',
    month: budget.month || bounds.start.slice(0, 7),
    year: budget.year ?? Number(bounds.start.slice(0, 4)),
    start_date: bounds.start,
    end_date: bounds.end,
    planned_amount: roundMoney(budget.planned_amount, budget.currency),
    planned_base: plannedBase === null ? null : r2(plannedBase),
    actual_amount: r2(actual),
    difference: plannedBase === null ? null : r2(actual - plannedBase),
    remaining: plannedBase === null ? null : r2(plannedBase - actual),
    progress: progress === null ? null : r2(progress),
    progress_percent: progress === null ? null : r2(progress),
    status,
    alerts,
    currency: budget.currency,
    base_currency: fx.base_currency,
    fx_missing: plannedBase === null,
    fx_missing_currencies: plannedBase === null ? [budget.currency] : [],
    fx_excluded_count: excluded,
    category_id: budget.category_id ?? null,
    category_name: category?.name || null,
    type_id: budget.type_id ?? null,
    subtype_id: budget.subtype_id ?? null,
    account_id: budget.account_id ?? null,
    goal_id: budget.goal_id ?? null,
    debt_id: budget.debt_id ?? null,
    alert_threshold: alertThreshold,
    capital_amount: numOrNull(budget.capital_amount),
    max_risk_percent: numOrNull(budget.max_risk_percent),
    daily_loss_limit: numOrNull(budget.daily_loss_limit),
    weekly_loss_limit: numOrNull(budget.weekly_loss_limit),
    notes: budget.notes || '',
    archived: Boolean(budget.archived),
  };
}

export function itemKindTotals(payloads) {
  const planned = payloads.reduce((sum, p) => sum + (p.planned_base ?? 0), 0);
  const actual = payloads.reduce((sum, p) => sum + num(p.actual_amount), 0);
  return {
    planned: r2(planned),
    planned_base: r2(planned),
    actual: r2(actual),
    actual_amount: r2(actual),
    difference: r2(actual - planned),
    remaining: r2(planned - actual),
    progress: planned === 0 ? (actual > 0 ? 100 : 0) : r2((actual / planned) * 100),
    progress_percent: planned === 0 ? (actual > 0 ? 100 : 0) : r2((actual / planned) * 100),
    count: payloads.length,
    fx_missing_count: payloads.filter((p) => p.fx_missing).length,
  };
}
export function totalsByKind(payloads) {
  const groups = new Map();
  for (const payload of payloads) {
    if (!groups.has(payload.kind)) groups.set(payload.kind, []);
    groups.get(payload.kind).push(payload);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([kind, rows]) => ({ kind, ...itemKindTotals(rows) }));
}
export function adherenceSummary(payloads, isTargetKind) {
  const scored = payloads
    .filter((p) => p.planned_base)
    .map((p) => {
      const progress = num(p.progress);
      const score = isTargetKind(p.kind)
        ? Math.min(100, progress)
        : progress <= 100 ? 100 : Math.max(0, 200 - progress);
      return { ...p, score: r2(score) };
    })
    .sort((a, b) => b.score - a.score
      || Math.abs(100 - num(a.progress)) - Math.abs(100 - num(b.progress)));
  const average = scored.length
    ? r2(scored.reduce((sum, p) => sum + p.score, 0) / scored.length) : null;
  return {
    score: average,
    average_score: average,
    best: scored.slice(0, 3),
    worst: [...scored].reverse().slice(0, 3),
    needs_attention: scored.filter((p) => p.score < 80),
    count: scored.length,
  };
}

/* ---- plans ---- */

function planAutoMatches(plan, tx, context) {
  const kind = plan.kind || 'monthly';
  const txKindKey = txKind(tx, context.typesById, context.subtypesById);
  switch (kind) {
    case 'income': return txKindKey === 'income';
    case 'expense': case 'monthly': case 'yearly': return txKindKey === 'expenses';
    case 'saving': return txKindKey === 'saving';
    case 'debt':
      return txKindKey === 'debt' && tx.direction === 'payment' && tx.debt_event !== 'opening';
    case 'investment': {
      if (plan.category_id != null) return true;
      const category = tx.category_id != null
        ? context.categoriesById.get(String(tx.category_id)) : null;
      return isInvestmentCategory(category);
    }
    default: return false;
  }
}
const planSign = (plan) => ((plan.kind || 'monthly') === 'income' ? 1 : -1);

function planTxValue(plan, tx, fx, { linked }) {
  const kind = plan.kind || 'monthly';
  if (kind === 'debt' && tx.direction !== 'payment') return null;
  const baseAmount = fx.toBaseOrNone(num(tx.amount), tx.currency, tx.date);
  if (baseAmount === null) return { missing: true };
  const signed = tx.direction === 'receive' ? baseAmount : -baseAmount;
  if (kind === 'trading' && linked) return { value: signed };
  return { value: planSign(plan) * signed };
}

/**
 * Plan actuals (v11.1): when transactions are linked, the actual is
 * the linked total only; otherwise the automatic category/kind match
 * is used. Trading plans auto-match closed-trade PnL in the period.
 */
export function planActualDetail(plan, context, fx, today) {
  const bounds = periodBounds(plan, today);
  const linkedIds = (context.planLinks?.get(String(plan.id)) || []).map(String);
  const linkedSet = new Set(linkedIds);
  let linkedActual = 0;
  let linkedExcluded = 0;
  for (const tx of context.transactions) {
    if (!linkedSet.has(String(tx.id))) continue;
    const result = planTxValue(plan, tx, fx, { linked: true });
    if (result === null) continue;
    if (result.missing) {
      linkedExcluded += 1;
      continue;
    }
    linkedActual += result.value;
  }

  let autoActual = 0;
  let autoExcluded = 0;
  if ((plan.kind || '') === 'trading') {
    for (const trade of context.trades || []) {
      if (tradeStatus(trade) !== 'closed') continue;
      const date = tradeEffectiveDate(trade);
      if (!date || !inBounds(date, bounds)) continue;
      const pnl = numOrNull(trade.profit_loss);
      if (pnl === null) continue;
      const basePnl = fx.toBaseOrNone(pnl, trade.currency, date);
      if (basePnl === null) {
        autoExcluded += 1;
        continue;
      }
      autoActual += basePnl;
    }
  } else {
    for (const tx of context.transactions) {
      if (!inBounds(tx.date, bounds)) continue;
      if (!matchesItemFilters(plan, tx, context)) continue;
      if (!planAutoMatches(plan, tx, context)) continue;
      const result = planTxValue(plan, tx, fx, { linked: false });
      if (result === null) continue;
      if (result.missing) {
        autoExcluded += 1;
        continue;
      }
      autoActual += result.value;
    }
  }

  const hasLinked = linkedIds.length > 0;
  const excluded = hasLinked
    ? linkedExcluded + ((plan.kind || '') === 'trading' ? autoExcluded : 0)
    : autoExcluded;
  if (excluded > 0) {
    // Attribute exclusions to the currencies involved for the flags.
    for (const tx of context.transactions) {
      const relevant = hasLinked ? linkedSet.has(String(tx.id))
        : inBounds(tx.date, bounds) && matchesItemFilters(plan, tx, context)
          && planAutoMatches(plan, tx, context);
      if (relevant && fx.toBaseOrNone(num(tx.amount), tx.currency, tx.date) === null) {
        fx.recordExcluded(tx.currency, tx.amount, true);
      }
    }
  }
  return {
    actual: hasLinked ? linkedActual : autoActual,
    auto_actual: autoActual,
    linked_actual: linkedActual,
    actual_source: hasLinked ? 'linked' : 'auto',
    has_linked_transactions: hasLinked,
    linked_transaction_ids: [...linkedIds].sort(),
    fx_excluded_count: excluded,
  };
}

export function serializePlan(plan, context, fx, today) {
  const bounds = periodBounds(plan, today);
  const plannedBase = fx.toBaseOrNone(num(plan.planned_amount), plan.currency, today);
  const detail = planActualDetail(plan, context, fx, today);
  const kind = plan.kind || 'monthly';
  let status;
  let progress = null;
  if (plannedBase === null) {
    status = 'fx_missing';
    fx.recordExcluded(plan.currency, plan.planned_amount);
  } else {
    progress = plannedBase === 0 ? (detail.actual > 0 ? 100 : 0)
      : (detail.actual / plannedBase) * 100;
    if (bounds.start > today && detail.actual === 0) status = 'planned';
    else if (PLAN_EXPENSE_KINDS.includes(kind) && detail.actual > plannedBase) status = 'exceeded';
    else if (detail.actual >= plannedBase) status = 'achieved';
    else if (bounds.end < today && detail.actual < plannedBase) status = 'missed';
    else status = 'in_progress';
  }
  const category = plan.category_id != null
    ? context.categoriesById.get(String(plan.category_id)) : null;
  const title = plan.title ?? plan.name ?? '';
  return {
    id: plan.id,
    kind,
    title,
    name: title,
    period_type: plan.period_type || 'month',
    month: plan.month || bounds.start.slice(0, 7),
    year: plan.year ?? Number(bounds.start.slice(0, 4)),
    start_date: bounds.start,
    end_date: bounds.end,
    planned_amount: roundMoney(plan.planned_amount, plan.currency),
    planned_base: plannedBase === null ? null : r2(plannedBase),
    actual_amount: r2(detail.actual),
    actual_source: detail.actual_source,
    has_linked_transactions: detail.has_linked_transactions,
    auto_actual: r2(detail.auto_actual),
    linked_actual: r2(detail.linked_actual),
    linked_transaction_ids: detail.linked_transaction_ids,
    difference: plannedBase === null ? null : r2(detail.actual - plannedBase),
    remaining: plannedBase === null ? null : r2(plannedBase - detail.actual),
    progress: progress === null ? null : r2(progress),
    progress_percent: progress === null ? null : r2(progress),
    status,
    currency: plan.currency,
    base_currency: fx.base_currency,
    fx_missing: plannedBase === null,
    fx_missing_currencies: plannedBase === null ? [plan.currency] : [],
    fx_excluded_count: detail.fx_excluded_count,
    category_id: plan.category_id ?? null,
    category_name: category?.name || null,
    type_id: plan.type_id ?? null,
    subtype_id: plan.subtype_id ?? null,
    account_id: plan.account_id ?? null,
    notes: plan.notes || '',
    archived: Boolean(plan.archived),
  };
}

/* ---------------- work hours ---------------- */

export const WORK_ENTRY_TYPES = ['work', 'holiday_public', 'holiday_personal',
  'absence_sick', 'absence_vacation', 'absence_unpaid', 'absence_other'];

export function normalizeWorkEntryType(kind) {
  if (WORK_ENTRY_TYPES.includes(kind)) return kind;
  // Legacy site values: shift was a worked shift; holiday/absence had
  // no finer distinction, so they map to the generic paid variants.
  if (kind === 'shift') return 'work';
  if (kind === 'holiday') return 'holiday_public';
  if (kind === 'absence') return 'absence_other';
  return 'work';
}
export const effectivePaid = (entry) => (normalizeWorkEntryType(entry.entry_type) === 'absence_unpaid'
  ? false : entry.paid !== false);

function timeToMinutes(time) {
  if (!time) return null;
  const [h, m] = String(time).slice(0, 5).split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
}
export function workDurationMinutes(entry) {
  const start = timeToMinutes(entry.start_time);
  const end = timeToMinutes(entry.end_time);
  if (start === null || end === null) return 0;
  let duration = end - start;
  if (duration <= 0) duration += 24 * 60; // overnight shift
  return Math.max(0, duration - num(entry.break_minutes));
}
export function workEntryMinutes(entry, settings) {
  const type = normalizeWorkEntryType(entry.entry_type);
  const paid = effectivePaid(entry);
  if (type === 'work') {
    const worked = workDurationMinutes(entry);
    const threshold = Math.round(num(settings?.daily_overtime_threshold_hours, 8) * 60);
    return {
      total: worked,
      worked,
      paid: paid ? worked : 0,
      overtime: Math.max(0, worked - threshold),
    };
  }
  const contractDay = Math.round((num(settings?.contract_hours_per_week, 40) / 5) * 60);
  return { total: contractDay, worked: 0, paid: paid ? contractDay : 0, overtime: 0 };
}
export function serializeWorkEntry(entry, settings) {
  const minutes = workEntryMinutes(entry, settings);
  const wage = numOrNull(settings?.hourly_wage);
  const type = normalizeWorkEntryType(entry.entry_type);
  return {
    id: entry.id,
    date: entry.date,
    start_time: entry.start_time ? String(entry.start_time).slice(0, 5) : null,
    end_time: entry.end_time ? String(entry.end_time).slice(0, 5) : null,
    break_minutes: num(entry.break_minutes),
    entry_type: type,
    shift_name: entry.shift_name || '',
    workplace: entry.workplace || '',
    notes: entry.notes || '',
    paid: effectivePaid(entry),
    is_shift: type === 'work',
    total_minutes: minutes.total,
    worked_minutes: minutes.worked,
    paid_minutes: minutes.paid,
    overtime_minutes: minutes.overtime,
    total_hours: r2(minutes.total / 60),
    worked_hours: r2(minutes.worked / 60),
    paid_hours: r2(minutes.paid / 60),
    overtime_hours: r2(minutes.overtime / 60),
    estimated_earnings: wage === null ? null : r2((minutes.paid / 60) * wage),
    earnings_currency: settings?.wage_currency || null,
  };
}
export function workTotals(entries, settings) {
  let worked = 0;
  let paidWork = 0;
  let paidLeave = 0;
  let overtime = 0;
  let shifts = 0;
  let absenceDays = 0;
  let holidayDays = 0;
  let unpaidDays = 0;
  const workDates = new Set();
  for (const entry of entries) {
    const type = normalizeWorkEntryType(entry.entry_type);
    const minutes = workEntryMinutes(entry, settings);
    if (type === 'work') {
      shifts += 1;
      worked += minutes.worked;
      paidWork += minutes.paid;
      overtime += minutes.overtime;
      if (minutes.worked > 0) workDates.add(entry.date);
    } else {
      paidLeave += minutes.paid;
      if (type.startsWith('absence_')) absenceDays += 1;
      if (type.startsWith('holiday_')) holidayDays += 1;
    }
    if (!effectivePaid(entry)) unpaidDays += 1;
  }
  const paidMinutes = paidWork + paidLeave;
  return {
    shifts,
    entries_count: entries.length,
    worked_minutes: worked,
    paid_work_minutes: paidWork,
    paid_leave_minutes: paidLeave,
    paid_minutes: paidMinutes,
    overtime_minutes: overtime,
    hours: r2(worked / 60),
    worked_hours: r2(worked / 60),
    paid_work_hours: r2(paidWork / 60),
    paid_leave_hours: r2(paidLeave / 60),
    paid_hours: r2(paidMinutes / 60),
    overtime_hours: r2(overtime / 60),
    work_days: workDates.size,
    absence_days: absenceDays,
    holiday_days: holidayDays,
    unpaid_days: unpaidDays,
  };
}
function mondayOf(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const weekday = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
  return addDays(dateStr, -weekday);
}
export function serializeWorkSettings(settings, baseCurrency) {
  return {
    contract_hours_per_week: num(settings?.contract_hours_per_week, 40),
    contract_hours_per_month: num(settings?.contract_hours_per_month, 173.33),
    daily_overtime_threshold_hours: num(settings?.daily_overtime_threshold_hours, 8),
    hourly_wage: numOrNull(settings?.hourly_wage),
    wage_currency: settings?.wage_currency || baseCurrency || 'EUR',
  };
}
export function workSummary(entries, settings, month, today) {
  const bounds = monthBounds(month);
  const monthEntries = entries.filter((e) => e.date >= bounds.start && e.date <= bounds.end);
  const year = month.slice(0, 4);
  const yearEntries = entries.filter((e) => e.date.startsWith(`${year}-`));
  const anchor = today >= bounds.start && today <= bounds.end ? today : bounds.start;
  const weekStart = mondayOf(anchor);
  const weekEnd = addDays(weekStart, 6);
  const weekEntries = entries.filter((e) => e.date >= weekStart && e.date <= weekEnd);
  const monthTotals = workTotals(monthEntries, settings);
  const weekTotals = workTotals(weekEntries, settings);
  const contractWeek = num(settings.contract_hours_per_week, 40);
  const contractMonth = num(settings.contract_hours_per_month, 173.33);
  const wage = numOrNull(settings.hourly_wage);
  const countType = (type) => monthEntries
    .filter((e) => normalizeWorkEntryType(e.entry_type) === type).length;

  const weekly = [];
  for (let start = mondayOf(bounds.start); start <= bounds.end; start = addDays(start, 7)) {
    const end = addDays(start, 6);
    const rows = entries.filter((e) => e.date >= start && e.date <= end);
    weekly.push({
      week_start: start, week_end: end,
      ...workTotals(rows, settings),
    });
  }
  const daily = [];
  for (let date = bounds.start; date <= bounds.end; date = addDays(date, 1)) {
    const rows = monthEntries.filter((e) => e.date === date);
    daily.push({ date, ...workTotals(rows, settings) });
  }

  const weekProgress = contractWeek > 0
    ? r2((weekTotals.paid_hours / contractWeek) * 100) : null;
  const monthProgress = contractMonth > 0
    ? r2((monthTotals.paid_hours / contractMonth) * 100) : null;
  const estimatedEarnings = wage === null ? null : r2(monthTotals.paid_hours * wage);
  const absence = {
    sick: countType('absence_sick'),
    vacation: countType('absence_vacation'),
    unpaid: countType('absence_unpaid'),
    other: countType('absence_other'),
  };
  const holidays = {
    public: countType('holiday_public'),
    personal: countType('holiday_personal'),
  };
  return {
    month,
    settings: serializeWorkSettings(settings),
    totals: monthTotals,
    ...monthTotals,
    // Ubuntu shape: month_totals carries the contract target, progress
    // and earnings alongside the raw totals (Dashboard/WorkHours read
    // month_totals.hours / .overtime_hours / .progress_percent).
    month_totals: {
      ...monthTotals,
      contract_hours: contractMonth,
      progress_percent: monthProgress,
      estimated_earnings: estimatedEarnings,
      earnings_currency: settings.wage_currency || null,
    },
    year_totals: workTotals(yearEntries, settings),
    week: {
      week_start: weekStart,
      week_end: weekEnd,
      ...weekTotals,
      overtime_hours: r2(Math.max(
        weekTotals.overtime_hours,
        weekTotals.worked_hours - contractWeek,
        0,
      )),
      contract_hours: contractWeek,
      progress: weekProgress,
      progress_percent: weekProgress,
    },
    contract_hours_per_week: contractWeek,
    contract_hours_per_month: contractMonth,
    month_progress: monthProgress,
    absence: {
      ...absence,
      sick_days: absence.sick,
      vacation_days: absence.vacation,
      unpaid_days: absence.unpaid,
      other_days: absence.other,
    },
    holidays: {
      ...holidays,
      public_days: holidays.public,
      personal_days: holidays.personal,
    },
    estimated_earnings: estimatedEarnings,
    earnings_currency: settings.wage_currency || null,
    weekly,
    daily,
    entries: monthEntries.map((e) => serializeWorkEntry(e, settings)),
  };
}
export function workReport(entries, settings, start, end) {
  const cappedEnd = daysBetween(start, end) > 3662 ? addDays(start, 3662) : end;
  const rows = entries.filter((e) => e.date >= start && e.date <= cappedEnd);
  const byType = WORK_ENTRY_TYPES.map((type) => {
    const typed = rows.filter((e) => normalizeWorkEntryType(e.entry_type) === type);
    const totals = workTotals(typed, settings);
    return { entry_type: type, count: typed.length, paid_hours: totals.paid_hours, ...totals };
  }).filter((row) => row.count > 0);
  const weekly = [];
  for (let weekStart = mondayOf(start); weekStart <= cappedEnd; weekStart = addDays(weekStart, 7)) {
    const weekEnd = addDays(weekStart, 6);
    const weekRows = rows.filter((e) => e.date >= weekStart && e.date <= weekEnd);
    weekly.push({ week_start: weekStart, week_end: weekEnd, ...workTotals(weekRows, settings) });
  }
  return {
    start,
    end: cappedEnd,
    settings: serializeWorkSettings(settings),
    totals: workTotals(rows, settings),
    by_type: byType,
    weekly,
    entries: rows.map((e) => serializeWorkEntry(e, settings)),
  };
}

/* ---------------- trading symbols & risk ---------------- */

export const DEFAULT_SYMBOLS = [
  { name: 'XAUUSD', contract_size: 100, pip_size: 0.01, pip_value_per_lot: 1, digits: 2, currency: 'USD' },
  { name: 'EURUSD', contract_size: 100000, pip_size: 0.0001, pip_value_per_lot: 10, digits: 5, currency: 'USD' },
  { name: 'GBPUSD', contract_size: 100000, pip_size: 0.0001, pip_value_per_lot: 10, digits: 5, currency: 'USD' },
  { name: 'USDJPY', contract_size: 100000, pip_size: 0.01, pip_value_per_lot: null, digits: 3, currency: 'JPY' },
  { name: 'AUDUSD', contract_size: 100000, pip_size: 0.0001, pip_value_per_lot: 10, digits: 5, currency: 'USD' },
  { name: 'USDCAD', contract_size: 100000, pip_size: 0.0001, pip_value_per_lot: null, digits: 5, currency: 'CAD' },
  { name: 'USDCHF', contract_size: 100000, pip_size: 0.0001, pip_value_per_lot: null, digits: 5, currency: 'CHF' },
  { name: 'NZDUSD', contract_size: 100000, pip_size: 0.0001, pip_value_per_lot: 10, digits: 5, currency: 'USD' },
  { name: 'EURGBP', contract_size: 100000, pip_size: 0.0001, pip_value_per_lot: null, digits: 5, currency: 'GBP' },
  { name: 'BTCUSD', contract_size: 1, pip_size: 1, pip_value_per_lot: 1, digits: 2, currency: 'USD' },
  { name: 'ETHUSD', contract_size: 1, pip_size: 0.01, pip_value_per_lot: 0.01, digits: 2, currency: 'USD' },
  { name: 'US30', contract_size: 1, pip_size: 1, pip_value_per_lot: 1, digits: 2, currency: 'USD' },
  { name: 'NAS100', contract_size: 1, pip_size: 0.1, pip_value_per_lot: 0.1, digits: 2, currency: 'USD' },
  { name: 'SPX500', contract_size: 1, pip_size: 0.1, pip_value_per_lot: 0.1, digits: 2, currency: 'USD' },
];
export const normalizeSymbolName = (name) => String(name || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const displaySymbolName = (name) => String(name || '').trim().toUpperCase().replace(/\s+/g, ' ');

export function riskAmountFromSymbol(symbol, entryPrice, stopLoss, lotSize) {
  if (!symbol) return null;
  const entry = numOrNull(entryPrice);
  const stop = numOrNull(stopLoss);
  const lot = numOrNull(lotSize);
  const pipSize = numOrNull(symbol.pip_size);
  const pipValue = numOrNull(symbol.pip_value_per_lot);
  if (entry === null || stop === null || lot === null || !pipSize || pipValue === null) return null;
  return r2((Math.abs(entry - stop) / pipSize) * pipValue * lot);
}
export function plannedRiskReward(trade) {
  const entry = numOrNull(trade.entry_price);
  const stop = numOrNull(trade.stop_loss);
  const target = numOrNull(trade.take_profit);
  if (entry === null || stop === null || target === null || entry === stop) return null;
  return r4(Math.abs(target - entry) / Math.abs(entry - stop));
}
/**
 * Realised move in R from prices alone: |exit - entry| / |entry - SL|.
 * Used when neither a risk amount nor a take profit was recorded, so a
 * closed trade still contributes its true R multiple instead of being
 * dropped (or assumed to be exactly +/-1R).
 */
export function exitMagnitudeRr(trade) {
  const entry = numOrNull(trade.entry_price);
  const exit = numOrNull(trade.exit_price);
  const stop = numOrNull(trade.stop_loss);
  if (entry === null || exit === null || stop === null || entry === stop) return null;
  return Math.abs(exit - entry) / Math.abs(entry - stop);
}
export function tradeRiskReward(trade) {
  const planned = plannedRiskReward(trade);
  if (planned !== null) return planned;
  const pnl = numOrNull(trade.profit_loss);
  const risk = numOrNull(trade.risk_amount);
  if (pnl !== null && risk) return r4(pnl / risk);
  const magnitude = exitMagnitudeRr(trade);
  if (magnitude === null) return null;
  return r4(pnl === null ? magnitude : Math.sign(pnl) * magnitude);
}
/**
 * Realised R multiple for the RR distribution: PnL / risk amount when
 * recorded, else the planned RR signed by the outcome (a loss is
 * -planned, never an assumed -1), else the signed exit magnitude.
 */
export function realizedRiskReward(trade) {
  const pnl = numOrNull(trade.profit_loss);
  if (pnl === null) return null;
  const risk = numOrNull(trade.risk_amount);
  if (risk) return pnl / risk;
  const planned = plannedRiskReward(trade);
  if (planned !== null) return pnl > 0 ? planned : pnl < 0 ? -planned : 0;
  const magnitude = exitMagnitudeRr(trade);
  return magnitude === null ? null : Math.sign(pnl) * magnitude;
}

/* ---------------- market sessions ---------------- */

export const SESSION_LABELS = ['Sydney', 'Tokyo', 'London', 'New York',
  'Sydney–Tokyo overlap', 'Tokyo–London overlap', 'London–New York overlap',
  'Sydney–New York overlap',
  'Off-hours', 'Overlap', 'Other'];

export const sessionLabelAt = (instant) => sessionsAt(instant).primary;

/** Everything the Market Clock shows, for one instant. `changes_at_utc`
 *  is the next moment any of it changes. */
export function marketClock(timeZone, now = new Date()) {
  const tz = isValidTimeZone(timeZone) ? timeZone : 'Europe/Berlin';
  const market = forexMarketAt(now);
  const openNow = sessionsAt(now).open;
  const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
  const sessions = SESSION_DEFS.map((def) => {
    const local = zonedParts(now, def.timezone);
    const hour = (h) => `${String(h).padStart(2, '0')}:00`;
    const isOpen = openNow.includes(def.name);
    // The running session, or the next one that really takes place.
    let window = null;
    let shortened = false;
    for (let offset = 0; offset < 12 && !window; offset += 1) {
      const localDate = addDays(local.date, offset);
      const [y, m, d] = localDate.split('-').map(Number);
      if ([0, 6].includes(new Date(Date.UTC(y, m - 1, d)).getUTCDay())) continue;
      const from = Date.parse(zonedTimeToUtcISO(localDate, hour(def.openHour), def.timezone));
      const to = Date.parse(zonedTimeToUtcISO(localDate, hour(def.closeHour), def.timezone));
      const part = openPart(from, to);
      if (part && part.to > now.getTime()) {
        window = part;
        shortened = part.from !== from || part.to !== to;
      }
    }
    return {
      name: def.name,
      city: def.city,
      timezone: def.timezone,
      open_local: hour(def.openHour),
      close_local: hour(def.closeHour),
      open: isOpen,
      is_open: isOpen,
      shortened,
      opens_at: iso(window?.from),
      closes_at: iso(window?.to),
      opens_at_utc: iso(window?.from),
      closes_at_utc: iso(window?.to),
      local_time: local.time,
    };
  });
  const openNames = sessions.filter((s) => s.open).map((s) => s.name);
  // Ubuntu overlap names/shape: "Sydney / Tokyo" + is_active.
  const overlaps = [
    ['Sydney', 'Tokyo'], ['Tokyo', 'London'], ['London', 'New York'],
  ].map(([a, b]) => {
    const isActive = openNames.includes(a) && openNames.includes(b);
    return {
      name: `${a} / ${b}`,
      sessions: [a, b],
      is_active: isActive,
      open: isActive,
    };
  });
  return {
    now: isoInTz(now, tz),
    timezone: tz,
    sessions,
    overlaps,
    open_sessions: openNames,
    current_session: sessionLabelAt(now),
    market: { is_open: market.open, reason: market.reason, changes_at_utc: iso(market.changesAt) },
    changes_at_utc: iso(Math.min(market.changesAt, ...sessions.map((s) => Date.parse(
      s.is_open ? s.closes_at_utc : s.opens_at_utc)).filter(Number.isFinite))),
  };
}

/* ---------------- trading accounts ---------------- */

/** v14.25.0: is this account part of the user's own money? Unless they
 *  chose themselves: yes, except demo and prop accounts. */
export const automaticInTotal = (type) => !['demo', 'prop', 'pro']
  .includes(String(type || '').trim().toLowerCase());
export const countsInTotal = (account) => account?.in_total_balance
  ?? automaticInTotal(account?.account_type);

export function tradingAccountPayload(account, movements, trades) {
  const totals = { deposit: 0, withdrawal: 0, bonus: 0, fee: 0, adjustment: 0 };
  for (const movement of movements) {
    if (movement.kind in totals) totals[movement.kind] += num(movement.amount);
  }
  const accountTrades = trades.filter((t) => sameId(t.trading_account_id, account.id));
  let closedPnl = 0;
  let openPnl = 0;
  const counts = { pending: 0, open: 0, closed: 0, cancelled: 0 };
  for (const trade of accountTrades) {
    const status = tradeStatus(trade);
    if (counts[status] !== undefined) counts[status] += 1;
    if (status === 'closed' && numOrNull(trade.profit_loss) !== null) {
      closedPnl += num(trade.profit_loss); // net of commission and swap
    }
    if (status === 'open') openPnl += num(trade.open_profit_loss);
  }
  const initial = num(account.initial_balance);
  const balance = initial + totals.deposit - totals.withdrawal + totals.bonus
    - totals.fee + totals.adjustment + closedPnl;
  const funding = initial + totals.deposit - totals.withdrawal;
  return {
    id: account.id,
    broker_name: account.broker_name || '',
    account_number: account.account_number == null ? '' : String(account.account_number),
    account_type: account.account_type || 'real',
    platform: account.platform || '',
    server_name: account.server_name || '',
    currency: account.currency || 'USD',
    leverage: num(account.leverage, 100),
    initial_balance: r2(initial),
    notes: account.notes || '',
    is_default: Boolean(account.is_default),
    archived: Boolean(account.archived),
    balance: r2(balance),
    equity: r2(balance + openPnl),
    open_pnl: r2(openPnl),
    closed_pnl: r2(closedPnl),
    funding: r2(funding),
    growth_percent: funding > 0 ? r2((closedPnl / funding) * 100) : null,
    total_deposits: r2(totals.deposit),
    total_withdrawals: r2(totals.withdrawal),
    total_bonuses: r2(totals.bonus),
    total_fees: r2(totals.fee),
    total_adjustments: r2(totals.adjustment),
    deposits: r2(totals.deposit),
    withdrawals: r2(totals.withdrawal),
    bonuses: r2(totals.bonus),
    fees: r2(totals.fee),
    adjustments: r2(totals.adjustment),
    movements_count: movements.length,
    transfers_count: new Set(movements.map((m) => m.transfer_id).filter(Boolean)).size,
    in_total_balance: account.in_total_balance ?? null,
    counts_in_total: countsInTotal(account),
    trades_count: accountTrades.length,
    counts: { ...counts },
    pending_trades: counts.pending,
    open_trades: counts.open,
    closed_trades: counts.closed,
    cancelled_trades: counts.cancelled,
    created_at: account.created_at || null,
  };
}

/* ---------------- trade analytics ---------------- */

function groupStats(rows) {
  // rows: {trade, pnlBase|null} for closed trades with a PnL.
  let wins = 0;
  let losses = 0;
  let netPnl = 0;
  let excluded = 0;
  for (const { trade, pnlBase } of rows) {
    const pnl = num(trade.profit_loss);
    if (pnl > 0) wins += 1;
    else if (pnl < 0) losses += 1;
    if (pnlBase === null) excluded += 1;
    else netPnl += pnlBase;
  }
  const decided = wins + losses;
  return {
    trades: rows.length,
    wins,
    losses,
    break_even: rows.length - decided,
    net_pnl: r2(netPnl),
    win_rate: decided > 0 ? r2((wins / decided) * 100) : 0,
    fx_excluded_count: excluded,
  };
}
function groupedBy(rows, keyFn) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyFn(row.trade) || 'Other';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.entries()]
    .map(([name, groupRows]) => ({ name, ...groupStats(groupRows) }))
    .sort((a, b) => b.trades - a.trades || a.name.localeCompare(b.name));
}

export function tradeAnalytics(trades, fx, timeZone) {
  const tz = isValidTimeZone(timeZone) ? timeZone : 'UTC';
  const byStatus = { pending: 0, open: 0, closed: 0, cancelled: 0 };
  for (const trade of trades) {
    const status = tradeStatus(trade);
    if (byStatus[status] !== undefined) byStatus[status] += 1;
  }
  const closedAll = trades.filter((t) => tradeStatus(t) === 'closed');
  const closedWithPnl = closedAll.filter((t) => numOrNull(t.profit_loss) !== null);
  const closedWithoutPnl = closedAll.length - closedWithPnl.length;

  const rows = closedWithPnl.map((trade) => {
    const date = tradeEffectiveDate(trade);
    const pnlBase = fx.toBaseOrNone(num(trade.profit_loss), trade.currency, date);
    if (pnlBase === null) fx.recordExcluded(trade.currency, trade.profit_loss);
    return { trade, pnlBase, date };
  });
  const included = rows.filter((row) => row.pnlBase !== null);

  let wins = 0;
  let losses = 0;
  let breakEven = 0;
  for (const trade of closedWithPnl) {
    const result = tradeResult(trade);
    if (result === 'win') wins += 1;
    else if (result === 'loss') losses += 1;
    else if (result === 'break_even') breakEven += 1;
  }
  const decided = wins + losses;

  let grossProfit = 0;
  let grossLoss = 0;
  let winPnlCount = 0;
  let lossPnlCount = 0;
  for (const { trade, pnlBase } of included) {
    if (num(trade.profit_loss) > 0) { grossProfit += pnlBase; winPnlCount += 1; }
    else if (num(trade.profit_loss) < 0) { grossLoss += pnlBase; lossPnlCount += 1; }
  }
  const netPnl = included.reduce((sum, row) => sum + row.pnlBase, 0);
  // Already inside every PnL above; shown so the costs can be seen.
  const costOf = (key) => included.reduce((sum, { trade, date }) => (num(trade[key])
    ? sum + fx.toBaseOrNone(num(trade[key]), trade.currency, date) : sum), 0);

  const chronological = [...included].sort((a, b) => {
    const stampA = a.trade.closed_at || a.trade.opened_at || '';
    const stampB = b.trade.closed_at || b.trade.opened_at || '';
    return String(stampA).localeCompare(String(stampB))
      || String(a.trade.id).localeCompare(String(b.trade.id));
  });
  let cumulative = 0;
  let peak = 0;
  let maxDrawdown = 0;
  const equityCurve = chronological.map((row) => {
    cumulative += row.pnlBase;
    peak = Math.max(peak, cumulative);
    const drawdown = peak - cumulative;
    maxDrawdown = Math.max(maxDrawdown, drawdown);
    return {
      date: row.date,
      trade_id: row.trade.id,
      pnl: r2(row.pnlBase),
      equity: r2(cumulative),
      drawdown: r2(drawdown),
    };
  });

  const rrValues = closedWithPnl.map(tradeRiskReward).filter((v) => v !== null);
  // Null (shown as —), never a fake 0R, when no trade has a usable RR.
  const averageRr = rrValues.length
    ? r4(rrValues.reduce((sum, v) => sum + v, 0) / rrValues.length) : null;

  // Streaks by native PnL sign, chronological; break-even resets.
  const chronologicalAll = [...closedWithPnl].sort((a, b) => String(a.closed_at || a.opened_at)
    .localeCompare(String(b.closed_at || b.opened_at)));
  let longestWinStreak = 0;
  let longestLossStreak = 0;
  let currentStreak = 0;
  let currentSign = 0;
  for (const trade of chronologicalAll) {
    const sign = Math.sign(num(trade.profit_loss));
    if (sign === 0) { currentStreak = 0; currentSign = 0; continue; }
    if (sign === currentSign) currentStreak += 1;
    else { currentSign = sign; currentStreak = 1; }
    if (sign > 0) longestWinStreak = Math.max(longestWinStreak, currentStreak);
    else longestLossStreak = Math.max(longestLossStreak, currentStreak);
  }

  const realizedRr = realizedRiskReward;
  const rrBuckets = [
    { label: '< -1R', test: (v) => v < -1 },
    { label: '-1R to 0R', test: (v) => v >= -1 && v < 0 },
    { label: '0R to 1R', test: (v) => v >= 0 && v < 1 },
    { label: '1R to 2R', test: (v) => v >= 1 && v < 2 },
    { label: '2R to 3R', test: (v) => v >= 2 && v < 3 },
    { label: '>= 3R', test: (v) => v >= 3 },
  ].map((bucket) => ({
    label: bucket.label,
    count: closedWithPnl.filter((t) => {
      const value = realizedRr(t);
      return value !== null && bucket.test(value);
    }).length,
  }));

  const hourBuckets = Array.from({ length: 24 }, (_, hour) => ({
    hour, label: `${String(hour).padStart(2, '0')}:00`,
    trades: 0, wins: 0, net_pnl: 0, win_rate: 0, fx_excluded_trades: 0,
  }));
  const weekdayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const weekdayShort = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const weekdayBuckets = weekdayNames.map((name, weekday) => ({
    weekday, name, label: weekdayShort[weekday],
    trades: 0, wins: 0, net_pnl: 0, win_rate: 0, fx_excluded_trades: 0,
  }));
  for (const row of rows) {
    if (!row.trade.opened_at) continue;
    const parts = zonedParts(new Date(row.trade.opened_at), tz);
    for (const bucket of [hourBuckets[parts.hour], weekdayBuckets[parts.weekday]]) {
      bucket.trades += 1;
      if (num(row.trade.profit_loss) > 0) bucket.wins += 1;
      if (row.pnlBase !== null) bucket.net_pnl += row.pnlBase;
      else bucket.fx_excluded_trades += 1;
    }
  }
  for (const bucket of [...hourBuckets, ...weekdayBuckets]) {
    bucket.net_pnl = r2(bucket.net_pnl);
    bucket.win_rate = bucket.trades > 0 ? r2((bucket.wins / bucket.trades) * 100) : 0;
  }

  const monthlyMap = new Map();
  const yearlyMap = new Map();
  for (const row of rows) {
    const month = (row.date || '').slice(0, 7);
    const year = (row.date || '').slice(0, 4);
    if (month) {
      if (!monthlyMap.has(month)) monthlyMap.set(month, []);
      monthlyMap.get(month).push(row);
    }
    if (year) {
      if (!yearlyMap.has(year)) yearlyMap.set(year, []);
      yearlyMap.get(year).push(row);
    }
  }
  const monthly = [...monthlyMap.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([month, groupRows]) => ({ month, label: monthLabel(month), ...groupStats(groupRows) }));
  const yearly = [...yearlyMap.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([year, groupRows]) => ({ year: Number(year), ...groupStats(groupRows) }));

  const orderTypes = ['buy', 'buy_limit', 'buy_stop', 'sell', 'sell_limit', 'sell_stop'];
  const byOrderType = orderTypes.map((orderType) => {
    const all = trades.filter((t) => (t.order_type || t.direction || 'buy') === orderType);
    const closedRows = rows.filter((row) => (row.trade.order_type || row.trade.direction || 'buy') === orderType);
    let typeWins = 0;
    let typeLosses = 0;
    for (const row of closedRows) {
      const result = tradeResult(row.trade);
      if (result === 'win') typeWins += 1;
      else if (result === 'loss') typeLosses += 1;
    }
    const typeDecided = typeWins + typeLosses;
    return {
      order_type: orderType,
      trades: all.length,
      total_trades: all.length,
      closed_trades: closedRows.length,
      wins: typeWins,
      losses: typeLosses,
      net_pnl: r2(closedRows.reduce((sum, row) => sum + (row.pnlBase ?? 0), 0)),
      win_rate: typeDecided > 0 ? r2((typeWins / typeDecided) * 100) : 0,
      fx_excluded_count: closedRows.filter((row) => row.pnlBase === null).length,
    };
  });

  const resultCounts = { win: wins, loss: losses, break_even: breakEven, cancel: byStatus.cancelled };
  const closeReasonCounts = { take_profit: 0, stop_loss: 0, manual_close: 0 };
  for (const trade of closedAll) {
    if (trade.close_reason in closeReasonCounts) closeReasonCounts[trade.close_reason] += 1;
  }

  let openPnlBase = 0;
  const openExcluded = [];
  for (const trade of trades.filter((t) => tradeStatus(t) === 'open')) {
    const openPnl = numOrNull(trade.open_profit_loss);
    if (openPnl === null) continue;
    const converted = fx.toBaseOrNone(openPnl, trade.currency, tradeEffectiveDate(trade));
    if (converted === null) {
      openExcluded.push({ trade_id: trade.id, currency: trade.currency, amount: r2(openPnl) });
      fx.recordExcluded(trade.currency, openPnl);
    } else {
      openPnlBase += converted;
    }
  }

  const bestWorst = (pick) => {
    if (!included.length) return null;
    const row = included.reduce((best, candidate) => (pick(candidate.pnlBase, best.pnlBase)
      ? candidate : best));
    return {
      id: row.trade.id,
      instrument: row.trade.instrument,
      direction: row.trade.direction,
      profit_loss: r2(row.trade.profit_loss),
      profit_loss_base: r2(row.pnlBase),
      currency: row.trade.currency,
      date: row.date,
      opened_at: row.trade.opened_at || null,
      closed_at: row.trade.closed_at || null,
      fx_missing: false,
    };
  };

  const averageWin = winPnlCount > 0 ? grossProfit / winPnlCount : 0;
  const averageLoss = lossPnlCount > 0 ? grossLoss / lossPnlCount : 0;
  const byStrategy = groupedBy(rows, (t) => t.strategy || 'No strategy');
  const byInstrument = groupedBy(rows, (t) => t.instrument || 'Other');
  const bySession = groupedBy(rows, (t) => t.session || 'Other');

  return {
    base_currency: fx.base_currency,
    timezone: tz,
    total_trades: trades.length,
    pending_trades: byStatus.pending,
    open_trades: byStatus.open,
    closed_trades: closedWithPnl.length,
    closed_without_pnl: closedWithoutPnl,
    cancelled_trades: byStatus.cancelled,
    wins,
    losses,
    break_even: breakEven,
    cancels: byStatus.cancelled,
    win_rate: decided > 0 ? r2((wins / decided) * 100) : 0,
    commission_total: r2(costOf('commission')),
    swap_total: r2(costOf('swap')),
    gross_profit: r2(grossProfit),
    gross_loss: r2(grossLoss),
    net_pnl: r2(netPnl),
    profit_factor: grossLoss < 0 ? r4(grossProfit / Math.abs(grossLoss)) : null,
    average_win: r2(averageWin),
    average_loss: r2(averageLoss),
    expectancy: included.length ? r2(netPnl / included.length) : 0,
    expectancy_per_decided: (winPnlCount + lossPnlCount) > 0
      ? r2(netPnl / (winPnlCount + lossPnlCount)) : 0,
    average_risk_reward: averageRr,
    average_rr: averageRr,
    max_drawdown: r2(maxDrawdown),
    equity_curve: equityCurve,
    drawdown_curve: equityCurve.map((point) => ({
      date: point.date, drawdown: point.drawdown,
    })),
    best_trade: bestWorst((a, b) => a > b),
    worst_trade: bestWorst((a, b) => a < b),
    longest_win_streak: longestWinStreak,
    longest_loss_streak: longestLossStreak,
    current_streak: currentSign * currentStreak,
    by_strategy: byStrategy,
    by_instrument: byInstrument,
    by_session: bySession,
    strategy_performance: byStrategy,
    instrument_performance: byInstrument,
    session_performance: bySession,
    monthly,
    monthly_pnl: monthly.map((m) => ({ month: m.month, net_pnl: m.net_pnl, trades: m.trades })),
    yearly,
    by_hour: hourBuckets,
    by_weekday: weekdayBuckets,
    by_order_type: byOrderType,
    by_status: Object.entries(byStatus).map(([status, count]) => ({ status, count })),
    status_counts: byStatus,
    by_result: Object.entries(resultCounts).map(([result, count]) => ({ result, count })),
    result_counts: resultCounts,
    by_close_reason: Object.entries(closeReasonCounts)
      .map(([close_reason, count]) => ({ close_reason, count })),
    close_reason_counts: closeReasonCounts,
    rr_distribution: rrBuckets,
    r_multiple_distribution: rrBuckets,
    open_pnl_base: r2(openPnlBase),
    open_pnl_fx_excluded: openExcluded,
    fx_missing: fx.fxMissing,
    fx_missing_currencies: fx.missingCurrencies,
    fx_excluded: fx.excludedPayload(),
    fx_excluded_count: rows.filter((row) => row.pnlBase === null).length,
  };
}

/* ---------------- reports ---------------- */

export function resolveReportPeriod(params, today) {
  const period = params.period || 'month';
  // Open here; the report narrows it to its first and last record
  // (recordedPeriod below).
  if (period === 'all') {
    return { type: 'all', start: '0000-01-01', end: '9999-12-31', label: 'All time' };
  }
  if (period === 'month') {
    const month = params.month || today.slice(0, 7);
    if (!parseMonth(month)) return { error: 'Month must be in YYYY-MM format (year 1900-2200).' };
    const bounds = monthBounds(month);
    return {
      type: 'month', month, start: bounds.start, end: bounds.end, label: monthLabel(month),
    };
  }
  if (period === 'year') {
    const year = Number(params.year || today.slice(0, 4));
    if (!Number.isInteger(year) || year < 1900 || year > 2200) {
      return { error: 'Year must be between 1900 and 2200.' };
    }
    return {
      type: 'year', year, start: `${year}-01-01`, end: `${year}-12-31`, label: String(year),
    };
  }
  if (period === 'custom') {
    const { start, end } = params;
    if (!isValidDateStr(start) || !isValidDateStr(end)) {
      return { error: 'Please choose a start and end date for the custom period.' };
    }
    if (start > end) return { error: 'The start date must be before the end date.' };
    if (daysBetween(start, end) > 3662) {
      return { error: 'The custom period can be at most about 10 years.' };
    }
    return { type: 'custom', start, end, label: `${start} to ${end}` };
  }
  return { error: 'Period must be month, year, custom or all.' };
}
/** All time, from the first to the last of these dates (v14.6.0). */
export function recordedPeriod(period, dates, today) {
  if (period.type !== 'all') return period;
  const known = dates.filter(Boolean).map((d) => String(d).slice(0, 10)).sort();
  return { ...period, start: known[0] || today, end: known[known.length - 1] || today };
}
/** Every day of a period of at most one month; null when longer. */
export function reportDays(period) {
  const count = daysBetween(period.start, period.end) + 1;
  if (period.type === 'all' || period.type === 'year' || !(count >= 1 && count <= 31)) return null;
  return Array.from({ length: count }, (_, i) => addDays(period.start, i));
}

/* ---------------- AI data summary ---------------- */

export function formatMoney(value, currency) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return 'not available';
  const formatted = Number(value).toLocaleString(getNumberLocale(), {
    minimumFractionDigits: 2, maximumFractionDigits: moneyDigits(currency),
  });
  return currency ? `${formatted} ${currency}` : formatted;
}

/**
 * Aggregate summary text handed to the AI provider (never raw rows).
 * `data` is assembled by the adapter from finance summary + analytics.
 */
export function buildAiSummary(data) {
  const lines = [
    `Base currency: ${data.base_currency}. Current month: ${data.month}.`,
    `This month income ${formatMoney(data.income, data.base_currency)}, `
      + `expenses ${formatMoney(data.expenses, data.base_currency)}, `
      + `net ${formatMoney(data.net, data.base_currency)}.`,
  ];
  const balances = Object.entries(data.balances_by_currency || {})
    .map(([currency, amount]) => formatMoney(amount, currency)).join(', ');
  lines.push(`Account balances by currency: ${balances || 'none'}. `
    + `Total in base currency: ${formatMoney(data.total_balance_base, data.base_currency)}.`);
  if (data.fx_excluded_accounts?.length) {
    lines.push(`Some account balances could not be converted because no exchange rate `
      + `is recorded for: ${data.fx_excluded_accounts.join(', ')}.`);
  }
  lines.push(`Accounts: ${data.accounts_count}. Budgets this month: ${data.budgets_count}.`);
  lines.push(`Trading: ${data.closed_trades} closed trades, ${data.open_trades} open, `
    + `${data.pending_trades} pending. Win rate ${data.win_rate}%. `
    + `Net profit/loss ${formatMoney(data.net_pnl, data.base_currency)}. `
    + `Profit factor ${data.profit_factor ?? 'not available'}. `
    + `Maximum drawdown ${formatMoney(data.max_drawdown, data.base_currency)}. `
    + `Average risk-to-reward ${data.average_risk_reward ?? 'not available'}.`);
  if (data.fx_missing_currencies?.length) {
    lines.push(`Some amounts were excluded from base-currency totals because no `
      + `exchange rate is recorded for: ${data.fx_missing_currencies.join(', ')}.`);
  }
  if (data.top_categories?.length) {
    lines.push(`Top spending categories this month: ${data.top_categories
      .map((c) => `${c.name} ${formatMoney(c.amount, data.base_currency)}`).join(', ')}.`);
  }
  if (data.strategy_pnl?.length) {
    lines.push(`Profit/loss by strategy: ${data.strategy_pnl
      .map((s) => `${s.name} ${formatMoney(s.net_pnl, data.base_currency)}`).join(', ')}.`);
  }
  return lines.join('\n');
}
