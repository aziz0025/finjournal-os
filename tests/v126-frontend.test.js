import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');
const ui = read('components/ui.jsx');
const finance = read('views/Finance.jsx');
const reports = read('views/Reports.jsx');
const css = read('styles.css');

test('Finance All time: empty MonthPicker shows All time, not the current month', () => {
  assert.match(finance, /<MonthPicker value=\{month\} placeholder="All time"/);
  // No duplicate standalone All time button beside the picker.
  assert.doesNotMatch(finance, /filter-btn \$\{!month \? 'active'/);
  assert.match(ui, /placeholder/);
  assert.match(ui, /const showPlaceholder = !value && Boolean\(placeholder\)/);
  assert.match(ui, /const fullLabel = showPlaceholder \? placeholder : monthLabelLong\(shown\)/);
  assert.match(ui, /is-all-time/);
  // Tapping All time in the popover clears; active state is explicit.
  assert.match(ui, /picker-all-time \$\{!value \? 'selected' : ''\}/);
  assert.match(ui, /aria-pressed=\{!value\} onClick=\{\(\) => pick\(''\)\}/);
  assert.match(css, /\.month-picker\.is-all-time \.month-picker-btn\{[^}]*font-weight:600/);
  assert.match(css, /\.picker-all-time\{width:100%/);
});

test('required MonthPickers still show a month and have no All time option', () => {
  // Placeholder option is suppressed for required pickers; the muted
  // current-month label remains when no placeholder is given.
  assert.match(ui, /\{placeholder && !required && \(/);
  assert.match(ui, /is-placeholder/);
  assert.match(finance, /<MonthPicker required value=\{form\.month\}/);
  assert.match(read('views/Budgets.jsx'), /<MonthPicker required value=\{form\.month \|\| ''\}/);
  assert.match(read('views/Planning.jsx'), /<MonthPicker required value=\{form\.month \|\| ''\}/);
  assert.match(reports, /<MonthPicker required value=\{month\}/);
});

test('Reports period options include All time wired to the custom-range API', () => {
  assert.match(reports, /\{ id: 'all', label: 'All time' \}/);
  assert.match(reports, /period: period === 'all' \? 'custom' : period/);
  assert.match(reports, /if \(period === 'all'\) \{ p\.start = allRange\.start; p\.end = allRange\.end; \}/);
  assert.match(reports, /3650/); // within the API ~10-year custom cap
  assert.match(reports, /period === 'all' \? 'All time'/);
  assert.match(reports, /'all-time'/);
});

test('print header: meta grid, no ISO range duplicates, dd/mmm/yyyy', () => {
  assert.match(reports, /className="fj-print-meta"/);
  assert.match(reports, /fj-meta-item/);
  assert.doesNotMatch(reports, /<table className="fj-print-meta">/);
  assert.match(reports, /\.fj-print-meta\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(reports, /apiLabelIsIsoRange/);
  assert.match(reports, /<p className="fj-print-subtitle">\{periodLabel\}<\/p>/);
  assert.doesNotMatch(reports, /fj-print-subtitle">\s*\{periodLabel\}\s*\{report\.period/);
});

test('print layout: A4, stacked breakdowns/charts, repeated headers, page numbers', () => {
  assert.match(css, /@page\{size:A4 portrait/);
  assert.match(css, /@bottom-left\{content:"FinJournal OS \| Confidential Financial Report"/);
  assert.match(css, /@bottom-right\{content:"Page " counter\(page\) " of " counter\(pages\)/);
  assert.match(reports, /grid grid-3 report-breakdowns/);
  assert.match(reports, /grid grid-3 report-breakdown-charts/);
  for (const src of [css, reports]) {
    assert.match(src, /\.report-charts,(?:\.fj-doc )?\.report-breakdowns,(?:\.fj-doc )?\.report-breakdown-charts\{\s*grid-template-columns:minmax\(0,1fr\)!important/);
    assert.match(src, /thead\{display:table-header-group\}/);
  }
  assert.match(reports, /\.fj-doc table\{width:100%!important;min-width:0!important/);
  assert.match(reports, /\.fj-doc \.report-charts \.chart-card,\.fj-doc \.chart-box/);
  assert.match(reports, /\.fj-doc td:not\(:first-child\)\{white-space:nowrap\}/);
  assert.match(css, /\.chart-card,\.stat,\.mini-stat,\.fj-doc-footer\{\s*break-inside:avoid/);
});
