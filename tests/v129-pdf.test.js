import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildReportPdfBlob } from '../src/lib/adapter-pdf.js';
import { APP_VERSION } from '../src/utils.js';

const report = {
  scope: 'combined', scope_label: 'Combined', base_currency: 'EUR',
  period: { label: 'December 2026', start: '2026-12-01', end: '2026-12-31' },
  generated_at_label: '18 December 2026, 12:41 CET',
  prepared_for: { name: 'Sample User' },
  finance: {
    income: 3000, expenses: 2100, expense: 2100, net: 900, saving: 150,
    debt_received: 200, debt_paid: 80, debt_movement_abs: 120,
    transactions_count: 40, total_balance_base: 5211.52,
    by_type: [{ name: 'Income', receive: 3000, payment: 0, net: 3000, count: 4 }],
    by_subtype: [], by_direction: [], by_category: [],
    spending_by_category: [{ category_name: 'Food', amount: 600, count: 20 }],
    monthly: [{ month: '2026-12', income: 3000, expenses: 2100, expense: 2100,
      saving: 150, debt_received: 200, debt_paid: 80, debt_net: 120,
      debt_gross: 280, net: 900, transactions_count: 40 }],
    accounts: [{ name: 'Main bank account', type: 'bank', currency: 'EUR',
      balance: 5211.52, balance_base: 5211.52 }],
  },
  trading: null, budgets: null, planning: null,
  work: {
    totals: { worked_hours: 152, paid_hours: 159.5, overtime_hours: 6,
      shifts: 20, work_days: 20, absence_days: 1, holiday_days: 1 },
    entries: Array.from({ length: 21 }, (_, i) => ({
      date: `2026-12-${String(i + 1).padStart(2, '0')}`,
      entry_type: 'work', paid: true, total_hours: 7.5, overtime_hours: 0,
    })),
    by_type: [{ entry_type: 'work', count: 20, paid_hours: 152 }],
    weekly: [{ week_start: '2026-12-01', worked_hours: 38, paid_hours: 38, overtime_hours: 1.5 }],
  },
};
const rawOf = async (blob) => Buffer.from(await blob.arrayBuffer()).toString('latin1');
const pageCount = (raw) => Number(raw.match(/\/Count (\d+)/)[1]);

test('v13.0 version', () => assert.equal(APP_VERSION, '14.22.0'));

test('v13.0 PDF: compact standard document typography', async () => {
  const raw = await rawOf(buildReportPdfBlob(report, []));
  // Helvetica (Arial equivalent): title 14.5pt, section 11pt,
  // subheading 9.5pt, body 8.8pt, table 8.2pt, wide table 8pt,
  // captions/footer 7.5pt.
  for (const tf of ['/F2 14.5 Tf', '/F2 11 Tf', '/F2 9.5 Tf', '8.8 Tf', '8.2 Tf', '/F1 8 Tf', '/F1 7.5 Tf']) {
    assert.ok(raw.includes(tf), `font size ${tf} used`);
  }
  assert.ok(!raw.includes('/F1 6') && !raw.includes('/F2 6'), 'labels stay >= 7pt');
});

test('v13.0 PDF: empty appendix packs onto the last content page', async () => {
  const withAppendix = await rawOf(buildReportPdfBlob(report, []));
  const without = await rawOf(buildReportPdfBlob(report, null));
  assert.equal(pageCount(withAppendix), pageCount(without),
    'empty appendix adds no page');
  assert.ok(withAppendix.includes('Appendix - Trade Photos'));
  const footers = withAppendix.split('Confidential Financial Report').length - 1;
  assert.equal(footers, pageCount(withAppendix), 'one footer per page, none footer-only');
});

test('v13.0 pagination: keep-together blocks + balanced density packing', () => {
  const src = readFileSync(new URL('../src/lib/adapter-pdf.js', import.meta.url), 'utf8');
  assert.ok(src.includes('chooseLayout'), 'two-pass layout choice');
  assert.ok(src.includes('[1, 0.97, 0.94, 0.91, 0.88, 1.03, 1.06, 1.09, 1.12]'), 'density candidates');
  assert.ok(src.includes('block(fn)'), 'measured keep-together block engine');
  assert.ok(!src.includes('layout.breakPage();\n  layout.heading(number, \'Appendix'),
    'appendix no longer forces a fresh page');
});

test('v13.0 print CSS: compact sizes, keep-together blocks', () => {
  const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  const reports = readFileSync(new URL('../src/views/Reports.jsx', import.meta.url), 'utf8');
  assert.ok(styles.includes('@page{size:A4 portrait;margin:11mm 11mm 13mm'));
  assert.ok(reports.includes('.fj-print-title{font-size:14.5pt'));
  assert.ok(reports.includes('.fj-doc .section-head h2{font-size:11pt'));
  assert.ok(reports.includes('font-size:8.8pt'), 'body 8.8pt');
  assert.ok(reports.includes('table-layout:fixed;font-size:8.2pt'), 'table 8.2pt');
  assert.ok(reports.includes('.fj-table-monthly :is(th,td){font-size:6.3pt'), 'wide table fits its amounts');
  assert.ok(reports.includes('.chart-box-lg{height:160px'), 'chart compacted');
  assert.ok(reports.includes('.fj-appendix{break-before:auto'), 'appendix flows in print');
  assert.ok(!reports.includes('.fj-appendix{break-before:page'), 'no forced appendix page');
  assert.ok(reports.includes('tbody tr:last-child,.fj-doc tfoot tr{break-before:avoid'),
    'totals keep with last rows');
  assert.ok(reports.includes('.fj-doc section{break-inside:auto'), 'section containers flow');
  assert.ok(reports.includes('.fj-doc .print-block'), 'blocks kept whole in print');
  assert.ok(!reports.includes('break-inside:auto;page-break-inside:auto}\n  .fj-doc .table-wrap'),
    'tables no longer split freely in print');
});
