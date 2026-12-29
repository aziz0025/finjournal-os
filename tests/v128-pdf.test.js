import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildReportPdfBlob, buildReportEmail } from '../src/lib/adapter-pdf.js';
import { APP_VERSION } from '../src/utils.js';

const months = Array.from({ length: 25 }, (_, i) => {
  const year = 2024 + Math.floor((11 + i) / 12);
  const month = String(((11 + i) % 12) + 1).padStart(2, '0');
  return {
    month: `${year}-${month}`, income: 500 + i * 10, expenses: 300 + i * 5,
    expense: 300 + i * 5, saving: i % 4 === 0 ? 100 : 0,
    debt_received: i % 6 === 0 ? 200 : 0, debt_paid: i % 5 === 0 ? 80 : 0,
    debt_net: (i % 6 === 0 ? 200 : 0) - (i % 5 === 0 ? 80 : 0),
    debt_gross: (i % 6 === 0 ? 200 : 0) + (i % 5 === 0 ? 80 : 0),
    net: 200 + i * 5, transactions_count: 5,
  };
});
const report = {
  scope: 'combined', scope_label: 'Combined', base_currency: 'EUR',
  period: { label: '2024-12-01 to 2026-12-18', start: '2024-12-01', end: '2026-12-18' },
  generated_at_label: '18 December 2026, 12:00 CET',
  prepared_for: { name: 'Test User With A Long Name', email: 'secret@example.com' },
  finance: {
    income: 16064, expenses: 19740, expense: 19740, net: -3676, saving: 603.5,
    debt_received: 1000, debt_paid: 544.42, debt_movement_abs: 455.58,
    transactions_count: 177, total_balance_base: 1151.52,
    by_type: [{ name: 'Debt', receive: 500, payment: 780.66, net: -280.66, count: 6 }],
    by_subtype: [{ name: 'Debt I Owe', receive: 0, payment: 280.66, net: -280.66, count: 6 }],
    by_direction: [
      { name: 'Receive', direction: 'receive', receive: 7607.46, payment: 0, total: 7607.46, count: 13 },
      { name: 'Payment', direction: 'payment', receive: 0, payment: 6455.94, total: 6455.94, count: 164 },
    ],
    by_category: [{ category_name: 'Food and household groceries', type_name: 'Expenses', subtype_name: 'Needed', amount: 1319.51, kind: 'expenses' }],
    spending_by_category: [
      { category_name: 'Food and household groceries', amount: 1319.51, count: 62 },
      { category_name: 'Family support and remittances', amount: 1276.64, count: 18 },
    ],
    monthly: months,
    accounts: [{ name: 'Crypto wallet (long-term holdings)', type: 'bank', currency: 'EUR', balance: -171.84, balance_base: -171.84 }],
  },
  trading: {
    total_trades: 8, closed_trades: 7, open_trades: 1, pending_trades: 0,
    cancelled_trades: 1, wins: 3, losses: 4, win_rate: 42.86, net_pnl: 35.94,
    profit_factor: 4.46, average_risk_reward: 6.31, max_drawdown: 4.95,
    by_instrument: [{ name: 'XAUUSD', trades: 7, win_rate: 42.86, net_pnl: 35.94 }],
    by_strategy: [{ name: 'No strategy', trades: 6, win_rate: 33.33, net_pnl: 3.05 }],
    by_session: [{ name: 'London–New York overlap', trades: 3, win_rate: 66.67, net_pnl: 35.75 }],
    monthly: [{ month: '2026-12', trades: 8, net_pnl: 35.94 }],
    trades: [{
      date: '2026-12-14', instrument: 'XAUUSD', direction: 'sell', status: 'closed',
      result: 'win', entry_price: 3675.79, exit_price: 3658.12, lot_size: 0.02,
      profit_loss_base: 32.89, strategy: 'SMC', session: 'London–New York overlap',
    }],
  },
  budgets: { planned: 100, actual: 80, remaining: 20, progress_percent: 80, items: [] },
  planning: null,
  work: {
    totals: { worked_hours: 90, paid_hours: 97.5, overtime_hours: 0, shifts: 12, work_days: 12, absence_days: 0, holiday_days: 1 },
    entries: [{ date: '2026-12-01', entry_type: 'work', paid: true, total_hours: 7.5, overtime_hours: 0 }],
    by_type: [], weekly: [],
  },
};

async function pdfRaw(blob) {
  return Buffer.from(await blob.arrayBuffer()).toString('latin1');
}
const pdfText = (raw) => raw.replace(/\\([0-7]{3})/g, (m, oct) => String.fromCharCode(parseInt(oct, 8)))
  .replace(/\\([()\\])/g, '$1');

test('v12.9 version', () => {
  assert.equal(APP_VERSION, '14.21.0');
});

test('v13.3 PDF: 40% main/semantic palette, KPI cards, charts, footer', async () => {
  const raw = await pdfRaw(buildReportPdfBlob(report, null));
  const text = pdfText(raw);
  // Palette as PDF rgb operators (v13.3): navy #104641, every
  // report colour at 40% blended on white -- main #99ebe8, Income
  // #B8F5D1, Expenses #F2A6A6, Saving #a6f2eb, Debt #F2D2A6 --
  // darkened semantic text #2A7E4D / #C91D1D, surface #F0F4F7.
  // The v13.1 pale-turquoise and v13.2 solid/50% palettes are gone.
  for (const rgb of ['0.063 0.275 0.255', '0.600 0.922 0.910',
    '0.722 0.961 0.820', '0.949 0.651 0.651', '0.651 0.949 0.922',
    '0.949 0.824 0.651', '0.165 0.494 0.302', '0.788 0.114 0.114',
    '0.941 0.957 0.969']) {
    assert.ok(raw.includes(rgb), `palette colour ${rgb} used`);
  }
  for (const rgb of ['0.863 0.933 0.914', '0.902 0.945 0.933',
    '0.271 0.576 0.545', '0.663 0.800 0.776', '0.055 0.478 0.361',
    '0.761 0.263 0.310', '0.506 0.984 0.984', '0.302 0.898 0.549',
    '0.875 0.125 0.125', '0.125 0.502 0.875', '0.875 0.561 0.125']) {
    assert.ok(!raw.includes(rgb), `superseded colour ${rgb} gone`);
  }
  assert.ok(text.includes('Executive Summary'));
  assert.ok(text.includes('SAVING MOVEMENT'));
  assert.ok(text.includes('Set aside - not an expense'), 'saving sub-label present');
  assert.ok(text.includes('TRANSACTIONS'));
  assert.ok(text.includes('in 01/Dec/2024 to 18/Dec/2026'), 'transactions sub present');
  assert.ok(text.includes('CANCELLED TRADES'));
  assert.ok(text.includes('Cancelled is not open'), 'cancelled sub present');
  assert.ok(text.includes('Cash flow'));
  assert.ok(text.includes('Debt received') && text.includes('Debt paid'));
  assert.ok(text.includes('Spending by category'));
  assert.ok(text.includes('TOTAL'), 'donut centre total');
  assert.ok(text.includes('By subtype') && text.includes('By direction')
    && text.includes('By category'), 'print breakdown sections present');
  assert.ok(text.includes('Monthly cash flow (EUR)'));
  assert.ok(text.includes('December 2024') && text.includes('December 2026'));
  assert.ok(text.includes('London-New York overlap'), 'full long session label');
  assert.ok(text.includes('No strategy'), 'full strategy label');
  assert.ok(text.includes('Trade register (1)'));
  assert.ok(text.includes('FinJournal OS | Confidential Financial Report'));
  assert.ok(/Page 1 of \d+/.test(text));
  assert.ok(!text.includes('secret@example.com'), 'email never printed');
  // Every page carries the footer (no footer-only or blank page:
  // page count in the footer matches the /Count entry).
  const count = Number(raw.match(/\/Count (\d+)/)[1]);
  const footers = text.split('Confidential Financial Report').length - 1;
  assert.equal(footers, count, 'one footer per page');
  assert.ok(text.includes(`Page ${count} of ${count}`));
});

test('v12.8 PDF: empty appendix does not add a blank page', async () => {
  const empty = {
    scope: 'finance', scope_label: 'Finance', base_currency: 'EUR',
    period: { label: 'December 2026', start: '2026-12-01', end: '2026-12-31' },
    prepared_for: { name: 'Test User' }, finance: null, trading: null,
    budgets: null, planning: null, work: null,
  };
  const text = pdfText(await pdfRaw(buildReportPdfBlob(empty, [])));
  assert.ok(text.includes('Appendix - Trade Photos'));
  assert.ok(text.includes('Page 1 of 1'), 'empty appendix flows onto page 1, no sparse final page');
});

test('v13.3 email: 40% main/semantic palette, same attachment wording', () => {
  const { html, text } = buildReportEmail(report, 'Test User', 'report.pdf');
  assert.ok(html.includes('background:rgba(0,205,198,.4);color:#104641'),
    'main colour at 40% header band with navy text, no accent border');
  assert.ok(!html.includes('border-bottom:2px'), 'no email header accent line');
  for (const bg of ['rgba(77,229,140,.4)', 'rgba(223,32,32,.4)',
    'rgba(32,223,204,.4)', 'rgba(223,143,32,.4)',
    '#F0F4F7', '#DCE5EC', '#202C39']) {
    assert.ok(html.includes(bg), `email uses ${bg}`);
  }
  for (const hex of ['#4DE58C', '#DF2020', '#20dfcc', '#DF8F20']) {
    assert.ok(!html.includes(`background:${hex}`),
      `email has no solid ${hex} fill`);
  }
  assert.ok(!html.includes('#DCEEED') && !html.includes('#7FB5AE'),
    'no v13.1 turquoise in email');
  assert.ok(html.includes('padding:4px 9px'), 'compact email table');
  assert.ok(html.includes('FinJournal OS | Confidential Financial Report'));
  assert.ok(text.includes('attached as a PDF (report.pdf)'));
});

test('v13.3 print CSS: @page footer, compact KPI/title, semantic charts', () => {
  const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  const reports = readFileSync(new URL('../src/views/Reports.jsx', import.meta.url), 'utf8');
  const charts = readFileSync(new URL('../src/components/charts.jsx', import.meta.url), 'utf8');
  assert.ok(styles.includes('content:"FinJournal OS | Confidential Financial Report"'));
  assert.ok(styles.includes('counter(page)') && styles.includes('counter(pages)'));
  assert.ok(reports.includes('.fj-doc .card.stat{border:1px solid #DCE5EC!important'));
  assert.ok(reports.includes('padding:5px 7px!important'), 'compact KPI padding');
  assert.ok(reports.includes('.fj-print-title{font-size:14.5pt'), 'compact 14.5pt title');
  assert.ok(reports.includes('.fj-doc .stat-value{font-size:10.5pt'), 'KPI value not oversized');
  assert.ok(reports.includes('background:rgba(0,205,198,.4)!important;color:#104641!important'),
    'main colour at 40% table headers, navy text');
  assert.ok(reports.includes('background:rgba(0,205,198,.4);color:#104641'),
    'main colour at 40% print header band, navy text');
  assert.ok(!reports.includes('#DCEEED') && !styles.includes('#DCEEED'),
    'no v13.1 turquoise in print styles');
  assert.ok(styles.includes('path[fill="#34c795"]{fill:rgba(77,229,140,.4)!important}'),
    'screen chart green recoloured Income at 40% on paper');
  assert.ok(reports.includes('path[fill="#f26d85"]{fill:rgba(223,32,32,.4)!important}'),
    'cash-flow expenses at 40% on paper');
  assert.ok(reports.includes('fj-table-monthly') && reports.includes('fj-table-trades'));
  assert.ok(reports.includes('table-layout:fixed'));
  assert.ok(reports.includes('.fj-doc-footer{display:none!important}'),
    'in-document footer hidden in print (no footer-only page)');
  assert.ok(reports.includes('.fj-doc.is-printing{width:710px'),
    'charts measured at paper width before printing');
  assert.ok(charts.includes('minTickGap: 6'), 'x labels cannot overlap');
  assert.ok(charts.includes('truncate(full, maxChars)'), 'long breakdown labels kept');
});
