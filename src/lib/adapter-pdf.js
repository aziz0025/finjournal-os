/* =====================================================================
 * Client-generated formal report PDF (Supabase edition, v13.3).
 *
 * Formal bank-statement refinement matching the printed report and
 * the emailed PDF: every report colour at 40% transparency -- main
 * #00cdc6, Income #4DE58C, Expenses #DF2020, Saving #20dfcc and
 * Debt #DF8F20, blended on white in this PDF, which has no alpha,
 * compact main-colour header band with navy text,
 * modest title block, meta ledger (prepared for by name
 * only -- never the email address), small equal-height KPI cards
 * (values shrink-to-fit, sub-labels wrap -- never clipped), numbered
 * sections, vector charts in the 40% semantic fills (monthly cash flow
 * with a net line, spending donut with centre total and legend,
 * monthly PnL bars, horizontal breakdown bars with full long
 * labels), aligned tables (main-colour repeating headers, zebra rows,
 * horizontal hairlines, right-aligned tabular numbers, bold totals),
 * wide monthly / trade-register tables fitted to portrait,
 * dd/mmm/yyyy dates, FX-missing footnotes, a running head from
 * page 2 and a "FinJournal OS | Confidential Financial Report |
 * Page X of Y" footer on every page. Optional trade-photo appendix.
 * Semantic fills are the 40% blends in KPI cards, charts and
 * legends, with navy text on them; small semantic text and chart
 * lines use darkened variants so they stay readable.
 * No top accent line on any box/card and no heading underline
 * accent segment anywhere in the report.
 *
 * Typography (v13.0): compact standard document sizes in Helvetica
 * (Arial equivalent) -- title 14.5pt, section headings 11pt,
 * subheadings 9.5pt, body 8.8pt, tables 8.2pt (8pt wide tables),
 * captions/labels 7-7.5pt, A4 margins ~13mm.
 *
 * Keep-together pagination (v13.0): every content block -- the KPI
 * group, a chart with its legend, each table with its heading, and
 * each Budgets/Planning/Work section -- is measured before it is
 * drawn. A block is first shrunk adaptively (spacing, card/chart
 * heights and table row padding, never below readable type) to fit
 * the space left on the current page; if it still does not fit, it
 * moves whole to the next page. Only a block taller than a full
 * page (a genuinely long table) may split, and then only at row
 * boundaries with the header row repeated, at compact row height.
 * The whole report is then laid out at several global spacing
 * densities and the best-balanced packing wins (fewest pages, no
 * large mid-document gaps, no sparse/blank final page).
 *
 * Palette (v13.3, colours only -- sizes/layout/pagination are
 * unchanged from v13.2.0): all report colours at 40% transparency
 * -- main #00cdc6, Income #4DE58C, Expenses #DF2020, Saving
 * #20dfcc, Debt #DF8F20. This PDF writer has no alpha, so fills
 * are the exact blends on white: main #99ebe8, Income #B8F5D1,
 * Expenses #F2A6A6, Saving #a6f2eb, Debt #F2D2A6 (print/email
 * CSS uses rgba(..., .4) instead). KPI cards, chart bars/slices,
 * legend swatches and badges use those 40% fills.
 * Semantic text is darkened for print contrast (Income #2A7E4D,
 * Expenses #C91D1D, Saving #0b6e66, Debt #915D15, all >= 4.5:1
 * on white and Light), and chart lines keep darkened variants.
 * Text on every 40% KPI fill is navy (>= 7.4:1 on each blend).
 * Navy #104641, Blue #145c55, background white / Light #F0F4F7,
 * Text #202C39, muted #5D6B7A, Border #DCE5EC.
 *
 * No external dependencies: a minimal PDF 1.4 writer. Text is encoded
 * as proper WinAnsi bytes (octal escapes), so characters such as the
 * middle dot and accented letters render correctly instead of the
 * old UTF-8-as-WinAnsi mojibake. Dashes are plain hyphens. Characters
 * outside WinAnsi (e.g. Persian script) cannot be shown by the
 * built-in Helvetica and become "?".
 * ===================================================================== */

import { moneyDigits } from './roundMoney.js';
import {
  getDirection, getLanguage, getNumberLocale, shortMonthYear, translateText,
} from './i18n.js';
import { gapTone } from './planTone.js';
import { planGroups, planGroupText } from './planSummary.js';
import { presetText, userText } from './userText.js';
import { fmtDate as localeFmtDate } from './money.js';
import { debtMagnitude } from '../utils.js';
import {
  REPORT_LOGO_HEIGHT, REPORT_LOGO_JPEG_BASE64, REPORT_LOGO_WIDTH,
} from './report-logo.js';
import { hasPersian, visualRuns } from './pdf-persian.js';

/* The Persian font (v14.7.0) is only loaded for a report that needs
 * it. Without it the PDF of فارسی stays English, as before. */
let persianFont = null;
export async function loadPdfFont(report) {
  if (!persianFont && (getLanguage() === 'fa' || hasPersian(JSON.stringify(report)))) {
    persianFont = (await import('./pdf-font-fa.js')).default;
  }
}
const isPersianPdf = () => getLanguage() === 'fa' && Boolean(persianFont);
const pdfLanguage = () => (isPersianPdf() ? 'fa' : getLanguage() === 'de' ? 'de' : 'en');
const numberLocale = () => ({ de: 'de-DE', fa: 'fa-IR', en: 'en-GB' })[pdfLanguage()];
/** Capitals of the translated label (a label in capitals has no translation). */
const capitals = (label) => READY + sanitizePdfText(label).toUpperCase();

const PAGE_W = 595.28; // A4 portrait
const PAGE_H = 841.89;
const MARGIN = 38;
const CONTENT_W = PAGE_W - MARGIN * 2;
const BOTTOM = PAGE_H - 48; // lowest content edge (footer sits below)
const PAGE_TOP = 50; // first content line on pages 2+ (running head above)

/* v13.17.9 report header logo: embedded JPEG (black ground, so the
 * white book stays visible on the light header band), decoded once.
 * Drawn inside the existing 34pt header band -- report layout,
 * colours and type sizes are otherwise unchanged. */
let reportLogoBytes = null;
function reportLogoJpegBytes() {
  if (!reportLogoBytes) {
    const binary = atob(REPORT_LOGO_JPEG_BASE64);
    reportLogoBytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  }
  return reportLogoBytes;
}

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const NAVY = hex('#104641');
const SECONDARY = hex('#145c55'); // dark teal (readable on main blend)
const SURFACE = hex('#F0F4F7'); // Light
const INK = hex('#202C39'); // Text
const GREY = hex('#5D6B7A');
const BORDER = hex('#DCE5EC');
/* All report colours at 40% transparency (v13.3). This PDF writer
 * emits no alpha, so fills use the exact blends on white below;
 * print/email CSS uses rgba(..., .4) instead. */
const MAIN = hex('#99EBE8'); // #00cdc6 at 40% over white
const MAIN_DARK = hex('#015f56'); // main-colour text on MAIN/white
const MAIN_LINE = hex('#017c70'); // net line (MAIN blend is 1.2:1 on white)
const WHITE = [1, 1, 1];
/* Semantic fills at 40% over white (KPI cards, charts, legends). */
const FILL_INCOME = hex('#B8F5D1'); // #4DE58C at 40%
const FILL_EXPENSES = hex('#F2A6A6'); // #DF2020 at 40%
const FILL_SAVING = hex('#A6F2EB'); // #20dfcc at 40%
const FILL_DEBT = hex('#F2D2A6'); // #DF8F20 at 40%
/* Darkened semantic text variants, >= 4.5:1 on white and Light. */
const POS = hex('#2A7E4D'); // Income text
const NEG = hex('#C91D1D'); // Expenses text
const WARN = hex('#915D15'); // Debt / warning text
const SAVING_TEXT = hex('#0b6e66');
/* KPI card 40% fill + readable navy text on that blend. */
const SEMANTIC_KPI = {
  income: { fill: FILL_INCOME, text: NAVY },
  expenses: { fill: FILL_EXPENSES, text: NAVY },
  saving: { fill: FILL_SAVING, text: NAVY },
  debt: { fill: FILL_DEBT, text: NAVY },
};
const CHART_MAIN = MAIN;
/* Donut / categorical series: main colour, then the semantic
 * fills (all at 40%), then navy/grey steps. */
const SERIES = [MAIN, FILL_EXPENSES, FILL_SAVING, FILL_DEBT,
  FILL_INCOME, NAVY, GREY, hex('#A9B8C6')];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_DE = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug',
  'Sep', 'Okt', 'Nov', 'Dez'];
const MONTH_NAMES_DE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni',
  'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

/* ---------------------------------------------------------- formatting */
const num = (v) => (v === null || v === undefined || !Number.isFinite(Number(v))
  ? null : Number(v));

function fmtNum(value, decimals = 2, maxDecimals = decimals) {
  const n = num(value);
  if (n === null) return '-';
  const rounded = Number(n.toFixed(maxDecimals)) + 0; // normalise -0.00
  return rounded.toLocaleString(numberLocale(), {
    minimumFractionDigits: decimals, maximumFractionDigits: maxDecimals,
  });
}
const fmtMoney = (value, currency) => (num(value) === null ? '-'
  : `${fmtNum(value, 2, moneyDigits(currency))}${currency ? ` ${currency}` : ''}`);
function fmtSigned(value, currency) {
  const n = num(value);
  if (n === null) return '-';
  const sign = n > 0 ? '+' : '';
  return `${sign}${fmtNum(n, 2, moneyDigits(currency))}${currency ? ` ${currency}` : ''}`;
}
const fmtPct = (value) => (num(value) === null ? '-' : `${fmtNum(value)}%`);
const fmtCount = (value) => (num(value) || 0).toLocaleString(numberLocale());
function fmtPrice(value) {
  const n = num(value);
  if (n === null) return '-';
  return n.toLocaleString(numberLocale(), { maximumFractionDigits: 5 });
}
const fmtHours = (value) => (num(value) === null ? '-' : `${fmtNum(value)} h`);
/** Compact axis money: 950 EUR / 1.3k EUR / 1.24M EUR (sign kept). */
function fmtCompact(value, currency) {
  const n = num(value);
  if (n === null) return '-';
  const abs = Math.abs(n);
  let short;
  if (abs >= 1e6) short = `${(n / 1e6).toLocaleString(numberLocale(), { maximumFractionDigits: 2 })}M`;
  else if (abs >= 1000) short = `${(n / 1000).toLocaleString(numberLocale(), { maximumFractionDigits: 1 })}k`;
  else short = n.toLocaleString(numberLocale(), { maximumFractionDigits: abs < 10 && abs % 1 !== 0 ? 1 : 0 });
  return currency ? `${short} ${currency}` : short;
}
const toneColor = (value) => (num(value) > 0 ? POS : num(value) < 0 ? NEG : INK);

/** ISO date/datetime -> dd/mmm/yyyy (01/Jul/2025). */
export function formatReportDate(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return String(value || '');
  if (isPersianPdf()) return localeFmtDate(match[0]);
  const months = getLanguage() === 'de' ? MONTHS_DE : MONTHS;
  const month = months[Number(match[2]) - 1];
  return month ? `${match[3]}/${month}/${match[1]}` : String(value);
}
function monthLabel(key, label) {
  const match = String(key || '').match(/^(\d{4})-(\d{2})/);
  if (match && isPersianPdf()) return shortMonthYear(Number(match[1]), Number(match[2]));
  const names = getLanguage() === 'de' ? MONTH_NAMES_DE : MONTH_NAMES;
  if (match && names[Number(match[2]) - 1]) {
    return `${names[Number(match[2]) - 1]} ${match[1]}`;
  }
  return String(label || key || '');
}
const shortMonth = (key) => {
  const match = String(key || '').match(/^(\d{4})-(\d{2})/);
  if (match && isPersianPdf()) return shortMonthYear(Number(match[1]), Number(match[2]));
  const months = getLanguage() === 'de' ? MONTHS_DE : MONTHS;
  return match && months[Number(match[2]) - 1]
    ? `${months[Number(match[2]) - 1]} '${match[1].slice(2)}` : String(key || '');
};
function cleanPeriodLabel(report) {
  const period = report.period || {};
  const label = String(period.label || '');
  // Custom-range labels arrive as ISO dates; show dd/mmm/yyyy instead.
  if (/\d{4}-\d{2}-\d{2}/.test(label) || !label) {
    return `${formatReportDate(period.start)} to ${formatReportDate(period.end)}`;
  }
  return label;
}
function cleanGeneratedLabel(report) {
  let label = String(report.generated_at_label || '');
  if (!label && report.generated_at) label = formatReportDate(report.generated_at);
  // "18 December 2026, 02:03 CET" -> "18/Dec/2026, 02:03 CET"
  MONTH_NAMES.forEach((name, i) => {
    label = label.replace(new RegExp(`(\\d{1,2}) ${name} (\\d{4})`),
      (m, d, y) => `${d.padStart(2, '0')}/${MONTHS[i]}/${y}`);
  });
  return label.replace(/\d{4}-\d{2}-\d{2}/g, (d) => formatReportDate(d));
}
const titleCase = (value) => String(value || '').replace(/[_-]+/g, ' ')
  .trim().replace(/\b\w/g, (c) => c.toUpperCase());
const statusLabel = (value) => ({
  on_track: 'On track', near_limit: 'Near limit', exceeded: 'Exceeded',
  target_reached: 'Target reached', fx_missing: 'FX rate missing',
  in_progress: 'In progress', achieved: 'Achieved', missed: 'Missed',
  planned: 'Planned', break_even: 'Break even',
}[value] || titleCase(value));

/* ----------------------------------------------------- text encoding */
// WinAnsi-safe text: smart punctuation becomes plain ASCII (hyphens,
// straight quotes), the middle dot and Latin-1 letters are kept and
// encoded as single WinAnsi bytes below.
// A line that is translated already starts with this mark: translating
// its pieces again mixed the languages ("converted bis base").
const READY = '\u2060';
export function sanitizePdfText(value) {
  const raw = String(value ?? '');
  if (raw.startsWith(READY)) return raw.slice(1);
  const language = pdfLanguage();
  let source = language === 'en' ? raw : translateText(raw);
  // The app writes these sentences with a long dash.
  if (language !== 'en' && source === raw && raw.includes(' - ')) source = translateText(raw.replace(/ - /g, ' — '));
  if (language === 'fa' && source !== raw) {
    // Persian digits, but never inside a name such as N26.
    source = source.replace(/(?<![A-Za-z0-9_@.-])\d+(?![A-Za-z0-9_@])/g,
      (digits) => digits.replace(/\d/g, (d) => String.fromCharCode(0x6F0 + Number(d))));
  }
  return source
    .replace(/[\u2068\u2069]/g, '') // userText() marks
    .replace(/[‐-―−]/g, '-')
    .replace(/[‘’‚]/g, "'")
    .replace(/[“”„]/g, '"')
    .replace(/…/g, '...')
    .replace(/[•·]/g, '·')
    .replace(/×/g, 'x')
    .replace(/→/g, '->')
    .replace(/≤/g, '<=').replace(/≥/g, '>=')
    .replace(/ /g, ' ')
    .replace(/[\u200d-\u200f\u202a-\u202e\u2066-\u2067]/g, '')
    .replace(persianFont ? /[^\x20-\x7E\xA0-\xFF€\u0600-\u06FF\u200c]/g
      : /[^\x20-\x7E\xA0-\xFF€]/g, '?');
}
const WINANSI_EXTRA = { '€': 0x80 };
function pdfString(value) {
  let out = '';
  for (const ch of sanitizePdfText(value)) {
    const code = WINANSI_EXTRA[ch] ?? ch.codePointAt(0);
    if (ch === '\\' || ch === '(' || ch === ')') out += `\\${ch}`;
    else if (code < 0x20 || code > 0x7E) out += `\\${code.toString(8).padStart(3, '0')}`;
    else out += ch;
  }
  return `(${out})`;
}

/** Document title: UTF-16 when it is not plain Latin text. */
function infoString(value) {
  const clean = sanitizePdfText(value);
  if (!hasPersian(clean)) return pdfString(READY + clean);
  return `<feff${[...clean].map((ch) => ch.charCodeAt(0).toString(16).padStart(4, '0')).join('')}>`;
}

/* Helvetica / Helvetica-Bold advance widths (units per 1000 em) for
 * printable ASCII; digits are tabular in both faces. */
const WIDTHS = {
  F1: [278, 278, 355, 556, 556, 889, 667, 222, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015,
    667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778,
    722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556,
    500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500,
    278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584],
  F2: [278, 333, 474, 556, 556, 889, 722, 278, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975,
    722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778,
    722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 474, 556, 333, 556, 611,
    556, 611, 611, 278, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556,
    333, 611, 556, 722, 556, 556, 500, 334, 280, 334, 584],
};
const latinWidth = (text, font) => {
  const widths = WIDTHS[font] || WIDTHS.F1;
  let total = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0);
    total += code >= 32 && code <= 126 ? widths[code - 32] : 556;
  }
  return total;
};
const persianGlyphs = (text, font) => {
  const { glyphs } = persianFont[font === 'F2' ? 'F4' : 'F3'];
  return [...text].map((ch) => glyphs[ch] || [0, 0]);
};
/** The line as it is drawn: runs with their font, width and content. */
function lineRuns(clean, size, font, tracking) {
  if (!persianFont || !hasPersian(clean)) {
    return [{
      font, content: pdfString(READY + clean),
      width: (latinWidth(clean, font) / 1000) * size + tracking * Math.max(0, clean.length - 1),
      tracking,
    }];
  }
  return visualRuns(clean, isPersianPdf()).map(({ text, persian }) => {
    if (!persian) {
      return { font, content: pdfString(READY + text), width: (latinWidth(text, font) / 1000) * size };
    }
    const glyphs = persianGlyphs(text, font);
    return {
      font: font === 'F2' ? 'F4' : 'F3',
      content: `<${glyphs.map(([id]) => id.toString(16).padStart(4, '0')).join('')}>`,
      width: (glyphs.reduce((total, [, width]) => total + width, 0) / 1000) * size,
    };
  });
}
function textWidth(text, size, font = 'F1', tracking = 0) {
  return lineRuns(sanitizePdfText(text), size, font, tracking)
    .reduce((total, run) => total + run.width, 0);
}
/** PDF operators for one clean line at x, baseline y. */
function textOps(clean, x, y, { size, font, color, tracking = 0 }) {
  let at = x;
  return lineRuns(clean, size, font, tracking).map((run) => {
    const op = `BT /${run.font} ${size} Tf ${run.tracking || 0} Tc ${rgb(color)} rg `
      + `${at.toFixed(1)} ${y.toFixed(1)} Td ${run.content} Tj ET`;
    at += run.width;
    return op;
  }).join('\n');
}
function wrapText(text, maxWidth, size, font = 'F1', tracking = 0) {
  // Every piece is measured and returned as ready: translated once.
  const widthOf = (piece) => textWidth(READY + piece, size, font, tracking);
  const words = sanitizePdfText(text).split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let line = '';
  const pushLongWord = (word) => {
    // A single over-long word is hard-split, never clipped.
    let rest = word;
    while (widthOf(rest) > maxWidth && rest.length > 1) {
      let cut = rest.length - 1;
      while (cut > 1 && widthOf(rest.slice(0, cut)) > maxWidth) cut -= 1;
      // Better after a hyphen than in the middle of a syllable.
      const hyphen = rest.lastIndexOf('-', cut - 1);
      if (hyphen > 2) cut = hyphen + 1;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    return rest;
  };
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (widthOf(candidate) <= maxWidth) {
      line = candidate;
    } else {
      if (line) lines.push(line);
      line = widthOf(word) > maxWidth ? pushLongWord(word) : word;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines.map((piece) => READY + piece) : [''];
}
const truncate = (text, maxWidth, size, font = 'F1') => {
  const clean = READY + sanitizePdfText(text);
  if (textWidth(clean, size, font) <= maxWidth) return clean;
  let cut = clean;
  while (cut.length > 2 && textWidth(`${cut}...`, size, font) > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return `${cut}...`;
};
/** Largest size <= start at which text fits maxWidth (floor min). */
function fitSize(text, maxWidth, start, min, font = 'F2') {
  let size = start;
  while (size > min && textWidth(text, size, font) > maxWidth) size -= 0.5;
  return size;
}

/* ------------------------------------------------------- chart scales */
function niceScale(min, max, targetTicks = 4) {
  let lo = Math.min(0, min);
  let hi = Math.max(0, max);
  if (lo === hi) hi = lo + 1;
  const rawStep = (hi - lo) / targetTicks;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude)
    .find((s) => s >= rawStep) || 10 * magnitude;
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 1000; v += step) {
    ticks.push(Math.round(v * 1e6) / 1e6);
  }
  return { lo, hi, step, ticks };
}
/** Indices of x labels that fit without touching (first + last kept). */
function labelIndices(count, maxLabels) {
  if (count <= maxLabels) return [...Array(count).keys()];
  const step = Math.ceil(count / maxLabels);
  const picked = [];
  for (let i = 0; i < count; i += step) picked.push(i);
  if (picked[picked.length - 1] !== count - 1) {
    if (count - 1 - picked[picked.length - 1] < step * 0.7) picked.pop();
    picked.push(count - 1);
  }
  return picked;
}

/* ------------------------------------------------------- layout engine */
const rgb = (c) => `${c[0].toFixed(3)} ${c[1].toFixed(3)} ${c[2].toFixed(3)}`;

class Layout {
  constructor(density = 1) {
    // Spacing density for the two-pass pagination: scales gaps,
    // card/chart heights and row padding only -- never font sizes.
    this.density = density;
    this.pages = [{ ops: [], images: [], endY: 30 }];
    this.y = 30; // cursor, points from the top edge
    this.bottom = BOTTOM; // measure passes raise this to a tall page
    this.pending = []; // deferred heading/intro, kept with next block
    this.blockDepth = 0;
    this.rtl = isPersianPdf(); // فارسی: the page is mirrored
  }

  /** Left edge of something `width` wide, mirrored in فارسی. */
  left(x, width = 0) { return this.rtl ? PAGE_W - x - width : x; }

  /** Charts run from left to right in every language, as on screen. */
  chart(draw) {
    const { rtl } = this;
    this.rtl = false;
    try { draw(); } finally { this.rtl = rtl; }
  }

  /** Scaled spacing. */
  sp(value) { return value * this.density; }

  get page() { return this.pages[this.pages.length - 1]; }

  newPage() {
    this.page.endY = Math.max(this.page.endY, this.y);
    this.pages.push({ ops: [], images: [], endY: PAGE_TOP });
    this.y = PAGE_TOP; // leave room for the running head
  }

  /** Start a new page unless this one is still empty (no blank pages). */
  breakPage() {
    if (this.page.ops.length && this.y > PAGE_TOP + 4) this.newPage();
  }

  ensure(height) {
    if (this.y + height > this.bottom && this.y > PAGE_TOP + 4) this.newPage();
  }

  /** Defer a heading/intro so it is measured and kept with the
   *  next block instead of stranding at a page foot. */
  defer(fn) { this.pending.push(fn); }

  /** Render any deferred heading/intro as its own block. */
  flushPending() { if (this.pending.length) this.block(() => {}); }

  /**
   * Keep-together block (v13.0): measure the block on a virtual
   * tall page at shrinking spacing densities, then draw it at the
   * largest density that fits the space left on this page. If no
   * density fits here but one fits a fresh page, break before the
   * block so it stays whole. Only a block taller than a full page
   * is drawn compactly in place and allowed to split (tables split
   * at row boundaries with a repeated header; charts/KPI rows are
   * still kept whole by their own ensure()).
   */
  block(fn) {
    if (this.blockDepth > 0) { fn(this); return; }
    const pending = this.pending.splice(0);
    const run = (l) => {
      l.blockDepth += 1;
      try { pending.forEach((p) => p(l)); fn(l); } finally { l.blockDepth -= 1; }
    };
    const base = this.density;
    const scales = [1, 0.96, 0.92, 0.88, 0.84, 0.8, 0.76, 0.72, 0.68, 0.64];
    const remaining = this.bottom - this.y;
    const usable = this.bottom - PAGE_TOP;
    const heights = new Array(scales.length).fill(null);
    const measureAt = (i) => {
      if (heights[i] === null) {
        const measure = new Layout(base * scales[i]);
        measure.bottom = 1e7; // one tall page: pure content height
        measure.y = Math.max(this.y, PAGE_TOP);
        const start = measure.y;
        run(measure);
        heights[i] = measure.y - start;
      }
      return heights[i];
    };
    // Heights shrink monotonically with scale: binary-search the
    // largest scale that fits (remaining space first, else a
    // fresh page), measuring only a few scales per block.
    let idx = -1;
    if (measureAt(0) <= remaining) {
      idx = 0;
    } else if (measureAt(scales.length - 1) <= Math.max(remaining, usable)) {
      const target = heights[scales.length - 1] <= remaining ? remaining : usable;
      let lo = 1;
      let hi = scales.length - 1;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (measureAt(mid) <= target) hi = mid; else lo = mid + 1;
      }
      idx = lo;
      if (target === usable) this.breakPage(); // whole block moves
    } else {
      // Taller than a page even fully compacted: unavoidable split.
      idx = scales.length - 1;
      if (remaining < 170 && this.y > PAGE_TOP + 4) this.newPage();
    }
    this.density = base * scales[idx];
    try { run(this); } finally { this.density = base; }
  }

  rect(x0, top, width, height, fill, stroke = null, lineWidth = 0.5) {
    const x = this.left(x0, width);
    const y = PAGE_H - top - height;
    let op = '';
    if (fill) op += `${rgb(fill)} rg `;
    if (stroke) op += `${rgb(stroke)} RG ${lineWidth} w `;
    op += `${x.toFixed(1)} ${y.toFixed(1)} ${width.toFixed(1)} ${height.toFixed(1)} re `;
    op += fill && stroke ? 'B' : fill ? 'f' : 'S';
    this.page.ops.push(op);
  }

  roundedRect(x0, top, width, height, radius, fill, stroke = null, lineWidth = 0.6) {
    const x = this.left(x0, width);
    const r = Math.min(radius, width / 2, height / 2);
    const y0 = PAGE_H - top - height; // bottom
    const y1 = PAGE_H - top; // top
    const k = r * 0.5523;
    const p = (px, py) => `${px.toFixed(1)} ${py.toFixed(1)}`;
    let op = '';
    if (fill) op += `${rgb(fill)} rg `;
    if (stroke) op += `${rgb(stroke)} RG ${lineWidth} w `;
    op += `${p(x + r, y0)} m ${p(x + width - r, y0)} l `
      + `${p(x + width - r + k, y0)} ${p(x + width, y0 + r - k)} ${p(x + width, y0 + r)} c `
      + `${p(x + width, y1 - r)} l `
      + `${p(x + width, y1 - r + k)} ${p(x + width - r + k, y1)} ${p(x + width - r, y1)} c `
      + `${p(x + r, y1)} l `
      + `${p(x + r - k, y1)} ${p(x, y1 - r + k)} ${p(x, y1 - r)} c `
      + `${p(x, y0 + r)} l `
      + `${p(x, y0 + r - k)} ${p(x + r - k, y0)} ${p(x + r, y0)} c h `;
    op += fill && stroke ? 'B' : fill ? 'f' : 'S';
    this.page.ops.push(op);
  }

  line(x1, top1, x2, top2, color = BORDER, width = 0.5, dash = null) {
    this.page.ops.push(
      `${rgb(color)} RG ${width} w ${dash ? `[${dash}] 0 d ` : ''}`
      + `${this.left(x1).toFixed(1)} ${(PAGE_H - top1).toFixed(1)} m `
      + `${this.left(x2).toFixed(1)} ${(PAGE_H - top2).toFixed(1)} l S${dash ? ' [] 0 d' : ''}`,
    );
  }

  polyline(points, color, width = 1.6) {
    if (points.length < 2) return;
    const ops = [`${rgb(color)} RG ${width} w 1 J 1 j`];
    points.forEach(([x, top], i) => {
      ops.push(`${x.toFixed(1)} ${(PAGE_H - top).toFixed(1)} ${i === 0 ? 'm' : 'l'}`);
    });
    ops.push('S');
    this.page.ops.push(ops.join(' '));
  }

  circle(cx0, top, radius, fill, stroke = null, lineWidth = 0.8) {
    const cx = this.left(cx0);
    const cy = PAGE_H - top;
    const k = radius * 0.5523;
    const p = (px, py) => `${px.toFixed(1)} ${py.toFixed(1)}`;
    let op = '';
    if (fill) op += `${rgb(fill)} rg `;
    if (stroke) op += `${rgb(stroke)} RG ${lineWidth} w `;
    op += `${p(cx + radius, cy)} m `
      + `${p(cx + radius, cy + k)} ${p(cx + k, cy + radius)} ${p(cx, cy + radius)} c `
      + `${p(cx - k, cy + radius)} ${p(cx - radius, cy + k)} ${p(cx - radius, cy)} c `
      + `${p(cx - radius, cy - k)} ${p(cx - k, cy - radius)} ${p(cx, cy - radius)} c `
      + `${p(cx + k, cy - radius)} ${p(cx + radius, cy - k)} ${p(cx + radius, cy)} c h `;
    op += fill && stroke ? 'B' : fill ? 'f' : 'S';
    this.page.ops.push(op);
  }

  /** Donut slice between two angles (radians, 0 = east, CCW positive). */
  donutSlice(cx0, top, rOuter, rInner, a0, a1, fill) {
    const cx = this.left(cx0);
    const cy = PAGE_H - top;
    const steps = Math.max(2, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 36)));
    const point = (r, a) => `${(cx + r * Math.cos(a)).toFixed(1)} ${(cy + r * Math.sin(a)).toFixed(1)}`;
    let op = `${rgb(fill)} rg ${rgb(WHITE)} RG 1.4 w `;
    for (let i = 0; i <= steps; i += 1) {
      const a = a0 + ((a1 - a0) * i) / steps;
      op += `${point(rOuter, a)} ${i === 0 ? 'm' : 'l'} `;
    }
    for (let i = steps; i >= 0; i -= 1) {
      const a = a0 + ((a1 - a0) * i) / steps;
      op += `${point(rInner, a)} l `;
    }
    op += 'h B';
    this.page.ops.push(op);
  }

  /** Draw one line; `top` is the top of the text box. */
  text(str, x, top, {
    size = 9.5, font = 'F1', color = INK, align = 'left', width = 0, tracking = 0,
  } = {}) {
    const clean = sanitizePdfText(str);
    if (!clean) return;
    const lineWidth = textWidth(READY + clean, size, font, tracking);
    let drawX = x;
    if (align === 'right') drawX = x + width - lineWidth;
    else if (align === 'center') drawX = x + (width - lineWidth) / 2;
    this.page.ops.push(textOps(clean, this.left(drawX, lineWidth), PAGE_H - top - size * (this.rtl ? 0.92 : 1),
      { size, font, color, tracking }));
  }

  paragraph(str, { size = 8.8, leading = 10.8, color = GREY, spaceAfter = 4 } = {}) {
    leading = Math.max(10.2, leading * this.density);
    for (const lineText of wrapText(str, CONTENT_W, size)) {
      this.ensure(leading);
      this.text(lineText, MARGIN, this.y, { size, color });
      this.y += leading;
    }
    this.y += this.sp(spaceAfter);
  }

  heading(number, title) {
    this.ensure(54); // heading + rule + first content stay together
    if (this.y > 62) this.y += this.sp(6);
    this.text(number ? `${number}. ${title}` : title, MARGIN, this.y,
      { size: 11, font: 'F2', color: NAVY });
    this.y += 13.5;
    // No heading underline accent segment (v13.2): one neutral hairline.
    this.line(MARGIN, this.y, MARGIN + CONTENT_W, this.y, BORDER, 0.6);
    this.y += this.sp(6);
  }

  subheading(title, keepWith = 56) {
    this.ensure(18 + keepWith * this.density);
    if (this.y > 62) this.y += this.sp(4);
    this.text(title, MARGIN, this.y, { size: 9.5, font: 'F2', color: NAVY });
    this.y += 11.5;
  }

  /**
   * Unified KPI cards: equal height within each row, NO top accent
   * line on any card (v13.2), label wraps, value shrinks to fit
   * then wraps, sub wraps. Nothing is ever clipped.
   * cards: {label, value, sub?, semantic?} -- a semantic card
   * (income/expenses/saving/debt) is filled with the semantic
   * colour at 40% and navy text on it; other cards stay white/navy.
   */
  kpiCards(cards, cols = 3) {
    if (!cards.length) return;
    const gap = this.sp(4.5);
    const cardW = (CONTENT_W - gap * (cols - 1)) / cols;
    const pad = 5;
    const valueStart = cols >= 4 ? 10 : 10.5;
    for (let i = 0; i < cards.length; i += cols) {
      const row = cards.slice(i, i + cols);
      const prepared = row.map((card) => {
        const labelLines = wrapText(capitals(card.label),
          cardW - pad * 2, 7, 'F2', 0.35);
        const valueSize = fitSize(card.value, cardW - pad * 2, valueStart, 9);
        const valueLines = wrapText(card.value, cardW - pad * 2, valueSize, 'F2');
        const subLines = card.sub ? wrapText(card.sub, cardW - pad * 2, 7.5) : [];
        const height = this.sp(pad) + labelLines.length * 8.5 + this.sp(2)
           + valueLines.length * (valueSize + 1.5)
          + (subLines.length ? this.sp(1) + subLines.length * 9 : 0)
          + this.sp(pad - 2);
        return { card, labelLines, valueSize, valueLines, subLines, height };
      });
      const rowH = Math.max(this.sp(36), ...prepared.map((p) => p.height));
      this.ensure(rowH + 3);
      const top = this.y;
      prepared.forEach((p, j) => {
        const x = MARGIN + j * (cardW + gap);
        const sem = SEMANTIC_KPI[p.card.semantic];
        this.roundedRect(x, top, cardW, rowH, 3,
          sem ? sem.fill : WHITE, sem ? sem.fill : BORDER, 0.6);
        let cy = top + this.sp(pad) + 1;
        p.labelLines.forEach((lineText) => {
          this.text(lineText, x + pad, cy,
            { size: 7, font: 'F2', color: sem ? sem.text : GREY, tracking: 0.35 });
          cy += 8.5;
        });
        cy += this.sp(2);
        p.valueLines.forEach((lineText) => {
          this.text(lineText, x + pad, cy, {
            size: p.valueSize, font: 'F2', color: sem ? sem.text : NAVY,
          });
          cy += p.valueSize + 1.5;
        });
        if (p.subLines.length) {
          cy += this.sp(1);
          p.subLines.forEach((lineText) => {
            this.text(lineText, x + pad, cy,
              { size: 7.5, color: sem ? sem.text : GREY });
            cy += 9;
          });
        }
      });
      this.y += rowH + gap;
    }
    this.y += this.sp(1);
  }

  /** Label/value ledger, two pairs per row (meta block). */
  ledger(pairs, fractions = [0.27, 0.23, 0.27, 0.23]) {
    const widths = fractions.map((f) => CONTENT_W * f);
    const xs = [MARGIN];
    widths.forEach((w) => xs.push(xs[xs.length - 1] + w));
    for (let i = 0; i < pairs.length; i += 2) {
      const rowPairs = pairs.slice(i, i + 2);
      const labelLines = rowPairs.map(([label]) => wrapText(label, widths[0] - 12, 8.8));
      const valueLines = rowPairs.map(([, value]) => wrapText(value, widths[1] - 12, 9, 'F2'));
      const lines = Math.max(...labelLines.map((l) => l.length),
        ...valueLines.map((l) => l.length), 1);
      const height = lines * 10.8 + this.sp(6);
      this.ensure(height + 2);
      const top = this.y;
      if ((i / 2) % 2 === 1) this.rect(MARGIN, top, CONTENT_W, height, SURFACE);
      rowPairs.forEach(([label, value], j) => {
        labelLines[j].forEach((lineText, k) => this.text(lineText, xs[j * 2] + 6,
          top + 3 + k * 10.8, { size: 8.8, color: GREY }));
        valueLines[j].forEach((lineText, k) => this.text(lineText, xs[j * 2 + 1],
          top + 3 + k * 10.8,
          { size: 9, font: 'F2', align: 'right', width: widths[1] - 6 }));
      });
      this.y += height;
      const last = i + 2 >= pairs.length;
      this.line(MARGIN, this.y, MARGIN + CONTENT_W, this.y,
        BORDER, last ? 0.9 : 0.5);
    }
    this.y += this.sp(5);
  }

  /**
   * Aligned table. cells: string | {text, color, bold}. align: array of
   * 'left'|'right'|'center' per column. Header repeats on every page;
   * the totals row never sits alone at the top of a page.
   */
  table(headers, rows, fractions, { align = [], totals = null, fontSize = 8.2 } = {}) {
    const total = fractions.reduce((s, f) => s + f, 0);
    const widths = fractions.map((f) => (CONTENT_W * f) / total);
    const xs = [MARGIN];
    widths.forEach((w) => xs.push(xs[xs.length - 1] + w));
    const leading = fontSize + Math.max(1.1, 1.9 * this.density);
    const cellLines = (cell, col, bold, size = fontSize) => wrapText(
      typeof cell === 'object' && cell !== null ? cell.text : cell,
      widths[col] - 10, size, bold ? 'F2' : 'F1',
    );
    const rowHeight = (cells, bold, size = fontSize) => Math.max(
      ...cells.map((cell, col) => cellLines(cell, col,
        bold || (typeof cell === 'object' && cell !== null && cell.bold), size).length), 1,
    ) * leading + this.sp(3.4);

    // A header word is never split: the header gets smaller instead.
    const headerSize = Math.min(...headers.map((cell, col) => String(sanitizePdfText(cell)).split(/\s+/)
      .reduce((size, word) => fitSize(READY + word, widths[col] - 10, size, 6), fontSize)));
    const drawRow = (cells, { header = false, bold = false, zebra = false } = {}) => {
      const size = header ? headerSize : fontSize;
      const height = rowHeight(cells, header || bold, size);
      const top = this.y;
      if (header) this.rect(MARGIN, top, CONTENT_W, height, MAIN);
      else if (bold) this.rect(MARGIN, top, CONTENT_W, height, SURFACE);
      else if (zebra) this.rect(MARGIN, top, CONTENT_W, height, SURFACE);
      cells.forEach((cell, col) => {
        const obj = typeof cell === 'object' && cell !== null ? cell : {};
        const cellAlign = align[col] || 'left';
        cellLines(cell, col, header || bold || obj.bold, size).forEach((lineText, k) => {
          const x = cellAlign === 'right' ? xs[col] : xs[col] + 5;
          const width = cellAlign === 'left' ? 0 : widths[col] - 5;
          this.text(lineText, x, top + this.sp(1.7) + k * leading, {
            size,
            font: header || bold || obj.bold ? 'F2' : 'F1',
            color: header ? NAVY : (obj.color || INK),
            align: cellAlign,
            width,
          });
        });
      });
      // Bank-statement grid: horizontal hairlines only, no verticals.
      this.line(MARGIN, top + height, MARGIN + CONTENT_W, top + height,
        BORDER, header ? 0.8 : 0.4);
      if (bold) this.line(MARGIN, top, MARGIN + CONTENT_W, top, BORDER, 0.8);
      this.y += height;
      return height;
    };

    const headerHeight = rowHeight(headers, true, headerSize);
    const firstRows = rows.slice(0, 2)
      .reduce((s, r) => s + rowHeight(r, false), 0);
    this.ensure(headerHeight + firstRows);
    drawRow(headers, { header: true });
    rows.forEach((row, index) => {
      const isLast = index === rows.length - 1;
      // Totals stay with the last row; when only the final two rows
      // remain, keep that pair (plus totals) together so the next
      // page never opens with a lone row above the total.
      const tail = totals && index >= rows.length - 2 && rows.length > 2
        ? rows.slice(index).reduce((sum, r) => sum + rowHeight(r, false), 0)
          + rowHeight(totals, true)
        : 0;
      const needed = index === rows.length - 2 && tail && this.y > 120
        ? tail
        : rowHeight(row, false) + (isLast && totals ? rowHeight(totals, true) : 0);
      if (this.y + needed > this.bottom) {
        this.newPage();
        drawRow(headers, { header: true }); // repeated header row
      }
      drawRow(row, { zebra: index % 2 === 1 });
    });
    if (totals) {
      if (this.y + rowHeight(totals, true) > this.bottom) {
        this.newPage();
        drawRow(headers, { header: true });
      }
      drawRow(totals, { bold: true });
    }
    this.y += this.sp(5);
  }
}

/* ------------------------------------------------------------ charts */
const sum = (rows, key) => rows.reduce((total, row) => total + (num(row[key]) || 0), 0);

/** Legend swatches + labels, wrapping onto extra rows as needed. */
function legend(layout, items, x, top, maxWidth) {
  let cx = x;
  let cy = top;
  items.forEach((item) => {
    const w = 13 + textWidth(item.label, 7.5) + 13;
    if (cx + w > x + maxWidth && cx > x) { cx = x; cy += 12; }
    if (item.line) layout.line(cx, cy + 4.5, cx + 11, cy + 4.5, item.color, 1.6);
    else layout.roundedRect(cx, cy + 1, 8, 8, 1.5, item.color);
    layout.text(item.label, cx + 13, cy, { size: 7.5, color: INK });
    cx += w;
  });
  return cy + 12;
}
function legendRows(items, maxWidth) {
  let rows = 1;
  let cx = 0;
  items.forEach((item) => {
    const w = 13 + textWidth(item.label, 7.5) + 13;
    if (cx + w > maxWidth && cx > 0) { rows += 1; cx = 0; }
    cx += w;
  });
  return rows;
}

/**
 * Grouped monthly bars + net line. series: [{key,label,color}] with
 * non-negative values; debt is always a positive magnitude. X labels
 * are thinned so they never overlap.
 */
function groupedBars(layout, { labels, series, lineValues, lineLabel, base, labelW = 52 }) {
  const plotH = 74 * layout.density;
  const legendItems = [...series.map((s) => ({
    label: s.label, color: typeof s.color === 'function' ? FILL_INCOME : s.color,
  })),
    ...(lineValues ? [{ label: lineLabel, line: true, color: MAIN_LINE }] : [])];
  const cardH = layout.sp(8) + plotH + 15 + legendRows(legendItems, CONTENT_W - 24) * 11.5 + layout.sp(5);
  layout.ensure(cardH + 4);
  const top = layout.y;
  layout.roundedRect(MARGIN, top, CONTENT_W, cardH, 3, WHITE, BORDER, 0.6);
  const plotX0 = MARGIN + 58;
  const plotX1 = MARGIN + CONTENT_W - 12;
  const plotTop = top + layout.sp(7);
  const plotBottom = plotTop + plotH;
  const allValues = series.flatMap((s) => s.values)
    .concat(lineValues || []);
  const scale = niceScale(Math.min(0, ...allValues), Math.max(0, ...allValues));
  const yOf = (v) => plotBottom - ((v - scale.lo) / (scale.hi - scale.lo)) * plotH;
  layout.chart(() => {
  scale.ticks.forEach((tick) => {
    const y = yOf(tick);
    layout.line(plotX0, y, plotX1, y, BORDER, 0.5, tick === 0 ? null : '2 3');
    layout.text(fmtCompact(tick, base), MARGIN + 6, y - 3.5,
      { size: 7.5, color: GREY, align: 'right', width: 46 });
  });
  const n = labels.length;
  const groupW = (plotX1 - plotX0) / Math.max(1, n);
  const barW = Math.max(1.6, Math.min(13, (groupW * 0.72) / Math.max(1, series.length)));
  const barsW = barW * series.length + (series.length - 1) * 1.2;
  labels.forEach((label, i) => {
    const cx = plotX0 + groupW * (i + 0.5);
    series.forEach((s, j) => {
      const v = s.values[i] || 0;
      if (!v) return;
      const x = cx - barsW / 2 + j * (barW + 1.2);
      const yTop = yOf(Math.max(0, v));
      const yBottom = yOf(Math.min(0, v));
      layout.rect(x, yTop, barW, Math.max(1, yBottom - yTop),
        typeof s.color === 'function' ? s.color(v) : s.color);
    });
  });
  if (lineValues) {
    const points = lineValues.map((v, i) => [
      plotX0 + groupW * (i + 0.5), yOf(v || 0),
    ]);
    layout.polyline(points, MAIN_LINE, 1.4);
    if (n <= 18) {
      points.forEach(([x, y]) => layout.circle(x, y, 2.2, WHITE, MAIN_LINE, 1.1));
    }
  }
  const maxLabels = Math.max(2, Math.floor((plotX1 - plotX0) / labelW));
  labelIndices(n, maxLabels).forEach((i) => {
    const cx = plotX0 + groupW * (i + 0.5);
    layout.text(labels[i], cx - labelW / 2, plotBottom + 5,
      { size: 7.5, color: GREY, align: 'center', width: labelW });
  });
  });
  legend(layout, legendItems, MARGIN + 12, plotBottom + 18, CONTENT_W - 24);
  layout.y += cardH + layout.sp(6);
}

/** Spending donut: centre total + full legend (name, share, amount). */
function donut(layout, rows, base) {
  const sorted = [...rows].filter((r) => num(r.amount) > 0)
    .sort((a, b) => num(b.amount) - num(a.amount));
  if (!sorted.length) return;
  const grouped = sorted.length > 8
    ? [...sorted.slice(0, 7), {
      name: 'Other', amount: sum(sorted.slice(7), 'amount'),
      count: sum(sorted.slice(7), 'count'),
    }]
    : sorted;
  const total = sum(grouped, 'amount');
  const legendX = MARGIN + 156;
  const legendW = CONTENT_W - 156 - 12;
  const prepared = grouped.map((row, i) => {
    const nameLines = wrapText(row.name, legendW - 108, 8.2);
    return { row, color: SERIES[i % SERIES.length], nameLines };
  });
  const legendH = prepared.reduce(
    (s, p) => s + Math.max(14, p.nameLines.length * 10 + 4), 0);
  const cardH = Math.max(118 * layout.density, legendH + layout.sp(11));
  layout.ensure(cardH + 4);
  const top = layout.y;
  layout.roundedRect(MARGIN, top, CONTENT_W, cardH, 3, WHITE, BORDER, 0.6);
  const cx = MARGIN + 78;
  const cy = top + cardH / 2;
  let angle = Math.PI / 2;
  grouped.forEach((row, i) => {
    const sweep = (num(row.amount) / total) * Math.PI * 2;
    layout.donutSlice(cx, cy, 48, 31, angle - sweep, angle,
      SERIES[i % SERIES.length]);
    angle -= sweep;
  });
  layout.text(capitals('Total'), cx - 36, cy - 17,
    { size: 7.5, font: 'F2', color: GREY, align: 'center', width: 72, tracking: 0.6 });
  const totalText = fmtCompact(total, base);
  layout.text(totalText, cx - 35, cy - 7, {
    size: fitSize(totalText, 64, 11, 8.5), font: 'F2', color: NAVY,
    align: 'center', width: 70,
  });
  layout.text(fmtMoney(total, base), cx - 35, cy + 9,
    { size: 7.5, color: GREY, align: 'center', width: 70 });
  let ly = top + (cardH - legendH) / 2;
  prepared.forEach((p) => {
    const rowH = Math.max(14, p.nameLines.length * 10 + 4);
    layout.circle(legendX + 4, ly + 6, 4, p.color);
    p.nameLines.forEach((lineText, k) => {
      layout.text(lineText, legendX + 14, ly + 1 + k * 10, { size: 8.2, color: INK });
    });
    layout.text(fmtPct((num(p.row.amount) / total) * 100),
      legendX + legendW - 108, ly + 1,
      { size: 8.2, color: GREY, align: 'right', width: 44 });
    layout.text(fmtMoney(p.row.amount, base),
      legendX + legendW - 62, ly + 1,
      { size: 8.2, font: 'F2', color: NAVY, align: 'right', width: 62 });
    ly += rowH;
  });
  layout.y += cardH + layout.sp(6);
}

/**
 * Horizontal signed bars. The label column is sized to the longest
 * label (wrapping to a second line when needed) so names such as
 * "London-New York overlap" and "No strategy" are never clipped;
 * values sit in their own right-hand column.
 */
function horizontalBars(layout, rows, base) {
  if (!rows.length) return;
  const valueW = 78;
  const labelW = Math.min(148, Math.max(72,
    ...rows.map((r) => textWidth(r.name, 8.2) + 8)));
  const plotX0 = MARGIN + 12 + labelW;
  const plotX1 = MARGIN + CONTENT_W - 12 - valueW;
  const prepared = rows.map((row) => ({
    row,
    nameLines: wrapText(row.name, labelW - 6, 8.2),
  }));
  const rowsH = prepared.reduce(
    (s, p) => s + Math.max(15.5 * layout.density, p.nameLines.length * 10 + 5), 0);
  const cardH = layout.sp(7) + rowsH + 15 + layout.sp(4);
  layout.ensure(cardH + 4);
  const top = layout.y;
  layout.roundedRect(MARGIN, top, CONTENT_W, cardH, 3, WHITE, BORDER, 0.6);
  const values = rows.map((r) => num(r.value) || 0);
  const scale = niceScale(Math.min(0, ...values), Math.max(0, ...values));
  const xOf = (v) => plotX0 + ((v - scale.lo) / (scale.hi - scale.lo)) * (plotX1 - plotX0);
  const plotTop = top + layout.sp(8);
  const plotBottom = plotTop + rowsH;
  layout.chart(() => {
  scale.ticks.forEach((tick) => {
    const x = xOf(tick);
    layout.line(x, plotTop, x, plotBottom, BORDER, 0.5, tick === 0 ? null : '2 3');
    layout.text(fmtCompact(tick, base), x - 30, plotBottom + 4,
      { size: 7.5, color: GREY, align: 'center', width: 60 });
  });
  let cy = plotTop;
  prepared.forEach((p) => {
    const rowH = Math.max(15.5 * layout.density, p.nameLines.length * 10 + 5);
    const mid = cy + rowH / 2;
    p.nameLines.forEach((lineText, k) => {
      layout.text(lineText, MARGIN + 12,
        mid - (p.nameLines.length * 10) / 2 + k * 10,
        { size: 8.2, color: INK, align: 'right', width: labelW - 8 });
    });
    const v = num(p.row.value) || 0;
    const x0 = xOf(Math.min(0, v));
    const x1 = xOf(Math.max(0, v));
    if (x1 - x0 >= 0.8) {
      layout.roundedRect(x0, mid - 3.5, x1 - x0, 7, 2, v >= 0 ? FILL_INCOME : FILL_EXPENSES);
    }
    layout.text(fmtSigned(v, base), plotX1 + 8, mid - 4.5, {
      size: 8.2, font: 'F2', color: toneColor(v), align: 'right', width: valueW - 8,
    });
    cy += rowH;
  });
  });
  layout.y += cardH + layout.sp(6);
}

/* ------------------------------------------------------------ sections */
const fxCurrencies = (report, section) => [...new Set([
  ...(section?.fx_missing_currencies || []),
  ...(report.fx_missing_currencies || []),
])].filter(Boolean);

function headerBlock(layout, report, scopeTitle, base) {
  const period = report.period || {};
  const prepared = report.prepared_for || report.generated_for || {};
  const periodText = cleanPeriodLabel(report);
  // Compact main-colour header band, navy text, no accent rule.
  // v13.17.9: chosen logo as a 28pt black badge at the left of the
  // band; band height and every type size stay exactly as before.
  layout.roundedRect(MARGIN, layout.y, CONTENT_W, 34, 3, MAIN);
  const logoIndex = layout.page.images.length;
  layout.page.ops.push(
    `q 28 0 0 28 ${Number(layout.left(MARGIN + 8, 28).toFixed(1))} ${(PAGE_H - layout.y - 31).toFixed(1)} cm `
    + `/Im${logoIndex} Do Q`,
  );
  layout.page.images.push({
    jpegBytes: reportLogoJpegBytes(),
    width: REPORT_LOGO_WIDTH, height: REPORT_LOGO_HEIGHT,
  });
  layout.text('FinJournal OS', MARGIN + 44, layout.y + 6,
    { size: 12.5, font: 'F2', color: NAVY });
  layout.text('Personal finance and trading journal', MARGIN + 44, layout.y + 20,
    { size: 7.5, color: SECONDARY });
  layout.text(capitals('Financial report'), MARGIN, layout.y + 6, {
    size: 7.5, font: 'F2', color: MAIN_DARK, align: 'right',
    width: CONTENT_W - 13, tracking: 0.8,
  });
  const periodSize = fitSize(periodText, CONTENT_W * 0.46, 9, 7.5);
  layout.text(periodText, MARGIN + CONTENT_W * 0.54 - 13, layout.y + 18, {
    size: periodSize, font: 'F2', color: NAVY, align: 'right',
    width: CONTENT_W * 0.46,
  });
  // 'Confidential' is carried by the footer on every page.
  layout.y += 34 + layout.sp(7);
  layout.text(`${scopeTitle} Report`, MARGIN, layout.y,
    { size: 14.5, font: 'F2', color: NAVY });
  layout.y += 17;
  const range = `${formatReportDate(period.start)} to ${formatReportDate(period.end)}`;
  const subtitle = periodText === range ? range : `${periodText}  ·  ${range}`;
  layout.text(subtitle, MARGIN, layout.y, { size: 9, color: GREY });
  layout.y += 12;
  // Meta ledger: name only, never the email address.
  const meta = [
    ['Prepared for', userText(prepared.name) || '-'],
    ['Base currency', base || '-'],
    ['Period', range],
    ['Generated', cleanGeneratedLabel(report) || '-'],
  ];
  const colW = CONTENT_W / 2;
  const preparedMeta = meta.map(([label, value]) => ({
    label,
    valueLines: wrapText(value, colW - 104, 8.8, 'F2'),
  }));
  const metaRows = [preparedMeta.slice(0, 2), preparedMeta.slice(2, 4)];
  const metaH = metaRows.reduce((s, row) => s
    + Math.max(...row.map((m) => m.valueLines.length), 1) * 10.5 + layout.sp(6), layout.sp(3));
  layout.roundedRect(MARGIN, layout.y, CONTENT_W, metaH, 3, SURFACE, BORDER, 0.6);
  let my = layout.y + layout.sp(5);
  metaRows.forEach((row, r) => {
    const rowH = Math.max(...row.map((m) => m.valueLines.length), 1) * 10.5 + layout.sp(6);
    row.forEach((m, j) => {
      const x = MARGIN + j * colW;
      layout.text(capitals(m.label), x + 11, my + 1,
        { size: 7, font: 'F2', color: GREY, tracking: 0.35 });
      m.valueLines.forEach((lineText, k) => {
        layout.text(lineText, x + 92, my + k * 10.5,
          { size: 8.8, font: 'F2', color: INK });
      });
    });
    my += rowH;
    if (r === 0) layout.line(MARGIN + 11, my - 3, MARGIN + CONTENT_W - 11, my - 3, BORDER, 0.5);
  });
  layout.y += metaH + layout.sp(4);
}

function executiveCards(report, base) {
  const cards = [];
  const fin = report.finance;
  const trading = report.trading;
  const periodText = cleanPeriodLabel(report);
  if (fin) {
    cards.push(
      { label: 'Income', value: fmtMoney(fin.income, base), semantic: 'income' },
      {
        label: 'Expenses', value: fmtMoney(fin.expenses ?? fin.expense, base),
        semantic: 'expenses',
      },
      {
        label: 'Net', value: fmtSigned(fin.net, base),
        sub: 'Income minus expenses',
      },
      {
        label: 'Saving movement', value: fmtSigned(fin.saving, base),
        sub: 'Set aside - not an expense', semantic: 'saving',
      },
      {
        label: 'Debt movement', semantic: 'debt',
        value: fmtMoney(debtMagnitude(fin), base), // received + paid, as on the page
        sub: `Received ${fmtMoney(fin.debt_received, base)} · Paid `
          + `${fmtMoney(fin.debt_paid, base)} · Net `
          + `${fmtSigned((num(fin.debt_received) || 0) - (num(fin.debt_paid) || 0), base)}`,
      },
      {
        label: 'Transactions', value: fmtCount(fin.transactions_count),
        sub: `in ${periodText}`,
      },
    );
  }
  if (fin && trading) {
    cards.push(
      {
        label: 'Total balance', value: fmtSigned(fin.total_balance_base, base),
        sub: 'All accounts, converted to base',
      },
      {
        label: 'Trading net PnL', value: fmtSigned(trading.net_pnl, base),
      },
      {
        label: 'Win rate', value: fmtPct(trading.win_rate),
        sub: `${trading.wins ?? 0} wins / ${trading.losses ?? 0} losses`,
      },
    );
  } else if (fin) {
    cards.push(
      {
        label: 'Debt received', value: fmtMoney(fin.debt_received, base),
        semantic: 'debt',
      },
      {
        label: 'Debt paid', value: fmtMoney(fin.debt_paid, base),
        semantic: 'debt',
      },
      {
        label: 'Total balance', value: fmtSigned(fin.total_balance_base, base),
        sub: 'All accounts, converted to base',
      },
    );
  } else if (trading) {
    cards.push(...tradingCards(trading, base));
  }
  if (!fin && !trading) {
    for (const [section, label] of [[report.budgets, 'Budgets'], [report.planning, 'Planning']]) {
      if (section) {
        for (const g of planGroups(section.by_kind || section.items)) {
          cards.push({
            label: `${translateText(label)} · ${translateText(g.label)}`,
            value: fmtMoney(g.actual, base), sub: planGroupText(g, base),
          });
        }
      }
    }
    const shopping = report.shopping;
    if (shopping) {
      cards.push(
        { label: 'Shopping lists', value: String(shopping.lists_count ?? shopping.lists?.length ?? 0) },
        {
          label: 'Shopping items checked',
          value: `${shopping.checked_items ?? 0} of ${shopping.total_items ?? 0}`,
        },
        {
          label: 'Shopping items remaining',
          value: String(shopping.remaining_items ?? 0),
          sub: `${fmtPct(shopping.progress_percent)} checked`,
        },
      );
    }
    const totals = report.work?.totals;
    if (totals) {
      cards.push(
        { label: 'Worked hours', value: fmtHours(totals.worked_hours ?? totals.hours) },
        { label: 'Paid hours', value: fmtHours(totals.paid_hours) },
        { label: 'Shifts', value: String(totals.shifts ?? 0) },
      );
    }
  }
  return cards;
}

function tradingCards(trading, base) {
  const drawdown = num(trading.max_drawdown);
  return [
    {
      label: `Net PnL · ${base}`, value: fmtSigned(trading.net_pnl, base),
    },
    {
      label: 'Win rate', value: fmtPct(trading.win_rate),
      sub: `${trading.closed_trades ?? 0} closed trades`,
    },
    {
      label: 'Profit factor',
      value: num(trading.profit_factor) === null ? '-' : fmtNum(trading.profit_factor),
    },
    {
      label: 'Average RR',
      value: num(trading.average_risk_reward ?? trading.average_rr) === null
        ? '-' : `${fmtNum(trading.average_risk_reward ?? trading.average_rr)}R`,
    },
    {
      label: 'Max drawdown',
      value: drawdown === null ? '-' : fmtMoney(-Math.abs(drawdown), base),
    },
    { label: 'Total trades', value: fmtCount(trading.total_trades) },
    ...(trading.commission_total || trading.swap_total ? [{
      label: 'Broker costs',
      value: fmtMoney((trading.commission_total || 0) + (trading.swap_total || 0), base),
      sub: 'Commission and swap',
    }] : []),
    { label: 'Closed trades', value: String(trading.closed_trades ?? 0) },
    { label: 'Open trades', value: String(trading.open_trades ?? 0) },
    { label: 'Pending trades', value: String(trading.pending_trades ?? 0) },
    {
      label: 'Cancelled trades', value: String(trading.cancelled_trades ?? 0),
        sub: 'Cancelled is not open - excluded from win rate and PnL',
    },
  ];
}

function breakdownTable(layout, title, rows, base) {
  const visible = (rows || []).filter((row) => row.count || row.receive || row.payment);
  if (!visible.length) return;
  layout.block((l) => { const layout = l;
  layout.subheading(title, 74);
  const isDirection = title === 'By direction';
  const amountOf = (row) => {
    if (isDirection) {
      const total = num(row.total ?? row.amount) || 0;
      return row.direction === 'payment' ? -Math.abs(total) : Math.abs(total);
    }
    if (/debt|saving/i.test(String(row.name))) return Math.abs(num(row.net) || 0);
    return num(row.net) || 0;
  };
  layout.table(
    [titleCase(title.replace(/^By /, '')), 'Received (+)', 'Paid (-)', `Amount (${base})`, 'Transactions'],
    visible.map((row) => {
      const amount = amountOf(row);
      return [
        isDirection
          ? (row.direction === 'receive' ? 'Receive (+)' : 'Payment (-)')
          : presetText(row.name),
        { text: fmtSigned(row.receive), color: num(row.receive) ? POS : INK },
        {
          text: num(row.payment) ? fmtSigned(-Math.abs(num(row.payment))) : fmtNum(0),
          color: num(row.payment) ? NEG : INK,
        },
        /debt|saving/i.test(String(row.name)) && !isDirection
          ? {
            text: fmtNum(amount), bold: true,
            color: /debt/i.test(String(row.name)) ? WARN : SAVING_TEXT,
          }
          : { text: fmtSigned(amount), color: toneColor(amount), bold: true },
        String(row.count ?? 0),
      ];
    }),
    [0.3, 0.19, 0.19, 0.19, 0.13],
    { align: ['left', 'right', 'right', 'right', 'right'] },
  );
  });
}

function financeSection(layout, report, fin, base, number) {
  const count = fin.transactions_count ?? 0;
  let note = `${fmtCount(count)} ${count === 1 ? 'transaction' : 'transactions'} in this period. `
    + `Amounts in ${base || 'the base currency'}. Saving and debt are separate from `
    + 'income and expenses; debt is positive, with its direction in the label. '
    + 'Transfers are excluded.';
  const missing = fxCurrencies(report, fin);
  if (missing.length) {
    note += ` No exchange rate is set for ${missing.join(', ')}, so those amounts are `
      + 'excluded from the base-currency totals (never counted 1:1).';
  }
  // Heading + note are kept with the first content block below.
  layout.defer((l) => {
    l.heading(number, 'Finance');
    l.paragraph(note);
    if (!count && !num(fin.income) && !num(fin.expenses ?? fin.expense)) {
      l.paragraph('No finance activity in this period.', { color: INK });
    }
  });

  const monthlyAll = fin.monthly || [];
  const monthlyActive = monthlyAll.filter((row) => num(row.income)
    || num(row.expenses ?? row.expense) || num(row.saving)
    || num(row.debt_received) || num(row.debt_paid)
    || num(row.debt_net ?? row.debt) || num(row.net) || row.transactions_count);
  if (monthlyActive.length) {
    layout.block((l) => { const layout = l;
    layout.subheading('Cash flow', 128);
    // A one-month report shows each day of that month (v14.6.0).
    const daily = fin.daily?.length ? fin.daily : null;
    layout.paragraph(daily
      ? 'Daily income, expenses, saving and debt, with net as a line. Debt bars are always positive.'
      : 'Monthly income, expenses, saving and debt, with net as a line. Debt bars are always positive.',
    { size: 8.8, spaceAfter: 3.5 });
    const rows = daily || (monthlyAll.length > 1 ? monthlyAll : monthlyActive);
    const oneMonth = daily?.every((r) => r.month === daily[0].month);
    const hasSaving = rows.some((r) => num(r.saving));
    const hasDebtSplit = rows.some((r) => num(r.debt_received) || num(r.debt_paid));
    const hasDebt = !hasDebtSplit && rows.some((r) => num(r.debt_gross ?? r.debt));
    groupedBars(layout, {
      labels: rows.map((r) => (!daily ? shortMonth(r.month) : oneMonth
        ? String(Number(r.date.slice(8))) : `${r.date.slice(8)}.${r.date.slice(5, 7)}.`)),
      labelW: daily ? 26 : 52,
      base,
      series: [
        { label: 'Income', color: FILL_INCOME, values: rows.map((r) => Math.abs(num(r.income) || 0)) },
        {
          label: 'Expenses', color: FILL_EXPENSES,
          values: rows.map((r) => Math.abs(num(r.expenses ?? r.expense) || 0)),
        },
        ...(hasSaving ? [{
          label: 'Saving', color: FILL_SAVING,
          values: rows.map((r) => Math.abs(num(r.saving) || 0)),
        }] : []),
        ...(hasDebtSplit ? [
          {
            label: 'Debt paid', color: FILL_DEBT,
            values: rows.map((r) => Math.abs(num(r.debt_paid) || 0)),
          },
          {
            label: 'Debt received', color: FILL_DEBT,
            values: rows.map((r) => Math.abs(num(r.debt_received) || 0)),
          },
        ] : []),
        ...(hasDebt ? [{
          label: 'Debt movement', color: FILL_DEBT,
          values: rows.map((r) => Math.abs(num(r.debt_gross ?? r.debt) || 0)),
        }] : []),
      ],
      lineValues: rows.map((r) => num(r.net) || 0),
      lineLabel: 'Net',
    });
    });
  }

  const spending = (fin.spending_by_category || fin.category_spending || [])
    .map((row) => ({
      name: presetText(row.category_name || row.name) || 'Uncategorized',
      amount: num(row.amount) || 0,
      count: row.count ?? 0,
    })).filter((row) => row.amount > 0);
  if (spending.length) {
    const totalSpending = sum(spending, 'amount');
    layout.block((l) => { const layout = l;
    layout.subheading('Spending by category', 150);
    layout.paragraph('Expense categories in this period.', { size: 8.8, spaceAfter: 3.5 });
    donut(layout, spending, base);
    });
    layout.block((l) => { const layout = l;
    layout.table(
      ['Category', 'Transactions', `Amount (${base})`, 'Share'],
      spending.map((row) => [
        row.name,
        String(row.count ?? 0),
        fmtNum(row.amount),
        totalSpending ? fmtPct((row.amount / totalSpending) * 100) : '-',
      ]),
      [0.46, 0.18, 0.2, 0.16],
      {
        align: ['left', 'right', 'right', 'right'],
        totals: ['Total', String(sum(spending, 'count')), fmtNum(totalSpending),
          totalSpending ? fmtPct(100) : '-'],
      },
    );
    });
  }

  breakdownTable(layout, 'By type', fin.by_type, base);
  breakdownTable(layout, 'By subtype', fin.by_subtype, base);
  breakdownTable(layout, 'By direction', fin.by_direction, base);

  const byCategory = fin.by_category || [];
  if (byCategory.length) {
    layout.block((l) => { const layout = l;
    layout.subheading('By category', 74);
    layout.table(
      ['Category', 'Type', 'Subtype', 'Direction', `Amount (${base})`],
      byCategory.map((row) => {
        const amount = num(row.amount) || 0;
        const kind = String(row.kind || row.type_key || '').toLowerCase();
        return [
          { text: presetText(row.category_name || row.name) || 'Uncategorized', bold: true },
          presetText(row.type_name || row.type || '-'),
          presetText(row.subtype_name || row.subtype || '-'),
          row.direction ? titleCase(row.direction) : '-',
          {
            text: kind === 'income' ? fmtSigned(amount) : fmtNum(Math.abs(amount)),
            color: kind === 'income' ? POS : kind === 'expenses' ? NEG
              : kind === 'saving' ? SAVING_TEXT : kind === 'debt' ? WARN : NAVY,
          },
        ];
      }),
      [0.34, 0.17, 0.19, 0.13, 0.17],
      { align: ['left', 'left', 'left', 'left', 'right'] },
    );
    });
  }

  if (monthlyActive.length) {
    layout.block((l) => { const layout = l;
    layout.subheading(`Monthly cash flow (${base})`, 74);
    if (monthlyActive.length < monthlyAll.length) {
      layout.paragraph(
        `${monthlyAll.length - monthlyActive.length} month(s) with no activity are omitted.`,
        { size: 8.8, spaceAfter: 3.5 },
      );
    }
    const hasSaving = monthlyActive.some((r) => num(r.saving));
    const debtOf = (r) => ({
      received: Math.abs(num(r.debt_received) || 0),
      paid: Math.abs(num(r.debt_paid) || 0),
      net: num(r.debt_net) ?? ((num(r.debt_received) || 0) - (num(r.debt_paid) || 0)),
      gross: num(r.debt_gross) ?? Math.abs(num(r.debt) || 0),
    });
    const hasDebtSplit = monthlyActive.some(
      (r) => r.debt_received != null || r.debt_paid != null);
    const headers = ['Month', 'Income', 'Expenses',
      ...(hasSaving ? ['Saving'] : []),
      ...(hasDebtSplit
        ? ['Debt movement', 'Debt received', 'Debt paid', 'Debt net']
        : ['Debt movement']),
      'Net'];
    const fractions = headers.map((h, i) => (i === 0 ? 1.62 : h === 'Debt movement' ? 1.3 : 1));
    layout.table(
      headers,
      monthlyActive.map((row) => {
        const debt = debtOf(row);
        return [
          { text: monthLabel(row.month, row.label), bold: true },
          { text: fmtNum(row.income), color: num(row.income) ? POS : INK },
          {
            text: fmtNum(row.expenses ?? row.expense),
            color: num(row.expenses ?? row.expense) ? NEG : INK,
          },
          ...(hasSaving ? [{
            text: fmtSigned(row.saving),
            color: num(row.saving) ? SAVING_TEXT : INK,
          }] : []),
          {
            text: fmtNum(hasDebtSplit ? debt.received + debt.paid : debt.gross),
            color: (hasDebtSplit ? debt.received + debt.paid : debt.gross) ? WARN : INK,
          },
          ...(hasDebtSplit ? [
            { text: fmtNum(debt.received), color: debt.received ? WARN : INK },
            { text: fmtNum(debt.paid), color: debt.paid ? WARN : INK },
            { text: fmtSigned(debt.net), color: toneColor(debt.net) },
          ] : []),
          { text: fmtSigned(row.net), color: toneColor(row.net), bold: true },
        ];
      }),
      fractions,
      {
        align: headers.map((h, i) => (i === 0 ? 'left' : 'right')),
        fontSize: 8,
        totals: ['Total', fmtNum(sum(monthlyActive, 'income')),
          fmtNum(monthlyActive.reduce((t, r) => t + (num(r.expenses ?? r.expense) || 0), 0)),
          ...(hasSaving ? [fmtSigned(sum(monthlyActive, 'saving'))] : []),
          fmtNum(monthlyActive.reduce((t, r) => {
            const d = debtOf(r);
            return t + (hasDebtSplit ? d.received + d.paid : d.gross);
          }, 0)),
          ...(hasDebtSplit ? [
            fmtNum(monthlyActive.reduce((t, r) => t + debtOf(r).received, 0)),
            fmtNum(monthlyActive.reduce((t, r) => t + debtOf(r).paid, 0)),
            fmtSigned(monthlyActive.reduce((t, r) => t + debtOf(r).net, 0)),
          ] : []),
          fmtSigned(sum(monthlyActive, 'net'))],
      },
    );
    });
  }

  const accounts = fin.accounts || [];
  if (accounts.length) {
    layout.block((l) => { const layout = l;
    layout.subheading('Account balances', 74);
    layout.paragraph('Current balances at the time this report was generated, in each '
      + `account's own currency and converted to ${base}. A dash means no exchange rate `
      + 'is set for that currency, so the account is excluded from the total.',
    { size: 8.8, spaceAfter: 3.5 });
    layout.table(
      ['Account', 'Type', 'Currency', 'Balance (native)', `Balance (${base})`],
      accounts.map((account) => [
        { text: userText(account.name) || '-', bold: true },
        titleCase(account.type),
        account.currency || '',
        {
          text: `${num(account.balance) > 0 ? '+' : ''}${fmtNum(account.balance, 2, moneyDigits(account.currency))}`,
          color: toneColor(account.balance),
        },
        account.balance_base === null || account.balance_base === undefined
          ? { text: '-', color: WARN }
          : {
            text: fmtSigned(account.balance_base),
            color: toneColor(account.balance_base), bold: true,
          },
      ]),
      [0.3, 0.16, 0.14, 0.2, 0.2],
      {
        align: ['left', 'left', 'left', 'right', 'right'],
        totals: ['Total', '', '', '',
          fmtSigned(fin.total_balance_base
            ?? accounts.reduce((t, a) => t + (num(a.balance_base) || 0), 0))],
      },
    );
    });
  }
  layout.flushPending();
}

function tradingSection(layout, report, trading, base, number) {
  const total = trading.total_trades ?? 0;
  let note = `${fmtCount(total)} ${total === 1 ? 'trade' : 'trades'} in this period `
    + `(${trading.closed_trades ?? 0} closed, ${trading.open_trades ?? 0} open, `
    + `${trading.pending_trades ?? 0} pending, ${trading.cancelled_trades ?? 0} cancelled). `
    + `PnL is shown in ${base || 'the base currency'}, converted at each trade's close-date `
    + 'rate. Win rate is wins / (wins + losses); cancelled and break-even trades are excluded.';
  const missing = fxCurrencies(report, trading);
  if (missing.length) {
    note += ` No exchange rate is set for ${missing.join(', ')}, so the affected closed `
      + 'trades are excluded from the base-currency totals (shown as a dash in the register).';
  }
  // Heading + note + the whole KPI group stay on one page.
  layout.defer((l) => { l.heading(number, 'Trading'); l.paragraph(note); });
  layout.block((l) => {
    l.kpiCards(tradingCards(trading, base), 4);
    if (!total) l.paragraph('No trades in this period.', { color: INK });
  });
  if (!total) return;

  const monthly = (trading.monthly || []).filter((row) => row.trades || num(row.net_pnl));
  if (monthly.length) {
    layout.block((l) => { const layout = l;
    layout.subheading('Monthly PnL', 128);
    layout.paragraph('Net trading result per month in this period.',
      { size: 8.8, spaceAfter: 3.5 });
    const allMonthly = trading.monthly || [];
    const firstActive = allMonthly.findIndex((r) => r.trades || num(r.net_pnl));
    const lastActive = allMonthly.length - 1
      - [...allMonthly].reverse().findIndex((r) => r.trades || num(r.net_pnl));
    const chartMonthly = allMonthly.slice(firstActive, lastActive + 1);
    groupedBars(layout, {
      labels: chartMonthly.map((r) => shortMonth(r.month)),
      base,
      series: [{
        label: 'Net PnL', color: (v) => (v >= 0 ? FILL_INCOME : FILL_EXPENSES),
        values: chartMonthly.map((r) => num(r.net_pnl) || 0),
      }],
      lineValues: null,
      lineLabel: 'Net PnL',
    });
    });
  }

  for (const [title, rows] of [
    ['By instrument', trading.by_instrument],
    ['By strategy', trading.by_strategy],
    ['By session', trading.by_session],
  ]) {
    if (!rows?.length) continue;
    const nameOf = title === 'By strategy' ? userText : String;
    layout.block((l) => { const layout = l;
    layout.subheading(title, 88);
    horizontalBars(layout,
      rows.map((row) => ({ name: nameOf(row.name || '-'), value: num(row.net_pnl) || 0 })),
      base);
    });
    layout.block((l) => { const layout = l;
    layout.table(
      ['Name', 'Trades', 'Win rate', `Net PnL (${base})`],
      rows.map((row) => [
        { text: nameOf(row.name || '-'), bold: true },
        String(row.trades ?? 0),
        fmtPct(row.win_rate),
        { text: fmtSigned(row.net_pnl), color: toneColor(row.net_pnl), bold: true },
      ]),
      [0.42, 0.16, 0.18, 0.24],
      {
        align: ['left', 'right', 'right', 'right'],
        totals: ['Total', String(sum(rows, 'trades')), '', fmtSigned(sum(rows, 'net_pnl'))],
      },
    );
    });
  }

  if (monthly.length) {
    layout.block((l) => { const layout = l;
    layout.subheading('Monthly net PnL', 74);
    layout.table(
      ['Month', 'Trades', `Net PnL (${base})`],
      monthly.map((row) => [
        { text: monthLabel(row.month, row.label), bold: true },
        String(row.trades ?? 0),
        { text: fmtSigned(row.net_pnl), color: toneColor(row.net_pnl), bold: true },
      ]),
      [0.44, 0.24, 0.32],
      {
        align: ['left', 'right', 'right'],
        totals: ['Total', String(sum(monthly, 'trades')), fmtSigned(sum(monthly, 'net_pnl'))],
      },
    );
    });
  }

  const trades = trading.trades || [];
  if (trades.length) {
    const shown = trades.slice(0, 300);
    layout.block((l) => { const layout = l;
    layout.subheading(
      `Trade register (${trades.length}${trading.trades_truncated ? '+' : ''})`, 74);
    layout.table(
      ['Date', 'Instrument', 'Dir.', 'Status', 'Entry', 'Exit', 'Lot',
        `PnL (${base})`, 'Strategy / Session'],
      shown.map((trade) => {
        const closed = trade.status === 'closed';
        const pnlBase = trade.profit_loss_base ?? trade.pnl_base;
        // Open/pending/cancelled trades and FX-missing closes show a dash,
        // never a misleading zero or "?".
        const pnl = closed && num(pnlBase) !== null
          ? { text: fmtSigned(pnlBase), color: toneColor(pnlBase), bold: true }
          : { text: '-', color: GREY };
        return [
          formatReportDate(trade.date),
          { text: trade.instrument || '-', bold: true },
          titleCase(trade.direction),
          titleCase(trade.status) + (trade.result ? ` (${titleCase(trade.result)})` : ''),
          fmtPrice(trade.entry_price),
          fmtPrice(trade.exit_price),
          fmtPrice(trade.lot_size),
          pnl,
          READY + ([userText(trade.strategy), trade.session].filter(Boolean).map(sanitizePdfText).join(' / ') || '-'),
        ];
      }),
      [1.2, 1.02, 0.94, 1.22, 0.9, 0.9, 0.5, 0.98, 1.66],
      {
        align: ['left', 'left', 'left', 'left', 'right', 'right', 'right', 'right', 'left'],
        fontSize: 8,
        totals: ['Total', '', '', '', '', '', '', fmtSigned(trading.net_pnl), ''],
      },
    );
    if (trades.length > shown.length || trading.trades_truncated) {
      layout.paragraph(`Showing the first ${shown.length} trades of this period; `
        + 'the totals above cover every trade.', { size: 8.8 });
    }
    });
  }
  layout.flushPending();
}

function budgetLikeSection(layout, section, base, number, title, detailKey) {
  // The whole Budgets/Planning block (heading + KPIs + table) is
  // kept on one page; only a table taller than a page splits.
  layout.block((l) => { const layout = l;
  layout.heading(number, title);
  // Income, spending and saving each on their own, never one sum.
  const groups = planGroups(section.by_kind || section.items);
  if (groups.length) {
    layout.kpiCards(groups.map((g) => ({
      label: g.label, value: fmtMoney(g.actual, base), sub: planGroupText(g, base),
    })), 3);
  }
  const items = section.items || section[detailKey] || [];
  if (!items.length) {
    layout.paragraph(`No ${title.toLowerCase()} in this period.`, { color: INK });
    return;
  }
  layout.table(
    [title === 'Budgets' ? 'Budget' : 'Plan', 'Kind', 'Planned', 'Actual',
      'Remaining', 'Progress', 'Status'],
    items.map((item) => {
      const status = statusLabel(item.status);
      return [
        { text: userText(item.name || item.title) || titleCase(item.kind) || '-', bold: true },
        titleCase(item.kind),
        fmtNum(item.planned_base ?? item.planned),
        fmtNum(item.actual_amount ?? item.actual),
        {
          text: fmtSigned(item.remaining),
          color: { pos: POS, neg: NEG }[gapTone(item.kind, -(num(item.remaining) || 0))] || INK,
        },
        fmtPct(item.progress_percent ?? item.progress),
        {
          text: status,
          color: /exceeded|missed/i.test(status) ? NEG
            : /near|missing/i.test(status) ? WARN
              : /track|reached|achieved/i.test(status) ? POS : INK,
          bold: true,
        },
      ];
    }),
    [0.24, 0.13, 0.13, 0.13, 0.13, 0.11, 0.13],
    {
      align: ['left', 'left', 'right', 'right', 'right', 'right', 'left'],
      totals: groups.length > 1 ? undefined : ['Total', '', fmtNum(section.planned), fmtNum(section.actual),
        fmtSigned(section.remaining), '', ''],
    },
  );
  });
}

function workSection(layout, work, number) {
  const totals = work.totals || {};
  const entries = work.entries || [];
  layout.defer((l) => l.heading(number, 'Work Hours'));
  layout.block((l) => { const layout = l;
  layout.kpiCards([
    {
      label: 'Worked hours', value: fmtHours(totals.worked_hours ?? totals.hours),
      sub: `${fmtHours(totals.paid_hours)} paid hours (incl. paid leave)`,
    },
    { label: 'Overtime', value: fmtHours(totals.overtime_hours) },
    {
      label: 'Shifts (work only)', value: String(totals.shifts ?? 0),
      sub: entries.length
        ? `${entries.length} entries in total, incl. leave and holidays` : undefined,
    },
    { label: 'Paid hours', value: fmtHours(totals.paid_hours) },
    { label: 'Work days', value: String(totals.work_days ?? 0) },
    { label: 'Absence days', value: String(totals.absence_days ?? 0) },
    { label: 'Holiday days', value: String(totals.holiday_days ?? 0) },
    ...(totals.estimated_earnings !== null && totals.estimated_earnings !== undefined
      ? [{
        label: 'Estimated earnings',
        value: fmtMoney(totals.estimated_earnings, totals.earnings_currency),
      }]
      : []),
  ], 4);
  });
  if (entries.length) {
    layout.block((l) => { const layout = l;
    layout.subheading('Entries', 50);
    layout.table(
      ['Date', 'Type', 'Paid', 'Total hours', 'Overtime'],
      entries.map((entry) => [
        formatReportDate(entry.date),
        titleCase(entry.entry_type),
        entry.entry_type === 'absence_unpaid' || entry.paid === false
          ? { text: 'Unpaid', color: WARN, bold: true }
          : { text: 'Paid', color: POS, bold: true },
        fmtHours(entry.total_hours),
        fmtHours(entry.overtime_hours),
      ]),
      [0.24, 0.28, 0.16, 0.18, 0.14],
      {
        align: ['left', 'left', 'left', 'right', 'right'],
        totals: ['Total', '', '', fmtHours(totals.paid_hours),
          fmtHours(totals.overtime_hours)],
      },
    );
    });
  }
  const byType = (work.by_type || []).filter((row) => row.count || row.days
    || num(row.paid_hours ?? row.hours));
  if (byType.length) {
    layout.block((l) => { const layout = l;
    layout.subheading('By entry type', 62);
    layout.table(
      ['Entry type', 'Entries', 'Paid hours'],
      byType.map((row) => [titleCase(row.entry_type), String(row.count ?? row.days ?? 0),
        fmtNum(row.paid_hours ?? row.hours)]),
      [0.5, 0.25, 0.25],
      {
        align: ['left', 'right', 'right'],
        totals: ['Total', String(byType.reduce((t, r) => t + (r.count ?? r.days ?? 0), 0)),
          fmtNum(totals.paid_hours)],
      },
    );
    });
  }
  const weekly = (work.weekly || []).filter((row) => num(row.hours ?? row.worked_hours)
    || num(row.overtime_hours) || num(row.paid_hours));
  if (weekly.length) {
    layout.block((l) => { const layout = l;
    layout.subheading('Weekly hours', 62);
    layout.table(
      ['Week of', 'Worked hours', 'Paid hours', 'Overtime'],
      weekly.map((row) => [formatReportDate(row.week_start),
        fmtNum(row.worked_hours ?? row.hours), fmtNum(row.paid_hours),
        fmtNum(row.overtime_hours)]),
      [0.28, 0.24, 0.24, 0.24],
      {
        align: ['left', 'right', 'right', 'right'],
        totals: ['Total', fmtNum(totals.worked_hours ?? totals.hours),
          fmtNum(totals.paid_hours), fmtNum(totals.overtime_hours)],
      },
    );
    });
  }
  layout.flushPending();
}

function shoppingSection(layout, shopping, number) {
  // Checklist only: item-count progress, quantity, unit, shopping
  // type and category per item (templates excluded by the report
  // builder) -- no prices and no money totals anywhere.
  const lists = shopping.lists || shopping.shopping_lists || [];
  layout.defer((l) => l.heading(number, 'Shopping'));
  layout.block((l) => { const layout = l;
  layout.kpiCards([
    { label: 'Shopping lists', value: String(shopping.lists_count ?? lists.length) },
    {
      label: 'Items checked',
      value: `${shopping.checked_items ?? 0} of ${shopping.total_items ?? 0}`,
    },
    { label: 'Items remaining', value: String(shopping.remaining_items ?? 0) },
    { label: 'Progress', value: fmtPct(shopping.progress_percent) },
  ], 4);
  });
  if (!lists.length) {
    layout.block((l) => {
      l.paragraph('No shopping lists in this period.', { color: INK });
    });
    layout.flushPending();
    return;
  }
  for (const list of lists) {
    const items = list.items || [];
    layout.block((l) => { const layout = l;
    const meta = [list.date ? formatReportDate(list.date) : null, list.store || null]
      .filter(Boolean).join(' - ');
    layout.subheading(
      `${userText(list.name) || 'Shopping list'}${meta ? ` (${meta})` : ''} - `
      + `${list.checked_items ?? 0} of ${list.total_items ?? items.length} checked, `
      + `${list.remaining_items ?? 0} remaining`, 50);
    if (!items.length) {
      layout.paragraph('No items on this list.', { color: INK });
      return;
    }
    layout.table(
      ['Item', 'Qty', 'Unit', 'Type', 'Category', 'Checked'],
      items.map((item) => [
        {
          text: item.note ? `${item.name} (${item.note})` : (item.name || '-'),
          bold: true,
        },
        fmtNum(item.quantity, Number.isInteger(Number(item.quantity)) ? 0 : 2),
        item.unit || '-',
        item.type || '-',
        item.category || '-',
        item.checked
          ? { text: 'Checked', color: POS, bold: true }
          : { text: 'Remaining', color: WARN, bold: true },
      ]),
      [0.30, 0.08, 0.10, 0.18, 0.18, 0.16],
      {
        align: ['left', 'right', 'left', 'left', 'left', 'left'],
        totals: ['Total', String(items.length), '', '', '',
          `${list.checked_items ?? 0} checked`],
      },
    );
    });
  }
  for (const [key, title, label] of [
    ['by_type', 'By type', 'Type'],
    ['by_category', 'By category', 'Category'],
  ]) {
    const rows = (shopping[key] || []).filter((row) => row.total_items);
    if (!rows.length) continue;
    layout.block((l) => { const layout = l;
    layout.subheading(title, 62);
    layout.table(
      [label, 'Items', 'Checked', 'Remaining'],
      rows.map((row) => [
        row.name, String(row.total_items ?? 0),
        String(row.checked_items ?? 0), String(row.remaining_items ?? 0),
      ]),
      [0.4, 0.2, 0.2, 0.2],
      {
        align: ['left', 'right', 'right', 'right'],
        totals: ['Total', String(shopping.total_items ?? 0),
          String(shopping.checked_items ?? 0),
          String(shopping.remaining_items ?? 0)],
      },
    );
    });
  }
  layout.flushPending();
}

/* ------------------------------------------------------------ appendix */
function appendix(layout, images, number) {
  // v13.0: heading + note are kept with the first photo block (or
  // with the empty note), and every photo + caption is its own
  // keep-together block -- never split, never stranded sparse.
  layout.defer((l) => {
    l.heading(number, 'Appendix - Trade Photos');
    l.paragraph(images.length
      ? `${images.length} ${images.length === 1 ? 'photo' : 'photos'} `
        + 'from trades in this period, in chronological order.'
      : 'No trade photos were recorded for trades in this period.',
    images.length ? {} : { color: INK });
  });
  if (!images.length) { layout.flushPending(); return; }
  images.forEach((image, index) => {
    layout.block((l) => {
      const caption = [image.caption, image.filename].filter(Boolean).join(' - ')
        || `Trade photo ${index + 1}`;
      const captionLines = wrapText(caption, CONTENT_W, 8);
      const embeddable = image.jpegBytes?.length && image.width && image.height;
      captionLines.forEach((lineText) => {
        l.text(lineText, MARGIN, l.y, { size: 8, color: GREY });
        l.y += 10.5;
      });
      l.y += l.sp(3);
      if (embeddable) {
        // Cap each photo at ~40% of a page so two landscape
        // screenshots can share a page as separate whole blocks.
        const maxH = Math.min(300 * l.density, l.bottom - l.y);
        const scale = Math.min(CONTENT_W / image.width, maxH / image.height, 1);
        const drawW = image.width * scale;
        const drawH = image.height * scale;
        const drawX = MARGIN + (CONTENT_W - drawW) / 2;
        const drawY = PAGE_H - l.y - drawH;
        const imageIndex = l.page.images.length;
        l.page.ops.push(
          `q ${drawW.toFixed(1)} 0 0 ${drawH.toFixed(1)} ${drawX.toFixed(1)} ${drawY.toFixed(1)} cm /Im${imageIndex} Do Q`,
        );
        l.page.images.push(image);
        l.y += drawH + l.sp(6);
      } else {
        l.paragraph('This image could not be embedded in the PDF; '
          + 'it remains available in the app.', { color: INK });
      }
    });
  });
}

/* ---------------------------------------------------------------- main */
/**
 * appendixImages: [{caption, filename, jpegBytes:Uint8Array|null,
 * width, height}] - JPEGs are embedded; other formats are listed.
 * Pass null/undefined for no appendix, [] for an empty appendix.
 */
function renderReportLayout(report, appendixImages, base, scopeTitle, density) {
  const layout = new Layout(density);
  layout.block((l) => headerBlock(l, report, scopeTitle, base));

  const cards = executiveCards(report, base);
  if (cards.length) {
    layout.block((l) => {
      l.heading(null, 'Executive Summary');
      l.kpiCards(cards, 3);
    });
  }
  let number = 0;
  if (report.finance) financeSection(layout, report, report.finance, base, ++number);
  if (report.trading) tradingSection(layout, report, report.trading, base, ++number);
  if (report.budgets) {
    budgetLikeSection(layout, report.budgets, base, ++number, 'Budgets', 'budgets');
  }
  if (report.planning) {
    budgetLikeSection(layout, report.planning, base, ++number, 'Planning', 'plans');
  }
  if (report.work) workSection(layout, report.work, ++number);
  if (report.shopping) shoppingSection(layout, report.shopping, ++number);
  if (!number && !cards.length) {
    layout.paragraph('No data is available for this report period.', { color: INK });
  }
  layout.flushPending();
  if (appendixImages) appendix(layout, appendixImages, number + 1);

  // Never emit a blank or footer-only trailing page.
  while (layout.pages.length > 1
    && !layout.pages[layout.pages.length - 1].ops.length) {
    layout.pages.pop();
  }
  layout.page.endY = Math.max(layout.page.endY, layout.y);
  return layout;
}

/**
 * Balanced pagination (v13.0): with every block kept whole (see
 * Layout.block), lay the whole report out at several global spacing
 * densities and keep the best-balanced packing -- fewest pages,
 * no sparse final page, no large gaps at the foot of earlier
 * pages. A looser density may win when it balances the breaks so
 * the last page is reasonably filled instead of nearly empty.
 */
function chooseLayout(report, appendixImages, base, scopeTitle) {
  const usable = BOTTOM - PAGE_TOP;
  const score = (layout) => {
    const pages = layout.pages.length;
    const last = layout.pages[pages - 1];
    const lastFill = Math.min(1, Math.max(0, (last.endY - PAGE_TOP) / usable));
    const sparse = pages > 1 && lastFill < 0.38 ? (0.38 - lastFill) : 0;
    const gaps = layout.pages.slice(0, -1).reduce(
      (total, page) => total + Math.max(0, (BOTTOM - page.endY) - 60), 0);
    return pages * 400 + sparse * 1000 + gaps * 0.55
      + Math.abs(layout.density - 1) * 30;
  };
  let best = null;
  let bestScore = Infinity;
  for (const density of [1, 0.97, 0.94, 0.91, 0.88, 1.03, 1.06, 1.09, 1.12]) {
    const layout = renderReportLayout(report, appendixImages, base, scopeTitle, density);
    const value = score(layout);
    if (value < bestScore) { best = layout; bestScore = value; }
    // A single well-filled page cannot be improved on.
    if (layout.pages.length === 1 && density === 1) break;
  }
  return best;
}

/** Embeds one weight of the Persian font; returns its object number. */
function addPersianFont(addObject, font) {
  const stream = (dict, bytes) => {
    const head = new TextEncoder().encode(`<< ${dict} /Length ${bytes.length} >>\nstream\n`);
    const tail = new TextEncoder().encode('\nendstream');
    const body = new Uint8Array(head.length + bytes.length + tail.length);
    body.set(head, 0); body.set(bytes, head.length); body.set(tail, head.length + bytes.length);
    return addObject(body);
  };
  const file = stream(`/Filter /FlateDecode /Length1 ${font.length}`,
    Uint8Array.from(atob(font.file), (ch) => ch.charCodeAt(0)));
  const descriptor = addObject(`<< /Type /FontDescriptor /FontName /${font.name} /Flags 4 `
    + `/FontBBox [${font.bbox.join(' ')}] /ItalicAngle 0 /Ascent ${font.ascent} `
    + `/Descent ${font.descent} /CapHeight 700 /StemV 80 /FontFile2 ${file} 0 R >>`);
  const entries = Object.entries(font.glyphs);
  const descendant = addObject(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${font.name} `
    + '/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> '
    + `/FontDescriptor ${descriptor} 0 R /CIDToGIDMap /Identity `
    + `/W [${entries.map(([, [id, width]]) => `${id} [${width}]`).join(' ')}] >>`);
  // So the text can be searched and copied: glyph -> plain letters.
  const code = (n) => n.toString(16).padStart(4, '0');
  const lines = entries.map(([ch, [id]]) => `<${code(id)}> <${[...ch.normalize('NFKC')]
    .map((c) => code(c.charCodeAt(0))).join('')}>`);
  const blocks = [];
  for (let i = 0; i < lines.length; i += 100) {
    const part = lines.slice(i, i + 100);
    blocks.push(`${part.length} beginbfchar\n${part.join('\n')}\nendbfchar`);
  }
  const unicode = stream('', new TextEncoder().encode('/CIDInit /ProcSet findresource begin\n'
    + '12 dict begin\nbegincmap\n/CMapName /FJ def\n/CMapType 2 def\n'
    + '1 begincodespacerange\n<0000> <ffff>\nendcodespacerange\n'
    + `${blocks.join('\n')}\nendcmap\nend\nend`));
  return addObject(`<< /Type /Font /Subtype /Type0 /BaseFont /${font.name} /Encoding /Identity-H `
    + `/DescendantFonts [${descendant} 0 R] /ToUnicode ${unicode} 0 R >>`);
}

export function buildReportPdfBlob(report, appendixImages = null) {
  const base = report.base_currency
    || report.prepared_for?.base_currency || report.finance?.base_currency || '';
  const scopeTitle = report.scope_label || titleCase(report.scope || 'combined');
  const layout = chooseLayout(report, appendixImages, base, scopeTitle);

  // Page furniture, now that the page count is known.
  const totalPages = layout.pages.length;
  const reportTitle = `${scopeTitle} Report - ${cleanPeriodLabel(report)}`;
  layout.pages.forEach((pageData, index) => {
    const ops = [];
    // No footer accent segment (v13.2): one neutral hairline.
    ops.push(`${rgb(BORDER)} RG 0.6 w ${MARGIN} 38 m `
      + `${(PAGE_W - MARGIN).toFixed(1)} 38 l S`);
    const put = (str, x, align, size, y, color = GREY, font = 'F1') => {
      const clean = sanitizePdfText(str);
      const width = textWidth(READY + clean, size, font);
      ops.push(textOps(clean, layout.left(align === 'right' ? x - width : x, width), y,
        { size, font, color }));
    };
    put('FinJournal OS | Confidential Financial Report', MARGIN, 'left', 7.5, 26);
    put(`Page ${index + 1} of ${totalPages}`, MARGIN + CONTENT_W, 'right', 7.5, 26, NAVY, 'F2');
    if (index > 0) { // running head
      const headBaseline = PAGE_H - 30;
      put('FinJournal OS', MARGIN, 'left', 8, headBaseline, NAVY, 'F2');
      put(truncate(reportTitle, CONTENT_W * 0.62, 7.5), PAGE_W - MARGIN, 'right', 7.5, headBaseline);
      // No running-head accent segment (v13.2): one neutral hairline.
      ops.push(`${rgb(BORDER)} RG 0.6 w ${MARGIN} ${(PAGE_H - 37).toFixed(1)} m `
        + `${(PAGE_W - MARGIN).toFixed(1)} ${(PAGE_H - 37).toFixed(1)} l S`);
    }
    pageData.ops.push(...ops);
  });

  // Assemble objects.
  const objects = [];
  const addObject = (body) => { objects.push(body); return objects.length; };
  const fontRegular = addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const fontBold = addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const usesPersian = layout.pages.some((p) => p.ops.some((op) => /\/F[34] /.test(op)));
  const persianFonts = usesPersian
    ? ['F3', 'F4'].map((key) => ` /${key} ${addPersianFont(addObject, persianFont[key])} 0 R`).join('') : '';
  const pagesObjectNumber = objects.length + 1 + layout.pages.length * 2
    + layout.pages.reduce((total, p) => total + p.images.length, 0);
  const pageObjectNumbers = [];
  for (const pageData of layout.pages) {
    const imageRefs = pageData.images.map((image) => {
      const header = `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} `
        + `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.jpegBytes.length} >>\nstream\n`;
      const footer = '\nendstream';
      const body = new Uint8Array(header.length + image.jpegBytes.length + footer.length);
      body.set(new TextEncoder().encode(header), 0);
      body.set(image.jpegBytes, header.length);
      body.set(new TextEncoder().encode(footer), header.length + image.jpegBytes.length);
      return addObject(body);
    });
    const content = pageData.ops.join('\n');
    const contentObject = addObject(
      `<< /Length ${new TextEncoder().encode(content).length} >>\nstream\n${content}\nendstream`,
    );
    const xobjects = imageRefs.length
      ? ` /XObject << ${imageRefs.map((ref, i) => `/Im${i} ${ref} 0 R`).join(' ')} >>` : '';
    pageObjectNumbers.push(addObject(
      `<< /Type /Page /Parent ${pagesObjectNumber} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] `
      + `/Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R${persianFonts} >>${xobjects} >> `
      + `/Contents ${contentObject} 0 R >>`,
    ));
  }
  const pagesObject = addObject(
    `<< /Type /Pages /Kids [${pageObjectNumbers.map((n) => `${n} 0 R`).join(' ')}] `
    + `/Count ${pageObjectNumbers.length} >>`,
  );
  const catalogObject = addObject(`<< /Type /Catalog /Pages ${pagesObject} 0 R >>`);
  const infoObject = addObject(
    `<< /Title ${infoString(`FinJournal OS ${reportTitle}`)} /Author (FinJournal OS) `
    + '/Producer (FinJournal OS) >>',
  );

  const encoder = new TextEncoder();
  const chunks = [encoder.encode('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')];
  const offsets = [0];
  let position = chunks[0].length;
  objects.forEach((body, index) => {
    offsets[index + 1] = position;
    const head = encoder.encode(`${index + 1} 0 obj\n`);
    const bodyBytes = typeof body === 'string' ? encoder.encode(body) : body;
    const tail = encoder.encode('\nendobj\n');
    chunks.push(head, bodyBytes, tail);
    position += head.length + bodyBytes.length + tail.length;
  });
  const xrefPosition = position;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogObject} 0 R `
    + `/Info ${infoObject} 0 R >>\nstartxref\n${xrefPosition}\n%%EOF\n`;
  chunks.push(encoder.encode(xref));
  return new Blob(chunks, { type: 'application/pdf' });
}

/* Formal report email (v13.3 colours): subject, greeting, period, KPI summary
 * table (HTML + plain text), formal attachment name. The attachment
 * is the same generated PDF as the download (see reportPdf in
 * api.js, which both paths share). */
export function buildReportEmail(
  report, name, filename, appendixNote = '', logoUrl = '',
) {
  const tr = translateText;
  // One line per kind of plan: actual of planned.
  const planLines = (title, section) => planGroups(section.by_kind || section.items)
    .map((g) => [`${title} · ${tr(g.label)}`, `${money(g.actual)} / ${money(g.planned)}`]);
  const base = report.base_currency || '';
  const period = report.period || {};
  const range = tr(`${localeFmtDate(period.start)} to ${localeFmtDate(period.end)}`);
  const label = /\d{4}-\d{2}-\d{2}/.test(period.label || '') || !period.label
    ? range : tr(period.label);
  const scope = report.scope_label
    || { finance: 'Finance', trading: 'Trading', combined: 'Combined' }[report.scope]
    || 'Combined';
  const money = (value, signed = false) => {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return '-';
    const n = Number(value);
    const text = n.toLocaleString(getNumberLocale(), {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    });
    return `${signed && n > 0 ? '+' : ''}${text}${base ? ` ${base}` : ''}`;
  };
  const rows = [];
  const fin = report.finance;
  if (fin) {
    rows.push([tr('Income'), money(fin.income), 'income'],
      [tr('Expenses'), money(fin.expenses ?? fin.expense), 'expenses'],
      [tr('Net (income - expenses)'), money(fin.net, true)],
      [tr('Saving movement'), money(fin.saving, true), 'saving'],
      [tr(fin.debt_label || 'Debt movement (net)'),
        money(fin.debt_movement_abs ?? fin.debt), 'debt'],
      [tr('Transactions'), fmtCount(fin.transactions_count)],
      [tr('Total balance (all accounts)'),
        money(fin.total_balance_base ?? fin.accounts_total_base, true)]);
  }
  const trading = report.trading;
  if (trading) {
    rows.push([tr('Trading net PnL'), money(trading.net_pnl, true)],
      [tr('Win rate'), tr(`${Number(trading.win_rate ?? 0).toLocaleString(getNumberLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}% (${trading.wins ?? 0} wins / ${trading.losses ?? 0} losses)`)],
      [tr('Closed trades'), tr(`${trading.closed_trades ?? 0} of ${trading.total_trades ?? 0}`)]);
  }
  if (report.budgets) {
    rows.push(...planLines(tr('Budgets'), report.budgets));
  }
  if (report.planning) {
    rows.push(...planLines(tr('Planning'), report.planning));
  }
  if (report.shopping) {
    const shopping = report.shopping;
    rows.push([tr('Shopping items checked / remaining'),
      tr(`${shopping.checked_items ?? 0} of ${shopping.total_items ?? 0} checked, ${shopping.remaining_items ?? 0} remaining (${shopping.lists_count ?? shopping.lists?.length ?? 0} lists)`)]);
  }
  if (report.work?.totals) {
    const totals = report.work.totals;
    const hours = (v) => Number(v ?? 0).toLocaleString(getNumberLocale(), {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    });
    rows.push([tr('Worked / paid hours'),
      `${hours(totals.worked_hours ?? totals.hours)} h / ${hours(totals.paid_hours)} h`]);
  }
  const fxMissing = [...new Set([
    ...(report.fx_missing_currencies || []),
    ...(fin?.fx_missing_currencies || []),
    ...(trading?.fx_missing_currencies || []),
  ])];
  const fxNote = fxMissing.length
    ? tr(`Note: no exchange rate is set for ${fxMissing.join(', ')}, so those amounts are excluded from the base-currency totals.`) : '';
  const greeting = name ? tr(`Hello ${name},`) : tr('Hello,');
  const subject = tr(`FinJournal OS ${scope} Report - ${label}`);
  const intro = tr(`Your FinJournal OS ${scope} report for ${label} (${range}) is attached as a PDF (${filename}).${tr(appendixNote)}`);
  const textLines = [
    greeting, '', intro, '',
    tr(`Base currency: ${base || '-'}`),
    ...rows.map(([k, v]) => `${k}: ${v}`),
    ...(fxNote ? ['', fxNote] : []),
    '', tr('This report was sent to your own account email address.'),
    '', 'FinJournal OS',
  ];
  const esc = (value) => String(value ?? '').replace(/&/g, '&amp;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  // Semantic KPI rows carry the fill at 40% with navy text on it
  // (same pairing as the PDF KPI cards); other rows stay zebra.
  const emailKpi = {
    income: ['rgba(77,229,140,.4)', '#104641'],
    expenses: ['rgba(223,32,32,.4)', '#104641'],
    saving: ['rgba(32,223,204,.4)', '#104641'],
    debt: ['rgba(223,143,32,.4)', '#104641'],
  };
  const tableRows = rows.map(([k, v, semantic], i) => {
    const [bg, fg] = emailKpi[semantic]
      || [i % 2 ? '#F0F4F7' : '#ffffff', null];
    return '<tr>'
      + `<td style="padding:4px 9px;border-bottom:1px solid #DCE5EC;`
      + `color:${fg || '#5D6B7A'};background:${bg}">${esc(k)}</td>`
      + `<td style="padding:4px 9px;border-bottom:1px solid #DCE5EC;text-align:${getDirection() === 'rtl' ? 'left' : 'right'};`
      + `font-weight:600;color:${fg || '#104641'};font-variant-numeric:tabular-nums;`
      + `background:${bg}">${esc(v)}</td></tr>`;
  }).join('');
  // v13.17.9: logo badge in the header band when the caller passes
  // an absolute https/http URL (email clients block data: images);
  // without one the header is the exact previous text-only band.
  const rawLogoUrl = String(logoUrl || '');
  const safeLogoUrl = (/^https?:\/\//i.test(rawLogoUrl)
    || /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(rawLogoUrl))
    ? rawLogoUrl : '';
  const logoCell = safeLogoUrl
    ? `<td style="padding:${getDirection() === 'rtl' ? '0 0 0 10px' : '0 10px 0 0'};vertical-align:middle">`
      + `<img src="${esc(safeLogoUrl)}" alt="" width="40" height="40" `
      + 'style="display:block;width:40px;height:40px;border:0;border-radius:8px"></td>'
    : '';
  const html = `<div dir="${getDirection()}" lang="${getLanguage()}" style="font-family:Arial,Helvetica,sans-serif;color:#202C39;`
    + 'max-width:640px;margin:0 auto;font-size:13px;line-height:1.42">'
    + '<div style="background:rgba(0,205,198,.4);color:#104641;padding:8px 13px">'
    + '<table role="presentation" cellpadding="0" cellspacing="0" '
    + 'style="border-collapse:collapse"><tr>' + logoCell
    + '<td style="vertical-align:middle">'
    + '<div style="font-size:14px;font-weight:700">FinJournal OS</div>'
    + `<div style="font-size:12px;color:#015f56">${esc(tr(`${scope} Report - ${label}`))}</div>`
    + '</td></tr></table></div>'
    + `<p>${esc(greeting)}</p><p>${esc(intro)}</p>`
    + `<p>${esc(tr('Base currency:'))} <strong>${esc(base || '-')}</strong></p>`
    + (rows.length
      ? `<table style="border-collapse:collapse;width:100%">${tableRows}</table>` : '')
    + (fxNote ? `<p style="color:#5D6B7A">${esc(fxNote)}</p>` : '')
    + `<p style="color:#5D6B7A">${esc(tr('This report was sent to your own account email address.'))}</p><p>FinJournal OS</p>`
    + '<p style="color:#5D6B7A;font-size:12px;border-top:1px solid #DCE5EC;'
    + `padding-top:8px">${esc(tr('FinJournal OS | Confidential Financial Report'))}</p></div>`;
  return { subject, text: textLines.join('\n'), html };
}
