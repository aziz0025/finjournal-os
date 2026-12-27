/* v14.7.0 — the six report buttons in English, German and Persian. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as i18n from '../src/lib/i18n.js';
import * as pdf from '../src/lib/adapter-pdf.js';
import { hasPersian, joinLetters, visualRuns } from '../src/lib/pdf-persian.js';
import { buildCsv } from '../src/utils.js';

const reports = readFileSync(new URL('../src/views/Reports.jsx', import.meta.url), 'utf8');
const report = {
  type: 'combined', scope: 'combined', base_currency: 'EUR',
  period: { period: 'month', label: 'Dec 2026', start: '2026-12-01', end: '2026-12-31' },
  finance: {
    totals: { income: 100, expenses: 40, saving: 0, debt: 0, net: 60 }, transaction_count: 2,
    by_category: [{ name: 'خرید نان', type: 'expenses', amount: 40, count: 1 }],
  },
};
const source = async (blob) => Buffer.from(await blob.arrayBuffer()).toString('latin1');

test('Persian letters join and lines are laid out right to left', () => {
  assert.equal(hasPersian('Rent'), false);
  assert.equal(hasPersian('خرید'), true);
  // seen first, kheh in its initial form; the last letter final.
  assert.match(joinLetters('سلام'), /^[\uFB50-\uFEFF]+$/);
  // Visual order: the Latin name after Persian text stands to its left.
  const runs = visualRuns('خرید REWE', true).map((r) => r.text.trim()).filter(Boolean);
  assert.equal(runs[0], 'REWE');
  // A number in brackets after a Latin name belongs to the Persian line.
  const text = visualRuns('REWE (۲۵ دسم)', true).map((r) => r.text).join('');
  assert.ok(text.trimEnd().endsWith('REWE'), text);
});

test('Persian PDF carries its typeface; other PDFs do not', async () => {
  await i18n.setLanguage('en');
  const plain = { ...report, finance: { ...report.finance, by_category: [] } };
  await pdf.loadPdfFont(plain);
  assert.doesNotMatch(await source(pdf.buildReportPdfBlob(plain, null)), /CIDFontType2/);
  // An English report with a Persian name embeds it too.
  await pdf.loadPdfFont(report);
  assert.match(await source(pdf.buildReportPdfBlob(report, null)), /CIDFontType2/);
  await i18n.setLanguage('fa');
  await pdf.loadPdfFont(report);
  const fa = await source(pdf.buildReportPdfBlob(report, null));
  assert.match(fa, /\/ToUnicode/);
  assert.doesNotMatch(fa, /FINANCIAL REPORT|Page 1 of/);
  assert.equal(pdf.sanitizePdfText('Income'), 'درآمد');
  await i18n.setLanguage('en');
});

test('German report texts are whole sentences', async () => {
  await i18n.setLanguage('de');
  assert.equal(i18n.translateText('Combined Report'), 'Kombinierter Bericht');
  assert.equal(i18n.translateText('2 wins / 3 losses'), '2 Gewinne / 3 Verluste');
  assert.equal(i18n.translateText('No budgets in this period'), 'Keine Budgets in diesem Zeitraum');
  assert.equal(i18n.translateText('Exported 2.003 transactions for All time.').includes('transactions'), false);
  await i18n.setLanguage('fa');
  assert.equal(i18n.translateText('Dec 2026'), 'دسامبر ۲۰۲۶');
  await i18n.setLanguage('en');
});

test('CSV values are in the app language, own names stay', async () => {
  const columns = [{ key: 'type', label: 'Type' }, { key: 'category', label: 'Category' }, { key: 'checked', label: 'Checked' }];
  const rows = [{ type: 'Expenses', category: 'Meine Miete', checked: 'Yes' }];
  await i18n.setLanguage('de');
  assert.match(buildCsv(rows, columns), /Ausgaben,Meine Miete,Ja/);
  await i18n.setLanguage('en');
  assert.match(buildCsv(rows, columns), /Expenses,Meine Miete,Yes/);
});

test('page: Trades CSV follows the period; charts take paper width first', () => {
  assert.match(reports, /Trades CSV \(\$\{csvPeriodLabel\}\)/);
  assert.match(reports, /tradeEffectiveDate/);
  assert.ok(reports.indexOf('setPrinting(true)') < reports.indexOf('window.print();'));
});
