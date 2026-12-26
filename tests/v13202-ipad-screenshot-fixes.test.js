// FinJournal OS v13.21.1 — iPad screenshot fixes.
// Market cards boundary-less + Updated overflow; Work Hours
// flush mini-stats, lone earnings box, wrapping Weekly toggle,
// huge boundary-less calendar cells; Finance tab text clipping.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';
import { formatMarketDateTimeShort } from '../src/lib/market.js';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/styles.css');
const layer = css.slice(css.indexOf('iPad screenshot fixes'));

test('v13.21.1 stamps; Edge bundle untouched at v13.19.2', () => {
  assert.equal(APP_VERSION, '13.21.1');
  assert.equal(JSON.parse(read('public/version.json')).version, '13.21.1');
  assert.equal(JSON.parse(read('package.json')).version, '13.21.1');
  assert.match(read('index.html'), /name="app-version" content="13\.21\.1"/);
  const stamps = [...css.matchAll(/--fj-css-version:([0-9.]+)/g)].map((m) => m[1]);
  assert.equal(stamps[stamps.length - 1], '13.21.1');
  assert.match(read('edge-functions/market-prices.ts'), /v13\.19\.2/);
  assert.ok(read('UPLOAD-LIST-v13.21.1.txt').includes('13.21.1'));
  assert.ok(read('README.md').includes('## Upgrade to v13.21.1'));
  assert.doesNotMatch(layer, /@media print/);
});

test('leaf inner boxes visible once; containers transparent', () => {
  assert.match(layer, /\.market-quote,\.session-card/);
  assert.match(layer, /\.kpi-cards>\.stat,\.kpi-cards>\.mini-stat,/);
  assert.match(layer, /\.cal-grid>\.cal-day,\.cal-grid>\.work-day\{/);
  assert.match(layer, /background:rgba\(0,205,198,0\.05\)!important;\s*\n?\s*border:0\.5px solid rgba\(0,205,198,0\.4\)!important/);
  assert.match(layer, /\.kpi-cards,\.mini-stat-row,\s*\n?\s*\.card:has\(>\.cal-grid\),\.work-calendar-card\{\s*\n?\s*background:transparent!important/);
});

test('Market: five equal cards, compact Updated, no overflow', () => {
  assert.match(layer, /\.market-quotes\{grid-template-columns:repeat\(5,minmax\(0,1fr\)\)!important/);
  assert.match(layer, /@media\(max-width:1180px\)\{\s*\n?\s*\.market-quotes\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)!important\}/);
  assert.match(layer, /\.market-detail span\{flex:0 0 52px/);
  assert.match(layer, /\.market-detail strong\{[^}]*white-space:nowrap;overflow:hidden;text-overflow:ellipsis/);
  const view = read('src/views/Market.jsx');
  assert.match(view, /formatMarketDateTimeShort\(updated, timeZone\)/);
  assert.match(view, /formatMarketDateTime\(snapshot\.fetched_at, timeZone\)/);
  assert.equal(formatMarketDateTimeShort('2026-12-25T22:00:00.000Z', 'Europe/Berlin'), '25 Dec 23:00');
  assert.equal(formatMarketDateTimeShort(null, 'Europe/Berlin'), '—');
});

test('Work Hours: padded stats, earnings spans, toggle nowrap', () => {
  assert.match(layer, /\.mini-stat-value\{margin-top:auto/);
  assert.match(layer, /\.work-earnings-stat\{grid-column:1\/-1\}/);
  assert.match(read('src/views/WorkHours.jsx'), /className="work-earnings-stat"/);
  assert.match(layer, /\.work-chart-toggle button\{min-width:88px\}/);
});

test('calendars compact with visible cells; tabs never clip', () => {
  assert.match(layer, /grid-auto-rows:minmax\(84px,auto\)/);
  assert.match(layer, /\.cal-grid>\.cal-day\.blank[^{]*\{\s*\n?\s*background:transparent!important;border:0!important\}/);
  assert.match(layer, /\.cal-day\.today[^{]*\{\s*\n?\s*background:rgba\(0,205,198,0\.14\)!important/);
  assert.match(layer, /\.cal-day \.amt\{white-space:normal;overflow-wrap:anywhere/);
  assert.match(layer, /\.tabs button,\.segmented button,\.tab-btn,\.segmented-btn\{\s*\n?\s*flex:1 0 auto;min-width:max-content;white-space:nowrap/);
});
