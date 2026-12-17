/* =====================================================================
 * Client-generated report PDF (Supabase edition).
 *
 * Approximates the server ReportLab layout: title block, finance /
 * trading / budgets / planning / work summary sections as text
 * tables, and an optional trade-photo appendix with embedded JPEGs.
 * No external dependencies: a minimal PDF 1.4 writer.
 * ===================================================================== */

import { formatMoney } from './compute.js';

function pdfText(value) {
  return String(value ?? '')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '?')
    .replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}
const money = (value, currency) => (value === null || value === undefined
  ? '—' : formatMoney(value, currency));

function reportLines(report) {
  const lines = [];
  const push = (text, style = 'body') => lines.push({ text, style });
  const base = report.base_currency;
  push('FinJournal OS', 'title');
  push(`${report.scope_label || report.scope} report — ${report.period?.label || ''}`, 'subtitle');
  push(`Prepared for ${report.prepared_for?.name || ''} (${report.prepared_for?.email || ''})`);
  push(`Generated ${report.generated_at_label || report.generated_at || ''} · Base currency ${base}`);
  push('');

  const fin = report.finance;
  if (fin) {
    push('Finance summary', 'heading');
    push(`Income: ${money(fin.income, base)}    Expenses: ${money(fin.expenses, base)}    Net: ${money(fin.net, base)}`);
    push(`Saving: ${money(fin.saving, base)}    ${fin.debt_label || 'Debt movement'}: ${money(fin.debt_movement_abs ?? fin.debt, base)}`);
    push(`Transactions: ${fin.transactions_count ?? 0}    Total balance: ${money(fin.total_balance_base, base)}`);
    if (fin.fx_missing_currencies?.length) {
      push(`Excluded from base totals (no exchange rate): ${fin.fx_missing_currencies.join(', ')}`, 'warn');
    }
    push('');
    if (fin.spending_by_category?.length) {
      push('Spending by category', 'heading');
      for (const row of fin.spending_by_category.slice(0, 20)) {
        push(`  ${row.category_name || row.name}: ${money(row.amount, base)} (${row.count} transaction(s))`);
      }
      push('');
    }
    if (fin.monthly?.length) {
      push('Monthly cash flow', 'heading');
      for (const row of fin.monthly) {
        push(`  ${row.label || row.month}: income ${money(row.income, base)}, `
          + `expenses ${money(row.expenses, base)}, net ${money(row.net, base)}`);
      }
      push('');
    }
    if (fin.accounts?.length) {
      push('Accounts', 'heading');
      for (const account of fin.accounts) {
        push(`  ${account.name}: ${money(account.balance, account.currency)}`
          + (account.balance_base !== null && account.currency !== base
            ? ` (${money(account.balance_base, base)})` : ''));
      }
      push('');
    }
  }

  const trading = report.trading;
  if (trading) {
    push('Trading summary', 'heading');
    push(`Closed trades: ${trading.closed_trades}    Open: ${trading.open_trades}    `
      + `Pending: ${trading.pending_trades}    Cancelled: ${trading.cancelled_trades}`);
    push(`Win rate: ${trading.win_rate}% (${trading.wins} wins / ${trading.losses} losses)    `
      + `Net PnL: ${money(trading.net_pnl, base)}`);
    push(`Profit factor: ${trading.profit_factor ?? '—'}    `
      + `Max drawdown: ${money(trading.max_drawdown, base)}    `
      + `Average RR: ${trading.average_risk_reward}`);
    if (trading.fx_missing_currencies?.length) {
      push(`Excluded from base totals (no exchange rate): ${trading.fx_missing_currencies.join(', ')}`, 'warn');
    }
    push('');
    for (const [title, rows] of [
      ['By instrument', trading.by_instrument],
      ['By strategy', trading.by_strategy],
      ['By session', trading.by_session],
    ]) {
      if (!rows?.length) continue;
      push(title, 'heading');
      for (const row of rows.slice(0, 15)) {
        push(`  ${row.name}: ${row.trades} trade(s), win rate ${row.win_rate}%, net ${money(row.net_pnl, base)}`);
      }
      push('');
    }
    if (trading.trades?.length) {
      push(`Trade register (${trading.trades.length}${trading.trades_truncated ? ', truncated' : ''})`, 'heading');
      for (const trade of trading.trades.slice(0, 200)) {
        push(`  ${trade.date || ''} ${trade.instrument} ${trade.direction} ${trade.status}`
          + `${trade.result ? ` ${trade.result}` : ''} PnL ${money(trade.profit_loss, trade.currency)}`);
      }
      push('');
    }
  }

  for (const [key, title] of [['budgets', 'Budgets'], ['planning', 'Planning']]) {
    const section = report[key];
    if (!section) continue;
    push(title, 'heading');
    push(`Planned: ${money(section.planned, base)}    Actual: ${money(section.actual, base)}    `
      + `Remaining: ${money(section.remaining, base)}`);
    for (const item of (section.items || []).slice(0, 30)) {
      push(`  ${item.name || item.title || item.kind}: planned ${money(item.planned_base, base)}, `
        + `actual ${money(item.actual_amount, base)}, status ${item.status}`);
    }
    push('');
  }

  const work = report.work;
  if (work) {
    push('Work hours', 'heading');
    const totals = work.totals || {};
    push(`Worked: ${totals.worked_hours ?? 0} h    Paid: ${totals.paid_hours ?? 0} h    `
      + `Overtime: ${totals.overtime_hours ?? 0} h    Work days: ${totals.work_days ?? 0}`);
    push(`Absence days: ${totals.absence_days ?? 0}    Holiday days: ${totals.holiday_days ?? 0}`);
    push('');
  }

  push(`FinJournal OS ${report.app_version || ''} — generated in the browser (Supabase edition).`, 'small');
  return lines;
}

const STYLES = {
  title: { size: 20, leading: 26, font: 'F2' },
  subtitle: { size: 13, leading: 18, font: 'F2' },
  heading: { size: 12, leading: 17, font: 'F2' },
  body: { size: 10, leading: 14, font: 'F1' },
  warn: { size: 10, leading: 14, font: 'F1' },
  small: { size: 8, leading: 11, font: 'F1' },
};

/**
 * appendixImages: [{caption, filename, jpegBytes:Uint8Array|null,
 * width, height}] — JPEGs are embedded; other formats are listed.
 */
export function buildReportPdfBlob(report, appendixImages = []) {
  const lines = reportLines(report);
  const pageWidth = 595;
  const pageHeight = 842;
  const margin = 40;
  const contentWidth = pageWidth - margin * 2;

  // Paginate text.
  const pages = [];
  let page = [];
  let y = pageHeight - margin;
  for (const line of lines) {
    const style = STYLES[line.style] || STYLES.body;
    if (y - style.leading < margin) {
      pages.push({ ops: page, images: [] });
      page = [];
      y = pageHeight - margin;
    }
    y -= style.leading;
    if (line.text) {
      const maxChars = Math.floor(contentWidth / (style.size * 0.52));
      const text = line.text.length > maxChars ? `${line.text.slice(0, maxChars - 1)}…` : line.text;
      page.push(`BT /${style.font} ${style.size} Tf ${margin} ${y.toFixed(1)} Td (${pdfText(text)}) Tj ET`);
    }
  }
  pages.push({ ops: page, images: [] });

  // Appendix pages.
  if (appendixImages.length) {
    pages.push({
      ops: [`BT /F2 14 Tf ${margin} ${pageHeight - margin - 18} Td (Appendix — trade photos) Tj ET`],
      images: [],
    });
    for (const image of appendixImages) {
      const caption = [image.caption, image.filename].filter(Boolean).join(' — ');
      const ops = [`BT /F1 10 Tf ${margin} ${pageHeight - margin - 14} Td (${pdfText(caption)}) Tj ET`];
      const images = [];
      if (image.jpegBytes?.length && image.width && image.height) {
        const scale = Math.min(contentWidth / image.width, (pageHeight - margin * 2 - 40) / image.height, 1);
        const drawWidth = image.width * scale;
        const drawHeight = image.height * scale;
        const drawY = pageHeight - margin - 30 - drawHeight;
        ops.push(`q ${drawWidth.toFixed(1)} 0 0 ${drawHeight.toFixed(1)} ${margin} ${drawY.toFixed(1)} cm /Im0 Do Q`);
        images.push(image);
      } else {
        ops.push(`BT /F1 10 Tf ${margin} ${pageHeight - margin - 40} Td `
          + `(Image included in the app appendix; it could not be embedded in this PDF.) Tj ET`);
      }
      pages.push({ ops, images });
    }
  }

  // Assemble objects.
  const objects = []; // {body: string|Uint8Array}
  const addObject = (body) => {
    objects.push(body);
    return objects.length; // 1-based object number
  };
  const fontRegular = addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  // v12.1: weights 400-600 only — F2 is regular Helvetica; hierarchy from size.
  const fontBold = addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const pagesObjectNumber = 3 + pages.length * 2
    + pages.reduce((sum, p) => sum + p.images.length, 0);
  const pageObjectNumbers = [];
  for (const pageData of pages) {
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
    const pageObject = addObject(
      `<< /Type /Page /Parent ${pagesObjectNumber} 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] `
      + `/Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R >>${xobjects} >> `
      + `/Contents ${contentObject} 0 R >>`,
    );
    pageObjectNumbers.push(pageObject);
  }
  const pagesObject = addObject(
    `<< /Type /Pages /Kids [${pageObjectNumbers.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageObjectNumbers.length} >>`,
  );
  const catalogObject = addObject(`<< /Type /Catalog /Pages ${pagesObject} 0 R >>`);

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
  xref += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogObject} 0 R >>\n`
    + `startxref\n${xrefPosition}\n%%EOF\n`;
  chunks.push(encoder.encode(xref));
  return new Blob(chunks, { type: 'application/pdf' });
}
