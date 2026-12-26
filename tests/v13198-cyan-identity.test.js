// FinJournal OS v13.19.9 — user: use #00CDC6 instead of the
// previous colour (#06D6A0) everywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const walk = (dir) => readdirSync(new URL(`../${dir}`, import.meta.url))
  .flatMap((name) => {
    const p = `${dir}/${name}`;
    return statSync(new URL(`../${p}`, import.meta.url)).isDirectory()
      ? walk(p) : [p];
  });
const frontend = [...walk('src').filter((p) => /\.(css|js|jsx)$/.test(p)),
  'index.html'];

test('v13.19.9 stamps; Edge bundle untouched at v13.19.2', () => {
  assert.equal(APP_VERSION, '13.19.11');
  assert.equal(JSON.parse(read('public/version.json')).version, '13.19.11');
  assert.equal(JSON.parse(read('package.json')).version, '13.19.11');
  assert.match(read('index.html'), /name="app-version" content="13.19.11"/);
  assert.match(read('src/styles.css'), /--fj-css-version:13\.19\.11/);
  assert.ok(read('edge-functions/market-prices.ts').startsWith(
    '// FinJournal OS v13.19.2 — market-prices (single-file paste bundle)'));
  assert.ok(read('UPLOAD-LIST-v13.19.8.txt').includes('13.19.8'));
});

test('no previous colour remains anywhere in the frontend', () => {
  for (const p of frontend) {
    const src = read(p);
    assert.doesNotMatch(src, /#06d6a0/i, `${p}: old teal gone`);
    assert.doesNotMatch(src, /%2306d6a0/i, `${p}: old chevron gone`);
    assert.doesNotMatch(src, /rgba?\(\s*6\s*,\s*214\s*,\s*160/, `${p}: old rgba gone`);
  }
  const css = read('src/styles.css');
  assert.match(css, /border:0.5px solid rgba\(0,205,198,0\.4\)!important;/,
    'shared-box border hairline 0.5px, #00CDC6 at 40%');
  assert.doesNotMatch(css, /border[^;{}]*1px solid rgba\(0,205,198/,
    'no 1px identity border remains');
  assert.match(css, /background:#00cdc6!important;color:#043f39!important;/i,
    'primary button #00CDC6 with dark text');
});

test('mother candle: no border, sharp rectangle, 15% #00CDC6 fill', () => {
  const charts = read('src/components/charts.jsx');
  assert.match(charts,
    /fill="rgba\(0,205,198,0\.15\)" stroke="none" \/>/);
});
