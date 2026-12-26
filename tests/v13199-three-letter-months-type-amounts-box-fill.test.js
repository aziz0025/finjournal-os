// FinJournal OS v13.19.9 — user (Dari): month names as their
// first three letters everywhere; transaction amount in its type
// colour; inside every box #00CDC6 at 10% transparency.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION, chartDateLabel, monthLabel, monthLabelLong } from '../src/utils.js';
import { monthLabel as moneyMonthLabel } from '../src/lib/money.js';
import { MONTH_NAMES, monthLabel as computeMonthLabel } from '../src/lib/compute.js';
import { shortMonthName } from '../src/lib/i18n.js';
import * as i18n from '../src/lib/i18n.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('v13.19.9 stamps; Edge bundle untouched at v13.19.2', () => {
  assert.equal(APP_VERSION, '13.19.10');
  assert.equal(JSON.parse(read('public/version.json')).version, '13.19.10');
  assert.equal(JSON.parse(read('package.json')).version, '13.19.10');
  assert.match(read('index.html'), /name="app-version" content="13\.19\.10"/);
  assert.match(read('src/styles.css'), /--fj-css-version:13\.19\.10/);
  assert.ok(read('edge-functions/market-prices.ts').startsWith(
    '// FinJournal OS v13.19.2 — market-prices (single-file paste bundle)'));
  assert.ok(read('UPLOAD-LIST-v13.19.9.txt').includes('13.19.9'));
});

test('month names are their first three letters in en/de/fa', async () => {
  await i18n.setLanguage('en');
  assert.equal(monthLabel('2026-01'), 'Jan 2026');
  assert.equal(monthLabel('2026-09'), 'Sep 2026');
  assert.equal(monthLabel('2026-12'), 'Dec 2026');
  assert.equal(monthLabelLong('2026-12'), 'Dec 2026');
  assert.equal(moneyMonthLabel('2026-02'), 'Feb 2026');
  assert.equal(computeMonthLabel('2026-12'), 'Dec 2026');
  assert.deepEqual(MONTH_NAMES,
    ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
  assert.equal(chartDateLabel('2026-12'), 'Dec ’26');
  assert.equal(chartDateLabel('2026-12-15'), '15 Dec');

  await i18n.setLanguage('de');
  assert.equal(monthLabel('2026-01'), 'Jan 2026');
  assert.equal(monthLabel('2026-03'), 'Mär 2026');
  assert.equal(monthLabel('2026-12'), 'Dez 2026');

  await i18n.setLanguage('fa');
  assert.equal(shortMonthName(new Date(2026, 0, 1)), 'جنو');
  assert.equal(shortMonthName(new Date(2026, 11, 1)), 'دسم');
  assert.match(monthLabel('2026-12'), /^دسم /);
  await i18n.setLanguage('en');

  // No long-month formatting remains outside the 3-letter helper.
  for (const p of ['src/utils.js', 'src/lib/money.js', 'src/components/charts.jsx',
    'src/views/MarketClock.jsx', 'src/lib/market.js']) {
    assert.doesNotMatch(read(p), /month: '(long|short)'/, `${p}: no long/short month`);
  }
  assert.doesNotMatch(read('src/components/ui.jsx'), /localeMonthNames\('(long|short)'\)/);
});

test('amount coloured by type colour, sign kept', () => {
  const types = read('src/financeTypes.js');
  assert.match(types, /key: 'income', name: 'Income', color: '#34c795'/);
  assert.match(types, /key: 'expenses', name: 'Expenses', color: '#f26d85'/);
  assert.match(types, /key: 'saving', name: 'Saving', color: '#00cdc6'/);
  // A type's own colour wins (e.g. Debt orange on the user's types).
  assert.match(types, /if \(type && typeof type === 'object' && type\.color\) return type\.color;/);
  const finance = read('src/views/Finance.jsx');
  assert.match(finance, /style=\{\{ color: typeColor\(d\.type \|\| d\.typeName\) \}\}/);
  assert.doesNotMatch(finance,
    /amount-cell \$\{d\.direction === 'receive' \? 'pos' : 'neg'\}/);
  assert.match(finance, /fmtSignedMoney\(t\.amount, t\.currency \|\| base, d\.direction\)/);
  assert.match(read('src/views/Reports.jsx'), /style=\{\{ color: typeColor\(typeName\) \}\}/);
  assert.match(read('src/components/StatementImport.jsx'),
    /color: typeColor\(types\.find/);
});

test('inside every box: #00CDC6 at 10%, nested transparent', () => {
  const css = read('src/styles.css');
  const layer = css.slice(css.lastIndexOf('v13.19.9 — Inside every box'));
  assert.match(layer, /\.section-box,\.card,\.hero/);
  assert.match(layer, /\.modal,/);
  assert.match(layer, /\.chart-empty-box,\.empty,/);
  assert.match(layer, /background:rgba\(0,205,198,0\.10\)!important/);
  assert.match(layer, /\.section-box \.card,\.section-box \.chart-card,/);
  assert.match(layer, /background:transparent!important/);
  assert.match(layer, /--fj-box:rgba\(0,205,198,0\.10\)/);
  // Mother candle unchanged: 15%, no border.
  assert.match(read('src/components/charts.jsx'),
    /fill="rgba\(0,205,198,0\.15\)" stroke="none" \/>/);
});
