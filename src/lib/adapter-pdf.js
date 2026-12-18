/* =====================================================================
 * Client-generated formal report PDF (Supabase edition, v12.6).
 *
 * A print-ready A4 document matching the Ubuntu ReportLab edition:
 * header band, title block, meta ledger (prepared for by name only --
 * never the email address), executive-summary KPI ledger, numbered
 * sections with aligned tables (shaded repeating header rows, zebra
 * rows, hairline grid, bold totals rows), right-aligned tabular
 * numbers, signed PnL, a dash for open-trade PnL, all-zero months
 * omitted, dd/mmm/yyyy dates, FX-missing footnotes, a running head
 * from page 2 and a "FinJournal OS - Page X of Y" footer on every
 * page. Optional trade-photo appendix with embedded JPEGs.
 *
 * No external dependencies: a minimal PDF 1.4 writer. Text is encoded
 * as proper WinAnsi bytes (octal escapes), so characters such as the
 * middle dot and accented letters render correctly instead of the
 * old UTF-8-as-WinAnsi mojibake ("A" with a circumflex, "?"). Dashes
 * are plain hyphens. Characters outside WinAnsi (e.g. Persian script)
 * cannot be shown by the built-in Helvetica and become "?".
 * ===================================================================== */

const PAGE_W = 595.28; // A4
const PAGE_H = 841.89;
const MARGIN = 45;
const CONTENT_W = PAGE_W - MARGIN * 2;
const BOTTOM = PAGE_H - 54; // lowest content edge (footer sits below)

const NAVY = [0.071, 0.227, 0.373]; // #123a5f
const BLUE = [0.078, 0.408, 0.706]; // #1468b4
const INK = [0.086, 0.137, 0.173]; // #16232c
const GREY = [0.357, 0.42, 0.463]; // #5b6b76
const FAINT = [0.541, 0.6, 0.639]; // #8a99a3
const ZEBRA = [0.957, 0.965, 0.976]; // #f4f6f9
const HAIRLINE = [0.851, 0.878, 0.918]; // #d9e0ea
const ROSE = [0.745, 0.294, 0.349]; // #be4b5a (negative PnL only)
const WHITE = [1, 1, 1];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

/* ---------------------------------------------------------- formatting */
const num = (v) => (v === null || v === undefined || !Number.isFinite(Number(v))
  ? null : Number(v));

function fmtNum(value, decimals = 2) {
  const n = num(value);
  if (n === null) return '-';
  const rounded = Number(n.toFixed(decimals)) + 0; // normalise -0.00
  return rounded.toLocaleString('en-GB', {
    minimumFractionDigits: decimals, maximumFractionDigits: decimals,
  });
}
const fmtMoney = (value, currency) => (num(value) === null ? '-'
  : `${fmtNum(value)}${currency ? ` ${currency}` : ''}`);
function fmtSigned(value, currency) {
  const n = num(value);
  if (n === null) return '-';
  const sign = n > 0 ? '+' : '';
  return `${sign}${fmtNum(n)}${currency ? ` ${currency}` : ''}`;
}
const fmtPct = (value) => (num(value) === null ? '-' : `${fmtNum(value)}%`);
function fmtPrice(value) {
  const n = num(value);
  if (n === null) return '-';
  return n.toLocaleString('en-GB', { maximumFractionDigits: 5 });
}
const fmtHours = (value) => (num(value) === null ? '-' : `${fmtNum(value)} h`);

/** ISO date/datetime -> dd/mmm/yyyy (01/Jul/2025). */
export function formatReportDate(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return String(value || '');
  const month = MONTHS[Number(match[2]) - 1];
  return month ? `${match[3]}/${month}/${match[1]}` : String(value);
}
function monthLabel(key, label) {
  const match = String(key || '').match(/^(\d{4})-(\d{2})/);
  if (match && MONTH_NAMES[Number(match[2]) - 1]) {
    return `${MONTH_NAMES[Number(match[2]) - 1]} ${match[1]}`;
  }
  return String(label || key || '');
}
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
export function sanitizePdfText(value) {
  return String(value ?? '')
    .replace(/[‐-―−]/g, '-')
    .replace(/[‘’‚]/g, "'")
    .replace(/[“”„]/g, '"')
    .replace(/…/g, '...')
    .replace(/[•·]/g, '·')
    .replace(/×/g, 'x')
    .replace(/→/g, '->')
    .replace(/≤/g, '<=').replace(/≥/g, '>=')
    .replace(/ /g, ' ')
    .replace(/[^\x20-\x7E\xA0-\xFF€]/g, '?');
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
function textWidth(text, size, font = 'F1') {
  const widths = WIDTHS[font] || WIDTHS.F1;
  let total = 0;
  for (const ch of sanitizePdfText(text)) {
    const code = ch.codePointAt(0);
    total += code >= 32 && code <= 126 ? widths[code - 32] : 556;
  }
  return (total / 1000) * size;
}
function wrapText(text, maxWidth, size, font = 'F1') {
  const words = sanitizePdfText(text).split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (textWidth(candidate, size, font) <= maxWidth || !line) {
      // A single over-long word is hard-truncated with an ellipsis.
      if (!line && textWidth(word, size, font) > maxWidth) {
        let cut = word;
        while (cut.length > 1 && textWidth(`${cut}...`, size, font) > maxWidth) {
          cut = cut.slice(0, -1);
        }
        lines.push(`${cut}...`);
      } else line = candidate;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}
const truncate = (text, maxWidth, size, font = 'F1') => {
  const clean = sanitizePdfText(text);
  if (textWidth(clean, size, font) <= maxWidth) return clean;
  let cut = clean;
  while (cut.length > 1 && textWidth(`${cut}...`, size, font) > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return `${cut}...`;
};

/* ------------------------------------------------------- layout engine */
const rgb = (c) => `${c[0].toFixed(3)} ${c[1].toFixed(3)} ${c[2].toFixed(3)}`;

class Layout {
  constructor() {
    this.pages = [{ ops: [], images: [] }];
    this.y = 40; // cursor, points from the top edge
  }

  get page() { return this.pages[this.pages.length - 1]; }

  newPage() {
    this.pages.push({ ops: [], images: [] });
    this.y = 58; // leave room for the running head
  }

  ensure(height) {
    if (this.y + height > BOTTOM && this.y > 60) this.newPage();
  }

  rect(x, top, width, height, fill, stroke = null, lineWidth = 0.4) {
    const y = PAGE_H - top - height;
    let op = '';
    if (fill) op += `${rgb(fill)} rg `;
    if (stroke) op += `${rgb(stroke)} RG ${lineWidth} w `;
    op += `${x.toFixed(1)} ${y.toFixed(1)} ${width.toFixed(1)} ${height.toFixed(1)} re `;
    op += fill && stroke ? 'B' : fill ? 'f' : 'S';
    this.page.ops.push(op);
  }

  line(x1, top1, x2, top2, color = HAIRLINE, width = 0.4) {
    this.page.ops.push(
      `${rgb(color)} RG ${width} w ${x1.toFixed(1)} ${(PAGE_H - top1).toFixed(1)} m `
      + `${x2.toFixed(1)} ${(PAGE_H - top2).toFixed(1)} l S`,
    );
  }

  /** Draw one line; `top` is the top of the text box. */
  text(str, x, top, { size = 9.5, font = 'F1', color = INK, align = 'left', width = 0 } = {}) {
    const clean = sanitizePdfText(str);
    if (!clean) return;
    let drawX = x;
    if (align === 'right') drawX = x + width - textWidth(clean, size, font);
    else if (align === 'center') drawX = x + (width - textWidth(clean, size, font)) / 2;
    const baseline = PAGE_H - top - size;
    this.page.ops.push(
      `BT /${font} ${size} Tf ${rgb(color)} rg ${drawX.toFixed(1)} ${baseline.toFixed(1)} Td `
      + `${pdfString(clean)} Tj ET`,
    );
  }

  paragraph(str, { size = 9.5, leading = 13.5, color = GREY, spaceAfter = 8 } = {}) {
    for (const lineText of wrapText(str, CONTENT_W, size)) {
      this.ensure(leading);
      this.text(lineText, MARGIN, this.y, { size, color });
      this.y += leading;
    }
    this.y += spaceAfter;
  }

  heading(number, title) {
    this.ensure(78); // heading + rule + first content rows stay together
    if (this.y > 70) this.y += 10;
    this.text(number ? `${number}. ${title}` : title, MARGIN, this.y,
      { size: 13, font: 'F2', color: NAVY });
    this.y += 19;
    this.line(MARGIN, this.y, MARGIN + CONTENT_W, this.y, BLUE, 1.1);
    this.y += 10;
  }

  subheading(title) {
    this.ensure(58);
    if (this.y > 70) this.y += 6;
    this.text(title, MARGIN, this.y, { size: 11, font: 'F2', color: NAVY });
    this.y += 17;
  }

  /** Label/value ledger, two pairs per row (KPI summary, meta, work). */
  ledger(pairs, fractions = [0.27, 0.23, 0.27, 0.23]) {
    const widths = fractions.map((f) => CONTENT_W * f);
    const xs = [MARGIN];
    widths.forEach((w) => xs.push(xs[xs.length - 1] + w));
    for (let i = 0; i < pairs.length; i += 2) {
      const rowPairs = pairs.slice(i, i + 2);
      const labelLines = rowPairs.map(([label]) => wrapText(label, widths[0] - 12, 9));
      const valueLines = rowPairs.map(([, value]) => wrapText(value, widths[1] - 12, 9.5, 'F2'));
      const lines = Math.max(...labelLines.map((l) => l.length),
        ...valueLines.map((l) => l.length), 1);
      const height = lines * 12 + 9;
      this.ensure(height + 2);
      const top = this.y;
      if ((i / 2) % 2 === 1) this.rect(MARGIN, top, CONTENT_W, height, ZEBRA);
      rowPairs.forEach(([label, value], j) => {
        labelLines[j].forEach((lineText, k) => this.text(lineText, xs[j * 2] + 6,
          top + 4.5 + k * 12, { size: 9, color: GREY }));
        valueLines[j].forEach((lineText, k) => this.text(lineText, xs[j * 2 + 1],
          top + 4.5 + k * 12,
          { size: 9.5, font: 'F2', align: 'right', width: widths[1] - 6 }));
      });
      this.y += height;
      const last = i + 2 >= pairs.length;
      this.line(MARGIN, this.y, MARGIN + CONTENT_W, this.y,
        last ? BLUE : HAIRLINE, last ? 0.9 : 0.4);
    }
    this.y += 6;
  }

  /**
   * Aligned table. cells: string | {text, color, bold}. align: array of
   * 'left'|'right'|'center' per column. Header repeats on every page.
   */
  table(headers, rows, fractions, { align = [], totals = null, fontSize = 9 } = {}) {
    const widths = fractions.map((f) => CONTENT_W * f);
    const xs = [MARGIN];
    widths.forEach((w) => xs.push(xs[xs.length - 1] + w));
    const leading = fontSize + 2.5;
    const cellLines = (cell, col, bold) => wrapText(
      typeof cell === 'object' && cell !== null ? cell.text : cell,
      widths[col] - 10, fontSize, bold ? 'F2' : 'F1',
    );
    const rowHeight = (cells, bold) => Math.max(
      ...cells.map((cell, col) => cellLines(cell, col, bold).length), 1,
    ) * leading + 7;

    const drawRow = (cells, { header = false, bold = false, zebra = false } = {}) => {
      const height = rowHeight(cells, header || bold);
      const top = this.y;
      if (header) this.rect(MARGIN, top, CONTENT_W, height, NAVY);
      else if (zebra || bold) this.rect(MARGIN, top, CONTENT_W, height, ZEBRA);
      cells.forEach((cell, col) => {
        const obj = typeof cell === 'object' && cell !== null ? cell : {};
        const cellAlign = align[col] || 'left';
        cellLines(cell, col, header || bold || obj.bold).forEach((lineText, k) => {
          const x = cellAlign === 'right' ? xs[col] : xs[col] + 5;
          const width = cellAlign === 'left' ? 0 : widths[col] - 5;
          this.text(lineText, x, top + 3.5 + k * leading, {
            size: fontSize,
            font: header || bold || obj.bold ? 'F2' : 'F1',
            color: header ? WHITE : (obj.color || INK),
            align: cellAlign,
            width,
          });
        });
      });
      // Grid: vertical hairlines + row separator.
      xs.forEach((x) => this.line(x, top, x, top + height,
        header ? NAVY : HAIRLINE, 0.4));
      this.line(MARGIN, top + height, MARGIN + CONTENT_W, top + height,
        header ? NAVY : HAIRLINE, 0.4);
      if (bold) this.line(MARGIN, top, MARGIN + CONTENT_W, top, BLUE, 0.9);
      this.y += height;
      return height;
    };

    const headerHeight = rowHeight(headers, true);
    this.ensure(headerHeight + (rows.length ? rowHeight(rows[0], false) : 0));
    drawRow(headers, { header: true });
    rows.forEach((row, index) => {
      if (this.y + rowHeight(row, false) > BOTTOM) {
        this.newPage();
        drawRow(headers, { header: true }); // repeated header row
      }
      drawRow(row, { zebra: index % 2 === 1 });
    });
    if (totals) {
      if (this.y + rowHeight(totals, true) > BOTTOM) {
        this.newPage();
        drawRow(headers, { header: true });
      }
      drawRow(totals, { bold: true });
    }
    this.y += 8;
  }
}

/* ------------------------------------------------------------ sections */
const sum = (rows, key) => rows.reduce((total, row) => total + (num(row[key]) || 0), 0);
const fxCurrencies = (report, section) => [...new Set([
  ...(section?.fx_missing_currencies || []),
  ...(report.fx_missing_currencies || []),
])].filter(Boolean);

function headerBlock(layout, report, scopeTitle, base) {
  const period = report.period || {};
  const prepared = report.prepared_for || report.generated_for || {};
  // Header band.
  layout.rect(MARGIN, layout.y, CONTENT_W, 52, NAVY);
  layout.text('FinJournal OS', MARGIN + 16, layout.y + 10,
    { size: 17, font: 'F2', color: WHITE });
  layout.text('Personal finance and trading journal', MARGIN + 16, layout.y + 33,
    { size: 8.5, color: [0.75, 0.83, 0.92] });
  layout.text('FINANCIAL REPORT', MARGIN, layout.y + 12,
    { size: 9, font: 'F2', color: WHITE, align: 'right', width: CONTENT_W - 16 });
  layout.text(truncate(cleanPeriodLabel(report), CONTENT_W * 0.42, 10, 'F2'),
    MARGIN + CONTENT_W * 0.58, layout.y + 28,
    { size: 10, font: 'F2', color: [0.75, 0.83, 0.92], align: 'right', width: CONTENT_W * 0.42 - 16 });
  layout.y += 66;
  layout.text(`${scopeTitle} Report`, MARGIN, layout.y, { size: 20, font: 'F2', color: INK });
  layout.y += 27;
  const range = `${formatReportDate(period.start)} to ${formatReportDate(period.end)}`;
  const subtitle = cleanPeriodLabel(report) === range
    ? range : `${cleanPeriodLabel(report)}  ·  ${range}`;
  layout.text(subtitle, MARGIN, layout.y, { size: 10.5, color: GREY });
  layout.y += 20;
  // Meta ledger: name only, never the email address.
  layout.ledger([
    ['Prepared for', prepared.name || '-'],
    ['Base currency', base || '-'],
    ['Period', `${formatReportDate(period.start)} to ${formatReportDate(period.end)}`],
    ['Generated', cleanGeneratedLabel(report) || '-'],
  ], [0.17, 0.33, 0.17, 0.33]);
}

function summaryPairs(report, base) {
  const pairs = [];
  const fin = report.finance;
  if (fin) {
    pairs.push(
      ['Income', fmtMoney(fin.income, base)],
      ['Expenses', fmtMoney(fin.expenses ?? fin.expense, base)],
      ['Net (income - expenses)', fmtSigned(fin.net, base)],
      ['Saving movement', fmtSigned(fin.saving, base)],
      ['Debt received (gross)', fmtMoney(fin.debt_received, base)],
      ['Debt paid (gross)', fmtMoney(fin.debt_paid, base)],
      [fin.debt_label || 'Debt movement (net)',
        fmtMoney(fin.debt_movement_abs ?? fin.debt, base)],
      ['Transactions', String(fin.transactions_count ?? 0)],
      ['Total balance (all accounts)', fmtSigned(fin.total_balance_base, base)],
    );
  }
  const trading = report.trading;
  if (trading) {
    pairs.push(
      ['Trading net PnL', fmtSigned(trading.net_pnl, base)],
      ['Win rate', `${fmtPct(trading.win_rate)} (${trading.wins ?? 0}W / ${trading.losses ?? 0}L)`],
      ['Profit factor', fmtNum(trading.profit_factor)],
      ['Average risk-to-reward', fmtNum(trading.average_risk_reward ?? trading.average_rr)],
      ['Max drawdown', fmtMoney(trading.max_drawdown, base)],
      ['Closed trades', `${trading.closed_trades ?? 0} of ${trading.total_trades ?? 0}`],
    );
  }
  if (!fin && !trading) {
    for (const [section, label] of [[report.budgets, 'Budgets'], [report.planning, 'Planning']]) {
      if (section) {
        pairs.push([`${label} planned`, fmtMoney(section.planned, base)],
          [`${label} actual`, fmtMoney(section.actual, base)]);
      }
    }
    const totals = report.work?.totals;
    if (totals) {
      pairs.push(['Worked hours', fmtHours(totals.worked_hours ?? totals.hours)],
        ['Paid hours', fmtHours(totals.paid_hours)]);
    }
  }
  return pairs;
}

function financeSection(layout, report, fin, base, number) {
  layout.heading(number, 'Finance');
  const count = fin.transactions_count ?? 0;
  let note = `${count} ${count === 1 ? 'transaction' : 'transactions'} in this period. `
    + `All amounts are in ${base || 'the base currency'}. Saving and debt movements are `
    + 'shown separately and are not counted as income or expenses; debt is always shown '
    + 'as a positive amount with its direction in the label. Transfers between accounts '
    + 'are excluded.';
  const missing = fxCurrencies(report, fin);
  if (missing.length) {
    note += ` No exchange rate is set for ${missing.join(', ')}, so those amounts are `
      + 'excluded from the base-currency totals (never counted 1:1).';
  }
  layout.paragraph(note);
  if (!count && !num(fin.income) && !num(fin.expenses ?? fin.expense)) {
    layout.paragraph('No finance activity in this period.', { color: INK });
  }

  const byType = (fin.by_type || []).filter((row) => row.count || row.receive || row.payment);
  if (byType.length) {
    layout.subheading('By type');
    layout.table(
      ['Type', 'Receive (+)', 'Payment (-)', 'Net', 'Count'],
      byType.map((row) => [row.name, fmtNum(row.receive), fmtNum(row.payment),
        fmtSigned(row.net), String(row.count ?? 0)]),
      [0.34, 0.18, 0.18, 0.18, 0.12],
      {
        align: ['left', 'right', 'right', 'right', 'right'],
        totals: ['Total', fmtNum(sum(byType, 'receive')), fmtNum(sum(byType, 'payment')),
          fmtSigned(sum(byType, 'net')), String(sum(byType, 'count'))],
      },
    );
  }

  const spending = fin.spending_by_category || fin.category_spending || [];
  if (spending.length) {
    const totalSpending = sum(spending, 'amount');
    layout.subheading('Spending by category');
    layout.table(
      ['Category', 'Transactions', `Amount (${base})`, 'Share'],
      spending.map((row) => [
        row.category_name || row.name || 'Uncategorized',
        String(row.count ?? 0),
        fmtNum(row.amount),
        totalSpending ? fmtPct((num(row.amount) / totalSpending) * 100) : '-',
      ]),
      [0.46, 0.18, 0.2, 0.16],
      {
        align: ['left', 'right', 'right', 'right'],
        totals: ['Total', String(sum(spending, 'count')), fmtNum(totalSpending),
          totalSpending ? '100.00%' : '-'],
      },
    );
  }

  const monthlyAll = fin.monthly || [];
  const monthly = monthlyAll.filter((row) => num(row.income) || num(row.expenses ?? row.expense)
    || num(row.saving) || num(row.debt_net ?? row.debt) || num(row.net)
    || row.transactions_count);
  if (monthly.length) {
    layout.subheading('Monthly cash flow');
    if (monthly.length < monthlyAll.length) {
      layout.paragraph(
        `${monthlyAll.length - monthly.length} month(s) with no activity are omitted.`,
        { size: 9, spaceAfter: 5 },
      );
    }
    layout.table(
      ['Month', 'Income', 'Expenses', 'Saving', 'Debt movement (net)', 'Net'],
      monthly.map((row) => [
        monthLabel(row.month, row.label),
        fmtNum(row.income),
        fmtNum(row.expenses ?? row.expense),
        fmtSigned(row.saving),
        fmtNum(Math.abs(num(row.debt_net ?? row.debt) || 0)),
        fmtSigned(row.net),
      ]),
      [0.2, 0.16, 0.16, 0.16, 0.16, 0.16],
      {
        align: ['left', 'right', 'right', 'right', 'right', 'right'],
        totals: ['Total', fmtNum(sum(monthly, 'income')),
          fmtNum(monthly.reduce((t, r) => t + (num(r.expenses ?? r.expense) || 0), 0)),
          fmtSigned(sum(monthly, 'saving')),
          fmtNum(Math.abs(monthly.reduce((t, r) => t + (num(r.debt_net) || 0), 0))),
          fmtSigned(sum(monthly, 'net'))],
      },
    );
  }

  const accounts = fin.accounts || [];
  if (accounts.length) {
    layout.subheading('Account balances');
    layout.paragraph('Current balances at the time this report was generated, in each '
      + `account's own currency and converted to ${base}. A dash means no exchange rate `
      + 'is set for that currency, so the account is excluded from the total.',
    { size: 9, spaceAfter: 5 });
    layout.table(
      ['Account', 'Type', 'Currency', 'Balance (native)', `Balance (${base})`],
      accounts.map((account) => [
        account.name || '-',
        titleCase(account.type),
        account.currency || '',
        fmtSigned(account.balance),
        account.balance_base === null || account.balance_base === undefined
          ? '-' : fmtSigned(account.balance_base),
      ]),
      [0.3, 0.16, 0.14, 0.2, 0.2],
      {
        align: ['left', 'left', 'left', 'right', 'right'],
        totals: ['Total', '', '', '',
          fmtSigned(fin.total_balance_base
            ?? accounts.reduce((t, a) => t + (num(a.balance_base) || 0), 0))],
      },
    );
  }
}

function tradingSection(layout, report, trading, base, number) {
  layout.heading(number, 'Trading');
  const total = trading.total_trades ?? 0;
  let note = `${total} ${total === 1 ? 'trade' : 'trades'} in this period `
    + `(${trading.closed_trades ?? 0} closed, ${trading.open_trades ?? 0} open, `
    + `${trading.pending_trades ?? 0} pending, ${trading.cancelled_trades ?? 0} cancelled). `
    + `PnL is shown in ${base || 'the base currency'}, converted at each trade's close-date `
    + 'rate. Win rate is wins / (wins + losses); cancelled and break-even trades are excluded.';
  const missing = fxCurrencies(report, trading);
  if (missing.length) {
    note += ` No exchange rate is set for ${missing.join(', ')}, so the affected closed `
      + 'trades are excluded from the base-currency totals (shown as a dash in the register).';
  }
  layout.paragraph(note);
  if (!total) {
    layout.paragraph('No trades in this period.', { color: INK });
    return;
  }

  for (const [title, rows] of [
    ['By instrument', trading.by_instrument],
    ['By strategy', trading.by_strategy],
    ['By session', trading.by_session],
  ]) {
    if (!rows?.length) continue;
    layout.subheading(title);
    layout.table(
      ['Name', 'Trades', 'Win rate', `Net PnL (${base})`],
      rows.map((row) => [row.name, String(row.trades ?? 0), fmtPct(row.win_rate),
        { text: fmtSigned(row.net_pnl), color: num(row.net_pnl) < 0 ? ROSE : INK }]),
      [0.42, 0.16, 0.18, 0.24],
      {
        align: ['left', 'right', 'right', 'right'],
        totals: ['Total', String(sum(rows, 'trades')), '', fmtSigned(sum(rows, 'net_pnl'))],
      },
    );
  }

  const monthly = (trading.monthly || []).filter((row) => row.trades || num(row.net_pnl));
  if (monthly.length) {
    layout.subheading('Monthly net PnL');
    layout.table(
      ['Month', 'Trades', `Net PnL (${base})`],
      monthly.map((row) => [monthLabel(row.month, row.label), String(row.trades ?? 0),
        { text: fmtSigned(row.net_pnl), color: num(row.net_pnl) < 0 ? ROSE : INK }]),
      [0.44, 0.24, 0.32],
      {
        align: ['left', 'right', 'right'],
        totals: ['Total', String(sum(monthly, 'trades')), fmtSigned(sum(monthly, 'net_pnl'))],
      },
    );
  }

  const trades = trading.trades || [];
  if (trades.length) {
    const shown = trades.slice(0, 300);
    layout.subheading(`Trade register (${trades.length}${trading.trades_truncated ? '+' : ''})`);
    layout.table(
      ['Date', 'Instrument', 'Dir.', 'Status', 'Entry', 'Exit', 'Lot',
        `PnL (${base})`, 'Strategy / Session'],
      shown.map((trade) => {
        const closed = trade.status === 'closed';
        const pnlBase = trade.profit_loss_base ?? trade.pnl_base;
        // Open/pending/cancelled trades and FX-missing closes show a dash,
        // never a misleading zero or "?".
        const pnl = closed && num(pnlBase) !== null
          ? { text: fmtSigned(pnlBase), color: num(pnlBase) < 0 ? ROSE : INK }
          : '-';
        return [
          formatReportDate(trade.date),
          trade.instrument || '-',
          titleCase(trade.direction),
          titleCase(trade.status) + (trade.result ? ` (${titleCase(trade.result)})` : ''),
          fmtPrice(trade.entry_price),
          fmtPrice(trade.exit_price),
          fmtPrice(trade.lot_size),
          pnl,
          [trade.strategy, trade.session].filter(Boolean).join(' / ') || '-',
        ];
      }),
      [0.13, 0.13, 0.08, 0.14, 0.11, 0.11, 0.07, 0.11, 0.12],
      {
        align: ['left', 'left', 'left', 'left', 'right', 'right', 'right', 'right', 'left'],
        fontSize: 8.5,
        totals: ['Total', '', '', '', '', '', '', fmtSigned(trading.net_pnl), ''],
      },
    );
    if (trades.length > shown.length || trading.trades_truncated) {
      layout.paragraph(`Showing the first ${shown.length} trades of this period; `
        + 'the totals above cover every trade.', { size: 9 });
    }
  }
}

function budgetLikeSection(layout, section, base, number, title, detailKey) {
  layout.heading(number, title);
  layout.ledger([
    ['Planned', fmtMoney(section.planned, base)],
    ['Actual', fmtMoney(section.actual, base)],
    ['Remaining', fmtSigned(section.remaining, base)],
    ['Progress', fmtPct(section.progress_percent ?? section.progress)],
  ]);
  const items = section.items || section[detailKey] || [];
  if (!items.length) {
    layout.paragraph(`No ${title.toLowerCase()} in this period.`, { color: INK });
    return;
  }
  layout.table(
    [title === 'Budgets' ? 'Budget' : 'Plan', 'Kind', 'Planned', 'Actual',
      'Remaining', 'Progress', 'Status'],
    items.map((item) => [
      item.name || item.title || titleCase(item.kind) || '-',
      titleCase(item.kind),
      fmtNum(item.planned_base),
      fmtNum(item.actual_amount),
      fmtSigned(item.remaining),
      fmtPct(item.progress_percent ?? item.progress),
      statusLabel(item.status),
    ]),
    [0.24, 0.13, 0.13, 0.13, 0.13, 0.11, 0.13],
    {
      align: ['left', 'left', 'right', 'right', 'right', 'right', 'left'],
      totals: ['Total', '', fmtNum(section.planned), fmtNum(section.actual),
        fmtSigned(section.remaining), '', ''],
    },
  );
}

function workSection(layout, work, number) {
  layout.heading(number, 'Work Hours');
  const totals = work.totals || {};
  layout.ledger([
    ['Worked hours', fmtHours(totals.worked_hours ?? totals.hours)],
    ['Paid hours', fmtHours(totals.paid_hours)],
    ['Overtime hours', fmtHours(totals.overtime_hours)],
    ['Shifts', String(totals.shifts ?? 0)],
    ['Work days', String(totals.work_days ?? 0)],
    ['Absence days', String(totals.absence_days ?? 0)],
    ['Holiday days', String(totals.holiday_days ?? 0)],
    ...(totals.estimated_earnings !== null && totals.estimated_earnings !== undefined
      ? [['Estimated earnings', fmtMoney(totals.estimated_earnings, totals.earnings_currency)]]
      : []),
  ]);
  const byType = (work.by_type || []).filter((row) => row.count || row.days
    || num(row.paid_hours ?? row.hours));
  if (byType.length) {
    layout.subheading('By entry type');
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
  }
  const weekly = (work.weekly || []).filter((row) => num(row.hours ?? row.worked_hours)
    || num(row.overtime_hours) || num(row.paid_hours));
  if (weekly.length) {
    layout.subheading('Weekly hours');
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
  }
}

/* ------------------------------------------------------------ appendix */
function appendix(layout, images, number) {
  layout.newPage();
  layout.heading(number, 'Appendix - Trade Photos');
  if (!images.length) {
    layout.paragraph('No trade photos were recorded for trades in this period.',
      { color: INK });
    return;
  }
  layout.paragraph(`${images.length} ${images.length === 1 ? 'photo' : 'photos'} `
    + 'from trades in this period, in chronological order.');
  images.forEach((image, index) => {
    const caption = [image.caption, image.filename].filter(Boolean).join(' - ')
      || `Trade photo ${index + 1}`;
    if (index > 0) layout.newPage();
    for (const lineText of wrapText(caption, CONTENT_W, 9.5)) {
      layout.ensure(14);
      layout.text(lineText, MARGIN, layout.y, { size: 9.5, color: GREY });
      layout.y += 14;
    }
    layout.y += 4;
    if (image.jpegBytes?.length && image.width && image.height) {
      const scale = Math.min(CONTENT_W / image.width, (BOTTOM - layout.y) / image.height, 1);
      const drawW = image.width * scale;
      const drawH = image.height * scale;
      const drawX = MARGIN + (CONTENT_W - drawW) / 2;
      const drawY = PAGE_H - layout.y - drawH;
      layout.page.ops.push(
        `q ${drawW.toFixed(1)} 0 0 ${drawH.toFixed(1)} ${drawX.toFixed(1)} ${drawY.toFixed(1)} cm /Im0 Do Q`,
      );
      layout.page.images.push(image);
      layout.y += drawH + 8;
    } else {
      layout.paragraph('This image could not be embedded in the PDF; '
        + 'it remains available in the app.', { color: INK });
    }
  });
}

/* ---------------------------------------------------------------- main */
/**
 * appendixImages: [{caption, filename, jpegBytes:Uint8Array|null,
 * width, height}] - JPEGs are embedded; other formats are listed.
 * Pass null/undefined for no appendix, [] for an empty appendix.
 */
export function buildReportPdfBlob(report, appendixImages = null) {
  const base = report.base_currency
    || report.prepared_for?.base_currency || report.finance?.base_currency || '';
  const scopeTitle = report.scope_label || titleCase(report.scope || 'combined');
  const layout = new Layout();
  headerBlock(layout, report, scopeTitle, base);

  const pairs = summaryPairs(report, base);
  if (pairs.length) {
    layout.heading(null, 'Executive Summary');
    layout.ledger(pairs);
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
  if (!number && !pairs.length) {
    layout.paragraph('No data is available for this report period.', { color: INK });
  }
  if (appendixImages) appendix(layout, appendixImages, number + 1);

  // Page furniture, now that the page count is known.
  const totalPages = layout.pages.length;
  const reportTitle = `${scopeTitle} Report - ${cleanPeriodLabel(report)}`;
  layout.pages.forEach((pageData, index) => {
    const ops = [];
    const footerTop = PAGE_H - 42;
    ops.push(`${rgb(HAIRLINE)} RG 0.5 w ${MARGIN} ${(PAGE_H - footerTop).toFixed(1)} m `
      + `${(PAGE_W - MARGIN).toFixed(1)} ${(PAGE_H - footerTop).toFixed(1)} l S`);
    const footer = (str, x, align, width, color = GREY, font = 'F1') => {
      const clean = sanitizePdfText(str);
      const drawX = align === 'right' ? x + width - textWidth(clean, 8, font) : x;
      ops.push(`BT /${font} 8 Tf ${rgb(color)} rg ${drawX.toFixed(1)} 30 Td `
        + `${pdfString(clean)} Tj ET`);
    };
    footer(`FinJournal OS · Page ${index + 1} of ${totalPages}`, MARGIN, 'left', 0);
    footer(truncate(reportTitle, CONTENT_W * 0.55, 8), MARGIN + CONTENT_W * 0.45,
      'right', CONTENT_W * 0.55);
    if (index > 0) { // running head
      const headBaseline = PAGE_H - 34;
      ops.push(`BT /F2 8.5 Tf ${rgb(NAVY)} rg ${MARGIN} ${headBaseline.toFixed(1)} Td `
        + `${pdfString('FinJournal OS')} Tj ET`);
      const title = truncate(reportTitle, CONTENT_W * 0.6, 8);
      ops.push(`BT /F1 8 Tf ${rgb(GREY)} rg `
        + `${(PAGE_W - MARGIN - textWidth(title, 8)).toFixed(1)} ${headBaseline.toFixed(1)} Td `
        + `${pdfString(title)} Tj ET`);
      ops.push(`${rgb(BLUE)} RG 0.7 w ${MARGIN} ${(PAGE_H - 40).toFixed(1)} m `
        + `${(PAGE_W - MARGIN).toFixed(1)} ${(PAGE_H - 40).toFixed(1)} l S`);
    }
    pageData.ops.push(...ops);
  });

  // Assemble objects.
  const objects = [];
  const addObject = (body) => { objects.push(body); return objects.length; };
  const fontRegular = addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const fontBold = addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const pagesObjectNumber = 3 + layout.pages.length * 2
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
      + `/Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R >>${xobjects} >> `
      + `/Contents ${contentObject} 0 R >>`,
    ));
  }
  const pagesObject = addObject(
    `<< /Type /Pages /Kids [${pageObjectNumbers.map((n) => `${n} 0 R`).join(' ')}] `
    + `/Count ${pageObjectNumbers.length} >>`,
  );
  const catalogObject = addObject(`<< /Type /Catalog /Pages ${pagesObject} 0 R >>`);
  const infoObject = addObject(
    `<< /Title ${pdfString(`FinJournal OS ${reportTitle}`)} /Author (FinJournal OS) `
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

/* Formal report email (v12.6): subject, greeting, period, KPI summary
 * table (HTML + plain text), formal attachment name. The same KPI
 * figures as the PDF executive summary for the same period. */
export function buildReportEmail(report, name, filename, appendixNote = '') {
  const base = report.base_currency || '';
  const period = report.period || {};
  const range = `${formatReportDate(period.start)} to ${formatReportDate(period.end)}`;
  const label = /\d{4}-\d{2}-\d{2}/.test(period.label || '') || !period.label
    ? range : period.label;
  const scope = report.scope_label
    || { finance: 'Finance', trading: 'Trading', combined: 'Combined' }[report.scope]
    || 'Combined';
  const money = (value, signed = false) => {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return '-';
    const n = Number(value);
    const text = n.toLocaleString('en-GB', {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    });
    return `${signed && n > 0 ? '+' : ''}${text}${base ? ` ${base}` : ''}`;
  };
  const rows = [];
  const fin = report.finance;
  if (fin) {
    rows.push(['Income', money(fin.income)],
      ['Expenses', money(fin.expenses ?? fin.expense)],
      ['Net (income - expenses)', money(fin.net, true)],
      ['Saving movement', money(fin.saving, true)],
      [fin.debt_label || 'Debt movement (net)',
        money(fin.debt_movement_abs ?? fin.debt)],
      ['Transactions', String(fin.transactions_count ?? 0)],
      ['Total balance (all accounts)',
        money(fin.total_balance_base ?? fin.accounts_total_base, true)]);
  }
  const trading = report.trading;
  if (trading) {
    rows.push(['Trading net PnL', money(trading.net_pnl, true)],
      ['Win rate', `${Number(trading.win_rate ?? 0).toFixed(2)}% `
        + `(${trading.wins ?? 0} wins / ${trading.losses ?? 0} losses)`],
      ['Closed trades', `${trading.closed_trades ?? 0} of ${trading.total_trades ?? 0}`]);
  }
  if (report.budgets) {
    rows.push(['Budgets planned / actual',
      `${money(report.budgets.planned)} / ${money(report.budgets.actual)}`]);
  }
  if (report.planning) {
    rows.push(['Planning planned / actual',
      `${money(report.planning.planned)} / ${money(report.planning.actual)}`]);
  }
  if (report.work?.totals) {
    const totals = report.work.totals;
    rows.push(['Worked / paid hours',
      `${Number(totals.worked_hours ?? totals.hours ?? 0).toFixed(2)} h / `
      + `${Number(totals.paid_hours ?? 0).toFixed(2)} h`]);
  }
  const fxMissing = [...new Set([
    ...(report.fx_missing_currencies || []),
    ...(fin?.fx_missing_currencies || []),
    ...(trading?.fx_missing_currencies || []),
  ])];
  const fxNote = fxMissing.length
    ? `Note: no exchange rate is set for ${fxMissing.join(', ')}, so those amounts `
      + 'are excluded from the base-currency totals.' : '';
  const greeting = name ? `Hello ${name},` : 'Hello,';
  const subject = `FinJournal OS ${scope} Report - ${label}`;
  const intro = `Your FinJournal OS ${scope.toLowerCase()} report for ${label} `
    + `(${range}) is attached as a PDF (${filename}).${appendixNote}`;
  const textLines = [
    greeting, '', intro, '',
    `Base currency: ${base || '-'}`,
    ...rows.map(([k, v]) => `${k}: ${v}`),
    ...(fxNote ? ['', fxNote] : []),
    '', 'This report was sent to your own account email address.',
    '', 'FinJournal OS',
  ];
  const esc = (value) => String(value ?? '').replace(/&/g, '&amp;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const tableRows = rows.map(([k, v]) => '<tr>'
    + `<td style="padding:6px 12px;border-bottom:1px solid #d9e0ea;color:#5b6b76">${esc(k)}</td>`
    + `<td style="padding:6px 12px;border-bottom:1px solid #d9e0ea;text-align:right;`
    + `font-weight:600;color:#16232c">${esc(v)}</td></tr>`).join('');
  const html = '<div style="font-family:Arial,Helvetica,sans-serif;color:#16232c;'
    + 'max-width:640px;margin:0 auto">'
    + '<div style="background:#123a5f;color:#ffffff;padding:16px 20px">'
    + '<div style="font-size:18px;font-weight:700">FinJournal OS</div>'
    + `<div style="font-size:12px;color:#bfd4ea">${esc(scope)} Report - ${esc(label)}</div></div>`
    + `<p>${esc(greeting)}</p><p>${esc(intro)}</p>`
    + `<p>Base currency: <strong>${esc(base || '-')}</strong></p>`
    + (rows.length
      ? `<table style="border-collapse:collapse;width:100%">${tableRows}</table>` : '')
    + (fxNote ? `<p style="color:#5b6b76">${esc(fxNote)}</p>` : '')
    + '<p style="color:#5b6b76">This report was sent to your own account '
    + 'email address.</p><p>FinJournal OS</p></div>';
  return { subject, text: textLines.join('\n'), html };
}

