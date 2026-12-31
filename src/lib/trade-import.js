/* v14.25.0: read a trade history file (CSV, or the HTML report of
 * MetaTrader) into journal trades. Pure helpers, no network.
 *
 * Known files: cTrader history, MetaTrader 4/5 report, this app's own
 * "Trades CSV" and most broker exports. Columns are found by name, in
 * English, German or Persian, and can be chosen by hand. Nothing is
 * guessed silently: a row that cannot be read is listed with its line. */
import { normalizeSymbolName, zonedTimeToUtcISO } from './compute.js';
import { foldKey, splitCsv } from './statement-import.js';

/** [field, label, names]; the names in order of preference. */
const FIELDS = [
  ['instrument', 'Instrument', /symbol|instrument|item|market|pair|asset|instrumentname|symbolname|ابزار|نماد/],
  ['direction', 'Direction', /openingdirection|direction|type|side|action|tradeside|ordertype|richtung|eroeffnungsrichtung|typ|جهت/],
  ['opened_at', 'Opening time', /openingtime|opentime|opendate|openedat|openediso|opened|openingtimeutc|entrytime|entrydate|dateopen|timeopen|geoeffnetiso|geoeffnet|eroeffnungszeit|بازشدهiso|بازشده/],
  ['closed_at', 'Closing time', /closingtime|closetime|closedate|closedat|closediso|closed|closingtimeutc|exittime|exitdate|dateclose|timeclose|geschlosseniso|geschlossen|schlusszeit|بستهشدهiso|بستهشده/],
  ['entry_price', 'Entry price', /entryprice|openprice|openingprice|priceopen|entry|einstiegspreis|eroeffnungspreis|قیمتورود/],
  ['exit_price', 'Closing price', /closingprice|closeprice|exitprice|priceclose|exit|ausstiegspreis|schlusspreis|قیمتخروج/],
  ['lot_size', 'Lots', /closingquantity|quantity|lots|lot|lotsize|size|volume|closingvolume|volumelots|units|qty|volumen|lotgroesse|menge|اندازهلات/],
  ['profit_loss', 'Profit / loss', /grossprofitloss|bruttogewinnverlust|سودزیانناخالص|gross|grossprofit|profit|profitloss|pnl|pl|net|netprofit|netpnl|gewinn|gewinnverlust|ergebnis|netto|سودزیان/],
  ['commission', 'Commission', /commission|commissions|comm|kommission|provision|کمیسیون/],
  ['fee', 'Fee', /fee|fees|taxes|tax|gebuehr/],
  ['swap', 'Swap', /swap|swaps|rollover|سواپ/],
  ['stop_loss', 'Stop loss', /stoploss|sl|حدضرر/],
  ['take_profit', 'Take profit', /takeprofit|tp|حدسود/],
  ['currency', 'Currency', /currency|waehrung|ارز/],
  ['status', 'Status', /status|وضعیت/],
  ['order_type', 'Order type', /ordertype|ordertyp|نوعسفارش/],
  ['strategy', 'Strategy', /strategy|label|strategie|استراتژی/],
  ['emotions', 'Emotions', /emotions|emotionen|احساسات/],
  ['notes', 'Notes', /notes|note|comment|comments|notizen|kommentar|یادداشتها/],
];
export const IMPORT_FIELDS = FIELDS.map(([key, label]) => ({ key, label }));
export const REQUIRED_FIELDS = ['instrument', 'direction', 'entry_price', 'lot_size', 'profit_loss'];
const CURRENCY = /(?:^|[^A-Z])(USD|EUR|GBP|CHF|JPY|AUD|CAD|NZD|USC|USDT)(?:$|[^A-Z])/i;

/** Column name without case, spaces, "(UTC+1)" and account currency. */
const headerKey = (text) => {
  const plain = String(text ?? '').replace(/[\u200c\u2066-\u2069]/g, '')
    .replace(/\((?!iso)[^)]*\)/gi, ' ')
    .replace(/[_\s](?:usd|eur|gbp|chf|jpy|aud|cad|nzd|usc|usdt|utc|gmt)\s*$/i, ' ')
    .replace(/[€$£]/g, ' ');
  // foldKey keeps a-z only; Persian headers are compared as they are.
  return /[\u0600-\u06ff]/.test(plain)
    ? plain.toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, '') : foldKey(plain);
};
const NAMES = FIELDS.map(([key, , names]) => [key, names.source.split('|')]);

/** Rows of an HTML report (MetaTrader); hidden cells are left out. */
export function htmlRows(html) {
  const text = (cell) => cell.replace(/<[^>]*>/g, '').replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').trim();
  return [...String(html).matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((row, i) => ({
    line: i + 1,
    cells: [...row[1].matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)<\/t[dh]>/gi)]
      .filter((cell) => !/class\s*=\s*["']?hidden/i.test(cell[1])).map((cell) => text(cell[2])),
  }));
}

/** File text -> [{ line, cells }]. */
export function fileRows(text) {
  const source = String(text || '').replace(/^\ufeff/, '');
  if (/<table\b|<html\b/i.test(source.slice(0, 5000))) return htmlRows(source);
  const head = source.split(/\r?\n/, 60).join('\n').replace(/^sep=.*$/im, '');
  const best = [',', ';', '\t', '|'].map((d) => [d, head.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  return splitCsv(source, best);
}

/** Column of every known field in one header row. */
export function mapColumns(cells) {
  const keys = cells.map(headerKey);
  const columns = {};
  const taken = new Set();
  for (const [field, names] of NAMES) {
    for (const name of names) {
      const at = keys.findIndex((key, i) => key === name && !taken.has(i));
      if (at < 0) continue;
      columns[field] = at; taken.add(at); break;
    }
  }
  // MetaTrader: "Time … Time" and "Price … Price"; some brokers write
  // "Open … Close" for the two times.
  const pairs = [['opened_at', 'closed_at', ['time', 'zeit', 'open', 'date']],
    ['entry_price', 'exit_price', ['price', 'preis', 'kurs']]];
  for (const [first, second, names] of pairs) {
    const found = keys.map((key, i) => (names.includes(key) && !taken.has(i) ? i : -1)).filter((i) => i >= 0);
    if (columns[first] === undefined && found.length) { columns[first] = found[0]; taken.add(found.shift()); }
    const close = second === 'closed_at' ? keys.findIndex((k, i) => k === 'close' && !taken.has(i)) : -1;
    const next = close >= 0 ? close : found[0];
    if (columns[second] === undefined && next !== undefined) { columns[second] = next; taken.add(next); }
  }
  return columns;
}

const score = (columns) => REQUIRED_FIELDS.filter((f) => columns[f] !== undefined).length * 10
  + Object.keys(columns).length;

/**
 * Finds the table of trades in the file.
 * { rows, headerIndex, header, columns, format, hints }
 */
export function readTradeFile(text) {
  const rows = fileRows(text).filter((row) => row.cells.some((c) => String(c).trim()));
  let best = null;
  rows.slice(0, 400).forEach((row, index) => {
    if (row.cells.length < 4) return;
    const columns = mapColumns(row.cells);
    if (!best || score(columns) > best.score) best = { score: score(columns), columns, headerIndex: index };
  });
  // Nothing recognised: the first full row is the header, columns by hand.
  if (!best || best.score < 23) {
    const headerIndex = rows.findIndex((row) => row.cells.length >= 4);
    if (headerIndex < 0) return null;
    best = { columns: best?.headerIndex === headerIndex ? best.columns : {}, headerIndex };
  }
  const header = rows[best.headerIndex].cells.map((c) => String(c).trim());
  const keys = header.map(headerKey);
  const has = (...names) => names.every((name) => keys.includes(name));
  // Gross without its costs would hide them: then take the net column.
  if (best.columns.commission === undefined && keys[best.columns.profit_loss]?.startsWith('gross')) {
    const at = keys.findIndex((key) => /^net/.test(key));
    if (at >= 0) best.columns = { ...best.columns, profit_loss: at };
  }
  const format = has('deal') && !has('position') ? 'deals' : has('openingdirection') || has('closingquantity') ? 'ctrader'
    : keys.filter((k) => ['time', 'price', 'zeit', 'preis'].includes(k)).length >= 3
      || has('ticket', 'item') ? 'metatrader'
      : has('strategy', 'emotions') || has('strategie', 'emotionen') || has('استراتژی', 'احساسات') ? 'finjournal'
        : 'other';
  const times = [best.columns.opened_at, best.columns.closed_at]
    .map((i) => header[i] || '').join(' ');
  const offset = times.match(/(?:UTC|GMT)\s*([+-]\s*\d{1,2}(?::?\d{2})?)?/i);
  const money = [best.columns.profit_loss, best.columns.commission].map((i) => header[i] || '').join(' ');
  return {
    rows, headerIndex: best.headerIndex, header, columns: best.columns, format,
    hints: {
      offset: offset ? (offset[1] || '+0').replace(/\s/g, '') : null,
      currency: money.includes('€') ? 'EUR' : money.includes('£') ? 'GBP'
        : (money.replace(/_/g, ' ').match(CURRENCY)?.[1] || '').toUpperCase() || null,
    },
  };
}

/* ---- values ---- */

const plainNumber = (raw) => String(raw ?? '').replace(/[\u2066-\u2069\u200e\u200f']/g, '')
  .replace(/[−–]/g, '-').replace(/[\s\u00a0\u202f]/g, '')
  .replace(/lots?$/i, '').replace(/^[A-Z€$£]{1,4}(?=[-\d(])|(?<=[\d)])[A-Z€$£]{1,4}$/gi, '');
/** ',' when the file writes 1.234,56; else '.'. */
export function decimalSign(samples) {
  let comma = 0; let dot = 0;
  for (const raw of samples) {
    const s = plainNumber(raw);
    if (!/\d/.test(s)) continue;
    const c = s.lastIndexOf(','); const d = s.lastIndexOf('.');
    if (c >= 0 && d >= 0) { if (c > d) comma += 1; else dot += 1; continue; }
    if (c >= 0 && !/^-?\d{1,3}(,\d{3})+$/.test(s)) comma += 1;
    if (d >= 0 && !/^-?\d{1,3}(\.\d{3})+$/.test(s)) dot += 1;
  }
  return comma > dot ? ',' : '.';
}
export function parseTradeNumber(raw, decimal = '.') {
  let s = plainNumber(raw);
  if (!s || s === '-') return null;
  let sign = 1;
  if (/^\(.*\)$/.test(s)) { sign = -1; s = s.slice(1, -1); }
  // Thousands only in whole groups of three: 1,5 is never read as 15.
  const [whole, ...rest] = s.split(decimal);
  if (!/^[+-]?(\d*|\d{1,3}([.,]\d{3})+)$/.test(whole) || rest.length > 1) return NaN;
  s = [whole.replace(/[.,]/g, ''), ...rest].join('.');
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(s) ? sign * Number(s) : NaN;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_ALIAS = { mai: 'may', okt: 'oct', dez: 'dec', mae: 'mar', mrz: 'mar', maerz: 'mar' };
const TIME = '(?:[T ,]+(\\d{1,2}):(\\d{2})(?::(\\d{2})(?:[.,]\\d+)?)?\\s*([AaPp][Mm])?)?\\s*(Z|[+-]\\d{2}:?\\d{2})?$';
const YMD = new RegExp(`^(\\d{4})[-./](\\d{1,2})[-./](\\d{1,2})${TIME}`);
const DMY = new RegExp(`^(\\d{1,2})[-./ ]+(\\d{1,2}|[A-Za-zäöü]{3,9})[-./ ]+(\\d{4}|\\d{2})${TIME}`);

/** 'mdy' only when a slash date can be nothing else (e.g. 12/30/2026). */
export function dayOrder(samples) {
  let mdy = false; let dmy = false;
  for (const raw of samples) {
    const m = String(raw ?? '').trim().match(/^(\d{1,2})\/(\d{1,2})\/\d{2,4}/);
    if (!m) continue;
    if (Number(m[1]) > 12) dmy = true;
    if (Number(m[2]) > 12) mdy = true;
  }
  return { order: mdy && !dmy ? 'mdy' : 'dmy', certain: mdy !== dmy };
}
/** One date/time of the file -> { iso, dateOnly } (null = empty, false = unreadable). */
export function parseTradeTime(raw, { zone, order = 'dmy' }) {
  const s = String(raw ?? '').replace(/[\u2066-\u2069\u200e\u200f]/g, '').trim();
  if (!s || s === '-') return null;
  let m = s.match(YMD); let y; let mo; let d;
  if (m) [, y, mo, d] = m;
  else {
    m = s.match(DMY);
    if (!m) return false;
    [, d, mo, y] = m;
    if (/^\d/.test(mo)) {
      if (order === 'mdy' && s.includes('/')) [d, mo] = [mo, d];
    } else {
      const key = foldKey(mo);
      mo = MONTHS.indexOf(MONTH_ALIAS[key] || MONTH_ALIAS[key.slice(0, 3)] || key.slice(0, 3)) + 1;
    }
    if (String(y).length === 2) y = `20${y}`;
  }
  const [h0, min, sec, half, offset] = m.slice(4);
  let h = Number(h0 || 0);
  if (half) h = (h % 12) + (/p/i.test(half) ? 12 : 0);
  const two = (v) => String(v ?? 0).padStart(2, '0');
  const date = `${y}-${two(mo)}-${two(d)}`;
  const check = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== date
    || h > 23 || Number(min || 0) > 59) return false;
  const time = `${two(h)}:${two(min)}:${two(sec)}`;
  const fixed = offset || (/^[+-]\d/.test(zone || '') ? zone : null);
  let iso;
  if (fixed) {
    const o = fixed === 'Z' ? 'Z' : fixed.replace(/^([+-])(\d{1,2}):?(\d{2})?$/, (_, sg, a, b) => `${sg}${two(a)}:${b || '00'}`);
    iso = new Date(`${date}T${time}${o}`).toISOString();
  } else iso = zonedTimeToUtcISO(date, time, zone || 'UTC');
  return { iso: new Date(iso).toISOString(), dateOnly: h0 === undefined };
}

const DIRECTIONS = [
  ['buy', /^(buy|long|b$|kauf|kaufen|خرید)/i], ['sell', /^(sell|short|s$|verkauf|verkaufen|فروش)/i],
];
const NOT_TRADES = /^(balance|credit|deposit|withdraw|correction|bonus|einzahlung|auszahlung|saldo|guthaben)/i;
const STATUSES = { open: 'open', offen: 'open', closed: 'closed', geschlossen: 'closed',
  pending: 'pending', planned: 'pending', ausstehend: 'pending', cancelled: 'cancelled', canceled: 'cancelled', storniert: 'cancelled' };

/**
 * Every row under the header as { line, trade } | { line, error, raw }.
 * options: { columns, zone, order, currency, contractSizeOf }.
 */
export function readTrades(file, options) {
  const { columns, zone, order, currency } = options;
  const { header, headerIndex, format } = file;
  const body = [];
  for (const row of file.rows.slice(headerIndex + 1)) {
    const filled = row.cells.filter((c) => String(c).trim());
    // The next section of a MetaTrader report ("Orders", "Deals" …).
    if (format === 'metatrader' && filled.length === 1 && body.length) break;
    if (filled.length < 3) continue;
    body.push(row);
  }
  const cell = (row, field) => (columns[field] === undefined || columns[field] === '' ? ''
    : String(row.cells[columns[field]] ?? '').trim().replace(/^'(?=[=+\-@])/, ''));
  const numeric = ['entry_price', 'exit_price', 'lot_size', 'profit_loss', 'commission', 'fee', 'swap', 'stop_loss', 'take_profit'];
  const decimal = decimalSign(body.flatMap((row) => numeric.map((f) => cell(row, f))));
  const lotKey = headerKey(header[columns.lot_size] || '');
  const inUnits = lotKey === 'units' || (format === 'ctrader' && /volume/.test(lotKey));
  const net = /^(net|netto)/.test(headerKey(header[columns.profit_loss] || ''));
  const trades = []; const errors = []; let money = 0;
  for (const row of body) {
    const raw = row.cells.filter((c) => String(c).trim()).join(' · ').slice(0, 160);
    const bad = (message) => errors.push({ line: row.line, message, raw });
    const side = cell(row, 'direction');
    if (NOT_TRADES.test(side)) { money += 1; continue; }
    const direction = DIRECTIONS.find(([, re]) => re.test(side))?.[0];
    const instrument = cell(row, 'instrument');
    if (!direction) {
      // Totals and section titles have no direction and no symbol row.
      if (instrument && cell(row, 'entry_price')) bad('No buy or sell in this row.');
      continue;
    }
    if (!instrument) { bad('No instrument in this row.'); continue; }
    const typed = foldKey(`${cell(row, 'order_type')} ${side}`);
    const waiting = /limit|stop/.test(typed);
    if (waiting && format === 'metatrader') continue; // an order that never became a trade
    const n = {}; let unreadable = null;
    for (const field of numeric) {
      n[field] = parseTradeNumber(cell(row, field), decimal);
      if (Number.isNaN(n[field])) unreadable ||= header[columns[field]] || field;
    }
    if (unreadable) { bad(`The number in “${unreadable}” cannot be read.`); continue; }
    const opened = parseTradeTime(cell(row, 'opened_at'), { zone, order });
    const closed = parseTradeTime(cell(row, 'closed_at'), { zone, order });
    if (opened === false || closed === false) { bad('The date or time cannot be read.'); continue; }
    const wrote = STATUSES[foldKey(cell(row, 'status'))];
    const status = wrote || (closed || n.exit_price ? (waiting && !n.profit_loss ? 'cancelled' : 'closed') : 'open');
    if (!n.entry_price || n.entry_price < 0) { bad('No entry price in this row.'); continue; }
    if (!n.lot_size || n.lot_size < 0) { bad('No lot size in this row.'); continue; }
    if (status === 'closed' && n.profit_loss === null) { bad('No profit or loss in this row.'); continue; }
    if (!opened && !closed) { bad('No date in this row.'); continue; }
    if (opened && closed && closed.iso < opened.iso) { bad('It closes before it opens.'); continue; }
    const lots = inUnits ? n.lot_size / (options.contractSizeOf?.(instrument) || 100000) : n.lot_size;
    const kind = waiting ? (/limit/.test(typed) ? 'limit' : 'stop') : '';
    const cost = n.commission === null && n.fee === null ? null : (n.commission || 0) + (n.fee || 0);
    trades.push({ line: row.line, dateOnly: Boolean((opened || closed).dateOnly), noOpenTime: !opened, trade: {
      instrument, direction, order_type: kind ? `${direction}_${kind}` : direction, status,
      entry_price: n.entry_price, exit_price: status === 'closed' ? n.exit_price || null : null,
      stop_loss: n.stop_loss || null, take_profit: n.take_profit || null,
      lot_size: Number(lots.toFixed(6)),
      // A "Net" column already contains commission and swap.
      profit_loss: status === 'closed' ? n.profit_loss : null,
      open_profit_loss: status === 'open' ? n.profit_loss : null,
      commission: net ? null : cost, swap: net ? null : n.swap,
      currency: /^[A-Z]{3,5}$/i.test(cell(row, 'currency')) ? cell(row, 'currency').toUpperCase() : currency,
      opened_at: (opened || closed).iso, closed_at: status === 'closed' ? (closed || opened).iso : null,
      strategy: cell(row, 'strategy').slice(0, 255), emotions: cell(row, 'emotions').slice(0, 500),
      notes: cell(row, 'notes').slice(0, 5000),
      // Without a time of day the market session is unknown.
      ...((opened || closed).dateOnly ? { session_auto: false } : {}),
    } });
  }
  return { trades, errors, money };
}

/* ---- duplicates ---- */

const near = (a, b, tolerance) => Math.abs((Number(a) || 0) - (Number(b) || 0)) <= tolerance;
// A row of a file has the gross result in profit_loss, a journal trade
// the net one (v14.26.0).
const grossOf = (t) => Number(t.gross_profit_loss ?? t.profit_loss) || 0;
const netOf = (t) => grossOf(t) + (Number(t.commission) || 0) + (Number(t.swap) || 0);
const symbolKey = (t) => normalizeSymbolName(t.instrument);
/** The same trade: same symbol, side, lots and prices within a day (a
 *  different time zone does not hide it), or the same opening minute. */
export function isSameTrade(a, b) {
  if (symbolKey(a) !== symbolKey(b) || a.direction !== b.direction
    || !near(a.lot_size, b.lot_size, 1e-6)) return false;
  const price = Math.abs(Number(a.entry_price)) || 1;
  if (!near(a.entry_price, b.entry_price, price * 2e-5)) return false;
  const gap = (key) => Math.abs(Date.parse(a[key]) - Date.parse(b[key]));
  const apart = Math.min(...[gap('opened_at'), gap('closed_at')].filter(Number.isFinite));
  if (!(apart <= 26 * 3600e3)) return false;
  if (a.status !== b.status) return apart < 60e3;
  if (a.status !== 'closed') return apart < 60e3;
  if (a.exit_price && b.exit_price && !near(a.exit_price, b.exit_price, price * 2e-5)) return false;
  return near(netOf(a), netOf(b), 0.011) || (apart < 60e3 && near(grossOf(a), grossOf(b), 0.011));
}
/** true per row that is already in the journal; one journal trade
 *  explains one row only, so two equal partial closes both count. */
export function findDuplicates(trades, existing) {
  const bySymbol = new Map();
  for (const t of existing) {
    const key = symbolKey(t);
    if (!bySymbol.has(key)) bySymbol.set(key, []);
    bySymbol.get(key).push(t);
  }
  return trades.map((trade) => {
    const list = bySymbol.get(symbolKey(trade)) || [];
    const at = list.findIndex((t) => isSameTrade(trade, t));
    if (at < 0) return false;
    list.splice(at, 1);
    return true;
  });
}
