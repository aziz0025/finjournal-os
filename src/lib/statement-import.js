/**
 * Bank statement import (v13.6.0, robot CSV v13.7.2) — pure parsing/classification helpers.
 *
 * Supported: VR Bank (Volksbank/Raiffeisen), N26 and Revolut German
 * statement layouts, as PDF text lines (extracted with pdf.js, see
 * statement-pdf.js) and as CSV exports, plus a generic CSV fallback.
 *
 * Money rule: amounts are handled as integer cents end to end. The
 * amount parser is strict — German 1.234,56, English 1,234.56,
 * -45,67, 45,67- (trailing minus), 45,67 S (Soll = out) and
 * 45,67 H (Haben = in) are accepted; anything ambiguous (1.234 or
 * 1,234 alone, bad thousands grouping, three decimal places, a sign
 * combined with S/H, …) is a per-row error, never a guess. A row
 * whose sign cannot be determined from the statement itself (explicit
 * sign, S/H, or the Soll/Haben / Money out/in column position) is
 * likewise an error row, not silently income or expense.
 */

export const STATEMENT_BANKS = [
  { id: 'auto', label: 'Auto-detect bank' },
  { id: 'vrbank', label: 'VR Bank (Volksbank / Raiffeisen)' },
  { id: 'n26', label: 'N26' },
  { id: 'revolut', label: 'Revolut' },
  { id: 'generic', label: 'Generic CSV / statement' },
];
export const bankLabel = (id) => {
  if (id === 'robot') return 'FinJournal Bank Tool (robot CSV)';
  if (id === 'robot-transactions') return 'FinJournal Bank Tool transactions.csv';
  if (id === 'robot-transfers') return 'FinJournal Bank Tool transfers.csv';
  return STATEMENT_BANKS.find((b) => b.id === id)?.label || 'Bank statement';
};
/** Short display label for a bank id (VR Bank, not the long selector label). */
export const bankShortLabel = (id) => ({ vrbank: 'VR Bank', n26: 'N26', revolut: 'Revolut' }[id] || bankLabel(id));

const normText = (v) => String(v ?? '')
  .replace(/[−–—]/g, '-')
  .replace(/ /g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

/** Lowercase, fold German diacritics, drop everything non-alphanumeric. */
export const foldKey = (v) => String(v ?? '')
  .toLowerCase()
  .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
  .replace(/ß/g, 'ss')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '');

/* ------------------------------------------------------------------ */
/* Strict amount parsing -> integer cents                              */
/* ------------------------------------------------------------------ */

const CURRENCY_TOKEN = /^(?:€|\$|£|EUR|USD|GBP|CHF)\s*/i;
const CURRENCY_TOKEN_END = /\s*(?:€|\$|£|EUR|USD|GBP|CHF)$/i;

/**
 * Parse one amount exactly as printed. Returns
 * { cents, explicitSign: boolean, currency: string|null } or
 * { error: string }. `explicitSign` is false for a bare unsigned
 * amount — the caller must then know the sign from a column (Soll/
 * Haben, Money out/in) or a bank convention, otherwise it is an error.
 */
export function parseAmountToCents(raw) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return { error: 'Amount is not a number.' };
    const cents = Math.round(raw * 100);
    if (Math.abs(raw * 100 - cents) > 1e-6) {
      return { error: `Amount "${raw}" has more than two decimal places.` };
    }
    return { cents, explicitSign: raw < 0, currency: null };
  }
  let s = normText(raw);
  if (!s) return { error: 'Amount is empty.' };
  let currency = null;
  const takeCurrency = () => {
    const m = s.match(/€|\$|£|\b(?:EUR|USD|GBP|CHF)\b/i);
    if (m) {
      currency = { '€': 'EUR', $: 'USD', '£': 'GBP' }[m[0]] || m[0].toUpperCase();
    }
    s = s.replace(CURRENCY_TOKEN, '').replace(CURRENCY_TOKEN_END, '').trim();
  };
  takeCurrency();

  let sign = null; // -1 | +1 once the statement itself says so
  // Soll / Haben marker: "45,67 S", "S 45,67", "45,67 H".
  let m = s.match(/^([SH])\s+(.+)$/) || s.match(/^(.+?)\s*([SH])$/);
  if (m && /[\d]/.test(m[2] === 'S' || m[2] === 'H' ? m[1] : m[2])) {
    const letter = (m[1] === 'S' || m[1] === 'H') ? m[1] : m[2];
    const rest = (m[1] === 'S' || m[1] === 'H') ? m[2] : m[1];
    if (/^[+-]/.test(rest.trim()) || /[+-]$/.test(rest.trim())) {
      return { error: `Amount "${raw}" has both a sign and an S/H marker — ambiguous.` };
    }
    sign = letter === 'S' ? -1 : 1;
    s = rest.trim();
    takeCurrency();
  }
  // Accounting parentheses: (45,67) = money out.
  if (/^\(.*\)$/.test(s)) {
    if (sign !== null) return { error: `Amount "${raw}" has conflicting sign markers.` };
    sign = -1;
    s = s.slice(1, -1).trim();
    takeCurrency();
  }
  // Leading / trailing sign (45,67- is the classic VR Bank form).
  const lead = s.match(/^([+-])\s*(.+)$/);
  const trail = s.match(/^(.+?)\s*([+-])$/);
  if (lead && trail && lead[2].trim() !== s) {
    return { error: `Amount "${raw}" has two signs — ambiguous.` };
  }
  if (lead) {
    if (sign !== null) return { error: `Amount "${raw}" has conflicting sign markers.` };
    sign = lead[1] === '-' ? -1 : 1;
    s = lead[2].trim();
    takeCurrency();
  } else if (trail && /\d/.test(trail[1])) {
    if (sign !== null) return { error: `Amount "${raw}" has conflicting sign markers.` };
    sign = trail[2] === '-' ? -1 : 1;
    s = trail[1].trim();
    takeCurrency();
  }
  if (!s || /[^\d., ]/.test(s)) {
    return { error: `Amount "${raw}" could not be read exactly.` };
  }
  // Space as thousands separator only in strict 1 234 567 grouping.
  if (s.includes(' ')) {
    if (!/^\d{1,3}( \d{3})+([.,]\d{1,2})?$/.test(s)) {
      return { error: `Amount "${raw}" has unclear digit grouping.` };
    }
    s = s.replace(/ /g, '');
  }
  const ambiguous = () => ({
    error: `Amount "${raw}" is ambiguous (thousands or decimal separator?) — not guessed.`,
  });
  let cents = null;
  const toCents = (intPart, fracPart = '') =>
    Number(intPart) * 100 + Number((fracPart + '00').slice(0, 2));
  if (/^\d+$/.test(s)) {
    cents = toCents(s);
  } else if (/^\d{1,3}([.]\d{3})+,\d{1,2}$/.test(s)) { // 1.234,56
    const [i, f] = s.split(',');
    cents = toCents(i.replace(/\./g, ''), f);
  } else if (/^\d{1,3}([,]\d{3})+\.\d{1,2}$/.test(s)) { // 1,234.56
    const [i, f] = s.split('.');
    cents = toCents(i.replace(/,/g, ''), f);
  } else if (/^\d+,\d{1,2}$/.test(s)) { // 1234,56
    const [i, f] = s.split(',');
    cents = toCents(i, f);
  } else if (/^\d+\.\d{1,2}$/.test(s)) { // 1234.56
    const [i, f] = s.split('.');
    cents = toCents(i, f);
  } else if (/^\d{1,3}([.]\d{3}){2,}$/.test(s)) { // 1.234.567
    cents = toCents(s.replace(/\./g, ''));
  } else if (/^\d{1,3}([,]\d{3}){2,}$/.test(s)) { // 1,234,567
    cents = toCents(s.replace(/,/g, ''));
  } else if (/^\d{1,3}[.,]\d{3}$/.test(s)) { // 1.234 / 1,234 alone
    return ambiguous();
  } else {
    return { error: `Amount "${raw}" could not be read exactly.` };
  }
  if (!Number.isSafeInteger(cents)) {
    return { error: `Amount "${raw}" is too large to read exactly.` };
  }
  return {
    cents: sign === null ? cents : sign * cents,
    explicitSign: sign !== null,
    currency,
  };
}

/* ------------------------------------------------------------------ */
/* Dates                                                               */
/* ------------------------------------------------------------------ */

const MONTHS = {
  jan: 1, januar: 1, january: 1, feb: 2, februar: 2, february: 2,
  mrz: 3, maer: 3, maerz: 3, marz: 3, mar: 3, march: 3, apr: 4, april: 4,
  mai: 5, may: 5, jun: 6, juni: 6, june: 6, jul: 7, juli: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9,
  okt: 10, oktober: 10, oct: 10, october: 10,
  nov: 11, november: 11, dez: 12, dezember: 12, dec: 12, december: 12,
};
const monthOf = (name) => MONTHS[foldKey(name)] || null;

const isoIfValid = (y, mo, d) => {
  y = Number(y); mo = Number(mo); d = Number(d);
  if (!(y >= 1990 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

/**
 * Parse a statement date to ISO yyyy-mm-dd, or null. Accepts
 * dd.mm.yyyy, dd/mm/yyyy, dd-mm-yyyy, dd.mm.yy, yyyy-mm-dd (with an
 * optional time), "02. Jan 2025" / "2 Jan 2025" / "Jan 2, 2025"
 * (German and English month names), and dd.mm. when a statement
 * period/year is supplied via { periodStart, periodEnd, defaultYear }.
 */
export function parseStatementDate(raw, opts = {}) {
  const s = normText(raw);
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?$/);
  if (m) return isoIfValid(m[1], m[2], m[3]);
  m = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (m) return isoIfValid(m[1], m[2], m[3]);
  m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?$/);
  if (m) return isoIfValid(m[3], m[2], m[1]);
  m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2})$/);
  if (m) return isoIfValid(2000 + Number(m[3]), m[2], m[1]);
  // dd/mmm/yyyy, dd-mmm-yyyy, dd.mmm.yyyy, dd mmm yyyy (robot CSVs
  // print e.g. 23/Jul/2025) and the mmm/dd/yyyy mirror.
  m = s.match(/^(\d{1,2})[/.\- ]([A-Za-zÄÖÜäöü]+)\.?[/.\- ](\d{4})$/);
  if (m && monthOf(m[2])) return isoIfValid(m[3], monthOf(m[2]), m[1]);
  m = s.match(/^([A-Za-zÄÖÜäöü]+)\.?[/.\- ](\d{1,2})[/.\- ](\d{4})$/);
  if (m && monthOf(m[1])) return isoIfValid(m[3], monthOf(m[1]), m[2]);
  m = s.match(/^(\d{1,2})[/.\-]([A-Za-zÄÖÜäöü]+)\.?[/.\-](\d{2})$/);
  if (m && monthOf(m[2])) return isoIfValid(2000 + Number(m[3]), monthOf(m[2]), m[1]);
  m = s.match(/^(\d{1,2})\.?\s+([A-Za-zÄÖÜäöü]+)\.?\s+(\d{4})$/);
  if (m && monthOf(m[2])) return isoIfValid(m[3], monthOf(m[2]), m[1]);
  m = s.match(/^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m && monthOf(m[1])) return isoIfValid(m[3], monthOf(m[1]), m[2]);
  m = s.match(/^(\d{1,2})[./](\d{1,2})\.?$/); // dd.mm. — year from statement
  if (m) {
    const years = [];
    if (opts.periodStart) years.push(Number(opts.periodStart.slice(0, 4)));
    if (opts.periodEnd) years.push(Number(opts.periodEnd.slice(0, 4)));
    if (opts.defaultYear) years.push(Number(opts.defaultYear));
    for (const y of [...new Set(years)]) {
      const iso = isoIfValid(y, m[2], m[1]);
      if (!iso) continue;
      if (opts.periodStart && opts.periodEnd
        && (iso < opts.periodStart || iso > opts.periodEnd)) continue;
      return iso;
    }
    return null;
  }
  return null;
}

/** Find a statement period / year in header text (for dd.mm. rows). */
export function statementPeriodOf(text) {
  const s = String(text || '');
  const full = [...s.matchAll(/(\d{1,2})\.(\d{1,2})\.(\d{4})/g)]
    .map((m) => isoIfValid(m[3], m[2], m[1])).filter(Boolean);
  const period = s.match(
    /(\d{1,2}\.\d{1,2}\.\d{4})\s*(?:bis|-|–|to|until)\s*(\d{1,2}\.\d{1,2}\.\d{4})/i);
  if (period) {
    return {
      periodStart: parseStatementDate(period[1]),
      periodEnd: parseStatementDate(period[2]),
      defaultYear: Number(period[2].slice(-4)),
    };
  }
  const years = full.map((d) => Number(d.slice(0, 4)));
  const counts = new Map();
  years.forEach((y) => counts.set(y, (counts.get(y) || 0) + 1));
  const defaultYear = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  return { periodStart: null, periodEnd: null, defaultYear };
}

/* ------------------------------------------------------------------ */
/* Bank detection                                                      */
/* ------------------------------------------------------------------ */

export function detectBank(text) {
  const s = String(text || '').toLowerCase();
  // Structural fingerprints first: a booking description
  // can mention another bank ("Überweisung eigenes Konto N26" on a
  // VR Bank statement, "VR Bank" as counterparty on an N26
  // statement) and must not misidentify the file's own bank.
  if (/bezeichnung auftragskonto|name zahlungsbeteiligter|saldo nach buchung/.test(s)) {
    return 'vrbank';
  }
  if (/empf(ä|ae)nger/.test(s) && /verwendungszweck/.test(s) && /transaktionstyp/.test(s)) {
    return 'n26';
  }
  if (/started date/.test(s) && /completed date/.test(s)) return 'revolut';
  if (/money out/.test(s) && /money in/.test(s)) return 'revolut';
  if (/kontoauszug/.test(s) && /buchungstag/.test(s) && /wertstellung|valuta/.test(s)) {
    return 'vrbank';
  }
  // Bank name in the statement header area (first lines), before
  // any booking text can mention a counterparty bank.
  const head = s.slice(0, 1200);
  if (/revolut/.test(head)) return 'revolut';
  if (/\bn26\b|n26 bank/.test(head)) return 'n26';
  if (/volksbank|raiffeisen|vr[ -]?bank|vr[ -]?banking/.test(head)) return 'vrbank';
  // Last resort: a bank name anywhere in the file.
  if (/revolut/.test(s)) return 'revolut';
  if (/\bn26\b|n26 bank/.test(s)) return 'n26';
  if (/volksbank|raiffeisen|vr[ -]?bank|vr[ -]?banking/.test(s)) return 'vrbank';
  return 'generic';
}

/* ------------------------------------------------------------------ */
/* Opening / closing balances                                          */
/* ------------------------------------------------------------------ */

const OPENING_LABELS = [
  'anfangssaldo', 'anfangskontostand', 'alter kontostand', 'saldo alt',
  'opening balance', 'balance brought forward', 'kontostand alt',
  'anfangsbestand', 'vortrag',
];
const CLOSING_LABELS = [
  'endsaldo', 'endkontostand', 'neuer kontostand', 'saldo neu',
  'closing balance', 'balance carried forward', 'kontostand neu',
  'schlussbestand', 'endsaldo',
];

const AMOUNT_TOKEN_RE = /[+-]?\s*(?:€|\$|£|EUR|USD|GBP|CHF)?\s*(?:\d{1,3}(?:[., ]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?:\s*(?:€|\$|£|EUR|USD|GBP|CHF))?\s*(?:[-+]|[SH](?![A-Za-z]))?/g;

/** Amount tokens in a line, dates/IBANs/long references masked out. */
export function amountTokensIn(line) {
  const text = normText(line);
  const masked = text
    .replace(/\b\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b/g, (x) => ' '.repeat(x.length))
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, (x) => ' '.repeat(x.length))
    .replace(/\b[A-Z]{2}\d{2}(?:[ ]?\d{4}){2,}(?:[ ]?\d{1,3})?\b/g,
      (x) => ' '.repeat(x.length))
    .replace(/\b\d{6,}\b/g, (x) => ' '.repeat(x.length))
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, (x) => ' '.repeat(x.length));
  const out = [];
  for (const m of masked.matchAll(AMOUNT_TOKEN_RE)) {
    let raw = m[0].trim();
    let index = m.index + (m[0].length - m[0].trimStart().length);
    // "Nr:801 123,45 S": a reference number glued to the amount by a
    // colon/letter must not merge with it into a space-grouped
    // 801123,45. The real amount is the last group before the
    // decimal separator. (A genuine space-grouped amount follows a
    // space or line start, never a glued reference.)
    const before = masked.slice(0, index).slice(-1);
    if (/[:A-Za-z0-9]/.test(before) && /^\d{1,3}( \d{3})+[.,]\d{1,2}/.test(raw)) {
      const stripped = raw.replace(/^\d{1,3}(?= \d{3}[.,]\d{1,2})/, '').trimStart();
      index += raw.length - stripped.length;
      raw = stripped;
    }
    // A bare integer inside a description (house number, year, …) is
    // not an amount: require a decimal separator, a sign, S/H or a
    // currency marker.
    if (!/[.,]/.test(raw) && !/[-+€$£]/.test(raw) && !/\b(?:EUR|USD|GBP|CHF)\b/i.test(raw)
      && !/\s[SH]$/.test(raw)) continue;
    if (/^\d{4}$/.test(raw)) continue; // a year
    out.push({ raw, index, end: index + raw.length });
  }
  return out;
}

/** Opening/closing balance printed on one line, or null. */
export function balanceFromLine(line) {
  const s = normText(line);
  const low = s.toLowerCase();
  const kind = OPENING_LABELS.some((l) => low.includes(l)) ? 'opening'
    : CLOSING_LABELS.some((l) => low.includes(l)) ? 'closing' : null;
  if (!kind) return null;
  const tokens = amountTokensIn(s);
  if (!tokens.length) return null;
  const parsed = parseAmountToCents(tokens[tokens.length - 1].raw);
  if (parsed.error) return { kind, error: parsed.error };
  // An unsigned printed balance is a credit (Haben) balance; a debit
  // balance is always marked S / trailing minus by these banks.
  return { kind, cents: parsed.cents, currency: parsed.currency };
}

/* ------------------------------------------------------------------ */
/* CSV                                                                 */
/* ------------------------------------------------------------------ */

/** Decode statement bytes: UTF-16 BOM, strict UTF-8, else Windows-1252. */
export function decodeStatementBytes(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes);
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Split CSV text honouring quoted fields (incl. embedded newlines). */
export function splitCsv(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  const src = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else {
        if (c === '\n') line += 1;
        field += c;
      }
    } else if (c === '"' && field === '') {
      quoted = true;
    } else if (c === delimiter) {
      row.push(field); field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      rows.push({ cells: row, line: rowLine });
      row = []; line += 1; rowLine = line;
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push({ cells: row, line: rowLine });
  }
  return rows;
}


/* ------------------------------------------------------------------ */
/* FinJournal Bank Tool ("robot") CSVs (v13.7.2)                       */
/*                                                                     */
/* The user's own Python robot reads all three banks' statements and */
/* writes output/transactions.csv (real income/expense, internal     */
/* transfers already separated out) and output/transfers.csv. These  */
/* files carry their own bank/account/type/subtype/category per row, */
/* so they are detected by exact header signature BEFORE any bank /  */
/* generic detection — a Revolut row must never be read as an N26    */
/* statement just because that account was selected in the dialog.   */
/* ------------------------------------------------------------------ */

export const ROBOT_TRANSACTION_HEADERS = [
  'date', 'date_iso', 'bank', 'account', 'amount', 'signed_amount',
  'currency', 'direction', 'type', 'subtype', 'category', 'description',
  'source_file',
];
export const ROBOT_TRANSFER_HEADERS = [
  'date', 'date_iso', 'to_date', 'to_date_iso', 'from_bank', 'from_account',
  'to_bank', 'to_account', 'amount', 'currency', 'description',
  'confidence', 'reason', 'source_files',
];

/** Bank id for a robot bank value / account name, or null. */
export function bankIdOf(value) {
  const s = String(value ?? '').toLowerCase();
  const found = [];
  if (/revolut/.test(s)) found.push('revolut');
  if (/\bn26\b/.test(s)) found.push('n26');
  if (/volksbank|raiffeisen|vr[ -]?bank|vrbank/.test(s)) found.push('vrbank');
  // A name naming two banks ("Revolut / N26") is not a clear match.
  return found.length === 1 ? found[0] : null;
}

/**
 * The bank an account clearly belongs to, from its NAME only
 * ("N26", "Revolut main", "VR Bank Giro", "Volksbank …"), or null
 * when the name says nothing clear. Notes are deliberately not used
 * here: a note mentioning another bank must not block an import.
 */
export const accountBankId = (account) => bankIdOf(account?.name);

/**
 * If `account` clearly belongs to a different bank than `bankId`,
 * return that other bank id (the import must be BLOCKED, e.g.
 * Revolut rows mapped to an account named "N26"); otherwise null.
 */
export function accountBankMismatch(account, bankId) {
  const own = accountBankId(account);
  return own && bankId && own !== bankId ? own : null;
}

const last4Of = (hint) => {
  const digits = String(hint ?? '').replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : null;
};

/**
 * Suggest the account for one robot bank: an account whose name
 * matches the bank (VR Bank/Volksbank/Raiffeisen, Revolut, N26),
 * narrowed by the robot account hint's last 4 digits appearing in
 * the account name or notes (e.g. hint "Revolut …5448"). Returns
 * null when nothing matches clearly — the user then chooses, and
 * import stays disabled until every included bank is mapped.
 */
export function suggestAccountForBank(accounts, bankId, accountHint) {
  const list = accounts || [];
  const hints = (Array.isArray(accountHint) ? accountHint : [accountHint])
    .map(last4Of).filter(Boolean);
  const hintMatch = (a) => hints.length > 0 && hints.some((last4) =>
    String(a?.name || '').includes(last4)
    || String(a?.notes || '').includes(last4));
  const bankMatches = list.filter((a) => accountBankId(a) === bankId);
  const hintedBank = bankMatches.filter(hintMatch);
  if (hintedBank.length === 1) return hintedBank[0];
  if (hintedBank.length > 1) return hintedBank[0];
  if (bankMatches.length === 1) return bankMatches[0];
  if (bankMatches.length > 1) return null; // ambiguous: user chooses
  // No bank-named account: a unique last-4 hint match (name/notes)
  // whose name does not clearly belong to another bank still counts.
  const hinted = list.filter((a) => hintMatch(a) && !accountBankMismatch(a, bankId));
  return hinted.length === 1 ? hinted[0] : null;
}

/** Group robot transaction rows by bank, in first-seen order. */
export function robotBankGroups(rows) {
  const groups = new Map();
  for (const row of rows || []) {
    if (!groups.has(row.bankId)) {
      groups.set(row.bankId, {
        bankId: row.bankId,
        bankLabel: row.bankLabel || bankShortLabel(row.bankId),
        rows: [], hints: [],
      });
    }
    const g = groups.get(row.bankId);
    g.rows.push(row);
    if (row.accountHint && !g.hints.includes(row.accountHint)) {
      g.hints.push(row.accountHint);
    }
  }
  return [...groups.values()].map((g) => ({
    ...g,
    count: g.rows.length,
    includedCount: g.rows.filter((r) => r.include !== false && !r.imported).length,
    sumCents: g.rows.reduce((a, r) => a + (r.signedCents || 0), 0),
  }));
}

const robotHeaderKey = (cell) => String(cell ?? '')
  .replace(/^﻿/, '').trim().toLowerCase();

/**
 * Detect a robot CSV by header signature. Returns
 * { kind: 'transactions'|'transfers', delimiter, headerIdx, index }
 * or null. The full documented header set must be present.
 */
export function detectRobotCsv(text) {
  for (const delimiter of [';', '\t', ',']) {
    const rawRows = splitCsv(text, delimiter);
    for (let i = 0; i < Math.min(rawRows.length, 5); i += 1) {
      const headers = rawRows[i].cells.map(robotHeaderKey);
      if (!headers.some(Boolean)) continue;
      for (const [kind, required] of [
        ['transactions', ROBOT_TRANSACTION_HEADERS],
        ['transfers', ROBOT_TRANSFER_HEADERS],
      ]) {
        if (required.every((h) => headers.includes(h))) {
          const index = {};
          headers.forEach((h, idx) => { if (index[h] === undefined) index[h] = idx; });
          return { kind, delimiter, headerIdx: i, index, rawRows };
        }
      }
      break; // only the first non-empty row can be the robot header
    }
  }
  return null;
}

/** date + date_iso pair: prefer date_iso, error if they disagree. */
function robotDate(dateRaw, isoRaw, label = 'Date') {
  const dateText = normText(dateRaw);
  const isoText = normText(isoRaw);
  const fromDate = dateText ? parseStatementDate(dateText) : null;
  const fromIso = isoText ? parseStatementDate(isoText) : null;
  if (isoText && !fromIso) {
    return { error: `${label} "${isoText}" (date_iso) could not be read exactly.` };
  }
  if (dateText && !fromDate) {
    return { error: `${label} "${dateText}" could not be read exactly.` };
  }
  if (fromDate && fromIso && fromDate !== fromIso) {
    return {
      error: `${label} "${dateText}" and date_iso "${isoText}" disagree `
        + `(${fromDate} vs ${fromIso}) — not guessed.`,
    };
  }
  if (!fromIso && !fromDate) return { error: `${label} is empty.` };
  return { date: fromIso || fromDate };
}

function parseRobotTransactions(detected) {
  const { index, rawRows, headerIdx } = detected;
  const rows = [];
  const errors = [];
  let currency = null;
  const get = (cells, name) => normText(cells[index[name]] ?? '');
  for (let i = headerIdx + 1; i < rawRows.length; i += 1) {
    const { cells, line } = rawRows[i];
    const joined = cells.map(normText).filter(Boolean).join(' ');
    if (!joined) continue;
    const fail = (message) => errors.push({ line, raw: joined, message });
    const bankText = get(cells, 'bank');
    const bankId = bankIdOf(bankText);
    if (!bankId) { fail(`Bank "${bankText}" is not VR Bank, Revolut or N26.`); continue; }
    const when = robotDate(get(cells, 'date'), get(cells, 'date_iso'));
    if (when.error) { fail(when.error); continue; }
    // signed_amount is authoritative; amount (unsigned) and
    // direction must agree with it exactly, else the row is an error.
    const signed = parseAmountToCents(get(cells, 'signed_amount'));
    if (signed.error) { fail(`signed_amount: ${signed.error}`); continue; }
    if (signed.cents === 0) { fail('Amount is zero — not imported.'); continue; }
    const unsigned = parseAmountToCents(get(cells, 'amount'));
    if (unsigned.error) { fail(`amount: ${unsigned.error}`); continue; }
    if (unsigned.cents < 0 || unsigned.cents !== Math.abs(signed.cents)) {
      fail(`amount "${get(cells, 'amount')}" and signed_amount `
        + `"${get(cells, 'signed_amount')}" disagree — not guessed.`);
      continue;
    }
    const directionText = get(cells, 'direction');
    const direction = /^receive$/i.test(directionText) ? 'receive'
      : /^payment$/i.test(directionText) ? 'payment' : null;
    if (!direction) { fail(`Direction "${directionText}" is not Receive or Payment.`); continue; }
    if ((direction === 'receive') !== (signed.cents > 0)) {
      fail(`Direction "${directionText}" disagrees with signed_amount `
        + `"${get(cells, 'signed_amount')}" — not guessed.`);
      continue;
    }
    const rowCurrency = get(cells, 'currency').toUpperCase() || null;
    if (rowCurrency && !/^[A-Z]{3}$/.test(rowCurrency)) {
      fail(`Currency "${rowCurrency}" could not be read exactly.`);
      continue;
    }
    if (rowCurrency && !currency) currency = rowCurrency;
    const typeName = get(cells, 'type');
    const subtypeName = get(cells, 'subtype');
    const categoryName = get(cells, 'category');
    rows.push({
      line,
      date: when.date,
      description: get(cells, 'description') || 'Bank transaction',
      signedCents: signed.cents,
      feeCents: 0,
      balanceCents: null,
      currency: rowCurrency || currency,
      raw: joined,
      robotKind: 'transactions',
      bankId,
      bankLabel: bankShortLabel(bankId),
      accountHint: get(cells, 'account'),
      direction,
      typeName, subtypeName, categoryName,
      classification: { typeName, subtypeName, categoryName },
      sourceFile: get(cells, 'source_file'),
    });
  }
  return {
    bank: 'robot-transactions', detectedBank: 'robot-transactions',
    robot: { kind: 'transactions' }, isRobot: true,
    rows, errors, excluded: [],
    openingCents: null, closingCents: null, currency,
  };
}

function parseRobotTransfers(detected) {
  const { index, rawRows, headerIdx } = detected;
  const rows = [];
  const errors = [];
  let currency = null;
  const get = (cells, name) => normText(cells[index[name]] ?? '');
  for (let i = headerIdx + 1; i < rawRows.length; i += 1) {
    const { cells, line } = rawRows[i];
    const joined = cells.map(normText).filter(Boolean).join(' ');
    if (!joined) continue;
    const fail = (message) => errors.push({ line, raw: joined, message });
    const fromBankId = bankIdOf(get(cells, 'from_bank'));
    const toBankId = bankIdOf(get(cells, 'to_bank'));
    if (!fromBankId) { fail(`from_bank "${get(cells, 'from_bank')}" is not VR Bank, Revolut or N26.`); continue; }
    if (!toBankId) { fail(`to_bank "${get(cells, 'to_bank')}" is not VR Bank, Revolut or N26.`); continue; }
    const when = robotDate(get(cells, 'date'), get(cells, 'date_iso'));
    if (when.error) { fail(when.error); continue; }
    let toDate = null;
    if (get(cells, 'to_date') || get(cells, 'to_date_iso')) {
      const toWhen = robotDate(get(cells, 'to_date'), get(cells, 'to_date_iso'), 'to_date');
      if (toWhen.error) { fail(toWhen.error); continue; }
      toDate = toWhen.date;
    }
    const amount = parseAmountToCents(get(cells, 'amount'));
    if (amount.error) { fail(`amount: ${amount.error}`); continue; }
    if (amount.cents <= 0) { fail('Transfer amount must be positive — not imported.'); continue; }
    const rowCurrency = get(cells, 'currency').toUpperCase() || null;
    if (rowCurrency && !/^[A-Z]{3}$/.test(rowCurrency)) {
      fail(`Currency "${rowCurrency}" could not be read exactly.`);
      continue;
    }
    if (rowCurrency && !currency) currency = rowCurrency;
    rows.push({
      line,
      date: when.date,
      toDate,
      description: get(cells, 'description') || 'Internal transfer',
      amountCents: amount.cents,
      signedCents: -amount.cents,
      feeCents: 0,
      balanceCents: null,
      currency: rowCurrency || currency,
      raw: joined,
      robotKind: 'transfers',
      fromBankId,
      fromBankLabel: bankShortLabel(fromBankId),
      fromAccountHint: get(cells, 'from_account'),
      toBankId,
      toBankLabel: bankShortLabel(toBankId),
      toAccountHint: get(cells, 'to_account'),
      confidence: get(cells, 'confidence'),
      reason: get(cells, 'reason'),
      sourceFiles: get(cells, 'source_files'),
    });
  }
  return {
    bank: 'robot-transfers', detectedBank: 'robot-transfers',
    robot: { kind: 'transfers' }, isRobot: true,
    rows, errors, excluded: [],
    openingCents: null, closingCents: null, currency,
  };
}

/** Parse a robot CSV, or return null when it is not one. */
export function parseRobotCsv(text) {
  const detected = detectRobotCsv(text);
  if (!detected) return null;
  return detected.kind === 'transfers'
    ? parseRobotTransfers(detected)
    : parseRobotTransactions(detected);
}

const HEADER_ALIASES = {
  date: ['buchungstag', 'buchungsdatum', 'datum', 'date', 'completeddate',
    'transactiondate', 'buchung', 'postingdate', 'valuedate', 'wertstellung',
    'valutadatum', 'starteddate'],
  valueDate: ['wertstellung', 'valutadatum', 'valuedate', 'starteddate'],
  amount: ['betrag', 'amount', 'umsatz', 'betragineur', 'betragineuro',
    'transactionamount', 'value', 'summe'],
  debit: ['soll', 'moneyout', 'paidout', 'belastung', 'debit', 'ausgang',
    'abgang', 'sollbetrag'],
  credit: ['haben', 'moneyin', 'paidin', 'gutschrift', 'credit', 'eingang',
    'zugang', 'habenbetrag'],
  balance: ['saldo', 'balance', 'kontostand', 'saldonachbuchung',
    'runningbalance', 'newbalance'],
  currency: ['waehrung', 'currency', 'curr', 'waehrungbetrag'],
  fee: ['fee', 'gebuehr', 'gebuehren', 'entgelt'],
  state: ['state', 'status'],
  payee: ['namezahlungsbeteiligter', 'empfaenger', 'absender',
    'empfaengerabsender', 'name', 'payee', 'gegenpartei', 'beguenstigter',
    'auftraggeber', 'merchant', 'zahlungsbeteiligter', 'partnername'],
  purpose: ['verwendungszweck', 'beschreibung', 'description', 'details',
    'buchungstext', 'vorgang', 'reference', 'referenz', 'notiz', 'note',
    'memo', 'text'],
  txType: ['buchungstext', 'transaktionstyp', 'type', 'buchungsart',
    'transactiontype', 'vorgangsart'],
};

const DATE_PRIORITY = {
  completeddate: 5, buchungstag: 5, buchungsdatum: 5, datum: 4, date: 4,
  transactiondate: 4, postingdate: 4, buchung: 3,
  wertstellung: 1, valutadatum: 1, valuedate: 1, starteddate: 1,
};

function mapHeaders(cells) {
  const map = { description: [] };
  cells.forEach((cell, idx) => {
    const key = foldKey(cell);
    if (!key) return;
    // "Betrag (EUR)" folds to betrageur; strip a trailing currency.
    const bare = key.replace(/(eur|usd|gbp|chf)$/, '');
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      if (aliases.includes(key) || aliases.includes(bare)) {
        if (field === 'payee' || field === 'purpose') {
          if (!map.description.includes(idx)) map.description.push(idx);
        } else if (field === 'date') {
          // Booking/completed date wins over value/started date.
          const prio = DATE_PRIORITY[key] || DATE_PRIORITY[bare] || 2;
          if (map.date === undefined || prio > (map._datePriority || 0)) {
            map.date = idx; map._datePriority = prio;
          }
        } else if (map[field] === undefined) map[field] = idx;
        if (field === 'amount' && bare !== key && !map.headerCurrency) {
          map.headerCurrency = key.slice(bare.length).toUpperCase();
        }
        return;
      }
    }
    if (/betrag/.test(key) && map.amount === undefined) map.amount = idx;
    if (/datum|date/.test(key) && map.date === undefined) map.date = idx;
    if (/beschreibung|description|verwendungszweck/.test(key)
      && !map.description.includes(idx)) map.description.push(idx);
  });
  // A "Buchungstext" column is both type and description in VR exports;
  // description already captured it, so do not double-count the type.
  if (map.txType !== undefined && map.description.includes(map.txType)
    && map.description.length > 1) delete map.txType;
  return map;
}

const isHeaderMap = (map) => map.date !== undefined
  && (map.amount !== undefined || map.debit !== undefined || map.credit !== undefined);

function detectCsv(text) {
  let best = null;
  for (const delimiter of [';', '\t', ',']) {
    const rows = splitCsv(text, delimiter);
    let score = 0;
    rows.slice(0, 25).forEach(({ cells }) => {
      if (isHeaderMap(mapHeaders(cells))) score += 100 + cells.length;
    });
    if (!best || score > best.score) best = { delimiter, rows, score };
  }
  return best;
}

const cellAt = (cells, idx) => (idx === undefined ? '' : normText(cells[idx] ?? ''));

function signedFromDebitCredit(debitRaw, creditRaw) {
  const hasDebit = debitRaw !== '';
  const hasCredit = creditRaw !== '';
  if (hasDebit && hasCredit) {
    const d = parseAmountToCents(debitRaw);
    const c = parseAmountToCents(creditRaw);
    if (!d.error && !c.error && d.cents !== 0 && c.cents !== 0) {
      return { error: 'Both the out (Soll) and in (Haben) columns are filled — ambiguous.' };
    }
    if (!d.error && d.cents !== 0) return { cents: -Math.abs(d.cents) };
    if (!c.error && c.cents !== 0) return { cents: Math.abs(c.cents) };
    return { error: d.error || c.error || 'Amount is zero.' };
  }
  if (hasDebit) {
    const d = parseAmountToCents(debitRaw);
    return d.error ? d : { cents: -Math.abs(d.cents), currency: d.currency };
  }
  if (hasCredit) {
    const c = parseAmountToCents(creditRaw);
    return c.error ? c : { cents: Math.abs(c.cents), currency: c.currency };
  }
  return { error: 'No amount in the out/in columns.' };
}

/**
 * Parse a CSV statement. `bank` is 'auto' or a manual override.
 * Returns { bank, detectedBank, rows, errors, openingCents,
 * closingCents, currency } — rows carry signed integer cents.
 */
export function parseStatementCsv(text, { bank = 'auto' } = {}) {
  // Robot files first, by header signature — before bank/generic
  // detection and regardless of any manually selected bank/account.
  const robot = parseRobotCsv(text);
  if (robot) return robot;
  const detectedBank = detectBank(text);
  const effective = bank && bank !== 'auto' ? bank : detectedBank;
  const { rows: rawRows } = detectCsv(text);
  const errors = [];
  const excluded = [];
  const rows = [];
  let openingCents = null;
  let closingCents = null;
  let currency = null;

  let headerIdx = -1;
  let map = null;
  for (let i = 0; i < Math.min(rawRows.length, 25); i += 1) {
    const candidate = mapHeaders(rawRows[i].cells);
    if (isHeaderMap(candidate)) { headerIdx = i; map = candidate; break; }
    const bal = balanceFromLine(rawRows[i].cells.join(' '));
    if (bal && !bal.error) {
      if (bal.kind === 'opening') openingCents = bal.cents;
      else closingCents = bal.cents;
    }
  }
  if (headerIdx === -1) {
    return {
      bank: effective, detectedBank, rows, excluded, currency,
      openingCents, closingCents,
      errors: [{ line: 1, raw: '', message: 'No statement header row found (a date column plus an amount or Soll/Haben columns are required). Nothing was imported.' }],
    };
  }
  if (map.headerCurrency) currency = map.headerCurrency;
  const period = statementPeriodOf(text);

  for (let i = headerIdx + 1; i < rawRows.length; i += 1) {
    const { cells, line } = rawRows[i];
    const joined = cells.map(normText).filter(Boolean).join(' ');
    if (!joined) continue;
    const bal = balanceFromLine(joined);
    if (bal && !parseStatementDate(cellAt(cells, map.date), period)) {
      if (bal.error) errors.push({ line, raw: joined, message: bal.error });
      else if (bal.kind === 'opening') openingCents = bal.cents;
      else closingCents = bal.cents;
      continue;
    }
    if (/^(summe|gesamt|zwischensumme|total|subtotal)\b/i.test(joined)) continue;
    if (isHeaderMap(mapHeaders(cells)) && !parseStatementDate(cellAt(cells, map.date), period)) {
      continue; // repeated header (paged export)
    }

    const dateRaw = cellAt(cells, map.date);
    const date = parseStatementDate(dateRaw, period);
    const description = [...new Set(map.description
      .map((idx) => cellAt(cells, idx)).filter(Boolean))].join(' — ');
    const fail = (message) => errors.push({ line, raw: joined, message });
    // State first: a pending Revolut row has no Completed Date yet,
    // so checking the date first would misreport it as a date error.
    // Pending/reverted rows are excluded, not errors.
    const state = cellAt(cells, map.state).toUpperCase();
    if (state && state !== 'COMPLETED' && state !== 'COMPLETE') {
      excluded.push({
        line, raw: joined,
        message: `Transaction state is ${state}, not COMPLETED — excluded.`,
      });
      continue;
    }
    if (!date) { fail(`Date "${dateRaw}" could not be read exactly.`); continue; }

    let signed = null;
    let rowCurrency = cellAt(cells, map.currency).toUpperCase() || null;
    const amountRaw = cellAt(cells, map.amount);
    const debitRaw = cellAt(cells, map.debit);
    const creditRaw = cellAt(cells, map.credit);
    if (amountRaw !== '') {
      const parsed = parseAmountToCents(amountRaw);
      if (parsed.error) { fail(parsed.error); continue; }
      signed = parsed.cents;
      rowCurrency = rowCurrency || parsed.currency;
      if (debitRaw !== '' || creditRaw !== '') {
        const dc = signedFromDebitCredit(debitRaw, creditRaw);
        if (!dc.error && dc.cents !== 0 && dc.cents !== signed) {
          fail('The amount column and the Soll/Haben columns disagree — ambiguous.');
          continue;
        }
      }
    } else if (debitRaw !== '' || creditRaw !== '') {
      const dc = signedFromDebitCredit(debitRaw, creditRaw);
      if (dc.error) { fail(dc.error); continue; }
      signed = dc.cents;
      rowCurrency = rowCurrency || dc.currency;
    } else {
      fail('No amount on this row.');
      continue;
    }

    // Revolut: the fee is charged on top of Amount, so the balance
    // moves by Amount - Fee. Show that exact movement, noted.
    let feeCents = 0;
    const feeRaw = cellAt(cells, map.fee);
    if (feeRaw !== '') {
      const fee = parseAmountToCents(feeRaw);
      if (fee.error) { fail(`Fee: ${fee.error}`); continue; }
      feeCents = Math.abs(fee.cents);
      if (feeCents) signed -= feeCents;
    }
    if (signed === 0) { fail('Amount is zero — not imported.'); continue; }

    let balanceCents = null;
    const balanceRaw = cellAt(cells, map.balance);
    if (balanceRaw !== '') {
      const b = parseAmountToCents(balanceRaw);
      if (b.error) { fail(`Balance: ${b.error}`); continue; }
      balanceCents = b.cents;
    }
    if (rowCurrency && !currency) currency = rowCurrency;
    rows.push({
      line, date, description: description || 'Bank transaction',
      signedCents: signed, feeCents, balanceCents,
      currency: rowCurrency || currency, raw: joined,
    });
  }

  // Derive opening/closing from a running-balance column when the
  // statement does not print them separately.
  if (rows.length && rows.every((r) => r.balanceCents !== null)) {
    const ascending = rows.every((r, i) => i === 0 || r.date >= rows[i - 1].date);
    const descending = rows.every((r, i) => i === 0 || r.date <= rows[i - 1].date);
    if (ascending && openingCents === null) {
      openingCents = rows[0].balanceCents - rows[0].signedCents;
    }
    if (ascending && closingCents === null) {
      closingCents = rows[rows.length - 1].balanceCents;
    }
    if (!ascending && descending && openingCents === null) {
      const last = rows[rows.length - 1];
      openingCents = last.balanceCents - last.signedCents;
    }
    if (!ascending && descending && closingCents === null) {
      closingCents = rows[0].balanceCents;
    }
  }
  return {
    bank: effective, detectedBank, rows, errors, excluded,
    openingCents, closingCents, currency,
  };
}

/* ------------------------------------------------------------------ */
/* PDF text lines                                                      */
/* ------------------------------------------------------------------ */

const DATE_AT_START = [
  /^(\d{1,2}\.\d{1,2}\.\d{4})\b/,
  /^(\d{1,2}\/\d{1,2}\/\d{4})\b/,
  /^(\d{4}-\d{2}-\d{2})\b/,
  /^(\d{1,2}\.?\s+[A-Za-zÄÖÜäöü]{3,9}\.?\s+\d{4})\b/,
  /^([A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4})\b/,
  /^(\d{1,2}\.\d{1,2}\.)(?=\s|$)/, // dd.mm. (VR Bank, year in header)
];

// N26 prints the booking date and signed amount on the counterparty
// line itself: "Counterparty 02.01.2025 -45,67€", with category /
// purpose / Wertstellung on the lines below.
const N26_ROW = /^(.+?)\s+(\d{1,2}\.\d{1,2}\.\d{4}|\d{4}-\d{2}-\d{2})\s+([+-]\s*[\d.,]+\s*(?:€|EUR)?)$/i;
// Statement period header, repeated on every N26 page.
const PERIOD_LINE = /^\d{1,2}\.\d{1,2}\.\d{4}\s+(?:bis|to|-|–)\s+\d{1,2}\.\d{1,2}\.\d{4}$/i;
// Card timestamp detail inside a VR Bank booking, not a new booking:
// "02.06.2025 um 16:40:45 …" / "02.06.2025/22:43 …".
const TIMESTAMP_LINE = /^\d{1,2}\.\d{1,2}\.\d{4}(?:\s+um)?[\s/]+\d{1,2}:\d{2}/;

const SKIP_LINE = [
  /^seite\s+\d+/i, /^page\s+\d+/i, /^kontoauszug\b/i, /^auszug\s+(nr|vom)\b/i,
  /^account statement\b/i, /^statement\b/i, /^iban\b/i, /^bic\b/i,
  /^summe\b/i, /^gesamt/i, /^zwischensumme/i, /^total\b/i,
  /^buchungstag\b/i, /^datum\b.*\b(betrag|beschreibung|amount|description)\b/i,
  /^date\b.*\b(description|amount|money)\b/i,
  /^completed date\b/i, /^wertstellung\b/i,
  /^\d+\s*\/\s*\d+$/, // "1 / 9" page footer (N26)
  /^©/, /seite\s+\d+\s+von\s+\d+/i, /^erstellt\s+am\b/i,
  /^[A-Z]{3}-konto\b/i, // "EUR-Konto …" account header (VR Bank)
  /^generated\b/i, /^balance summary\b/i, /^revolut bank\b[^.]{0,60}$/i,
];

/** Column header positions (Soll/Haben, Money out/in, Balance, …). */
function columnHeadersOf(line) {
  const text = normText(line.text ?? line);
  const items = line.items || [];
  if (amountTokensIn(text).length) return null; // headers carry no amounts
  const low = text.toLowerCase();
  const hasDesc = /\b(description|beschreibung|vorgang)\b/.test(low);
  const hasDateCol = /\b(date|datum|buchungstag|bu-tag|wertstellung|wert)\b/.test(low);
  const hasAmountCol = /\b(betrag|amount)\b/.test(low);
  const sollHaben = /\bsoll\b/.test(low) && /\bhaben\b/.test(low);
  const moneyOutIn = /money out/.test(low) && /money in/.test(low);
  const belastungGutschrift = /belastung/.test(low) && /gutschrift/.test(low);
  if (!sollHaben && !moneyOutIn && !belastungGutschrift
    && !(hasDesc && (hasDateCol || hasAmountCol))) return null;
  const xOf = (re) => {
    const item = items.find((it) => re.test(it.str));
    return item ? item.x + (item.width || 0) / 2 : null;
  };
  const cols = {};
  if (sollHaben) {
    cols.outX = xOf(/soll/i); cols.inX = xOf(/haben/i); cols.kind = 'soll-haben';
  } else if (moneyOutIn) {
    cols.outX = xOf(/money out/i) ?? xOf(/out/i);
    cols.inX = xOf(/money in/i) ?? xOf(/\bin\b/i);
    cols.kind = 'money-out-in';
  } else if (belastungGutschrift) {
    cols.outX = xOf(/belastung/i); cols.inX = xOf(/gutschrift/i);
    cols.kind = 'soll-haben';
  }
  if (/\b(balance|saldo|kontostand)\b/.test(low)) {
    cols.balanceX = xOf(/balance|saldo|kontostand/i);
  }
  if (hasAmountCol) cols.amountX = xOf(/betrag|amount/i);
  if (hasDesc) {
    const item = items.find((it) => /^(description|beschreibung|vorgang)$/i.test(it.str.trim()));
    if (item) cols.descriptionX = item.x;
  }
  return Object.keys(cols).length ? cols : null;
}

const tokenX = (line, token) => {
  const items = line.items || [];
  const item = items.find((it) => normText(it.str).includes(token.raw.replace(/\s+/g, ' ').trim())
    || token.raw.includes(normText(it.str)));
  return item ? item.x + (item.width || 0) / 2 : null;
};

/**
 * Parse positioned PDF text lines: [{ text, items: [{str,x,width}],
 * page }] (plain strings also accepted, then column positions are
 * unknown and unsigned amounts in out/in columns become errors).
 *
 * Real layouts handled beyond the plain date-first row: Revolut's
 * balance-summary table (opening / money out / money in / closing
 * per currency section, e.g. EUR then an empty USD section), its
 * separate Pending transactions section (excluded, never imported)
 * and legal footer; N26's counterparty line carrying date + signed
 * amount with Wertstellung closing each block; VR Bank's dd.mm.
 * rows with S/H amounts, Übertrag page carries and repeated page
 * headers. Page headers/footers never leak into descriptions:
 * continuation lines must start near the description column, and
 * footer blocks switch the parser to between-pages until the next
 * header or booking.
 */
export function parseStatementLines(lines, { bank = 'auto' } = {}) {
  const normLines = (lines || []).map((l, i) => (typeof l === 'string'
    ? { text: normText(l), items: [], line: i + 1 }
    : { text: normText(l.text), items: l.items || [], line: l.line ?? i + 1, page: l.page }));
  const allText = normLines.map((l) => l.text).join('\n');
  const detectedBank = detectBank(allText);
  const effective = bank && bank !== 'auto' ? bank : detectedBank;
  const period = statementPeriodOf(allText);
  const rows = [];
  const errors = [];
  const excluded = [];
  let openingCents = null;
  let closingCents = null;
  let currency = null;
  let columns = null;
  let pending = null;
  let section = 'transactions'; // 'pending' rows are excluded
  let sectionCurrency = null; // "EUR Statement" / "USD Statement"
  let inSummary = false; // Revolut balance-summary table
  const summaries = [];
  let betweenPages = false; // inside a page header/footer block

  const finalize = () => {
    if (!pending) return;
    const p = pending;
    pending = null;
    const fail = (message) => errors.push({
      line: p.line, raw: p.rawLines.join(' / '), message,
    });
    if (!p.amounts.length) {
      fail('No amount found for this booking — not guessed.');
      return;
    }
    let amounts = p.amounts;
    let balanceCents = null;
    // A trailing amount under a Balance/Saldo column (Revolut, N26
    // running balance) is the balance, not a second booking.
    const hasBalanceColumn = Boolean(p.columns?.balanceX !== undefined
      && p.columns?.balanceX !== null) || effective === 'revolut';
    if (amounts.length >= 2 && hasBalanceColumn) {
      const last = amounts[amounts.length - 1];
      const nearBalance = last.x === null || p.columns?.balanceX == null
        || Math.abs(last.x - p.columns.balanceX)
          <= Math.abs(last.x - (p.columns.amountX ?? p.columns.inX ?? last.x));
      if (nearBalance && amounts.length === 2) {
        balanceCents = last.cents;
        amounts = [amounts[0]];
      }
    }
    if (amounts.length > 1) {
      // Foreign-currency original + EUR amount: keep the EUR one.
      const eur = amounts.filter((a) => a.currency === 'EUR');
      const foreign = amounts.filter((a) => a.currency && a.currency !== 'EUR');
      if (eur.length === 1 && foreign.length === amounts.length - 1) {
        amounts = eur;
      } else {
        fail('More than one amount on this booking — ambiguous, not guessed.');
        return;
      }
    }
    const amt = amounts[0];
    let signed = amt.cents;
    if (!amt.explicitSign) {
      // Sign must come from the column the amount is printed under.
      const { outX, inX } = p.columns || {};
      if (amt.x !== null && outX != null && inX != null) {
        signed = amt.x < (outX + inX) / 2 ? -Math.abs(signed) : Math.abs(signed);
      } else if (effective === 'n26' || effective === 'revolut') {
        // Single signed Betrag/Amount column: unsigned means credit.
        signed = Math.abs(signed);
      } else {
        fail(`Amount "${amt.raw}" has no sign and no Soll/Haben column position — not guessed.`);
        return;
      }
    }
    if (signed === 0) { fail('Amount is zero — not imported.'); return; }
    if (amt.currency && !currency) currency = amt.currency;
    rows.push({
      line: p.line, date: p.date,
      description: normText(p.descParts.join(' ')) || 'Bank transaction',
      signedCents: signed, feeCents: 0, balanceCents,
      currency: amt.currency || currency, raw: p.rawLines.join(' / '),
    });
  };

  const startBooking = (line, date, desc, amounts) => {
    finalize();
    betweenPages = false;
    pending = {
      date, line: line.line, descParts: [normText(desc)],
      amounts, rawLines: [line.text], columns, closed: false,
    };
    const bad = amounts.find((a) => a.error);
    if (bad) {
      errors.push({ line: line.line, raw: line.text, message: bad.error });
      pending = null;
    }
  };

  const amountsIn = (line, rest) => {
    const tokens = amountTokensIn(rest);
    const amounts = [];
    let desc = rest;
    for (const t of tokens) {
      const parsed = parseAmountToCents(t.raw);
      if (parsed.error) amounts.push({ error: parsed.error, raw: t.raw });
      else amounts.push({ ...parsed, raw: t.raw, x: tokenX(line, t) });
      desc = desc.replace(t.raw, ' ');
    }
    return { amounts, desc };
  };

  for (const line of normLines) {
    const text = line.text;
    if (!text) continue;

    // Currency section heading (Revolut: EUR, then e.g. USD).
    const currencyHeading = text.match(/^([A-Z]{3}) Statement$/i);
    if (currencyHeading) {
      finalize();
      sectionCurrency = currencyHeading[1].toUpperCase();
      section = 'transactions';
      inSummary = false;
      continue;
    }
    if (/^pending\b.*(?:\bfrom\b|\d)/i.test(text)) {
      finalize();
      section = 'pending';
      inSummary = false;
      betweenPages = false;
      continue;
    }
    if (/^(account|savings|total) transactions\b/i.test(text)) {
      finalize();
      section = 'transactions';
      inSummary = false;
      betweenPages = false;
      continue;
    }
    // Revolut balance summary: "Product Opening balance Money out
    // Money in" (+ "Closing balance" split over the lines around
    // it), then one row per product with four amounts. Only the
    // Account row belongs to the transactions below it.
    if (/opening balance/i.test(text) && /money out/i.test(text)
      && /money in/i.test(text)) {
      finalize();
      inSummary = true;
      continue;
    }
    if (inSummary) {
      const tokens = amountTokensIn(text);
      if (tokens.length >= 4) {
        const parsed = tokens.slice(-4).map((t) => parseAmountToCents(t.raw));
        if (/^account\b/i.test(text) && parsed.every((p) => !p.error)) {
          summaries.push({
            currency: sectionCurrency || parsed[0].currency || currency,
            openingCents: parsed[0].cents,
            closingCents: parsed[3].cents,
          });
        }
        continue;
      }
      if (/^(closing|balance)$/i.test(text)) continue;
      // Explanatory paragraph under the summary table.
      if (text.length > 40) inSummary = false;
      continue;
    }

    const bal = balanceFromLine(text);
    const cols = bal ? null : columnHeadersOf(line);
    if (cols) {
      columns = { ...(columns || {}), ...cols };
      betweenPages = false;
      continue;
    }
    if (bal && !DATE_AT_START.some((re) => re.test(text)) && !N26_ROW.test(text)) {
      finalize();
      if (bal.error) errors.push({ line: line.line, raw: text, message: bal.error });
      else if (bal.kind === 'opening') openingCents = bal.cents;
      else closingCents = bal.cents;
      if (bal.currency && !currency) currency = bal.currency;
      continue;
    }
    if (PERIOD_LINE.test(text)) continue;
    // Wertstellung closes an N26 booking block; the page footer and
    // repeated header that follow must not join its description.
    if (/^wertstellung\b/i.test(text)) {
      if (pending) pending.closed = true;
      continue;
    }
    // Footer blocks: legal text, page carries, page numbers.
    if (/report lost or stolen/i.test(text) || /^©/.test(text)
      || /^(übertrag|uebertrag)\b/i.test(text) || /^\d+\s*\/\s*\d+$/.test(text)) {
      betweenPages = true;
      continue;
    }
    const accountCurrency = text.match(/^([A-Z]{3})-konto\b/i);
    if (accountCurrency && !currency) {
      currency = accountCurrency[1].toUpperCase();
    }
    if (TIMESTAMP_LINE.test(text)) {
      if (pending && !pending.closed && !betweenPages && section !== 'pending') {
        pending.descParts.push(text);
        pending.rawLines.push(text);
      }
      continue;
    }

    let dateMatch = null;
    for (const re of DATE_AT_START) {
      const m = text.match(re);
      if (m) { dateMatch = m; break; }
    }
    if (dateMatch) {
      const date = parseStatementDate(dateMatch[1], period);
      if (date) {
        if (section === 'pending') {
          excluded.push({
            line: line.line, raw: text,
            message: 'Pending transaction — excluded until completed.',
          });
          continue;
        }
        let rest = text.slice(dateMatch[0].length).trim();
        // VR Bank prints Buchungstag then Wertstellung: drop the second.
        const second = rest.match(/^(\d{1,2}\.\d{1,2}\.(?:\d{4})?)\s+/);
        if (second && parseStatementDate(second[1], period)) {
          rest = rest.slice(second[0].length).trim();
        }
        const { amounts, desc } = amountsIn(line, rest);
        startBooking(line, date, desc, amounts);
        continue;
      }
    }
    // N26 counterparty line: description, booking date, signed amount.
    const n26 = text.match(N26_ROW);
    if (n26 && (effective === 'n26' || columns?.amountX != null)) {
      const date = parseStatementDate(n26[2], period);
      if (date) {
        if (section === 'pending') {
          excluded.push({
            line: line.line, raw: text,
            message: 'Pending transaction — excluded until completed.',
          });
          continue;
        }
        const { amounts } = amountsIn(line, n26[3]);
        startBooking(line, date, n26[1], amounts);
        continue;
      }
    }
    // Skip patterns run after the booking patterns above: a
    // counterparty literally named e.g. "Total …" is a booking,
    // not a totals line.
    if (SKIP_LINE.some((re) => re.test(text))) continue;
    if (section === 'pending' || betweenPages || !pending || pending.closed) {
      continue;
    }
    // Continuation: purpose / counterparty lines, or the amount on
    // its own line under the booking. With positioned items, a real
    // continuation starts near the description column — page
    // headers, footers and margin text start elsewhere.
    const tokens = amountTokensIn(text);
    const onlyAmount = tokens.length === 1
      && normText(text.replace(tokens[0].raw, '')) === '';
    if (!onlyAmount && line.items.length && columns?.descriptionX != null) {
      const firstX = Math.min(...line.items.map((it) => it.x));
      if (firstX < columns.descriptionX - 30
        || firstX > columns.descriptionX + 45) continue;
    }
    if (onlyAmount && !pending.amounts.length) {
      const parsed = parseAmountToCents(tokens[0].raw);
      if (parsed.error) {
        errors.push({ line: line.line, raw: text, message: parsed.error });
        pending = null;
        continue;
      }
      pending.amounts.push({ ...parsed, raw: tokens[0].raw, x: tokenX(line, tokens[0]) });
    } else {
      pending.descParts.push(text);
    }
    pending.rawLines.push(text);
  }
  finalize();

  // Printed summary balances (Revolut) are authoritative; pick the
  // summary in the transactions' currency, not a later empty
  // foreign-currency section.
  if (summaries.length) {
    const chosen = summaries.find((s) => s.currency === currency) || summaries[0];
    openingCents = chosen.openingCents;
    closingCents = chosen.closingCents;
    if (!currency) currency = chosen.currency;
  }
  if (rows.length && rows.every((r) => r.balanceCents !== null)) {
    const ascending = rows.every((r, i) => i === 0 || r.date >= rows[i - 1].date);
    if (ascending && openingCents === null) {
      openingCents = rows[0].balanceCents - rows[0].signedCents;
    }
    if (ascending && closingCents === null) {
      closingCents = rows[rows.length - 1].balanceCents;
    }
  }
  return {
    bank: effective, detectedBank, rows, errors, excluded,
    openingCents, closingCents, currency,
  };
}

/* ------------------------------------------------------------------ */
/* Classification guess (always editable in the preview)               */
/* ------------------------------------------------------------------ */

const GUESS_RULES = [
  [/gehalt|lohn|salary|payroll|bezuege|bezüge/i,
    { typeKey: 'income', subtypeKey: 'fixed', categoryName: 'Salary' }],
  [/rente|pension|kindergeld|arbeitslosengeld|buergergeld|bürgergeld/i,
    { typeKey: 'income', subtypeKey: 'fixed', categoryName: 'Other Income' }],
  [/miete|warmmiete|kaltmiete|\brent\b|hausverwaltung/i,
    { typeKey: 'expenses', subtypeKey: 'needed', categoryName: 'Housing' }],
  [/rewe|edeka|aldi|lidl|netto|penny|kaufland|norma|real markt|tegut|globus|hit markt/i,
    { typeKey: 'expenses', subtypeKey: 'needed', categoryName: 'Groceries' }],
  [/\bdm\b|rossmann|apotheke|arzt|klinik|pharmacy|dentist|zahnarzt/i,
    { typeKey: 'expenses', subtypeKey: 'needed', categoryName: 'Healthcare' }],
  [/stadtwerke|strom|gasversorgung|wasserwerk|telekom|vodafone|o2|internet|rundfunkbeitrag|gez|versicherung|insurance|allianz|huk|debeka/i,
    { typeKey: 'expenses', subtypeKey: 'needed', categoryName: 'Utilities' }],
  [/tankstelle|aral|shell|esso|totalenergies|deutsche bahn|\bdb\b|bahn|uber|bolt|taxi|flixbus|bvg|hvv|mvv/i,
    { typeKey: 'expenses', subtypeKey: 'needed', categoryName: 'Transport' }],
  [/lieferando|wolt|restaurant|cafe|café|mcdonald|burger king|pizza|baeckerei|bäckerei/i,
    { typeKey: 'expenses', subtypeKey: 'wanted', categoryName: 'Entertainment' }],
  [/amazon|mediamarkt|saturn|zalando|otto|ikea|ebay/i,
    { typeKey: 'expenses', subtypeKey: 'wanted', categoryName: 'Other Expense' }],
  [/sparplan|sparen|tagesgeld|sparbuch/i,
    { typeKey: 'saving', subtypeKey: 'fixed', categoryName: null }],
  [/zinsen|interest/i, null], // sign decides below
];

/** Sensible default Type/Subtype/Category for one statement row. */
export function guessClassification(description, signedCents) {
  const text = String(description || '');
  for (const [re, guess] of GUESS_RULES) {
    if (!re.test(text)) continue;
    if (guess) {
      // A salary refund / rent credit keeps its category but the
      // direction always follows the signed amount.
      return { ...guess };
    }
    return signedCents >= 0
      ? { typeKey: 'income', subtypeKey: 'variable', categoryName: 'Other Income' }
      : { typeKey: 'expenses', subtypeKey: 'needed', categoryName: 'Utilities' };
  }
  return signedCents >= 0
    ? { typeKey: 'income', subtypeKey: 'variable', categoryName: 'Other Income' }
    : { typeKey: 'expenses', subtypeKey: 'needed', categoryName: 'Other Expense' };
}

/* ------------------------------------------------------------------ */
/* Dedupe + reconciliation                                             */
/* ------------------------------------------------------------------ */

export const normalizeDescription = (v) => foldKey(v);

/** Stable dedupe key: account + date + signed cents + description. */
export function dedupeKey({ accountId, date, signedCents, description }) {
  const base = `${accountId}|${date}|${signedCents}|${normalizeDescription(description)}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < base.length; i += 1) {
    h1 = Math.imul(h1 ^ base.charCodeAt(i), 0x01000193) >>> 0;
    h2 = Math.imul(h2 + base.charCodeAt(i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16)}-${h2.toString(16)}`;
}

/** Signed cents of an existing FinJournal transaction row. */
export const existingSignedCents = (tx) => {
  const cents = Math.round(Math.abs(Number(tx?.amount || 0)) * 100);
  return tx?.direction === 'receive' ? cents : -cents;
};

/**
 * Flag duplicates against existing transactions of the account and
 * within the file itself. Returns new row objects with
 * { duplicate: null|'existing'|'in-file', include: boolean } —
 * duplicates are excluded by default but can be re-included.
 */
export function markDuplicates(rows, existingTransactions, accountId) {
  const existing = new Set((existingTransactions || [])
    .filter((tx) => String(tx.account_id) === String(accountId))
    .map((tx) => dedupeKey({
      accountId, date: String(tx.date || '').slice(0, 10),
      signedCents: existingSignedCents(tx), description: tx.description,
    })));
  const seen = new Set();
  return (rows || []).map((row) => {
    const key = dedupeKey({ accountId, ...row });
    let duplicate = null;
    if (existing.has(key)) duplicate = 'existing';
    else if (seen.has(key)) duplicate = 'in-file';
    seen.add(key);
    return { ...row, dedupeKey: key, duplicate, include: !duplicate };
  });
}


/**
 * Robot transactions: dedupe each row against the existing
 * transactions of ITS bank's mapped account. `mapping` is
 * { bankId: accountId }, `existingByAccount` is { accountId: [tx] }.
 * Rows whose bank is not mapped yet are left unflagged. Original
 * row order is preserved.
 */
export function markDuplicatesByMappedAccount(rows, existingByAccount, mapping) {
  const byAccount = new Map();
  (rows || []).forEach((row, idx) => {
    const accountId = mapping?.[row.bankId];
    if (!accountId) return;
    if (!byAccount.has(String(accountId))) byAccount.set(String(accountId), []);
    byAccount.get(String(accountId)).push({ row, idx, accountId });
  });
  const out = (rows || []).map((row) => ({ ...row, duplicate: null, include: true }));
  for (const group of byAccount.values()) {
    const accountId = group[0].accountId;
    const marked = markDuplicates(
      group.map((g) => g.row),
      existingByAccount?.[accountId] || existingByAccount?.[String(accountId)] || [],
      accountId);
    marked.forEach((row, i) => { out[group[i].idx] = row; });
  }
  return out;
}

/** Dedupe key for a transfer: from + to + date + amount + description. */
export function transferDedupeKey({ fromAccountId, toAccountId, date, amountCents, description }) {
  return dedupeKey({
    accountId: `${fromAccountId}->${toAccountId}`,
    date, signedCents: amountCents, description,
  });
}

/**
 * Flag robot transfer duplicates against existing transfers and
 * within the file. Rows must carry fromAccountId/toAccountId (the
 * mapped accounts); unmapped rows are left unflagged. Existing
 * transfers are the API shape { from_account_id, to_account_id,
 * date, amount, description }.
 */
export function markTransferDuplicates(rows, existingTransfers) {
  const existing = new Set((existingTransfers || []).map((t) => transferDedupeKey({
    fromAccountId: t.from_account_id, toAccountId: t.to_account_id,
    date: String(t.date || '').slice(0, 10),
    amountCents: Math.round(Math.abs(Number(t.amount || 0)) * 100),
    description: t.description,
  })));
  const seen = new Set();
  return (rows || []).map((row) => {
    if (!row.fromAccountId || !row.toAccountId) {
      return { ...row, duplicate: null, include: row.include !== false };
    }
    const key = transferDedupeKey(row);
    let duplicate = null;
    if (existing.has(key)) duplicate = 'existing';
    else if (seen.has(key)) duplicate = 'in-file';
    seen.add(key);
    return { ...row, dedupeKey: key, duplicate, include: !duplicate };
  });
}

/**
 * Reconciliation against the printed balances. Uses every valid
 * statement row (duplicates included — they are on the statement),
 * and also reports the included-only sum for the preview.
 */
export function reconcile(rows, openingCents, closingCents) {
  const sumCents = (rows || []).reduce((a, r) => a + r.signedCents, 0);
  const includedCents = (rows || [])
    .filter((r) => r.include !== false)
    .reduce((a, r) => a + r.signedCents, 0);
  if (openingCents === null || openingCents === undefined
    || closingCents === null || closingCents === undefined) {
    return {
      openingCents: openingCents ?? null, closingCents: closingCents ?? null,
      sumCents, includedCents, expectedClosingCents: null,
      differenceCents: null, matches: null,
    };
  }
  const expectedClosingCents = openingCents + sumCents;
  const differenceCents = expectedClosingCents - closingCents;
  return {
    openingCents, closingCents, sumCents, includedCents,
    expectedClosingCents, differenceCents, matches: differenceCents === 0,
  };
}

/* ------------------------------------------------------------------ */
/* Import payload + runner                                             */
/* ------------------------------------------------------------------ */

const LEGACY_TYPE = {
  income: 'income', expenses: 'expense', saving: 'saving',
  debt: 'debt', transfer: 'transfer',
};

/**
 * Transaction payload for the existing adapter API. Amount is the
 * positive absolute value; direction carries the sign. The note
 * records the import source (bank + file name).
 */
export function buildImportPayload(row, {
  account, bank, fileName, typeId, subtypeId, categoryId, typeKey,
}) {
  const description = normText(row.description) || 'Bank transaction';
  const notes = [
    row.robotKind === 'transactions'
      ? `Imported from FinJournal Bank Tool${fileName ? ` (${fileName})` : ''}`
        + ` — ${row.bankLabel || bankShortLabel(row.bankId || bank)}`
        + `${row.accountHint ? ` ${row.accountHint}` : ''}`
        + `${row.sourceFile ? `, source ${row.sourceFile}` : ''}.`
      : `Imported from ${bankLabel(bank)} statement${fileName ? ` (${fileName})` : ''}.`,
    row.feeCents ? `Includes a bank fee of ${(row.feeCents / 100).toFixed(2)} ${account?.currency || 'EUR'}.` : '',
    description.length > 500 ? `Full statement text: ${description}` : '',
  ].filter(Boolean).join(' ');
  return {
    account_id: Number(account?.id) || account?.id,
    type_id: typeId ?? null,
    subtype_id: subtypeId ?? null,
    category_id: categoryId ?? null,
    type: LEGACY_TYPE[typeKey] || (row.signedCents >= 0 ? 'income' : 'expense'),
    direction: row.signedCents >= 0 ? 'receive' : 'payment',
    amount: Math.abs(row.signedCents) / 100,
    currency: account?.currency || 'EUR',
    date: row.date,
    description: description.slice(0, 500),
    notes,
  };
}

/**
 * Create the included rows one by one through `create(payload)`.
 * A failure never stops the rest and is reported per row — the
 * result is honest about partial imports.
 */
export async function importStatementRows(prepared, create) {
  const created = [];
  const failed = [];
  for (const item of prepared) {
    try {
      const result = await create(item.payload);
      created.push({ row: item.row, result });
    } catch (error) {
      failed.push({
        row: item.row,
        message: error?.message || String(error || 'Import failed.'),
      });
    }
  }
  return { created, failed };
}

/**
 * Transfer payload for the existing adapter API (POST /transfers),
 * exactly the shape the manual transfer form sends.
 */
export function buildTransferImportPayload(row, { fromAccount, toAccount, fileName } = {}) {
  const description = normText(row.description) || 'Internal transfer';
  const notes = [
    `Imported from FinJournal Bank Tool${fileName ? ` (${fileName})` : ''}`
      + ` — ${row.fromBankLabel || bankShortLabel(row.fromBankId)}`
      + `${row.fromAccountHint ? ` ${row.fromAccountHint}` : ''}`
      + ` to ${row.toBankLabel || bankShortLabel(row.toBankId)}`
      + `${row.toAccountHint ? ` ${row.toAccountHint}` : ''}.`,
    row.confidence ? `Match confidence: ${row.confidence}.` : '',
    row.reason ? `Match reason: ${row.reason}` : '',
    row.sourceFiles ? `Source files: ${row.sourceFiles}.` : '',
    row.toDate && row.toDate !== row.date ? `Received date: ${row.toDate}.` : '',
  ].filter(Boolean).join(' ');
  return {
    from_account_id: Number(fromAccount?.id ?? row.fromAccountId)
      || (fromAccount?.id ?? row.fromAccountId),
    to_account_id: Number(toAccount?.id ?? row.toAccountId)
      || (toAccount?.id ?? row.toAccountId),
    category_id: null,
    amount: Math.abs(row.amountCents) / 100,
    fee: 0,
    date: row.date,
    description: description.slice(0, 500),
    notes,
    to_amount: null,
    exchange_rate: null,
  };
}
