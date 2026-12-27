/* FinJournal OS — Supabase Edition · pure helpers (no React, no Supabase).
   Unit-tested with `node --test` (see tests/money.test.js).

   Exchange-rate convention (schema contract):
     exchange_rates(base_currency, quote_currency, rate, rate_date)
     means  1 unit of base_currency = rate units of quote_currency.
     e.g. base EUR, quote USD, rate 1.0867  ->  1 EUR = 1.0867 USD,
          so 108.67 USD = 100 EUR.
   Legacy rows shaped {currency, rate, date} (rate = quote per 1 base of the
   profile) are also understood when a profile base is supplied. */

import { CRYPTO_DECIMALS } from './roundMoney.js';
import {
  getLanguage, getLocale, getNumberLocale, shortMonthName, shortMonthYear,
} from './i18n.js';

export const APP_VERSION = '14.14.0';
export const EDITION = 'Supabase Edition';
export const CURRENCIES = ['EUR', 'USD', 'AFN', 'BTC', 'ETH', 'SOL', 'XRP'];
const CRYPTO = CRYPTO_DECIMALS;
export const CURRENCY_DECIMALS = { EUR: 2, USD: 2, AFN: 0, ...CRYPTO };
export const currencyDecimals = (c) => CURRENCY_DECIMALS[c] ?? 2;
export const isCrypto = (c) => c in CRYPTO;
export const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
export const numOrNull = (v) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));

export function fmtMoney(value, currency = 'EUR') {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return `0 ${currency}`;
  const decimals = currencyDecimals(currency);
  const formatted = new Intl.NumberFormat(getNumberLocale(), {
    minimumFractionDigits: isCrypto(currency) ? 2 : decimals,
    maximumFractionDigits: decimals,
  }).format(n);
  return `${formatted} ${currency}`;
}
export function fmtSignedMoney(value, currency = 'EUR', direction) {
  const n = Math.abs(Number(value ?? 0));
  const sign = direction === 'receive' ? '+' : direction === 'payment' ? '−' : (Number(value) < 0 ? '−' : '+');
  return `${sign}${fmtMoney(n, currency)}`;
}
export function fmtRate(rate) {
  const n = Number(rate);
  if (!Number.isFinite(n) || n <= 0) return '—';
  // Tiny rates (1 EUR = 0.00002168 BTC) keep four significant digits.
  const digits = n >= 100 ? 2 : n >= 10 ? 3
    : n >= 0.01 ? 4 : Math.min(16, Math.ceil(-Math.log10(n)) + 3);
  return n.toLocaleString(getNumberLocale(), { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
export const inverseRate = (rate) => {
  const n = Number(rate);
  return Number.isFinite(n) && n > 0 ? 1 / n : null;
};
export const fmtNum = (v, d = 2) => {
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString(getNumberLocale(), { minimumFractionDigits: d, maximumFractionDigits: d }) : '—';
};
export const fmtPct = (v) => {
  const n = Number(v);
  return Number.isFinite(n)
    ? new Intl.NumberFormat(getNumberLocale(), {
      style: 'percent', maximumFractionDigits: 1,
    }).format(n / 100)
    : '—';
};
export const fmtHours = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const sign = n < 0 ? '−' : '';
  const abs = Math.abs(n);
  const h = Math.floor(abs);
  const m = Math.round((abs - h) * 60);
  const loc = getNumberLocale();
  const hh = h.toLocaleString(loc);
  const mm = m.toLocaleString(loc, { minimumIntegerDigits: 2 });
  return m ? `${sign}${hh}h ${mm}m` : `${sign}${hh}h`;
};
export function fmtBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024; let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v.toLocaleString(getNumberLocale(), { maximumFractionDigits: v >= 100 ? 0 : 1 })} ${units[i]}`;
}
export const plural = (n, singular, pluralForm) => (Number(n) === 1 ? singular : (pluralForm || `${singular}s`));
export const countLabel = (n, singular, pluralForm) => `${(Number(n) || 0).toLocaleString(getNumberLocale())} ${plural(n, singular, pluralForm)}`;

/* ---------------- dates ---------------- */
const pad = (n) => String(n).padStart(2, '0');
export const toISODate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = () => toISODate(new Date());
export const currentMonth = () => today().slice(0, 7);
export const monthOf = (dateStr) => String(dateStr || '').slice(0, 7);
export function addMonths(month, delta) {
  const [y, m] = String(month).split('-').map(Number);
  const d = new Date(y, (m - 1) + delta, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}
export const monthStart = (month) => `${month}-01`;
export function monthEnd(month) {
  const [y, m] = String(month).split('-').map(Number);
  return toISODate(new Date(y, m, 0));
}
/** '2026-12' -> 'Dec 2026' (month = first three letters, v13.20.3). */
export function monthLabel(m) {
  if (!m) return '';
  const [y, mo] = String(m).slice(0, 7).split('-').map(Number);
  if (!y || !mo) return String(m);
  return shortMonthYear(y, mo);
}
export const fmtDate = (v) => {
  if (!v) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
  const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const lang = getLanguage();
  if (m && lang === 'de') return `${m[3]}.${m[2]}.${m[1]}`;
  if (m && lang === 'fa') {
    const day = new Intl.DateTimeFormat(getLocale(), { day: '2-digit', timeZone: 'UTC' })
      .format(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])));
    return `${day} ${shortMonthYear(+m[1], +m[2])}`;
  }
  if (m && MONTHS[Number(m[2]) - 1]) return `${m[3]}/${MONTHS[Number(m[2]) - 1]}/${m[1]}`;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  if (lang === 'de') {
    return d.toLocaleDateString(getLocale(), { day: '2-digit', month: '2-digit', year: 'numeric' });
  }
  if (lang !== 'en') {
    const day = new Intl.DateTimeFormat(getLocale(), { day: '2-digit' }).format(d);
    return `${day} ${shortMonthYear(d.getFullYear(), d.getMonth() + 1)}`;
  }
  return `${String(d.getDate()).padStart(2, '0')}/${MONTHS[d.getMonth()]}/${d.getFullYear()}`;
};
export const fmtDateTime = (v) => {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  const day = new Intl.DateTimeFormat(getLocale(), { day: '2-digit' }).format(d);
  const time = d.toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${day} ${shortMonthYear(d.getFullYear(), d.getMonth() + 1)}, ${time}`;
};
export { shortMonthName };
export const toLocalInput = (v) => {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  return `${toISODate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
export const inRange = (dateStr, start, end) => {
  const d = String(dateStr || '').slice(0, 10);
  return d && (!start || d >= start) && (!end || d <= end);
};
export const TIMEZONES = [
  'Europe/Berlin', 'Europe/London', 'Europe/Paris', 'Europe/Madrid', 'Europe/Rome',
  'Europe/Amsterdam', 'Europe/Vienna', 'Europe/Zurich', 'Europe/Istanbul',
  'Asia/Kabul', 'Asia/Dubai', 'Asia/Karachi', 'Asia/Kolkata', 'Asia/Singapore',
  'Asia/Tokyo', 'Asia/Shanghai', 'Australia/Sydney', 'Pacific/Auckland',
  'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
  'America/Toronto', 'America/Sao_Paulo', 'Africa/Cairo', 'Africa/Johannesburg', 'UTC',
];
export const browserTimezone = () => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
};

/* ---------------- FX ----------------
   Normalise a rate row to {base, quote, rate, date}. */
export function normalizeRate(row, profileBase) {
  if (!row || !(Number(row.rate) > 0)) return null;
  if (row.base_currency && row.quote_currency) {
    return { base: row.base_currency, quote: row.quote_currency, rate: Number(row.rate), date: String(row.rate_date || row.date || '').slice(0, 10) };
  }
  if (row.currency && profileBase) { // legacy: 1 profileBase = rate currency
    return { base: profileBase, quote: row.currency, rate: Number(row.rate), date: String(row.date || row.rate_date || '').slice(0, 10) };
  }
  return null;
}
/** Pick the applicable row for one ordered pair: latest on/before `date`,
    otherwise the latest overall (fallback), otherwise null. */
export function pickRate(rows, date) {
  const sorted = [...rows].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  if (!sorted.length) return null;
  if (!date) return sorted[sorted.length - 1];
  const d = String(date).slice(0, 10);
  const eligible = sorted.filter((r) => r.date && r.date <= d);
  return eligible.length ? eligible[eligible.length - 1] : sorted[sorted.length - 1];
}
/**
 * Convert `amount` from `from` to `to` using dated rates.
 * Direct pair, inverse pair, or a chain through intermediate currencies.
 * Returns null when no path exists (caller shows a missing-rate warning).
 */
export function convert(amount, from, to, rates, date, profileBase) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return null;
  if (!from || !to || from === to) return n;
  const norm = (rates || []).map((r) => normalizeRate(r, profileBase || to)).filter(Boolean);
  // best (dated) edge per ordered pair
  const byPair = new Map();
  for (const r of norm) {
    const key = `${r.base}->${r.quote}`;
    if (!byPair.has(key)) byPair.set(key, []);
    byPair.get(key).push(r);
  }
  const edges = new Map(); // from -> [{to, factor}]
  const addEdge = (a, b, factor) => {
    if (!edges.has(a)) edges.set(a, []);
    edges.get(a).push({ to: b, factor });
  };
  for (const rows of byPair.values()) {
    const r = pickRate(rows, date);
    if (!r) continue;
    addEdge(r.base, r.quote, r.rate);        // 1 base = rate quote
    addEdge(r.quote, r.base, 1 / r.rate);    // inverse
  }
  // BFS shortest path
  const seen = new Map([[from, 1]]);
  const queue = [from];
  while (queue.length) {
    const cur = queue.shift();
    const factor = seen.get(cur);
    if (cur === to) return n * factor;
    for (const e of edges.get(cur) || []) {
      if (!seen.has(e.to)) { seen.set(e.to, factor * e.factor); queue.push(e.to); }
    }
  }
  return null;
}
export const convertToBase = (amount, currency, base, rates, date) =>
  convert(amount, currency, base, rates, date, base);
export const convertFromBase = (amount, currency, base, rates, date) =>
  convert(amount, base, currency, rates, date, base);
export const convertBetween = (amount, from, to, base, rates, date) =>
  convert(amount, from, to, rates, date, base);
export const crossRate = (from, to, base, rates, date) => convert(1, from, to, base, rates, date, base);
/** Currencies in `amounts` ([{amount,currency,date}]) that cannot convert to base. */
export function missingCurrencies(amounts, base, rates) {
  const out = [];
  for (const a of amounts || []) {
    if (!a || !a.currency || a.currency === base || !Number(a.amount)) continue;
    if (convertToBase(a.amount, a.currency, base, rates, a.date) === null && !out.includes(a.currency)) out.push(a.currency);
  }
  return out;
}
/** Sum [{amount,currency,date}] into base; unconvertible rows are skipped and reported. */
export function sumToBase(amounts, base, rates) {
  let total = 0; const missing = [];
  for (const a of amounts || []) {
    if (!a) continue;
    const v = convertToBase(a.amount, a.currency || base, base, rates, a.date);
    if (v === null) { if (a.currency && !missing.includes(a.currency)) missing.push(a.currency); }
    else total += v;
  }
  return { total, missing };
}

/* ---------------- accounts & balances ---------------- */
/** Native balance: opening + receive − payment + transfers in − transfers out. */
export function accountBalance(account, transactions, transfers) {
  let bal = num(account?.opening_balance);
  for (const t of transactions || []) {
    if (t.account_id !== account.id) continue;
    bal += t.direction === 'payment' ? -Math.abs(num(t.amount)) : Math.abs(num(t.amount));
  }
  for (const tr of transfers || []) {
    if (tr.to_account_id === account.id) bal += Math.abs(num(tr.to_amount));
    if (tr.from_account_id === account.id) bal -= Math.abs(num(tr.from_amount));
  }
  return bal;
}
export function balancesByAccount(accounts, transactions, transfers) {
  const map = new Map();
  for (const a of accounts || []) map.set(a.id, accountBalance(a, transactions, transfers));
  return map;
}
/** Total balance in base currency + any currencies missing a rate. */
export function totalBalanceBase(accounts, transactions, transfers, base, rates) {
  const bals = balancesByAccount(accounts, transactions, transfers);
  return sumToBase((accounts || []).filter((a) => !a.archived)
    .map((a) => ({ amount: bals.get(a.id), currency: a.currency })), base, rates);
}

/* ---------------- finance aggregation ----------------
   Type identity: system_key when present, else the type name (lowercased).
   Known keys: income, expenses, saving, debt, transfer. */
export const typeKeyOf = (type) => String(type?.system_key || type?.name || '').trim().toLowerCase();
/** Signed base value of a transaction (receive +, payment −); null if FX missing. */
export function txBaseValue(tx, base, rates) {
  const v = convertToBase(Math.abs(num(tx.amount)), tx.currency || base, base, rates, tx.occurred_on);
  if (v === null) return null;
  return tx.direction === 'payment' ? -v : v;
}
/**
 * Monthly rows for charts: [{month, income, expenses, saving, debt,
 * debt_paid, debt_received, net}] — expenses/saving/debt are POSITIVE
 * magnitudes; debt is never negative.
 */
export function monthlyFinance(transactions, types, base, rates, months) {
  const typeById = new Map((types || []).map((t) => [t.id, t]));
  const rows = new Map();
  const ensure = (m) => {
    if (!rows.has(m)) rows.set(m, { month: m, income: 0, expenses: 0, saving: 0, debt: 0, debt_paid: 0, debt_received: 0, net: 0 });
    return rows.get(m);
  };
  (months || []).forEach(ensure);
  for (const tx of transactions || []) {
    const m = monthOf(tx.occurred_on);
    if (!m) continue;
    const v = txBaseValue(tx, base, rates);
    if (v === null) continue;
    const row = ensure(m);
    const key = typeKeyOf(typeById.get(tx.type_id));
    const mag = Math.abs(v);
    if (key === 'income') row.income += mag;
    else if (key === 'expenses' || key === 'expense') row.expenses += mag;
    else if (key === 'saving' || key === 'savings') row.saving += mag;
    else if (key === 'debt') {
      row.debt += mag; // positive magnitude, always
      if (tx.direction === 'payment') row.debt_paid += mag; else row.debt_received += mag;
    }
    if (key !== 'transfer') row.net += v;
  }
  return [...rows.values()].sort((a, b) => a.month.localeCompare(b.month))
    .map((r) => ({ ...r, expense: r.expenses })); // `expense` alias for chart components
}
/** Chart-safe debt row: debt forced to a positive magnitude with a split label. */
export function debtChartRow(row) {
  const paid = Math.abs(num(row?.debt_paid));
  const received = Math.abs(num(row?.debt_received));
  const debt = (paid || received) ? paid + received : Math.abs(num(row?.debt ?? row?.debt_net));
  return { ...row, debt, debt_paid: paid, debt_received: received };
}
export const debtMagnitude = (totals) => debtChartRow(totals || {}).debt;

/* ---------------- budgets & plans ---------------- */
/**
 * Actual amount (base) for a budget/plan-like record in its period.
 * Matches transactions by type/subtype/category/account/goal/debt when set;
 * trading-kind records use closed-trade PnL magnitude in the period.
 * `linkedTxIds` (plan_links) are always included.
 */
export function actualForRecord(rec, { transactions = [], trades = [], types = [], base, rates, linkedTxIds = [] } = {}) {
  const start = rec.period_start; const end = rec.period_end;
  const kind = String(rec.kind || '').toLowerCase();
  if (kind === 'trading') {
    let total = 0; const missing = [];
    for (const tr of trades) {
      if (tr.status !== 'closed' || !inRange(String(tr.closed_at || '').slice(0, 10), start, end)) continue;
      const v = convertToBase(num(tr.pnl), tr.currency || base, base, rates, String(tr.closed_at).slice(0, 10));
      if (v === null) { if (tr.currency && !missing.includes(tr.currency)) missing.push(tr.currency); }
      else total += v;
    }
    return { actual: total, missing };
  }
  const typeById = new Map((types || []).map((t) => [t.id, t]));
  const linked = new Set(linkedTxIds);
  let total = 0; const missing = [];
  for (const tx of transactions) {
    const isLinked = linked.has(tx.id);
    if (linked.size && !isLinked) continue; // v11.1: links determine actual
    if (!isLinked) {
      if (!inRange(tx.occurred_on, start, end)) continue;
      if (rec.type_id && tx.type_id !== rec.type_id) continue;
      if (rec.subtype_id && tx.subtype_id !== rec.subtype_id) continue;
      if (rec.category_id && tx.category_id !== rec.category_id) continue;
      if (rec.account_id && tx.account_id !== rec.account_id) continue;
      if (rec.goal_id && tx.goal_id !== rec.goal_id) continue;
      if (rec.debt_id && tx.debt_id !== rec.debt_id) continue;
      if (!rec.type_id && !rec.subtype_id && !rec.category_id && !rec.account_id && !rec.goal_id && !rec.debt_id) {
        // kind-only matching against the type system key
        const key = typeKeyOf(typeById.get(tx.type_id));
        const kindKey = { income: 'income', expense: 'expenses', expenses: 'expenses', saving: 'saving', savings: 'saving', investment: 'saving', debt: 'debt', 'debt repayment': 'debt' }[kind];
        if (kindKey && key !== kindKey) continue;
        if (!kindKey) continue;
      }
    }
    const v = convertToBase(Math.abs(num(tx.amount)), tx.currency || base, base, rates, tx.occurred_on);
    if (v === null) { if (tx.currency && !missing.includes(tx.currency)) missing.push(tx.currency); }
    else total += v;
  }
  return { actual: total, missing };
}
export function budgetStatus(actual, planned, alertThreshold = 90) {
  const p = num(planned);
  if (p <= 0) return { pct: 0, status: 'planned' };
  const pct = (num(actual) / p) * 100;
  const status = pct > 100 ? 'exceeded' : pct >= num(alertThreshold || 90) ? 'near' : pct > 0 ? 'on-track' : 'planned';
  return { pct, status };
}

/* ---------------- trading analytics ---------------- */
export function tradeAnalytics(trades, base, rates) {
  const closed = (trades || []).filter((t) => t.status === 'closed')
    .sort((a, b) => String(a.closed_at || a.opened_at || '').localeCompare(String(b.closed_at || b.opened_at || '')));
  const pnls = []; const missing = [];
  for (const t of closed) {
    const v = convertToBase(num(t.pnl), t.currency || base, base, rates, String(t.closed_at || '').slice(0, 10));
    if (v === null) { if (t.currency && !missing.includes(t.currency)) missing.push(t.currency); pnls.push(0); }
    else pnls.push(v);
  }
  const wins = pnls.filter((p) => p > 0);
  const losses = pnls.filter((p) => p < 0);
  const grossProfit = wins.reduce((s, p) => s + p, 0);
  const grossLoss = Math.abs(losses.reduce((s, p) => s + p, 0));
  const netPnl = pnls.reduce((s, p) => s + p, 0);
  // equity curve + max drawdown (peak-to-trough, positive magnitude)
  let equity = 0; let peak = 0; let maxDrawdown = 0;
  const equityCurve = closed.map((t, i) => {
    equity += pnls[i];
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
    return { date: String(t.closed_at || t.opened_at || '').slice(0, 10), equity, pnl: pnls[i] };
  });
  // risk-to-reward per trade: |pnl| / risk_amount when risk known, else price RR
  const rrs = [];
  for (const t of closed) {
    const risk = num(t.risk_amount);
    if (risk > 0 && t.pnl != null) { rrs.push(Math.abs(num(t.pnl)) / risk); continue; }
    const entry = num(t.entry_price); const sl = num(t.stop_loss); const tp = num(t.take_profit);
    if (entry && sl && tp && entry !== sl) rrs.push(Math.abs(tp - entry) / Math.abs(entry - sl));
  }
  const group = (keyFn) => {
    const map = new Map();
    closed.forEach((t, i) => {
      const k = keyFn(t) || '—';
      if (!map.has(k)) map.set(k, { name: k, trades: 0, wins: 0, net_pnl: 0 });
      const g = map.get(k);
      g.trades += 1; if (pnls[i] > 0) g.wins += 1; g.net_pnl += pnls[i];
    });
    return [...map.values()].map((g) => ({ ...g, win_rate: g.trades ? (g.wins / g.trades) * 100 : 0 }))
      .sort((a, b) => b.net_pnl - a.net_pnl);
  };
  return {
    closedCount: closed.length,
    openCount: (trades || []).filter((t) => t.status === 'open').length,
    pendingCount: (trades || []).filter((t) => t.status === 'pending').length,
    cancelledCount: (trades || []).filter((t) => t.status === 'cancelled').length,
    breakEvenCount: pnls.filter((p) => p === 0).length,
    manualCloseCount: closed.filter((t) => t.close_reason === 'manual_close').length,
    wins: wins.length, losses: losses.length,
    winRate: closed.length ? (wins.length / closed.length) * 100 : 0,
    grossProfit, grossLoss, netPnl,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : (grossProfit > 0 ? Infinity : 0),
    avgWin: wins.length ? grossProfit / wins.length : 0,
    avgLoss: losses.length ? grossLoss / losses.length : 0,
    maxDrawdown, equityCurve,
    avgRR: rrs.length ? rrs.reduce((s, r) => s + r, 0) / rrs.length : null,
    byStrategy: group((t) => t.strategy),
    byInstrument: group((t) => t.instrument),
    bySession: group((t) => t.session),
    missing,
  };
}

/* ---------------- work hours ---------------- */
/** Hours for one entry; overnight shifts (end <= start) wrap past midnight. */
export function entryHours(entry) {
  if (!entry || entry.kind !== 'shift' || !entry.start_time || !entry.end_time) return 0;
  const toMin = (t) => { const [h, m] = String(t).slice(0, 5).split(':').map(Number); return (h || 0) * 60 + (m || 0); };
  let mins = toMin(entry.end_time) - toMin(entry.start_time);
  if (mins <= 0) mins += 24 * 60;
  mins -= num(entry.break_minutes);
  return Math.max(0, mins) / 60;
}
export function workTotals(entries, contractHoursWeek) {
  const shifts = (entries || []).filter((e) => e.kind === 'shift');
  const total = shifts.reduce((s, e) => s + entryHours(e), 0);
  return {
    total,
    shifts: shifts.length,
    holidays: (entries || []).filter((e) => e.kind === 'holiday').length,
    absences: (entries || []).filter((e) => e.kind === 'absence').length,
    contractWeek: num(contractHoursWeek),
  };
}

/* ---------------- CSV ---------------- */
export function toCsv(rows) {
  // UTF-8 BOM + CRLF + quoting + formula-injection guard (v12.6).
  const esc = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = (rows || []).map((r) => r.map(esc).join(','));
  return lines.length ? `\uFEFF${lines.join('\r\n')}\r\n` : '';
}
export function downloadText(filename, text, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
export const downloadCsv = (filename, rows) => downloadText(filename, toCsv(rows));

/* ---------------- spending heatmap ---------------- */
/** Daily expense magnitudes (base) for a month: [{date, day, amount, missing}] */
export function dailySpending(transactions, types, base, rates, month) {
  const typeById = new Map((types || []).map((t) => [t.id, t]));
  const byDay = new Map();
  for (const tx of transactions || []) {
    if (monthOf(tx.occurred_on) !== month) continue;
    if (typeKeyOf(typeById.get(tx.type_id)) !== 'expenses') continue;
    const day = Number(String(tx.occurred_on).slice(8, 10));
    const v = convertToBase(Math.abs(num(tx.amount)), tx.currency || base, base, rates, tx.occurred_on);
    const row = byDay.get(day) || { date: tx.occurred_on, day, amount: 0, missing: [] };
    if (v === null) { if (tx.currency && !row.missing.includes(tx.currency)) row.missing.push(tx.currency); }
    else row.amount += v;
    byDay.set(day, row);
  }
  return byDay;
}
/** Exact seeded Type/Subtype structure (v11.1 parity). */
export const SEEDED_STRUCTURE = [
  ['Income', ['Fixed', 'Variable']],
  ['Expenses', ['Needed', 'Wanted']],
  ['Saving', ['Fixed', 'Variable']],
  ['Debt', ['Debt I Owe', 'Debt Owed To Me']],
  ['Transfer', ['Internal Transfer']],
];

export const normalizeZero = (value, decimals = 2) => {
  const n = Number(value);
  return Number.isFinite(n) && Math.round(n * 10 ** decimals) === 0 ? 0 : n;
};
export const clampPercent = (value) => Math.min(100, Math.max(0, Number(value) || 0));
export function chartTickInterval(count, maxTicks = 6) {
  return count > maxTicks ? Math.ceil(count / maxTicks) - 1 : 0;
}
export function chartDateLabel(value) {
  const s = String(value || '');
  if (/^\d{4}-\d{2}$/.test(s)) return monthLabel(s);
  return fmtDate(s);
}
