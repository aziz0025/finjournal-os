// FinJournal OS v14.4.0 — full-app visual polish invariants.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/styles.css');
const layer = css.slice(css.indexOf(':root{--fj-css-version', css.indexOf('Full-app visual polish')), css.indexOf('iPad screenshot fixes'));

test('v14.4.0 stamps everywhere; Edge bundle untouched', () => {
  assert.equal(APP_VERSION, '14.16.0');
  assert.equal(JSON.parse(read('public/version.json')).version, '14.16.0');
  assert.equal(JSON.parse(read('package.json')).version, '14.16.0');
  assert.match(read('index.html'), /name="app-version" content="14\.16\.0"/);
  assert.match(read('public/sw.js'), /14\.16\.0/);
  const stamps = [...css.matchAll(/--fj-css-version:"?([0-9.]+)/g)].map((m) => m[1]);
  assert.equal(stamps[stamps.length - 1], '14.16.0');
  assert.match(read('edge-functions/market-prices.ts'), /v13\.19\.2/);
  assert.ok(read('UPLOAD-LIST-v14.16.0.txt').includes('14.16.0'));
  assert.ok(read('README.md').includes('## Upgrade to v14.16.0'));
});

test('polish layer is screen-only and keeps approved identity', () => {
  assert.ok(layer.length > 8000, 'polish layer present');
  assert.match(layer, /:root\{--fj-css-version:"14\.16\.0"\}\n@media screen\{/);
  assert.doesNotMatch(layer, /@media print/);
  assert.doesNotMatch(layer, /linear-gradient|radial-gradient|box-shadow:[^;]*#/i);
  // No new fill that could stack a second 5%/10% layer.
  assert.doesNotMatch(layer, /background:rgba\(0,205,198,0\.(05|10)\)/);
  assert.doesNotMatch(layer, /background:#(?!000000|ffffff)/i);
  // Hairline identity retained in earlier layers.
  assert.match(css, /border:0\.5px solid rgba\(0,205,198,0\.4\)/);
  assert.match(css, /background:#000000!important/);
});

test('inner boxes breathe; side-by-side boxes stay equal', () => {
  assert.match(layer, /\.section-box \.card,\.section-box \.chart-card,/);
  assert.match(layer, /padding:var\(--fj-pad-in\)!important/);
  assert.match(layer, /align-items:stretch!important/);
  assert.match(layer, /align-self:stretch/);
  assert.doesNotMatch(layer, /align-items:start/);
  const reports = read('src/views/Reports.jsx');
  assert.doesNotMatch(reports, /alignItems: 'start'/);
});

test('charts fixed height, never flex-grow, all breakpoints', () => {
  assert.doesNotMatch(layer, /flex:1 1 auto/);
  assert.match(layer, /flex:0 0 auto!important;height:280px!important/);
  for (const h of [224, 320, 240, 200, 264, 300, 340]) {
    assert.match(layer, new RegExp(`height:${h}px!important`));
    assert.match(layer, new RegExp(`max-height:${h}px!important`));
  }
  assert.match(layer, /height:var\(--chart-h\)!important/);
});

test('one control rhythm and RTL logical alignment', () => {
  assert.match(layer, /--fj-control:42px/);
  assert.match(layer, /\.btn\{min-height:var\(--fj-control\)/);
  assert.match(layer, /input,select,textarea\{min-height:var\(--fj-control\)/);
  assert.match(layer, /text-align:start/);
  assert.match(layer, /padding-inline-end:38px/);
  assert.match(layer, /\[dir="rtl"\] select\{padding-left:38px/);
  assert.doesNotMatch(read('src/components/TypesManager.jsx'), /46px'/);
  assert.match(layer, /@media\(max-width:1100px\)/);
  assert.match(layer, /@media\(max-width:640px\)/);
  assert.match(layer, /prefers-reduced-motion/);
});

test('dialog footer buttons keep side padding (live-check fix)', () => {
  assert.match(layer, /\.modal \.form-actions\{margin:18px -22px -22px;padding:14px 22px\}/);
  assert.match(layer, /\.modal \.form-actions\{margin:16px -16px -18px;padding:12px 16px\}/);
});
