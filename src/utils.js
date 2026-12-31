import { CRYPTO_DECIMALS, moneyDigits, plainNumber, roundMoney } from './lib/roundMoney.js';
import { presetText } from './lib/userText.js';
import { numOrNull as parseNumOrNull, parseNumber } from './numeric.js';
import {
  getLanguage, getLocale, getNumberLocale, shortMonthName, shortMonthYear, translateText,
} from './lib/i18n.js';

export const APP_VERSION = '14.26.0';
export { parseNumber };
export const CURRENCIES = ['EUR', 'USD', 'AFN', 'BTC', 'ETH', 'SOL', 'XRP'];
const CRYPTO = CRYPTO_DECIMALS;
/** Display decimals per currency: AFN is conventionally whole units. */
export const CURRENCY_DECIMALS = { EUR: 2, USD: 2, AFN: 0, ...CRYPTO };
export const currencyDecimals = (c) => CURRENCY_DECIMALS[c] ?? 2;
export const isCrypto = (c) => c in CRYPTO;

export function fmtMoney(value, currency = 'EUR') {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return `0 ${currency}`;
  const decimals = currencyDecimals(currency);
  const formatted = new Intl.NumberFormat(getNumberLocale(), {
    minimumFractionDigits: isCrypto(currency) ? 2 : decimals,
    maximumFractionDigits: decimals,
  }).format(normalizeZero(n, decimals));
  return `${formatted} ${currency}`;
}

/** CSV amount: "300.00" for money, every digit ("0.00216816") for crypto. */
const csvMoney = (value, currency) => (moneyDigits(currency) === 2
  ? (Number(value) + 0).toFixed(2) : plainNumber(roundMoney(value, currency)));

/** -0 / -0.004 (at 2dp) must display as 0.00, never -0.00 (drawdown). */
export function normalizeZero(value, decimals = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const factor = 10 ** decimals;
  return Math.round(n * factor) === 0 ? 0 : n;
}

/** Exchange-rate display: enough precision for 1.0867 and for AFN (~75.5), no trailing noise. */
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

/**
 * Exchange rates use ONE convention everywhere in FinJournal OS:
 *   rate for currency X  means  1 unit of base currency = rate units of X
 *   e.g. base EUR, currency USD, rate 1.0867  ->  1 EUR = 1.0867 USD,
 *        so 108.67 USD = 100 EUR  (base amount = amount / rate).
 * `rates` rows: { currency, rate, date, ... } as returned by GET /exchange-rates.
 */
/** Latest rate row for `currency` on/before `date` (or latest overall when no date). */
export function rateOnOrBefore(rates, currency, date) {
  if (!currency) return null;
  const rows = (rates || [])
    .filter((r) => r && r.currency === currency && Number(r.rate) > 0)
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  if (!rows.length) return null;
  if (!date) return rows[rows.length - 1];
  const eligible = rows.filter((r) => String(r.date || '').slice(0, 10) <= String(date).slice(0, 10));
  return eligible.length ? eligible[eligible.length - 1] : null;
}
/** Most recent rate row for a currency regardless of date (for form suggestions). */
export const latestRate = (rates, currency) => rateOnOrBefore(rates, currency, null);

/** Convert an amount in `currency` to base. Returns null when a needed rate is missing. */
export function convertToBase(amount, currency, base, rates, date) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return null;
  if (!currency || currency === base) return n;
  const row = rateOnOrBefore(rates, currency, date);
  return row ? n / Number(row.rate) : null;
}
/** Convert a base-currency amount into `currency`. Null when the rate is missing. */
export function convertFromBase(amount, currency, base, rates, date) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return null;
  if (!currency || currency === base) return n;
  const row = rateOnOrBefore(rates, currency, date);
  return row ? n * Number(row.rate) : null;
}
/** Convert between any two currencies via the base. Null when a rate is missing. */
export function convertBetween(amount, from, to, base, rates, date) {
  if (from === to) return Number.isFinite(Number(amount)) ? Number(amount) : null;
  const inBase = convertToBase(amount, from, base, rates, date);
  return inBase === null ? null : convertFromBase(inBase, to, base, rates, date);
}
/** Implied cross rate: 1 unit of `from` = X units of `to`. Null when unknown. */
export function crossRate(from, to, base, rates, date) {
  return convertBetween(1, from, to, base, rates, date);
}

/** Currencies a payload reports as missing an exchange rate (deduped, order kept). */
export function fxMissingOf(...payloads) {
  const out = [];
  for (const p of payloads) {
    const list = p?.fx_missing_currencies || p?.fx_missing
      || p?.finance?.fx_missing_currencies || p?.trading?.fx_missing_currencies;
    if (Array.isArray(list)) {
      for (const c of list) if (c && !out.includes(c)) out.push(c);
    }
  }
  return out;
}

/**
 * Debt is a movement magnitude, never a negative bar/value in analytics.
 * Normalise a monthly row: `debt` becomes >= 0 (preferring the backend's
 * positive debt, then paid+received, then |debt_net|), keeping the split.
 */
export function normalizeDebtRow(row) {
  if (!row || typeof row !== 'object') return row;
  const paid = row.debt_paid != null ? Math.abs(Number(row.debt_paid) || 0) : undefined;
  const received = row.debt_received != null ? Math.abs(Number(row.debt_received) || 0) : undefined;
  let debt = Number(row.debt ?? NaN);
  if (paid !== undefined || received !== undefined) {
    // Movement = gross (received + paid). The backend's `debt` is
    // abs(net); showing that as "movement" understates months where
    // money moved both ways, and labelling it paid/received is wrong.
    debt = (paid || 0) + (received || 0);
  } else if (!Number.isFinite(debt) || debt < 0) {
    if (Number.isFinite(debt)) debt = Math.abs(debt);
    else if (row.debt_net != null) debt = Math.abs(Number(row.debt_net) || 0);
    else debt = 0;
  }
  const net = paid !== undefined || received !== undefined
    ? (received || 0) - (paid || 0)
    : row.debt_net != null ? Number(row.debt_net) : undefined;
  return { ...row, debt, debt_paid: paid, debt_received: received, debt_net: net };
}
export const normalizeDebtRows = (rows) => (Array.isArray(rows) ? rows : [])
  .filter((r) => r && typeof r === 'object').map(normalizeDebtRow);
/** Positive debt magnitude from a totals/summary object. */
export function debtMagnitude(totals) {
  if (!totals) return undefined;
  if (totals.debt_paid != null || totals.debt_received != null) {
    return Math.abs(Number(totals.debt_paid) || 0) + Math.abs(Number(totals.debt_received) || 0);
  }
  const v = totals.debt ?? totals.debt_net ?? totals.debt_movement;
  return v == null ? undefined : Math.abs(Number(v) || 0);
}
/**
 * Debt movement split (v11.1): received, paid and NET are three
 * different figures and are always labelled as themselves — the net
 * (received − paid) is never called "received" or "paid", and the
 * gross movement (received + paid) is never given a direction.
 * Returns nulls for figures the payload does not carry.
 */
export function debtMovement(row) {
  if (!row || typeof row !== 'object') {
    return { received: null, paid: null, net: null, gross: null };
  }
  const received = row.debt_received != null
    ? Math.abs(Number(row.debt_received) || 0) : null;
  const paid = row.debt_paid != null ? Math.abs(Number(row.debt_paid) || 0) : null;
  let net = null;
  if (received !== null || paid !== null) net = (received || 0) - (paid || 0);
  else if (row.debt_net != null && Number.isFinite(Number(row.debt_net))) {
    net = Number(row.debt_net);
  }
  const gross = received !== null || paid !== null
    ? (received || 0) + (paid || 0)
    : (row.debt ?? row.debt_movement) != null
      ? Math.abs(Number(row.debt ?? row.debt_movement) || 0)
      : net !== null ? Math.abs(net) : null;
  return { received, paid, net, gross };
}

/**
 * Spending-heatmap month (v13.19.3, user-requested definition):
 * the monthly total is Expenses + Saving set aside (positive
 * saving movement only — taking savings back never reduces it)
 * + Debt paid. The percentage is that total as a share of the
 * month's income, kept precise (callers show 2 decimals, never
 * rounded to a whole percent); income <= 0 yields pct null so
 * the cell shows "—" instead of a fabricated share.
 */
export function heatmapMonth(row) {
  const r = row || {};
  const expense = Math.abs(Number(r.expense ?? r.expenses ?? 0) || 0);
  const saving = Math.max(0, Number(r.saving ?? r.savings ?? 0) || 0);
  const dm = debtMovement(r);
  const debtPaid = dm.paid != null ? dm.paid
    : dm.net != null && dm.net < 0 ? Math.abs(dm.net) : 0;
  const income = Number(r.income ?? 0) || 0;
  const total = expense + saving + debtPaid;
  return {
    expense, saving, debtPaid, income, total,
    pct: income > 0 ? (total / income) * 100 : null,
  };
}

/**
 * Framed mother candle (v13.19.7, user's chosen sample): one tall
 * sharp-cornered rectangle frame per category whose height is the largest
 * series value, with every series bar side by side INSIDE it in
 * series order, bottom-aligned on a shared baseline, heights
 * proportional to values. Zero values keep their slot empty (they
 * stay in tooltip/legend); a negative value (Planned vs actual)
 * hangs below the frame baseline, never drawn as positive.
 * Pure geometry so tests can assert frame + inner bars exactly.
 */
export function framedCandleLayout(entries, box) {
  const { x, y, width, height } = box || {};
  const list = entries || [];
  const max = Math.max(0, ...list.map((e) => Math.abs(Number(e.value) || 0)));
  if (!width || !height || !max || !list.length) return null;
  // tight: a year of months on a phone needs every pixel for the bars.
  const padX = box.tight ? 1 : Math.min(10, Math.max(3, width * 0.08));
  // flush: no inner top/bottom padding, so a bar in a chart starts
  // on the axis and its height reads true against the ticks.
  const padTop = box.flush ? 0 : Math.min(10, Math.max(3, height * 0.05));
  const padBottom = padTop;
  const gap = box.tight ? 1 : Math.min(7, Math.max(2, width * 0.05));
  const innerW = Math.max(0, width - padX * 2);
  // weight: a series may take a wider share of the slot (default 1).
  const weights = list.map((e) => Number(e.weight) || 1);
  const unitW = (innerW - gap * (list.length - 1)) / weights.reduce((a, b) => a + b, 0);
  let nextX = x + padX;
  const baseline = y + height - padBottom;
  const scale = Math.max(0, height - padTop - padBottom) / max;
  const bars = [];
  list.forEach((e, i) => {
    const value = Number(e.value) || 0;
    const barW = Math.max(2, unitW * weights[i]);
    const barX = nextX;
    nextX += barW + gap;
    if (!value || !Number.isFinite(value)) return;
    const h = Math.abs(value) * scale;
    bars.push({
      ...e, value,
      x: barX,
      y: value < 0 ? baseline : baseline - h,
      width: barW, height: h, negative: value < 0,
    });
  });
  return {
    frame: { x, y, width, height, radius: 0 },
    baseline, bars,
  };
}

/** Signed debt net, e.g. "+50.00 EUR" / "−50.00 EUR" / "0.00 EUR". */
export function fmtDebtNet(net, base) {
  if (net == null || !Number.isFinite(Number(net))) return '—';
  const n = Number(net);
  if (normalizeZero(n, currencyDecimals(base)) === 0) return fmtMoney(0, base);
  return `${n > 0 ? '+' : '−'}${fmtMoney(Math.abs(n), base)}`;
}

/**
 * Human label for a debt split with each figure named separately,
 * e.g. "Received 200.00 EUR · Paid 150.00 EUR · Net +50.00 EUR".
 * Without a split there is no direction to claim, so this returns ''
 * (the legacy debt_label named the net "Debt received"/"Debt paid"
 * and must not be shown).
 */
export function debtSplitLabel(row, base) {
  const { received, paid, net } = debtMovement(row);
  if (received === null && paid === null) return '';
  return [
    `Received ${fmtMoney(received || 0, base)}`,
    `Paid ${fmtMoney(paid || 0, base)}`,
    `Net ${fmtDebtNet(net, base)}`,
  ].join(' · ');
}

export const fmtHours = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return `${n.toLocaleString(getNumberLocale(), { maximumFractionDigits: 1 })} h`;
};
export const fmtNum = (v, d = 2) => {
  const n = Number(v ?? 0);
  return Number.isFinite(n)
    ? normalizeZero(n, d).toLocaleString(getNumberLocale(), { minimumFractionDigits: d, maximumFractionDigits: d })
    : '—';
};
export const fmtPct = (v) => {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  // Accept both 0.62 and 62 style win rates.
  const pct = Math.abs(n) <= 1 ? n * 100 : n;
  return new Intl.NumberFormat(getNumberLocale(), {
    style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1,
  }).format(normalizeZero(pct, 1) / 100);
};
export const currentMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
export const today = () => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
/** '2026-12' -> 'Dec 2026': month names are always their first
 * three letters (v13.20.3), in every language and every place —
 * chart axes, tooltips, pickers, heatmap, captions, reports. */
export const monthLabel = (m) => {
  if (!m) return '';
  const [y, mo] = String(m).split('-').map(Number);
  if (!y || !mo) return String(m);
  return shortMonthYear(y, mo);
};
/** Kept for picker callers; same three-letter label as monthLabel. */
export const monthLabelLong = monthLabel;
export { shortMonthName };
const MONTH_ABBR = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
/** ISO yyyy-mm-dd -> dd/mmm/yyyy (e.g. 01/Jul/2025). */
export const isoToDmy = (v) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''));
  if (!m) return '';
  const mon = MONTH_ABBR[Number(m[2]) - 1];
  return mon ? `${m[3]}/${mon}/${m[1]}` : '';
};
/** dd/mmm/yyyy (month name any case, or numeric dd/mm/yyyy) -> ISO, or '' if not a real date. */
export const dmyToIso = (v) => {
  const m = /^(\d{1,2})[\/\- ]([A-Za-z]{3,9}|\d{1,2})[\/\- ](\d{4})$/.exec(String(v || '').trim());
  if (!m) return '';
  const dd = Number(m[1]); const yyyy = Number(m[3]);
  const mm = /^\d+$/.test(m[2]) ? Number(m[2])
    : MONTH_ABBR.findIndex((a) => a.toLowerCase() === m[2].slice(0, 3).toLowerCase()) + 1;
  if (!mm || mm < 1 || mm > 12) return '';
  const d = new Date(yyyy, mm - 1, dd);
  const ok = d.getFullYear() === yyyy && d.getMonth() === mm - 1 && d.getDate() === dd;
  const pad = (n) => String(n).padStart(2, '0');
  return ok ? `${yyyy}-${pad(mm)}-${pad(dd)}` : '';
};
/** While typing: keep dd/mmm/yyyy shape; numeric month converts once complete. */
export const maskDmy = (v) => {
  const raw = String(v || '').replace(/[^0-9A-Za-z/]/g, '').slice(0, 11);
  const parts = raw.split('/');
  if (parts.length === 1) {
    const d = parts[0].replace(/\D/g, '').slice(0, 8);
    if (d.length <= 2) return d;
    if (d.length <= 4) return `${d.slice(0, 2)}/${d.slice(2)}`;
    const iso = dmyToIso(`${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`);
    return iso ? isoToDmy(iso) : `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
  }
  const [dd, mon = '', yyyy = ''] = parts;
  const monFmt = /^\d+$/.test(mon) && mon.length === 2 && yyyy
    ? (MONTH_ABBR[Number(mon) - 1] || mon)
    : (mon ? mon[0].toUpperCase() + mon.slice(1, 3).toLowerCase() : '');
  return [dd.slice(0, 2), monFmt, yyyy.slice(0, 4)].filter((x, idx) => x !== '' || idx < parts.length - 1).join('/');
};
export const fmtDate = (v) => {
  if (!v) return '—';
  const lang = getLanguage();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
  if (lang === 'de' && iso) return `${iso[3]}.${iso[2]}.${iso[1]}`;
  if (lang === 'fa' && iso) {
    // Gregorian date, Dari/Persian month (first three letters) + digits.
    const day = new Intl.DateTimeFormat(getLocale(), { day: '2-digit', timeZone: 'UTC' })
      .format(new Date(Date.UTC(+iso[1], +iso[2] - 1, +iso[3])));
    return `${day} ${shortMonthYear(+iso[1], +iso[2])}`;
  }
  const dmy = isoToDmy(v);
  if (dmy && lang === 'en') return dmy;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  if (lang === 'en') {
    return `${String(d.getDate()).padStart(2, '0')}/${MONTH_ABBR[d.getMonth()]}/${d.getFullYear()}`;
  }
  if (lang === 'de') {
    return d.toLocaleDateString(getLocale(), { day: '2-digit', month: '2-digit', year: 'numeric' });
  }
  const day = new Intl.DateTimeFormat(getLocale(), { day: '2-digit' }).format(d);
  return `${day} ${shortMonthYear(d.getFullYear(), d.getMonth() + 1)}`;
};
export const fmtDateTime = (v) => {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  const day = new Intl.DateTimeFormat(getLocale(), { day: '2-digit' }).format(d);
  const time = d.toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${day} ${shortMonthYear(d.getFullYear(), d.getMonth() + 1)}, ${time}`;
};
export const toLocalInput = (v) => {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v).slice(0, 16);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
/** Empty -> null; decimal comma accepted ("1,5" -> 1.5). See numeric.js. */
export const numOrNull = parseNumOrNull;
export const cleanPayload = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== ''));

/** Normalise breakdowns that may arrive as array or object map. */
export function normalizeBreakdown(input) {
  if (!input) return [];
  if (Array.isArray(input)) {
    return input.filter((r) => r && typeof r === 'object').map((r) => ({
      name: r.name ?? r.category_name ?? r.category ?? r.strategy ?? r.instrument ?? r.session ?? r.label ?? '—',
      value: Number(r.value ?? r.total ?? r.amount ?? r.net_pnl ?? r.pnl ?? r.profit_loss ?? 0),
      trades: r.trades ?? r.total_trades ?? r.count ?? null,
      win_rate: r.win_rate ?? null,
      type: r.type ?? null,
      raw: r,
    }));
  }
  if (typeof input === 'object') {
    return Object.entries(input).map(([name, v]) =>
      typeof v === 'object' && v !== null
        ? { name, value: Number(v.value ?? v.total ?? v.amount ?? v.net_pnl ?? v.pnl ?? 0), trades: v.trades ?? v.count ?? null, win_rate: v.win_rate ?? null, raw: v }
        : { name, value: Number(v || 0), trades: null, win_rate: null, raw: v });
  }
  return [];
}

/* ---------------- CSV export (v12.6 formal format) ----------------
 * UTF-8 BOM (Excel opens it correctly), CRLF line endings, proper
 * quoting, spreadsheet formula-injection guard for text cells, formal
 * headers, dd/mmm/yyyy date column plus the ISO date beside it, plain
 * numeric amounts (no thousands separators), and a totals row per
 * currency where that is meaningful (transactions: signed net by
 * currency; trades: summed closed PnL by currency). The totals are
 * the sums of the exported rows themselves, so a CSV for a period
 * reconciles with the report for the same period. */
const CSV_HEADER_LABELS = {
  date: 'Date', description: 'Description', type: 'Type', subtype: 'Subtype',
  category: 'Category', direction: 'Direction', amount: 'Amount',
  currency: 'Currency', account: 'Account', notes: 'Notes',
  instrument: 'Instrument', entry_price: 'Entry price', exit_price: 'Exit price',
  stop_loss: 'Stop loss', take_profit: 'Take profit', lot_size: 'Lot size',
  risk_amount: 'Risk amount', profit_loss: 'Profit / Loss',
  gross_profit_loss: 'Gross profit / loss',
  risk_reward: 'Risk-to-reward', strategy: 'Strategy', session: 'Session',
  opened_at: 'Opened', closed_at: 'Closed', emotions: 'Emotions',
  commission: 'Commission', swap: 'Swap', status: 'Status', order_type: 'Order type',
};
const CSV_DATE_KEYS = { date: 'Date', opened_at: 'Opened', closed_at: 'Closed' };
const csvHeaderLabel = (key) => CSV_HEADER_LABELS[key]
  || key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

export function buildCsv(rows) {
  const list = (rows || []).filter((r) => r && typeof r === 'object');
  if (!list.length) return '';
  const keys = [];
  for (const row of list) {
    for (const key of Object.keys(row)) if (!keys.includes(key)) keys.push(key);
  }
  // Column plan: date keys expand to dd/mmm/yyyy + ISO pair.
  const columns = [];
  for (const key of keys) {
    if (CSV_DATE_KEYS[key]) {
      columns.push({ key, header: CSV_DATE_KEYS[key], date: true });
      columns.push({ key, header: `${CSV_DATE_KEYS[key]} (ISO)`, iso: true });
    } else {
      // Next to the gross column (v14.26.0) the result is called net.
      columns.push({ key, header: key === 'profit_loss' && keys.includes('gross_profit_loss')
        ? 'Net profit / loss' : csvHeaderLabel(key) });
    }
  }
  const cellText = (row, column) => {
    const value = row[column.key];
    if (value === null || value === undefined || value === '') return '';
    if (column.date) return fmtDate(value) === '—' ? '' : fmtDate(value);
    // With the time of day (UTC), so the file can be imported again.
    if (column.iso) return String(value).replace(/(T\d\d:\d\d:\d\d)[.\d]*(?:Z|\+00:00)$/, '$1Z');
    if (column.key === 'direction') {
      if (value === 'receive') return translateText('Receive (+)');
      if (value === 'payment') return translateText('Payment (-)');
      if (value === 'buy' || value === 'sell') {
        return translateText(value[0].toUpperCase() + value.slice(1));
      }
    }
    if (['amount', 'profit_loss', 'gross_profit_loss', 'commission', 'swap', 'risk_amount'].includes(column.key)
      && Number.isFinite(Number(value))) {
      return csvMoney(value, column.key === 'amount' ? row.currency : null);
    }
    // Built-in names follow the language; the user's own names stay.
    if (['session', 'checked'].includes(column.key)) return translateText(value);
    if (['type', 'subtype', 'category'].includes(column.key)) {
      return translateText(presetText(value)).replace(/[\u2068\u2069]/g, '');
    }
    return String(value);
  };
  const esc = (text) => {
    let s = String(text ?? '');
    // Formula injection: text starting with = + - @ (or tab/CR) stays text.
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) || s !== s.trim()
      ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map((c) => esc(translateText(c.header))).join(',')];
  for (const row of list) lines.push(columns.map((c) => esc(cellText(row, c))).join(','));

  // Totals row(s), one per currency.
  const totalsByCurrency = new Map();
  const isTransactions = keys.includes('amount') && keys.includes('direction');
  const isTrades = keys.includes('profit_loss') && keys.includes('instrument');
  if (isTransactions || isTrades) {
    for (const row of list) {
      const currency = row.currency || '';
      const raw = isTransactions ? Number(row.amount) : Number(row.profit_loss);
      if (!Number.isFinite(raw) || row[isTransactions ? 'amount' : 'profit_loss'] === ''
        || row[isTransactions ? 'amount' : 'profit_loss'] === null
        || row[isTransactions ? 'amount' : 'profit_loss'] === undefined) continue;
      const signed = isTransactions && row.direction === 'payment' ? -raw : raw;
      totalsByCurrency.set(currency, (totalsByCurrency.get(currency) || 0) + signed);
    }
    for (const [currency, total] of [...totalsByCurrency.entries()].sort()) {
      const cells = columns.map((column) => {
        if (column.date && column.key === 'date') return translateText('Total');
        if (column.key === 'instrument' && !column.date && !column.iso) return translateText('Total');
        if (column.key === 'description') return translateText(`Net total (${currency || 'no currency'})`);
        if (column.key === 'direction' && isTransactions) return translateText('Net');
        if (column.key === 'amount' && isTransactions) return csvMoney(total, currency);
        if (column.key === 'profit_loss' && isTrades) return total.toFixed(2);
        if (column.key === 'currency') return currency;
        return '';
      });
      lines.push(cells.map(esc).join(','));
    }
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function downloadCsv(filename, rows) {
  if (!rows.length) return false;
  const csv = buildCsv(rows);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return true;
}

export const TIMEZONES = [
  'Europe/Berlin', 'Europe/London', 'Europe/Paris', 'Europe/Madrid', 'Europe/Rome',
  'Europe/Amsterdam', 'Europe/Vienna', 'Europe/Zurich', 'Europe/Istanbul',
  'Asia/Kabul', 'Asia/Dubai', 'Asia/Karachi', 'Asia/Kolkata', 'Asia/Singapore',
  'Asia/Tokyo', 'Asia/Shanghai', 'Australia/Sydney', 'Pacific/Auckland',
  'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
  'America/Toronto', 'America/Sao_Paulo', 'Africa/Cairo', 'Africa/Johannesburg', 'UTC',
];

export const browserTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/** Correct singular/plural: plural(1, 'transaction') -> 'transaction'. */
export const plural = (n, singular, pluralForm) =>
  (Number(n) === 1 ? singular : (pluralForm || `${singular}s`));
/** "1 transaction" / "3 transactions" — never "1 transactions". */
export const countLabel = (n, singular, pluralForm) =>
  `${(Number(n) || 0).toLocaleString(getNumberLocale())} ${plural(n, singular, pluralForm)}`;

export function fmtBytes(bytes) {
  if (bytes === null || bytes === undefined || bytes === '') return '—';
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v.toLocaleString(getNumberLocale(), { maximumFractionDigits: v >= 100 ? 0 : 1 })} ${units[i]}`;
}

/** Signed money for Receive (+) / Payment (−): "+1,200.00 EUR" / "−45.00 EUR". */
export function fmtSignedMoney(value, currency = 'EUR', direction) {
  const raw = Number(value ?? 0);
  const n = Math.abs(raw);
  if (!Number.isFinite(raw) || normalizeZero(n, currencyDecimals(currency)) === 0) {
    return fmtMoney(0, currency);
  }
  const sign = direction === 'receive' ? '+' : direction === 'payment' ? '−' : (raw < 0 ? '−' : '+');
  return `${sign}${fmtMoney(n, currency)}`;
}

/* ------------------------------------------------------------------ */
/* v10.2 shared display helpers (pure, unit-tested)                    */
/* ------------------------------------------------------------------ */

const ENUM_LABELS = {
  on_track: 'On track', near_limit: 'Near limit', exceeded: 'Exceeded',
  target_reached: 'Target reached', in_progress: 'In progress',
  planned: 'Planned', achieved: 'Achieved', missed: 'Missed',
  pending: 'Pending', open: 'Open', closed: 'Closed', cancelled: 'Cancelled',
  canceled: 'Cancelled', archived: 'Archived', active: 'Active',
  approved: 'Approved', blocked: 'Blocked', rejected: 'Rejected',
  unverified: 'Email not verified', disabled: 'Disabled',
  debt_repayment: 'Debt repayment', break_even: 'Break-even',
  manual_close: 'Manual Close', take_profit: 'Take Profit',
  stop_loss: 'Stop Loss', buy_limit: 'Buy Limit', buy_stop: 'Buy Stop',
  sell_limit: 'Sell Limit', sell_stop: 'Sell Stop',
  holiday_public: 'Public holiday', holiday_personal: 'Personal holiday',
  absence_sick: 'Sick leave', absence_vacation: 'Vacation',
  absence_unpaid: 'Unpaid leave', absence_other: 'Other absence',
  owed_by_me: 'I owe', owed_to_me: 'Owed to me',
};

/** Raw backend enum -> human label ('on_track' -> 'On track'), never raw. */
export function humanLabel(value, fallback = '—') {
  if (value === null || value === undefined || value === '') return fallback;
  const raw = String(value).trim();
  if (!raw) return fallback;
  if (ENUM_LABELS[raw]) return translateText(ENUM_LABELS[raw]);
  if (!/[_-]/.test(raw)) return raw;
  return raw.split(/[_-]+/).filter(Boolean)
    .map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ');
}

/** Status chip class for a raw budget/plan/user status. */
export function statusChipClass(status) {
  const map = {
    on_track: 'status-on-track', target_reached: 'status-done',
    achieved: 'status-done', in_progress: 'status-progress',
    near_limit: 'status-near', exceeded: 'status-exceeded',
    missed: 'status-missed', planned: 'status-planned',
  };
  return map[status] || '';
}

/** Optional FK id for payloads: the server's id as text, or null (never ''/seed-). */
export function optionalId(value) {
  // Ids are UUID strings: turning them into numbers would lose them.
  const id = value === null || value === undefined ? '' : String(value).trim();
  return id === '' || id.startsWith('seed-') ? null : id;
}

/**
 * Optional free text for payloads. Create schemas type notes as `str`
 * (default ''), so null is a 422 there — always send a string, '' to clear.
 */
export const optionalText = (value) => (value == null ? '' : String(value));

/** Difference wording: exactly zero is neutral, not "ahead". */
export function differenceLabel(diff, { ahead = 'Actual is ahead of plan', behind = 'Actual is behind plan', exact = 'Exactly on plan' } = {}) {
  const n = Number(diff);
  if (!Number.isFinite(n) || normalizeZero(n, 2) === 0) return exact;
  return n > 0 ? ahead : behind;
}

/** Best/Needs-work display name from any adherence payload shape. */
export function adherenceName(item) {
  if (Array.isArray(item)) item = item[0];
  if (!item || typeof item !== 'object') return '—';
  return item.title || item.name || item.plan_name || item.budget_name
    || item.category_name || item.label
    || (item.kind ? humanLabel(item.kind) : '—');
}

/* ---------------- trade PnL / missing FX (v10.2) ------------------ */

/**
 * Is this trade's PnL unconvertible to base? True when the backend flags
 * it (fx_missing), when it explicitly nulls the base PnL for a foreign
 * currency, or when its currency is in the payload's missing list.
 * Old payloads (no flag, base value present) keep working.
 */
export function tradeFxMissing(trade, base, missingCurrencies = []) {
  if (!trade) return false;
  const ccy = trade.currency || base;
  if (!ccy || ccy === base) return false;
  if (trade.fx_missing === true) return true;
  if ((missingCurrencies || []).includes(ccy)) return true;
  const hasBaseField = 'pnl_base' in trade || 'profit_loss_base' in trade;
  const baseValue = trade.pnl_base ?? trade.profit_loss_base;
  return hasBaseField && (baseValue === null || baseValue === undefined);
}

/**
 * Base-currency PnL for a trade, or null when it cannot be converted.
 * NEVER falls back to the account-currency amount (that would be a
 * silent 1:1 conversion). Same-currency trades use their own PnL.
 */
export function tradePnlBase(trade, base, missingCurrencies = []) {
  if (!trade) return null;
  const ccy = trade.currency || base;
  if (ccy === base) {
    const v = trade.pnl_base ?? trade.profit_loss_base ?? trade.profit_loss ?? trade.pnl;
    return v == null || !Number.isFinite(Number(v)) ? null : Number(v);
  }
  if (tradeFxMissing(trade, base, missingCurrencies)) return null;
  const v = trade.pnl_base ?? trade.profit_loss_base;
  return v == null || !Number.isFinite(Number(v)) ? null : Number(v);
}

/** Excluded-from-base-totals count, whichever field name the API uses. */
export function fxExcludedCount(payload) {
  if (!payload || typeof payload !== 'object') return 0;
  const v = payload.fx_excluded_count ?? payload.fx_missing_count
    ?? payload.excluded_trades ?? payload.excluded_count
    ?? payload.pnl_excluded_count ?? payload.trading?.fx_excluded_count;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Net PnL in base from an analytics/report payload, defensively:
 * { value|null, fxMissing: [...], excluded: n }. When FX is missing and
 * no converted total is provided, value is null — never the raw
 * account-currency total dressed up as base.
 */
export function payloadNetPnlBase(payload) {
  const fxMissing = fxMissingOf(payload);
  const excluded = fxExcludedCount(payload);
  const converted = payload?.net_pnl_base ?? payload?.pnl_base
    ?? payload?.trading?.net_pnl_base;
  if (converted !== null && converted !== undefined && Number.isFinite(Number(converted))) {
    return { value: Number(converted), fxMissing, excluded };
  }
  // Backend analytics/report payloads carry fx_excluded_* fields and
  // their net_pnl is ALREADY the base-currency total with missing-rate
  // trades excluded (services.compute_trade_analytics) — show it
  // (including 0) instead of hiding it behind '—'. Only a payload with
  // missing FX but no exclusion accounting is untrustworthy as base.
  const exclusionAccounted = payload && typeof payload === 'object' && (
    'fx_excluded_count' in payload || 'fx_excluded_trades' in payload
    || Array.isArray(payload.fx_excluded) || 'fx_included_trades' in payload
    || (payload.trading && typeof payload.trading === 'object' && 'fx_excluded_count' in payload.trading));
  if ((fxMissing.length || excluded > 0) && !exclusionAccounted) {
    return { value: null, fxMissing, excluded };
  }
  const raw = payload?.net_pnl ?? payload?.pnl ?? payload?.trading?.net_pnl
    ?? (Number(payload?.closed_trades ?? payload?.trading?.closed_trades) === 0
      && (payload?.closed_trades != null || payload?.trading?.closed_trades != null) ? 0 : null);
  return {
    value: raw == null || !Number.isFinite(Number(raw)) ? null : Number(raw),
    fxMissing, excluded,
  };
}

/** Short warning suffix, e.g. ' · 2 trades excluded (no USD rate)'. */
export function fxExcludedNote(fxMissing, excluded, base) {
  if (!fxMissing?.length && !excluded) return '';
  const parts = [];
  if (excluded) parts.push(countLabel(excluded, 'trade'));
  if (fxMissing?.length) parts.push(`no ${fxMissing.join('/')} rate`);
  return `Excluded from ${base} totals: ${parts.join(' · ')}`;
}

/* ------------------------------------------------------------------ */
/* v10.3 shared display helpers (pure, unit-tested)                    */
/* ------------------------------------------------------------------ */

/** Bar/ring width percent: always within 0–100, never negative. */
export function clampPercent(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, n));
}

/**
 * Friendly >0 amount validation. Returns an error string or null.
 * A negative amount gets sign guidance instead of a raw backend error.
 */
export function positiveAmountError(value, label = 'amount') {
  const n = parseNumber(value);
  if (Number.isFinite(n) && n < 0) {
    return `Enter the ${label} as a positive number greater than zero — `
      + 'do not type a minus sign; use the Direction (Receive + / Payment −) for the sign.';
  }
  if (!Number.isFinite(n) || n <= 0) return `Enter an ${label} greater than zero.`;
  return null;
}
export const isPositiveAmount = (value) => positiveAmountError(value) === null;

/**
 * Is an account's balance unconvertible to base? True from the backend
 * fx_missing flag, the payload missing list, or — with no rate info at
 * all — a foreign currency whose balance_base is an exact 1:1 copy of
 * the native balance (the backend's unconverted fallback).
 */
export function accountFxMissing(account, base, missingCurrencies = []) {
  if (!account) return false;
  const ccy = account.currency || base;
  if (!ccy || ccy === base) return false;
  if (account.fx_missing === true) return true;
  if ((missingCurrencies || []).includes(ccy)) return true;
  const provided = account.balance_base ?? account.converted_balance;
  const native = account.balance ?? account.opening_balance;
  return provided != null && native != null && Number(native) !== 0
    && Number(provided) === Number(native) && account.fx_missing === undefined
    && !('exchange_rate' in account) && !('rate' in account);
}

/**
 * Base-currency balance for an account, or null when FX is missing —
 * never the unconverted native amount dressed up as base (no ≈ 1:1).
 * `rates` (Settings rows) convert locally when no trusted provided
 * value exists.
 */
export function accountBaseBalance(account, base, { missingCurrencies = [], rates = null, date } = {}) {
  if (!account) return null;
  const native = Number(account.balance ?? account.opening_balance ?? 0);
  const ccy = account.currency || base;
  if (ccy === base) return native;
  if (account.fx_missing === true || (missingCurrencies || []).includes(ccy)) return null;
  if (Array.isArray(rates) && rates.length) {
    const local = convertToBase(native, ccy, base, rates, date);
    if (local !== null) return local;
    return null; // rates known, none converts this currency: excluded
  }
  if (accountFxMissing(account, base, missingCurrencies)) return null;
  const provided = account.balance_base ?? account.converted_balance;
  return provided == null || !Number.isFinite(Number(provided)) ? null : Number(provided);
}

/**
 * Generic converted-to-base amount (transaction amount_base, budget /
 * plan planned_base): null when FX is missing, including the exact
 * 1:1-copy inference when the currency is in the missing list.
 */
export function convertedToBase({ amount, currency, base, provided, fxMissing = false, missingCurrencies = [], rates = null, date } = {}) {
  const ccy = currency || base;
  if (ccy === base) return Number(amount ?? provided ?? 0);
  if (fxMissing === true || (missingCurrencies || []).includes(ccy)) return null;
  if (Array.isArray(rates) && rates.length) {
    const local = convertToBase(amount, ccy, base, rates, date);
    if (local !== null) return local;
    if (provided != null && Number(provided) === Number(amount)) return null;
  }
  if (provided == null || !Number.isFinite(Number(provided))) return null;
  return Number(provided);
}

/**
 * Adherence best/worst from any payload shape: the planning API sends
 * LISTS (ranked top-3), budgets may send objects or nothing — then
 * derive from the budget/plan rows themselves. Never blank when rows
 * with a planned amount exist.
 */
export function adherenceItems(adherence, fallbackRows = []) {
  const first = (v) => (Array.isArray(v) ? v[0] : v) || null;
  let best = first(adherence?.best);
  let worst = first(adherence?.worst ?? adherence?.needs_attention);
  if (!best || !worst) {
    const rows = (fallbackRows || []).filter((r) => r && !r.archived
      && Number(r.planned_base ?? r.planned_amount ?? r.planned ?? 0) > 0);
    if (rows.length) {
      const pct = (r) => Number(r.progress_percent ?? r.adherence_percent ?? r.percent
        ?? ((Number(r.actual_amount ?? r.actual ?? 0)
          / Number(r.planned_base ?? r.planned_amount ?? r.planned)) * 100));
      const sorted = [...rows].sort((a, b) => pct(b) - pct(a));
      best = best || sorted[0];
      worst = worst || sorted[sorted.length - 1];
    }
  }
  return { best, worst };
}

/** Display fields for one adherence item; percent 0 shows as 0, not blank. */
export function adherenceDisplay(item, base = 'EUR') {
  if (Array.isArray(item)) item = item[0];
  if (!item || typeof item !== 'object') return null;
  const planned = item.planned_base ?? item.planned ?? item.planned_amount;
  const actual = item.actual ?? item.actual_amount;
  let percent = item.progress_percent ?? item.adherence_percent ?? item.percent;
  if (percent == null && Number(planned) > 0) percent = (Number(actual || 0) / Number(planned)) * 100;
  return {
    name: adherenceName(item),
    kind: item.kind ? humanLabel(item.kind) : '',
    planned: planned == null ? null : Number(planned),
    actual: actual == null ? null : Number(actual),
    percent: percent == null || !Number.isFinite(Number(percent)) ? 0 : Number(percent),
    percentLabel: `${Math.round(percent == null || !Number.isFinite(Number(percent)) ? 0 : Number(percent))}%`,
    amountsLabel: planned == null ? ''
      : `${fmtMoney(actual ?? 0, base)} of ${fmtMoney(planned, base)}`,
  };
}

export const OVERALL_KINDS = ['monthly', 'yearly'];
/**
 * Planned/actual totals with overall (monthly/yearly) rows kept
 * SEPARATE: an overall budget/plan already covers the detail rows, so
 * adding both double-counts. Totals use detail rows when present and
 * fall back to the overall rows alone; `overall` is reported apart.
 */
export function overallTotals(rows = []) {
  const norm = (rows || []).filter(Boolean).map((r) => ({
    kind: r.kind,
    planned: Number(r.planned ?? r.planned_base ?? r.planned_amount ?? 0) || 0,
    actual: Number(r.actual ?? r.actual_amount ?? 0) || 0,
  }));
  const sum = (list) => ({
    planned: list.reduce((s, r) => s + r.planned, 0),
    actual: list.reduce((s, r) => s + r.actual, 0),
  });
  const detail = norm.filter((r) => !OVERALL_KINDS.includes(r.kind));
  const overallRows = norm.filter((r) => OVERALL_KINDS.includes(r.kind));
  const main = sum(detail.length ? detail : overallRows);
  const overall = overallRows.length && detail.length ? sum(overallRows) : null;
  return {
    ...main,
    difference: main.actual - main.planned,
    remaining: main.planned - main.actual,
    progress: main.planned > 0 ? (main.actual / main.planned) * 100 : 0,
    overall: overall && {
      ...overall,
      progress: overall.planned > 0 ? (overall.actual / overall.planned) * 100 : 0,
    },
    hasOverall: overallRows.length > 0,
    overallOnly: !detail.length && overallRows.length > 0,
  };
}

/**
 * Streak fields from the analytics payload. The backend sends
 * streaks: {current (signed), best_win, worst_loss}; older/alternate
 * flat names and a locally derived fallback are also honoured.
 * Zero is a real value (0), never blank/—.
 */
export function streakDisplay(analytics, derived = {}) {
  const a = analytics || {};
  const s = a.streaks || {};
  const pick = (...vals) => {
    const v = vals.find((x) => x !== undefined && x !== null && Number.isFinite(Number(x)));
    return v === undefined ? 0 : Number(v);
  };
  return {
    current: pick(s.current, a.current_streak, a.streak, derived.current),
    longestWin: pick(s.best_win, s.longest_win, a.longest_win_streak, a.best_win_streak, derived.longestWin),
    longestLoss: pick(s.worst_loss, s.longest_loss, a.longest_loss_streak, a.worst_loss_streak, derived.longestLoss),
  };
}
export function streakLabel(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n === 0) return '0';
  return n > 0 ? `${n} win${n === 1 ? '' : 's'}` : `${Math.abs(n)} loss${Math.abs(n) === 1 ? '' : 'es'}`;
}

/** Trade status for report registers: cancelled is never "Open". */
export function reportTradeStatus(trade) {
  const raw = String(trade?.status || '').toLowerCase();
  if (['cancelled', 'canceled', 'cancel'].includes(raw)
    || trade?.result === 'cancel' || trade?.result === 'cancelled') return 'cancelled';
  if (['pending', 'planned'].includes(raw)) return 'pending';
  if (raw === 'closed' || trade?.closed_at && (trade?.profit_loss != null || trade?.pnl != null)) return 'closed';
  return 'open';
}
export const TRADE_STATUS_LABELS = {
  pending: 'Pending', open: 'Open', closed: 'Closed', cancelled: 'Cancelled',
};
/** Open/pending/cancelled/closed counts — open is never total − closed. */
export function tradeStatusCounts(payload = {}) {
  const p = payload || {};
  const counts = p.status_counts || p.counts_by_status || {};
  const byStatus = Array.isArray(p.by_status)
    ? Object.fromEntries(p.by_status.map((r) => [r.status || r.name, r.count ?? r.trades])) : {};
  const pick = (...vals) => {
    const v = vals.find((x) => x !== undefined && x !== null && Number.isFinite(Number(x)));
    return v === undefined ? null : Number(v);
  };
  const total = pick(p.total_trades, p.trades_count) ?? 0;
  const closed = pick(p.closed_trades, counts.closed, byStatus.closed) ?? 0;
  const cancelled = pick(p.cancelled_trades, p.cancelled, p.cancels,
    p.result_counts?.cancel, counts.cancelled, byStatus.cancelled) ?? 0;
  const pending = pick(p.pending_trades, p.planned_trades, counts.pending, byStatus.pending) ?? 0;
  const open = pick(p.open_trades, counts.open, byStatus.open)
    ?? Math.max(0, total - closed - cancelled - pending);
  return { total, closed, cancelled, pending, open };
}

/**
 * Currency a trade's PnL is entered/shown in: the trading account's
 * currency wins (that is where the money lands); the symbol/trade
 * currency is only a fallback when no account is linked.
 */
export function pnlCurrency(trade, account, base = 'EUR') {
  return account?.currency || trade?.trading_account?.currency
    || trade?.account_currency || trade?.currency || base;
}
export const pnlCurrencyLabel = (trade, account, base) =>
  `Profit / loss (${pnlCurrency(trade, account, base)})`;

/** X-axis tick interval so labels never crowd/truncate: show ~maxTicks. */
export function chartTickInterval(count, maxTicks = 6) {
  const n = Number(count) || 0;
  if (n <= maxTicks) return 0;
  return Math.ceil(n / maxTicks) - 1;
}
/** Short axis date: '2026-12-15' -> '15 Dec'; month '2026-12' -> "Dec ’26". */
export function chartDateLabel(value) {
  if (!value) return '';
  const s = String(value).slice(0, 10);
  if (/^\d{4}-\d{2}$/.test(s)) {
    const [y, mo] = s.split('-').map(Number);
    return `${shortMonthName(new Date(y, mo - 1, 1))} ’${String(y).slice(2)}`;
  }
  const d = new Date(`${s}T00:00:00`);
  if (Number.isNaN(d.getTime())) return s;
  const day = new Intl.DateTimeFormat(getLocale(), { day: 'numeric' }).format(d);
  return `${day} ${shortMonthName(d)}`;
}
/** Equity-curve rows for NetAreaChart: keep real dates, not month slices. */
export function equityChartRows(curve = []) {
  return (Array.isArray(curve) ? curve : [])
    .filter((p) => p && typeof p === 'object').map((p) => ({
    date: p.date || p.month || '',
    label: chartDateLabel(p.date || p.month),
    tooltipLabel: p.date ? fmtDate(p.date) : monthLabel(p.month),
    net: Number(p.equity ?? p.cumulative_pnl ?? p.value ?? p.net ?? 0) || 0,
  }));
}

/* ------------------------------------------------------------------ */
/* v11.1 shared display helpers (pure, unit-tested)                    */
/* ------------------------------------------------------------------ */

const firstNum = (...vals) => {
  const v = vals.find((x) => x !== undefined && x !== null && x !== ''
    && Number.isFinite(Number(x)));
  return v === undefined ? undefined : Number(v);
};

/**
 * Planned/actual/difference for a report Budgets/Planning section.
 * The payload's `summary` is grouped ({limit|expense: {...},
 * target: {...}}) with no top-level planned/actual, which left the
 * summary cards showing "—" while detail rows were correct (v11.1).
 * Resolution order: explicit totals -> section planned/actual ->
 * grouped summary parts summed -> detail rows summed (planned_base
 * preferred; rows without a converted planned amount are excluded
 * from planned, never added 1:1). Returns undefined figures only
 * when there is genuinely nothing to sum.
 */
export function reportSectionTotals(section, rows = []) {
  const sec = section && !Array.isArray(section) ? section : {};
  const totals = sec.totals && typeof sec.totals === 'object' ? sec.totals : {};
  let planned = firstNum(totals.total_planned, totals.planned, totals.planned_amount,
    sec.total_planned, sec.planned, sec.planned_amount);
  let actual = firstNum(totals.total_actual, totals.actual, totals.actual_amount,
    sec.total_actual, sec.actual, sec.actual_amount);
  if (planned === undefined || actual === undefined) {
    const summary = sec.summary && typeof sec.summary === 'object' ? sec.summary : {};
    const parts = Object.values(summary)
      .filter((v) => v && typeof v === 'object' && !Array.isArray(v)
        && (v.planned != null || v.actual != null));
    if (parts.length) {
      if (planned === undefined) planned = parts.reduce((s, p) => s + (Number(p.planned) || 0), 0);
      if (actual === undefined) actual = parts.reduce((s, p) => s + (Number(p.actual) || 0), 0);
    }
  }
  if ((planned === undefined || actual === undefined) && rows.length) {
    if (planned === undefined) {
      const vals = rows.map((r) => firstNum(r?.planned_base, r?.planned, r?.planned_amount))
        .filter((v) => v !== undefined);
      // planned_amount is native currency: only trust it when the row
      // carries no planned_base field at all (legacy payloads).
      planned = rows.reduce((s, r) => s + (r && 'planned_base' in r
        ? (Number(r.planned_base) || 0)
        : (firstNum(r?.planned, r?.planned_amount) || 0)), 0);
      const anyConverted = rows.some((r) => r && (!('planned_base' in r)
        ? firstNum(r.planned, r.planned_amount) !== undefined
        : r.planned_base != null));
      if (!vals.length || !anyConverted) planned = anyConverted ? planned : undefined;
    }
    if (actual === undefined) {
      actual = rows.reduce((s, r) => s + (firstNum(r?.actual_amount, r?.actual) || 0), 0);
    }
  }
  const difference = firstNum(totals.difference, sec.difference)
    ?? (planned !== undefined && actual !== undefined ? actual - planned : undefined);
  return { planned, actual, difference };
}

/**
 * Subtype dropdown options without duplicate labels (v11.1): Fixed /
 * Variable exist under both Income and Saving, so an unfiltered list
 * showed each name twice with no way to tell them apart. Exact
 * duplicates (same id, or same name+type) collapse to one option;
 * same-name subtypes of different types are qualified with their
 * type ("Fixed (Income)" / "Fixed (Saving)").
 */
export function subtypeOptions(subtypes = [], types = []) {
  const typeName = (s) => s?.type_name
    || (types || []).find((t) => String(t.id) === String(s?.type_id))?.name || '';
  const seen = new Set();
  const deduped = [];
  for (const s of subtypes || []) {
    if (!s || s.id == null) continue;
    const key = `${s.id}|${String(s.name || '').toLowerCase()}|${s.type_id ?? ''}`;
    const nameType = `${String(s.name || '').toLowerCase()}|${s.type_id ?? ''}`;
    if (seen.has(key) || seen.has(nameType)) continue;
    seen.add(key); seen.add(nameType);
    deduped.push(s);
  }
  const nameCounts = new Map();
  for (const s of deduped) {
    const n = String(s.name || '').toLowerCase();
    nameCounts.set(n, (nameCounts.get(n) || 0) + 1);
  }
  return deduped.map((s) => ({
    ...s,
    label: nameCounts.get(String(s.name || '').toLowerCase()) > 1 && typeName(s)
      ? `${s.name} (${typeName(s)})` : String(s.name || ''),
  }));
}

/** Friendly per-section error-boundary copy (pure, testable). */
export function sectionErrorCopy(section) {
  const name = section ? String(section) : 'This section';
  return {
    title: `${name} hit a problem`,
    body: 'The rest of FinJournal OS is still working and your data is safe. '
      + 'The app already retried by itself — try again, or reload FinJournal OS.',
    retryLabel: 'Try again',
    reloadLabel: 'Reload FinJournal OS',
  };
}
