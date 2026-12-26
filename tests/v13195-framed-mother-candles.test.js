// FinJournal OS v13.19.6 — framed mother candles (user replied
// «بنظرم این بهتر است» to the first sample): one tall rounded
// rectangle frame per category (bright blue border, 15%
// blue fill, sharp corners, height = largest series value) with the series bars
// side by side inside it, bottom-aligned, rounded tops.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION, framedCandleLayout } from '../src/utils.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const charts = read('src/components/charts.jsx');

test('v13.19.6 stamps; Edge bundle untouched at v13.19.2', () => {
  assert.equal(APP_VERSION, '13.19.6');
  assert.equal(JSON.parse(read('public/version.json')).version, '13.19.6');
  assert.equal(JSON.parse(read('package.json')).version, '13.19.6');
  assert.match(read('index.html'), /name="app-version" content="13.19.6"/);
  assert.match(read('src/styles.css'), /--fj-css-version:13\.19\.6/);
  assert.ok(read('edge-functions/market-prices.ts').startsWith(
    '// FinJournal OS v13.19.2 — market-prices (single-file paste bundle)'));
  assert.ok(read('UPLOAD-LIST-v13.19.6.txt').includes('13.19.6'));
});

test('framed layout: frame + inner bars count, order, geometry', () => {
  const layout = framedCandleLayout([
    { key: 'income', value: 800, fill: 'g' },
    { key: 'expense', value: 1000, fill: 'r' },
    { key: 'saving', value: 200, fill: 'b' },
    { key: 'debt', value: 0, fill: 'o' },
  ], { x: 0, y: 0, width: 120, height: 240 });
  assert.equal(layout.bars.length, 3, 'zero draws no inner bar');
  assert.deepEqual(layout.bars.map((b) => b.key),
    ['income', 'expense', 'saving'], 'series order kept');
  // Tallest inner bar is the largest value; frame top above it.
  const tallest = layout.bars.reduce((a, b) => (b.height > a.height ? b : a));
  assert.equal(tallest.key, 'expense');
  assert.ok(tallest.y > layout.frame.y);
  // Equal inner widths, small gaps, all inside the frame.
  assert.ok(layout.bars.every((b) => b.width === layout.bars[0].width));
  for (const b of layout.bars) {
    assert.ok(b.x > 0 && b.x + b.width < 120);
    assert.equal(b.y + b.height, layout.baseline);
  }
  // Negative hangs below baseline, never positive (Planned actual).
  const neg = framedCandleLayout([
    { key: 'planned', value: 500 }, { key: 'actual', value: -100 },
  ], { x: 0, y: 0, width: 100, height: 200 });
  const actual = neg.bars.find((b) => b.key === 'actual');
  assert.equal(actual.negative, true);
  assert.equal(actual.y, neg.baseline);
  // All-zero / empty categories draw nothing.
  assert.equal(framedCandleLayout([{ key: 'a', value: 0 }],
    { x: 0, y: 0, width: 100, height: 100 }), null);
});

test('shape renders blue frame + inner bars on all four charts', () => {
  assert.match(charts, /<rect x=\{f\.x\} y=\{f\.y\} width=\{f\.width\} height=\{f\.height\}/);
  assert.match(charts, /fill="rgba\(53,162,245,0\.15\)" stroke="#35A2F5" strokeWidth=\{1\.5\}/);
  assert.match(charts, /layout\.bars\.map/);
  assert.ok(!charts.includes('nestedCandleOrder'));
  assert.ok(!charts.includes('nested candles'), 'subtitle wording updated');
  const mothers = charts.match(/maxBarSize=\{120\} isAnimationActive=\{false\}/g) || [];
  assert.equal(mothers.length, 4, 'wide candles kept on all four charts');
  // Work hours tooltip footer total + cash-flow Net line kept.
  assert.match(charts, /footer=\{\(row\) => \[\['Total', fmtH\(row\.hours\)\]\]\}/);
  assert.match(charts, /<Line type="monotone" dataKey="net" name="Net"/);
});
