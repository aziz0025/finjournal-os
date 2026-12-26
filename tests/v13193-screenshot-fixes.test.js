// FinJournal OS v13.19.3 — user's 5 screenshot fixes (frontend only).
// 1+2 Alignment rule: side-by-side boxes equal width, same top,
//     same bottom/height (Budget vs actual / Budget trend pair was
//     misaligned on iPad: 2-line vs 1-line subtitle).
// 3   Mother candles: v13.19.9 framed style (user's chosen
//     first sample) — borderless teal frame = largest, bars side by side inside.
// 4   Top spending categories split Needed (pale) / Wanted (bold).
// 5   Heatmap total = expenses + saving set aside + debt paid,
//     percent of income precise to 2 decimals.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION, framedCandleLayout, heatmapMonth } from '../src/utils.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/styles.css');
const layer = css.slice(css.indexOf('v13.19.3 — Screenshot fixes'));
const charts = read('src/components/charts.jsx');
const analytics = read('src/views/FinanceAnalytics.jsx');

test('v13.19.9 stamps; Edge bundle untouched at v13.19.2', () => {
  assert.equal(APP_VERSION, '13.19.11');
  assert.equal(JSON.parse(read('public/version.json')).version, '13.19.11');
  assert.equal(JSON.parse(read('package.json')).version, '13.19.11');
  assert.match(read('index.html'), /name="app-version" content="13.19.11"/);
  assert.ok(read('edge-functions/market-prices.ts').startsWith(
    '// FinJournal OS v13.19.2 — market-prices (single-file paste bundle)'));
  assert.ok(read('UPLOAD-LIST-v13.19.6.txt').includes('13.19.6'));
});

test('alignment: equal columns + stretch + reserved subtitle space', () => {
  assert.match(layer, /\.chart-pair,\.dash-main-grid\{\s*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)!important;\s*align-items:stretch\}/);
  assert.match(layer, /\.grid-2\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/);
  assert.match(layer, /\.grid-3\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)\}/);
  assert.match(layer, /\.grid-4\{grid-template-columns:repeat\(4,minmax\(0,1fr\)\)\}/);
  // Children fill the row: same top, same bottom.
  assert.match(layer, /\.chart-pair>\*,\.dash-main-grid>\*,\s*\.heatmap>\*,\.market-quotes>\*\{height:100%;min-width:0\}/);
  assert.match(layer, /\.heatmap\{grid-auto-rows:1fr\}/);
  // Chart cards flex so chart/empty boxes share top+bottom, and
  // subtitle space is reserved equally (the iPad pair failure).
  assert.match(layer, /\.chart-pair>\.chart-card[^{]*\{[^}]*display:flex;flex-direction:column;height:100%\}/);
  assert.match(layer, /\.chart-pair \.chart-card-titles \.card-sub,[^{]*\{\s*min-height:3\.1em\}/);
  assert.match(layer, /\.chart-pair \.chart-box,\.chart-pair \.chart-empty-box,[^{]*\{\s*flex:1 1 auto;height:auto\}/);
});

test('mother candles: framed, bars side by side inside', () => {
  const layout = framedCandleLayout([
    { key: 'income', value: 1000 },
    { key: 'expense', value: 600 },
    { key: 'saving', value: 0 },
    { key: 'debt', value: 250 },
  ], { x: 10, y: 20, width: 120, height: 200 });
  // Frame = category box (height of largest value), sharp corners.
  assert.deepEqual(
    [layout.frame.x, layout.frame.y, layout.frame.width, layout.frame.height],
    [10, 20, 120, 200]);
  assert.equal(layout.frame.radius, 0, 'sharp corners (v13.19.9)');
  // Inner bars in series order, zero skipped, side by side inside.
  assert.deepEqual(layout.bars.map((b) => b.key), ['income', 'expense', 'debt']);
  for (let i = 1; i < layout.bars.length; i += 1) {
    assert.ok(layout.bars[i].x > layout.bars[i - 1].x, 'left to right');
    assert.ok(layout.bars[i].x >= layout.bars[i - 1].x + layout.bars[i - 1].width,
      'no overlap');
  }
  for (const b of layout.bars) {
    assert.ok(b.x > layout.frame.x && b.x + b.width < layout.frame.x + layout.frame.width,
      'inside frame horizontally');
    assert.equal(b.y + b.height, layout.baseline, 'shared baseline');
    assert.ok(b.y > layout.frame.y, 'below frame top');
  }
  // Heights proportional to values.
  assert.ok(Math.abs(layout.bars[1].height / layout.bars[0].height - 0.6) < 1e-9);
  assert.ok(Math.abs(layout.bars[2].height / layout.bars[0].height - 0.25) < 1e-9);
  // Shape: borderless teal frame, 15% blue fill, inner bars from layout.
  assert.match(charts, /fill="rgba\(0,205,198,0\.15\)" stroke="none"/);
  assert.match(charts, /framedCandleLayout\(series\.map/);
  assert.ok(!charts.includes('nestedCandleOrder'), 'nested style gone');
  // All multi-series vertical charts use mother candles; no stacks.
  assert.ok(!charts.includes('stackId="mix"'), 'composition no longer stacked');
  assert.ok(!charts.includes('stackId="hours"'), 'work hours no longer stacked');
  for (const fn of ['CashFlowChart', 'CompositionChart', 'PlannedActualChart', 'WorkHoursChart']) {
    const body = charts.slice(charts.indexOf(`export function ${fn}`));
    assert.ok(body.slice(0, 4000).includes('motherCandleShape(series)'), fn);
    assert.ok(body.slice(0, 4000).includes('MotherLegend'), fn);
    assert.ok(body.slice(0, 4000).includes('MotherTooltip'), fn);
  }
  // Series identity colours: income green, expense red/pink,
  // saving blue, debt orange.
  assert.match(charts, /income: POSITIVE, expense: NEGATIVE, saving: '#20dfcc', debt: '#df8f20'/);
  // Net line kept on cash flow.
  assert.match(charts, /<Line type="monotone" dataKey="net" name="Net"/);
});

test('top spending: Needed pale / Wanted bold split + legend + labels fit', () => {
  assert.match(charts, /export const NEEDED_FILL = '#f4a9ba';/);
  assert.match(charts, /export const WANTED_FILL = '#e83e5f';/);
  assert.match(charts, /<Bar dataKey="needed" name="Needed" stackId="split" fill=\{NEEDED_FILL\}/);
  assert.match(charts, /<Bar dataKey="wanted" name="Wanted" stackId="split" fill=\{WANTED_FILL\}/);
  assert.match(charts, /ranked-split-legend/);
  // Label column sized so "Internet & Wifi" is never clipped.
  assert.match(charts, /String\(r\.label\)\.length \* 7\.9 \+ 18/);
  // FinanceAnalytics merges per category and splits by subtype.
  assert.match(analytics, /subtype === 'needed'\) row\.needed \+= amount;/);
  assert.match(analytics, /subtype === 'wanted'\) row\.wanted \+= amount;/);
  assert.match(read('src/lib/compute.js'), /subtype_key: subtype\?\.key \|\| null,/);
  // Legend words translated.
  assert.ok(read('src/lib/i18n-fa.js').includes('["Needed", "ضروری"]'));
  assert.ok(read('src/lib/i18n-de.js').includes('["Wanted", "Gewünscht"]'));
});

test('heatmap: total includes saving + debt paid, percent precise', () => {
  // Exact values: 5681.90 + 0 + 0 of 5706.90 = 99.5619...% -> 99.56
  const a = heatmapMonth({ expense: 5681.90, saving: 0, debt_paid: 0, income: 5706.90 });
  assert.equal(a.total, 5681.90);
  assert.equal(a.pct.toFixed(2), '99.56');
  // Saving set aside and debt paid both count.
  const b = heatmapMonth({ expense: 800, saving: 150, debt_paid: 50, income: 1000 });
  assert.equal(b.total, 1000);
  assert.equal(b.pct.toFixed(2), '100.00');
  const c = heatmapMonth({ expense: 333.33, saving: 111.11, debt_paid: 55.55, income: 777.77 });
  assert.equal(c.total.toFixed(2), '499.99');
  assert.equal(c.pct.toFixed(2), '64.29');
  // Taking savings back never reduces the total.
  const d = heatmapMonth({ expense: 500, saving: -200, debt_paid: 0, income: 1000 });
  assert.equal(d.total, 500);
  assert.equal(d.saving, 0);
  // Debt paid derived from negative net when no split is present.
  const e = heatmapMonth({ expense: 100, saving: 0, debt_net: -40, income: 200 });
  assert.equal(e.debtPaid, 40);
  assert.equal(e.pct.toFixed(2), '70.00');
  // Zero / negative income: no fabricated percentage.
  assert.equal(heatmapMonth({ expense: 10, income: 0 }).pct, null);
  assert.equal(heatmapMonth({ expense: 10, income: -5 }).pct, null);
  // View shows total + 2-decimal percent, dash when no income.
  assert.match(analytics, /heatmapMonth\(m\)/);
  assert.match(analytics, /c\.pct\.toFixed\(2\)\}% of income/);
  assert.match(analytics, /expenses \+ saving set aside \+ debt paid/);
  assert.ok(!analytics.includes('Math.round((expense / income) * 100)'));
});
