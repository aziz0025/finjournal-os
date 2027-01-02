import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildReportPdfBlob } from '../src/lib/adapter-pdf.js';
import { APP_VERSION } from '../src/utils.js';

const months = Array.from({ length: 12 }, (_, i) => ({
  month: `2026-${String(i + 1).padStart(2, '0')}`,
  income: 3000 + i * 40, expenses: 2100 + i * 30, expense: 2100 + i * 30,
  saving: 200, debt_received: i % 3 ? 0 : 150, debt_paid: i % 4 ? 50 : 0,
  debt_net: (i % 3 ? 0 : 150) - (i % 4 ? 50 : 0),
  debt_gross: (i % 3 ? 0 : 150) + (i % 4 ? 50 : 0),
  net: 900 + i * 10, transactions_count: 42,
}));
const cats = Array.from({ length: 14 }, (_, i) => ({
  category_name: `Category ${String(i + 1).padStart(2, '0')}`,
  amount: 900 - i * 45, count: 20 - i,
}));
const trades = Array.from({ length: 85 }, (_, i) => ({
  date: `2026-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 27)).padStart(2, '0')}`,
  instrument: ['XAUUSD', 'EURUSD', 'GBPUSD'][i % 3],
  direction: i % 2 ? 'buy' : 'sell', status: 'closed',
  result: i % 3 ? 'win' : 'loss', entry_price: 1.1, exit_price: 1.11,
  lot_size: 0.02, profit_loss_base: i % 3 ? 42 : -35,
  strategy: 'Trend pullback', session: 'London-New York overlap',
})).sort((a, b) => a.date.localeCompare(b.date));
const budgetItems = Array.from({ length: 12 }, (_, i) => ({
  name: `BUDGET-${String(i + 1).padStart(2, '0')}`, kind: 'needed',
  planned: 800, actual: 700, remaining: 100, progress_percent: 87.5,
  status: 'on_track',
}));
const report = {
  scope: 'combined', scope_label: 'Combined', base_currency: 'EUR',
  period: { label: 'Year 2026', start: '2026-01-01', end: '2026-12-31' },
  generated_at_label: '18 December 2026, 13:20 CET',
  prepared_for: { name: 'Sample User' },
  finance: {
    income: 38640, expenses: 27180, expense: 27180, net: 11460, saving: 2400,
    debt_received: 600, debt_paid: 450, debt_movement_abs: 1050,
    transactions_count: 504, total_balance_base: 15230.4, monthly: months,
    spending_by_category: cats,
    by_type: [{ name: 'Income', receive: 38640, payment: 0, net: 38640, count: 24 }],
    by_subtype: [], by_direction: [],
    by_category: cats.map((c) => ({
      category_name: c.category_name, type_name: 'Expenses',
      subtype_name: 'Needed', direction: 'payment', amount: -c.amount,
    })),
    accounts: [{ name: 'Main bank account', type: 'bank', currency: 'EUR',
      balance: 15230.4, balance_base: 15230.4 }],
  },
  trading: {
    net_pnl: 1400, win_rate: 66.7, wins: 56, losses: 28, profit_factor: 1.6,
    average_risk_reward: 1.5, max_drawdown: 300, total_trades: 85,
    closed_trades: 85, open_trades: 0, pending_trades: 0, cancelled_trades: 0,
    monthly: months.map((m) => ({ month: m.month, trades: 7, net_pnl: 117 })),
    by_instrument: [{ name: 'XAUUSD', trades: 30, win_rate: 60, net_pnl: 700 }],
    by_strategy: [{ name: 'Trend pullback', trades: 85, win_rate: 66.7, net_pnl: 1400 }],
    by_session: [{ name: 'London-New York overlap', trades: 85, win_rate: 66.7, net_pnl: 1400 }],
    trades,
  },
  budgets: { planned: 9600, actual: 8400, remaining: 1200, progress_percent: 87.5, items: budgetItems },
  planning: { planned: 6000, actual: 4200, remaining: 1800, progress_percent: 70,
    items: budgetItems.map((b, i) => ({ ...b, name: `PLAN-${String(i + 1).padStart(2, '0')}` })) },
  work: {
    totals: { worked_hours: 240, paid_hours: 248, overtime_hours: 8, shifts: 32,
      work_days: 32, absence_days: 1, holiday_days: 2 },
    entries: Array.from({ length: 35 }, (_, i) => ({
      date: `2026-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 27)).padStart(2, '0')}`,
      entry_type: 'work', paid: true, total_hours: 7.5, overtime_hours: 0,
    })),
    by_type: [{ entry_type: 'work', count: 32, paid_hours: 240 }],
    weekly: [{ week_start: '2026-01-05', worked_hours: 38, paid_hours: 38, overtime_hours: 1 }],
  },
};

/** Text of each PDF page, in order (content streams are uncompressed). */
async function pageTexts(blob) {
  const raw = Buffer.from(await blob.arrayBuffer()).toString('latin1');
  return [...raw.matchAll(/stream\n([\s\S]*?)\nendstream/g)]
    .map((m) => [...m[1].matchAll(/\((?:\\.|[^()\\])*\) Tj/g)]
      .map((t) => t[0].slice(1, -4).replace(/\\([()\\])/g, '$1'))
      .join(' | '))
    .filter((t) => t.includes('Confidential Financial Report'));
}
const pageOf = (pages, needle) => pages.findIndex((t) => t.includes(needle));

test('v13.0 version everywhere', () => {
  assert.equal(APP_VERSION, '15.2.0');
  for (const f of ['src/lib/money.js', 'src/lib/compute.js', 'package.json']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')), f);
  }
});

test('v13.0 PDF: blocks are never split across pages', async () => {
  const pages = await pageTexts(buildReportPdfBlob(report, []));
  assert.ok(pages.length >= 5, `long report paginates (${pages.length} pages)`);
  // KPI group whole: first and last executive cards share a page.
  assert.equal(pageOf(pages, 'INCOME'), pageOf(pages, 'WIN RATE'), 'executive KPI group whole');
  // Chart + legend whole.
  assert.equal(pageOf(pages, 'Cash flow'), pageOf(pages, 'Debt received'), 'cash-flow chart + legend whole');
  // Each table whole: heading and last row share a page.
  assert.equal(pageOf(pages, 'By category'), pageOf(pages, 'Category 14'), 'by-category table whole');
  assert.equal(pageOf(pages, 'Monthly cash flow'), pageOf(pages, 'December 2026'), 'monthly table whole');
  // Budgets / Planning blocks whole (heading, KPIs and every row).
  assert.equal(pageOf(pages, 'Budgets'), pageOf(pages, 'BUDGET-01'));
  assert.equal(pageOf(pages, 'BUDGET-01'), pageOf(pages, 'BUDGET-12'), 'budgets block whole');
  assert.equal(pageOf(pages, 'PLAN-01'), pageOf(pages, 'PLAN-12'), 'planning block whole');
  // Work KPI group whole.
  assert.equal(pageOf(pages, 'Work Hours'), pageOf(pages, 'HOLIDAY DAYS'), 'work heading + KPI group whole');
  // No blank or footer-only page; appendix is not stranded alone.
  for (const [i, text] of pages.entries()) {
    const body = text.replace(/FinJournal OS \| Confidential Financial Report|Page \d+ of \d+/g, '');
    assert.ok(body.length > 120, `page ${i + 1} has real content`);
  }
  const appendixPage = pageOf(pages, 'Appendix - Trade Photos');
  assert.ok(appendixPage >= 0 && pages[appendixPage].length > 400,
    'empty appendix shares its page with real content');
});

test('v13.0 PDF: long trade register splits only at rows, header repeated', async () => {
  const pages = await pageTexts(buildReportPdfBlob(report, null));
  const headerPages = pages.filter((t) => t.includes('Strategy / Session')).length;
  assert.ok(headerPages >= 2, `register header repeats (${headerPages} pages)`);
  assert.ok(pageOf(pages, 'Trade register (85)') >= 0, 'register heading present');
});

test('v13.0 print + email: keep-together CSS, same PDF attached', () => {
  const reports = readFileSync(new URL('../src/views/Reports.jsx', import.meta.url), 'utf8');
  const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  const api = readFileSync(new URL('../src/api.js', import.meta.url), 'utf8');
  assert.ok(reports.includes('.fj-doc .print-block'), 'print blocks kept whole');
  assert.ok(reports.includes('break-inside:avoid;page-break-inside:avoid'),
    'break-inside avoid in print');
  assert.ok(styles.includes('.card,.table-wrap,.print-block{break-inside:avoid'),
    'generic print blocks kept whole');
  assert.ok(styles.includes('thead{display:table-header-group}'),
    'long print tables repeat their header');
  // Email attaches the identical generated PDF as the download.
  assert.ok(api.includes('const { blob, filename, report } = await reportPdf(ctx, params);'));
  assert.ok(api.includes('attachment_base64: bytesToBase64(bytes)'));
});
