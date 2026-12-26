// FinJournal OS v13.21.1 — exactly one 5% inner layer.
// Inner boxes nested inside another inner box (list rows in
// cards, empty-state in chart cards) must be transparent so
// the parent 5% never stacks to ~10%.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('v13.21.1 stamps; Edge bundle untouched at v13.19.2', () => {
  assert.equal(APP_VERSION, '13.21.1');
  assert.equal(JSON.parse(read('public/version.json')).version, '13.21.1');
  assert.equal(JSON.parse(read('package.json')).version, '13.21.1');
  assert.match(read('index.html'), /name="app-version" content="13.21.1"/);
  assert.match(read('src/styles.css'), /--fj-css-version:13\.21\.1/);
  assert.match(read('edge-functions/market-prices.ts'), /v13\.19\.2/);
});

test('inner-in-inner transparent; big box pure black', () => {
  const css = read('src/styles.css');
  const layer = css.slice(css.indexOf('Exactly ONE'), css.indexOf('Charts must never grow'));
  // Anti-stacking descendant rule covers the failing combos:
  // .card > .list-item, .chart-card > .chart-empty/.empty,
  // breakdown card > breakdown list rows.
  assert.match(layer, /:is\(\.card,[^)]*\.chart-card,[^)]*\.list-item/);
  assert.match(layer, /\.chart-empty,\.chart-empty-box,\.empty,/);
  assert.match(layer, /background:transparent!important/);
  // No second 5%/10% fill introduced by this layer.
  assert.doesNotMatch(layer, /rgba\(0,205,198,0\.(05|10)\)!important/);
  // Big box pure black even with an inner class attached.
  assert.match(layer, /\.section-box,\.hero,\.modal,/);
  assert.match(layer, /background:#000000!important/);
  // The single 5% inner fill from v13.19.10 layer remains.
  assert.match(css, /--fj-box:rgba\(0,205,198,0\.05\)/);
});
