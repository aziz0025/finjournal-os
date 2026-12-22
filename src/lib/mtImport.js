/* FinJournal OS v13.17.5 — MetaTrader history import (pure helpers).
   Parses MT4/MT5 history exports (CSV/TSV/TXT, with or without a
   header) into UTC candles for the shared Market candle store.
   No React, no network: the Market page previews exactly what this
   returns and only sends it after the user confirms; the
   market-prices Edge Function re-validates every candle server-side.

   Accepted rows (delimiter comma, semicolon or tab):
     MT5 header   <DATE> <TIME> <OPEN> <HIGH> <LOW> <CLOSE>
                  <TICKVOL> <VOL> <SPREAD>          (tab or comma)
     MT4 header   Date,Time,Open,High,Low,Close,Volume
     Combined     DateTime,Open,High,Low,Close[,Volume]
                  (also <DATETIME>, Timestamp, ISO "2026-12-18T10:00")
     No header    2026.12.18,10:00,open,high,low,close[,volume]
                  2026.12.18,10:00:00,o,h,l,c,tickvol,vol,spread
                  2026.12.18,o,h,l,c[,volume]        (daily, 00:00)
                  2026.12.18 10:00,o,h,l,c[,volume]
   Dates: yyyy.mm.dd (MT default), yyyy-mm-dd, yyyy/mm/dd, and
   dd.mm.yyyy / dd/mm/yyyy. Times: HH:MM[:SS]. With a semicolon or
   tab delimiter, decimal commas (1,06887) are accepted too.
   MetaTrader server time is converted to UTC with the offset the
   user selects: utc = serverTime - offsetMinutes. Candles are
   floored to the timeframe bucket (UTC epoch-aligned, like the own
   snapshot candles), sorted, and de-duplicated by bucket — when a
   bucket repeats, the last row in the file wins and the repeat is
   counted in `duplicates`. Bad rows are never guessed: they are
   reported in `errors` with their 1-based line number. */

import {
  MARKET_TIMEFRAME_SECONDS, isMarketSymbol, isMarketTimeframe,
  isPlausibleMarketPrice, marketBucketStart,
} from './market.js';

/* Bounded import (a heavy M1 export once bloated market_candles
   past 100 MB). v13.15.0 retention is a rolling latest 300
   candles per symbol/timeframe, enforced here, in the Edge
   Function, and again in the database RPC. */
import { getNumberLocale } from './i18n.js';

export const MT_IMPORT_MAX_ROWS = 50_000;
export const MT_IMPORT_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MT_IMPORT_BATCH_SIZE = 2_000;
/** Rolling retention: exactly the latest 300 candles per
 *  timeframe are kept (M1 M5 M15 H1 H4 D1 alike); anything older
 *  in an import is pruned, never stored. */
export const MT_ROLLING_CANDLES = 300;
export const MT_IMPORT_SOURCE = 'metatrader_import';
const MAX_STORED_ERRORS = 50;
const MIN_YEAR = 2000;

/** Server-offset choices for the selector (minutes east of UTC).
 *  MetaTrader servers commonly run UTC+2 / UTC+3. */
export const MT_SERVER_OFFSETS = (() => {
  const offsets = [];
  for (let h = -12; h <= 14; h += 1) offsets.push(h * 60);
  for (const m of [-210, 210, 270, 330, 390, 570]) offsets.push(m);
  return offsets.sort((a, b) => a - b);
})();

export function formatServerOffset(offsetMinutes) {
  const sign = offsetMinutes < 0 ? '−' : '+';
  const abs = Math.abs(offsetMinutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

/* Market import is XAUUSD + EURUSD only; a file for any
   other symbol is not auto-detected and cannot be selected. */
const SYMBOL_ALIASES = [
  ['XAUUSD', ['XAUUSD', 'GOLD', 'XAU']],
  ['EURUSD', ['EURUSD']],
];
const TIMEFRAME_ALIASES = [
  ['M1', ['M1', 'PERIODM1', '1M', 'MIN1']],
  ['M5', ['M5', 'PERIODM5', '5M', 'MIN5']],
  ['M15', ['M15', 'PERIODM15', '15M', 'MIN15']],
  ['H1', ['H1', 'PERIODH1', '60M', '1H', 'MIN60']],
  ['H4', ['H4', 'PERIODH4', '240M', '4H', 'MIN240']],
  ['D1', ['D1', 'PERIODD1', '1440M', '1D', 'DAILY', 'MIN1440']],
];
/** Bare MT4 numeric suffixes: XAUUSD15.csv, EURUSD60, XAUUSD1440. */
const NUMERIC_TIMEFRAMES = { 1: 'M1', 5: 'M5', 15: 'M15', 60: 'H1', 240: 'H4', 1440: 'D1' };

/**
 * Best-effort symbol/timeframe from an export filename, e.g.
 * XAUUSD_M15_202601010000_202612312359.csv, EURUSD60.csv,
 * GOLD_M1.txt, EURUSD_H4.csv. Returns { symbol, timeframe } with
 * null for whatever was not recognised; the user can always
 * override both selects before confirming.
 */
export function detectMtFilename(filename) {
  const base = String(filename || '').split(/[\\/]/).pop() || '';
  const stem = base.replace(/\.[^.]*$/, '').toUpperCase();
  const compact = stem.replace(/[^A-Z0-9]/g, '');
  let symbol = null;
  let rest = compact;
  for (const [canonical, aliases] of SYMBOL_ALIASES) {
    const hit = aliases.find((alias) => compact.includes(alias));
    if (hit) {
      symbol = canonical;
      rest = compact.replace(hit, ' ');
      break;
    }
  }
  let timeframe = null;
  const separated = stem.split(/[^A-Z0-9]+/).filter(Boolean);
  // Exact separated token first (XAUUSD_M15), then compact contains
  // (PERIODM15) longest-alias-first so M15 never matches as M1.
  for (const [id, aliases] of TIMEFRAME_ALIASES) {
    if (aliases.some((alias) => separated.includes(alias))) { timeframe = id; break; }
  }
  if (!timeframe) {
    const byLength = TIMEFRAME_ALIASES
      .flatMap(([id, aliases]) => aliases.map((alias) => [alias, id]))
      .sort((a, b) => b[0].length - a[0].length);
    const hit = byLength.find(([alias]) => rest.includes(alias));
    if (hit) timeframe = hit[1];
  }
  if (!timeframe) {
    // Trailing bare number after the symbol: XAUUSD15, EURUSD1440.
    // Date stamps (20260101...) are 8+ digits and never match.
    const tail = rest.replace(/[^0-9]/g, ' ').split(/\s+/).filter(Boolean);
    for (const token of tail) {
      if (NUMERIC_TIMEFRAMES[token]) { timeframe = NUMERIC_TIMEFRAMES[token]; break; }
    }
  }
  return { symbol, timeframe };
}

function detectDelimiter(line) {
  const counts = { '\t': 0, ';': 0, ',': 0 };
  for (const ch of line) if (ch in counts) counts[ch] += 1;
  // Tab wins ties (MT5 TSV), then semicolon, then comma.
  if (counts['\t'] > 0 && counts['\t'] >= counts[';'] && counts['\t'] >= counts[',']) return '\t';
  if (counts[';'] > 0 && counts[';'] >= counts[',']) return ';';
  return ',';
}

const HEADER_ALIASES = {
  date: ['DATE', 'DAY'],
  time: ['TIME'],
  datetime: ['DATETIME', 'TIMESTAMP', 'DATEANDTIME', 'TIMEANDDATE'],
  open: ['OPEN', 'O'],
  high: ['HIGH', 'H'],
  low: ['LOW', 'L'],
  close: ['CLOSE', 'C'],
  volume: ['VOLUME', 'VOL', 'TICKVOL', 'TICKVOLUME', 'REALVOLUME', 'V'],
};

function headerMap(cells) {
  const map = {};
  cells.forEach((cell, index) => {
    const key = cell.replace(/[<>\s_-]/g, '').toUpperCase();
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      // First column for a field wins: MT5 <TICKVOL> before <VOL>.
      if (aliases.includes(key) && map[field] === undefined) map[field] = index;
    }
  });
  const hasOhlc = ['open', 'high', 'low', 'close'].every((f) => map[f] !== undefined);
  const hasWhen = map.datetime !== undefined || map.date !== undefined;
  return hasOhlc && hasWhen ? map : null;
}

/** Column layout for a headerless row, by cell count and shape. */
function positionalMap(cells) {
  const first = cells[0] || '';
  const combined = /[T ]\d{1,2}:\d{2}/.test(first) || /^\d{10,13}$/.test(first);
  if (combined) {
    if (cells.length >= 5) {
      return { datetime: 0, open: 1, high: 2, low: 3, close: 4, volume: cells.length > 5 ? 5 : undefined };
    }
    return null;
  }
  const secondIsTime = /^\d{1,2}:\d{2}(:\d{2})?$/.test(cells[1] || '');
  if (secondIsTime) {
    if (cells.length >= 6) {
      // date,time,o,h,l,c[,volume[,vol,spread]] — volume is the
      // first volume column (MT5 tick volume), spread is ignored.
      return { date: 0, time: 1, open: 2, high: 3, low: 4, close: 5, volume: cells.length > 6 ? 6 : undefined };
    }
    return null;
  }
  if (cells.length >= 5) {
    // Daily export without a time column: date,o,h,l,c[,volume].
    return { date: 0, open: 1, high: 2, low: 3, close: 4, volume: cells.length > 5 ? 5 : undefined };
  }
  return null;
}

/** Parse a date cell to [year, month, day] or null. Real calendar
 *  dates only (2026.02.30 is an error, never rolled over). */
function parseDateCell(value) {
  const text = String(value || '').trim();
  let m = text.match(/^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})$/);
  let year; let month; let day;
  if (m) { [, year, month, day] = m.map(Number); } else {
    m = text.match(/^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{4})$/);
    if (!m) return null;
    [, day, month, year] = m.map(Number);
  }
  if (year < MIN_YEAR || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1
    || probe.getUTCDate() !== day) return null;
  return [year, month, day];
}

function parseTimeCell(value) {
  const m = String(value || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const [hour, minute, second] = [Number(m[1]), Number(m[2]), Number(m[3] || 0)];
  if (hour > 23 || minute > 59 || second > 59) return null;
  return [hour, minute, second];
}

/** Server wall-clock ms (as if UTC) for a row, or null. */
function rowServerMs(cells, map) {
  if (map.datetime !== undefined) {
    const raw = String(cells[map.datetime] || '').trim();
    if (/^\d{10,13}$/.test(raw)) {
      const n = Number(raw);
      return raw.length <= 10 ? n * 1000 : n; // epoch s / ms, already UTC
    }
    const m = raw.match(/^(.+?)[T ](\d{1,2}:\d{2}(?::\d{2})?)(Z|[+-]\d{2}:?\d{2})?$/);
    if (m) {
      const date = parseDateCell(m[1]);
      const time = parseTimeCell(m[2]);
      if (!date || !time) return null;
      return Date.UTC(date[0], date[1] - 1, date[2], time[0], time[1], time[2]);
    }
    const dateOnly = parseDateCell(raw);
    return dateOnly ? Date.UTC(dateOnly[0], dateOnly[1] - 1, dateOnly[2]) : null;
  }
  const date = parseDateCell(cells[map.date]);
  if (!date) return null;
  let time = [0, 0, 0];
  if (map.time !== undefined) {
    time = parseTimeCell(cells[map.time]);
    if (!time) return null;
  }
  return Date.UTC(date[0], date[1] - 1, date[2], time[0], time[1], time[2]);
}

function parseNumberCell(value, delimiter) {
  let text = String(value ?? '').trim().replace(/\s/g, '');
  if (!text) return null;
  // Semicolon/tab exports from European terminals use decimal
  // commas; comma-delimited files keep the dot decimal.
  if (delimiter !== ',') text = text.replace(',', '.');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parse a whole MetaTrader export. Options: symbol, timeframe,
 * offsetMinutes (server offset east of UTC), nowMs (test seam).
 * Returns { candles, errors, errorCount, duplicates, totalRows,
 * delimiter, hasHeader, first, last } where candles are
 * { time, open, high, low, close, volume } in UTC, oldest first.
 */
export function parseMetaTraderHistory(text, {
  symbol, timeframe, offsetMinutes = 0, nowMs = Date.now(),
} = {}) {
  const result = {
    candles: [], errors: [], errorCount: 0, duplicates: 0,
    totalRows: 0, delimiter: ',', hasHeader: false, first: null, last: null,
  };
  if (!isMarketSymbol(symbol)) throw new Error(`Unknown symbol: ${symbol}`);
  if (!isMarketTimeframe(timeframe)) throw new Error(`Unknown timeframe: ${timeframe}`);
  if (!Number.isFinite(offsetMinutes) || Math.abs(offsetMinutes) > 14 * 60) {
    throw new Error(`Invalid server offset: ${offsetMinutes}`);
  }
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const firstContent = lines.find((line) => line.trim() !== '');
  if (firstContent === undefined) return result;
  result.delimiter = detectDelimiter(firstContent);

  let map = null;
  const byBucket = new Map();
  const fail = (line, reason, raw) => {
    result.errorCount += 1;
    if (result.errors.length < MAX_STORED_ERRORS) {
      result.errors.push({ line, reason, raw: String(raw).slice(0, 120) });
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    if (raw.trim() === '') continue;
    const cells = raw.split(result.delimiter).map((cell) => cell.trim());
    if (!map) {
      const header = headerMap(cells);
      if (header) { map = header; result.hasHeader = true; continue; }
      map = positionalMap(cells);
      if (!map) {
        result.totalRows += 1;
        fail(i + 1, 'Unrecognised row layout (expected Date/Time/Open/High/Low/Close)', raw);
        continue;
      }
    }
    result.totalRows += 1;
    if (result.totalRows > MT_IMPORT_MAX_ROWS) {
      fail(i + 1, `File has more than ${MT_IMPORT_MAX_ROWS.toLocaleString(getNumberLocale())} rows; split it and import in parts`, raw);
      break;
    }
    const serverMs = rowServerMs(cells, map);
    if (serverMs === null) { fail(i + 1, 'Invalid date/time', raw); continue; }
    const utcMs = serverMs - offsetMinutes * 60_000;
    const bucket = marketBucketStart(new Date(utcMs).toISOString(), timeframe);
    if (!bucket) { fail(i + 1, 'Invalid date/time', raw); continue; }
    if (Date.parse(bucket) > nowMs + 86_400_000) {
      fail(i + 1, 'Candle is in the future — check the server time offset', raw);
      continue;
    }
    const open = parseNumberCell(cells[map.open], result.delimiter);
    const high = parseNumberCell(cells[map.high], result.delimiter);
    const low = parseNumberCell(cells[map.low], result.delimiter);
    const close = parseNumberCell(cells[map.close], result.delimiter);
    if ([open, high, low, close].some((v) => v === null)) {
      fail(i + 1, 'Invalid OHLC number', raw); continue;
    }
    if (![open, high, low, close].every((v) => isPlausibleMarketPrice(symbol, v))) {
      fail(i + 1, `Price outside the sane range for ${symbol} — check the symbol`, raw);
      continue;
    }
    if (high < Math.max(open, close) || low > Math.min(open, close) || high < low) {
      fail(i + 1, 'High/Low do not bracket Open/Close', raw); continue;
    }
    let volume = null;
    if (map.volume !== undefined && cells[map.volume] !== undefined
      && cells[map.volume] !== '') {
      volume = parseNumberCell(cells[map.volume], result.delimiter);
      if (volume === null || volume < 0) {
        fail(i + 1, 'Invalid volume', raw); continue;
      }
    }
    if (byBucket.has(bucket)) result.duplicates += 1;
    // Last row for a bucket wins (a corrected re-export).
    byBucket.set(bucket, { time: bucket, open, high, low, close, volume });
  }

  result.candles = [...byBucket.values()]
    .sort((a, b) => (a.time < b.time ? -1 : 1));
  result.first = result.candles[0] || null;
  result.last = result.candles[result.candles.length - 1] || null;
  return result;
}

/**
 * Aggregate candles to a higher timeframe (UTC epoch-aligned
 * buckets): open = first, high = max, low = min, close = last,
 * volume = sum (null only when every source volume is null).
 * Returns [] when the target is not a whole multiple above the
 * source timeframe.
 */
export function aggregateMtCandles(candles, fromTimeframe, toTimeframe) {
  const from = MARKET_TIMEFRAME_SECONDS[fromTimeframe];
  const to = MARKET_TIMEFRAME_SECONDS[toTimeframe];
  if (!from || !to || to <= from || to % from !== 0) return [];
  const rows = [...(candles || [])]
    .filter((c) => c && Number.isFinite(Date.parse(c.time)))
    .sort((a, b) => (a.time < b.time ? -1 : 1));
  const byBucket = new Map();
  for (const candle of rows) {
    const bucket = marketBucketStart(candle.time, toTimeframe);
    if (!bucket) continue;
    const volume = candle.volume === null || candle.volume === undefined
      ? null : Number(candle.volume);
    const row = byBucket.get(bucket);
    if (!row) {
      byBucket.set(bucket, {
        time: bucket, open: Number(candle.open), high: Number(candle.high),
        low: Number(candle.low), close: Number(candle.close),
        volume: Number.isFinite(volume) ? volume : null, sourceCandles: 1,
      });
    } else {
      row.high = Math.max(row.high, Number(candle.high));
      row.low = Math.min(row.low, Number(candle.low));
      row.close = Number(candle.close);
      if (Number.isFinite(volume)) row.volume = (row.volume ?? 0) + volume;
      row.sourceCandles += 1;
    }
  }
  return [...byBucket.values()];
}

/** Higher timeframes an M1 import can also fill. */
export const MT_AGGREGATE_TIMEFRAMES = ['M5', 'M15', 'H1', 'H4', 'D1'];

/**
 * The exact batches a confirmed import sends: the file's own
 * timeframe first, then (M1 + aggregate only) each higher
 * timeframe aggregated from the whole file, so no batch boundary
 * can split a bucket. Each batch is chunked for the Edge limit.
 */
export function planMtImportBatches(candles, timeframe, { aggregate = false } = {}) {
  // Rolling latest 300 per timeframe: only the newest 300 candles
  // of each timeframe are ever sent (the server trims again).
  const latest = (rows) => [...(rows || [])]
    .sort((a, b) => String(a.time).localeCompare(String(b.time)))
    .slice(-MT_ROLLING_CANDLES);
  const groups = [{ timeframe, candles: latest(candles) }];
  if (aggregate && timeframe === 'M1') {
    for (const target of MT_AGGREGATE_TIMEFRAMES) {
      groups.push({
        timeframe: target,
        candles: latest(aggregateMtCandles(candles, 'M1', target)),
      });
    }
  }
  const batches = [];
  for (const group of groups) {
    for (let i = 0; i < group.candles.length; i += MT_IMPORT_BATCH_SIZE) {
      batches.push({
        timeframe: group.timeframe,
        candles: group.candles.slice(i, i + MT_IMPORT_BATCH_SIZE),
      });
    }
  }
  return batches;
}
