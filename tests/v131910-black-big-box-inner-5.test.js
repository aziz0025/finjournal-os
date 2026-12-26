// FinJournal OS v13.19.10 — pure black background and big box,
// only inner boxes at 5% accent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('v13.19.10 stamps; Edge bundle untouched at v13.19.2', () => {
  assert.equal(APP_VERSION, '13.19.10');
  assert.equal(JSON.parse(read('public/version.json')).version, '13.19.10');
  assert.equal(JSON.parse(read('package.json')).version, '13.19.10');
  assert.match(read('index.html'), /name="app-version" content="13.19.10"/);
  assert.match(read('src/styles.css'), /--fj-css-version:13\.19\.10/);
  assert.match(read('edge-functions/market-prices.ts'), /v13\.19\.2/);
});

test('big box pure black, inner boxes 5%, no 10% big fill', () => {
  const css = read('src/styles.css');
  const layer = css.slice(css.lastIndexOf('v13.19.10 — Pure black'));
  assert.match(layer, /body,\.app,\.sidebar,\.main,\.section-box,\.hero,\.modal,/);
  assert.match(layer, /background:#000000!important/);
  assert.match(layer, /\.section-box \.card,\.section-box \.chart-card,/);
  assert.match(layer, /\.market-quote,/);
  assert.match(layer, /background:rgba\(0,205,198,0\.05\)!important/);
  assert.doesNotMatch(layer, /rgba\(0,205,198,0\.10\)/);
  assert.match(layer, /--fj-box:rgba\(0,205,198,0\.05\)/);
  // Mother candle unchanged: 15%, no border.
  assert.match(read('src/components/charts.jsx'),
    /fill="rgba\(0,205,198,0\.15\)" stroke="none" \/>/);
});
