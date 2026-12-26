// FinJournal OS v13.19.6 — mother-candle box is a sharp-cornered
// rectangle with its colour at 15% transparency (user: «باکس مادر
// یک مستطیل باشد با گوشه های تیز و رنگ آن با ۱۵ درصد شفافیت»).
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

test('mother box: sharp corners, 15% blue fill, blue border kept', () => {
  // Layout geometry reports a zero corner radius.
  const layout = framedCandleLayout([
    { key: 'income', value: 800 }, { key: 'expense', value: 300 },
  ], { x: 0, y: 0, width: 120, height: 240 });
  assert.equal(layout.frame.radius, 0, 'sharp corners');
  // Shape renders the frame rect with rx/ry 0 and 15% fill.
  assert.match(charts, /<rect x=\{f\.x\} y=\{f\.y\} width=\{f\.width\} height=\{f\.height\}\s*\n\s*rx=\{0\} ry=\{0\}\s*\n\s*fill="rgba\(53,162,245,0\.15\)" stroke="#35A2F5" strokeWidth=\{1\.5\} \/>/);
  assert.ok(!charts.includes('rx={f.radius}'), 'no rounded frame corners');
  assert.ok(!charts.includes('fill="#0A0A0A" stroke="#35A2F5"'),
    'old Jet Black frame fill gone');
  // All four mother-candle charts still use the shared shape.
  const mothers = charts.match(/shape=\{motherCandleShape\(series\)\}/g) || [];
  assert.equal(mothers.length, 4,
    'Cash flow, Money composition, Planned vs actual, Work hours');
});
