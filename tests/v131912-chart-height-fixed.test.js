// FinJournal OS v13.21.0 — charts must never grow by themselves.
// Regression: v13.19.3 alignment made chart boxes flex:1;height:auto
// inside height:100% grid cards, overriding BreakdownChart's exact
// dynamic height and feeding back into the grid row in Safari, so
// Reports By instrument/strategy/session kept stretching taller.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('v13.21.0 stamps; Edge bundle untouched at v13.19.2', () => {
  assert.equal(APP_VERSION, '13.21.0');
  assert.equal(JSON.parse(read('public/version.json')).version, '13.21.0');
  assert.equal(JSON.parse(read('package.json')).version, '13.21.0');
  assert.match(read('index.html'), /name="app-version" content="13\.21\.0"/);
  const css = read('src/styles.css');
  const stamps = [...css.matchAll(/--fj-css-version:([0-9.]+)/g)].map((m) => m[1]);
  assert.equal(stamps[stamps.length - 1], '13.21.0');
  assert.match(read('edge-functions/market-prices.ts'), /v13\.19\.2/);
});

test('chart areas are fixed-height and never flex-grow', () => {
  const css = read('src/styles.css');
  const layer = css.slice(css.indexOf(':root{--fj-css-version', css.indexOf('Charts must never grow')), css.indexOf('Full-app visual polish'));
  assert.ok(layer.length > 500, 'fix layer present at end of styles.css');
  // No growing chart box in the fix layer.
  assert.doesNotMatch(layer, /\.chart-box[^}]*flex:1/);
  assert.match(layer, /flex:0 0 auto!important/);
  // Default / sm / lg exact heights (tablet), phone and desktop.
  for (const h of [280, 224, 320, 240, 200, 264, 300, 340]) {
    assert.match(layer, new RegExp(`height:${h}px!important`));
    assert.match(layer, new RegExp(`max-height:${h}px!important`));
  }
  // Dynamic breakdown charts keep their exact row-based height.
  assert.match(layer, /\.chart-box-dynamic,\s*\n?\s*\.chart-card \.chart-empty-box\.chart-box-dynamic\{\s*\n?\s*height:var\(--chart-h\)!important/);
  // Equal-height cards via stretch, not percentage height feedback.
  assert.match(layer, /align-self:stretch/);
  assert.match(layer, /height:auto;align-self:stretch/);
  // Extra space pins legends/breakdown rows to the bottom.
  assert.match(layer, /chart-box-dynamic\+\.breakdown-list-item\{\s*\n?\s*margin-top:auto\}/);
});

test('BreakdownChart still computes exact dynamic height', () => {
  const charts = read('src/components/charts.jsx');
  assert.match(charts, /const height = Math\.max\(150, Math\.min\(460, data\.length \* 42 \+ 56\)\)/);
  assert.match(charts, /chart-box chart-overflow-visible chart-box-dynamic/);
});
