/**
 * numeric.js — one numeric parsing / sanitising rule for the whole app (v9.2).
 *
 * Why: iOS `inputMode="decimal"` shows a simple pad with a decimal
 * separator but NO minus sign, and in many locales that separator is a
 * comma ("1,5"). All numeric fields are therefore type="text" with
 * inputMode decimal/numeric (see NumericInput in components/ui.jsx;
 * signed fields get a ± toggle button), and every value is parsed here
 * so "1,5", "1.5", "1.234,56", "1,234.56", "-45" and "−45" all submit
 * as the same JavaScript number.
 */

/**
 * Parse a user-typed / stored numeric value.
 * Returns a finite number, or `fallback` (default NaN) when the value
 * is empty or not numeric. Numbers pass through unchanged.
 *
 * Separator rules:
 *  - both '.' and ',' present: the LAST one is the decimal separator,
 *    the other is a thousands separator ("1.234,56" and "1,234.56"
 *    both -> 1234.56);
 *  - only ',': decimal comma, unless it groups thousands exactly
 *    ("1,234,567" -> 1234567; a single "1,234" is read as 1.234,
 *    the decimal-comma reading — amounts typed on a decimal pad);
 *  - spaces / narrow spaces are thousands separators and are dropped;
 *  - a leading '+' is accepted, '−' (U+2212) counts as '-'.
 */
export function parseNumber(value, fallback = NaN) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (value === null || value === undefined) return fallback;
  let s = String(value).trim().replace(/−/g, '-').replace(/[\s  ']/g, '');
  if (!s || s === '-' || s === '+' || s === '.' || s === ',') return fallback;
  const hasDot = s.includes('.');
  const hasComma = s.includes(',');
  if (hasDot && hasComma) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  } else if (hasComma) {
    // Repeated comma groups of three = thousands separators.
    s = /^-?\d{1,3}(,\d{3})+$/.test(s) && (s.match(/,/g) || []).length > 1
      ? s.replace(/,/g, '')
      : s.replace(',', '.');
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : fallback;
}

/** parseNumber, but empty/invalid becomes null (API payloads). */
export const numOrNull = (value) => {
  if (value === '' || value === null || value === undefined) return null;
  const n = parseNumber(value);
  return Number.isFinite(n) ? n : null;
};

/**
 * Clean a raw keystroke/paste value for a numeric field, live:
 * keeps digits, one decimal separator (comma normalised to a dot
 * immediately, so the field always shows what will be submitted) and
 * a leading '-'. The minus is preserved even in unsigned fields
 * (v10.3): silently dropping it turned -50 into +50; keeping it lets
 * submit validation explain that the amount must be greater than zero
 * and the Direction carries the sign. `integer` drops the separator.
 * Intermediate states ("-", "1.", ".5") are preserved while typing.
 */
export function sanitizeNumericInput(raw, { signed = false, integer = false } = {}) {
  const original = String(raw ?? '');
  // A pasted grouped value ("1.234,56" / "1,234.56") is complete, not
  // mid-typing: parse it properly instead of mangling its separators.
  if ((original.includes('.') && original.includes(','))
    || (original.match(/,/g) || []).length > 1) {
    const parsed = parseNumber(original);
    if (Number.isFinite(parsed)) {
      const v = integer ? Math.trunc(parsed) : parsed;
      return String(v);
    }
  }
  let s = original.replace(/−/g, '-').replace(/,/g, '.');
  const negative = s.trimStart().startsWith('-');
  s = s.replace(/[^0-9.]/g, '');
  if (integer) {
    s = s.replace(/\./g, '');
  } else {
    const firstDot = s.indexOf('.');
    if (firstDot !== -1) {
      s = s.slice(0, firstDot + 1) + s.slice(firstDot + 1).replace(/\./g, '');
    }
  }
  return (negative ? '-' : '') + s;
}

/** Toggle the sign of a numeric field value ("45" <-> "-45", "" -> "-"). */
export function toggleSign(value) {
  const s = String(value ?? '');
  return s.startsWith('-') ? s.slice(1) : `-${s}`;
}

/** Compact display for computed values: 50 -> "50", 12.5 -> "12.5". */
export function formatNumericInput(value, maxDecimals = 2) {
  const n = parseNumber(value);
  if (!Number.isFinite(n)) return '';
  const f = 10 ** maxDecimals;
  return String(Math.round(n * f) / f);
}
