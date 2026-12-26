// FinJournal OS v13.19.9 — teal identity: user asked to replace
// the blue colour everywhere (every border included) with
// #00CDC6, and the mother candle to have no border.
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
  assert.equal(APP_VERSION, '13.19.12');
  assert.equal(JSON.parse(read('public/version.json')).version, '13.19.12');
  assert.equal(JSON.parse(read('package.json')).version, '13.19.12');
  assert.match(read('index.html'), /name="app-version" content="13.19.12"/);
  assert.match(read('src/styles.css'), /--fj-css-version:13\.19\.12/);
  assert.ok(read('edge-functions/market-prices.ts').startsWith(
    '// FinJournal OS v13.19.2 — market-prices (single-file paste bundle)'));
  assert.ok(read('UPLOAD-LIST-v13.19.8.txt').includes('13.19.8'));
});

test('no old blue remains anywhere in the frontend', () => {
  for (const p of frontend) {
    const src = read(p);
    assert.doesNotMatch(src, /#35a2f5/i, `${p}: old accent blue gone`);
    assert.doesNotMatch(src, /#02f7f7/i, `${p}: old report main gone`);
    assert.doesNotMatch(src, /rgba?\(\s*53\s*,\s*162\s*,\s*245/, `${p}: old blue rgba gone`);
    assert.doesNotMatch(src, /rgba?\(\s*2\s*,\s*247\s*,\s*247/, `${p}: old main rgba gone`);
  }
  const css = read('src/styles.css');
  assert.match(css, /border:0.5px solid rgba\(0,205,198,0\.4\)!important;/,
    'shared-box border is teal');
  assert.match(css, /background:#00cdc6!important;color:#043f39!important;/i,
    'primary button teal with dark text');
});

test('mother candle: no border, sharp rectangle, 15% teal fill', () => {
  const charts = read('src/components/charts.jsx');
  assert.match(charts,
    /<rect x=\{f\.x\} y=\{f\.y\} width=\{f\.width\} height=\{f\.height\}\s*\n\s*rx=\{0\} ry=\{0\}\s*\n\s*fill="rgba\(0,205,198,0\.15\)" stroke="none" \/>/);
  assert.doesNotMatch(charts, /stroke="#00cdc6" strokeWidth=\{1\.5\}/);
});
