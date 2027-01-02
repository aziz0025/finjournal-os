/* v15.0.0 — plumage: one look for phone, iPad and a 32-inch desk. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FAN, PLUMAGE, fanLayout } from '../src/lib/plumage.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/plumage.css');
const months = (values) => values.map((value, i) => ({ month: `2026-${String(i + 1).padStart(2, '0')}`, value }));

test('the layer is loaded last, on screens only, from this site', () => {
  const main = read('src/main.jsx');
  assert.ok(main.indexOf("'./plumage.css'") > main.indexOf("'./depths.css'"));
  assert.match(css.replace(/\/\*[\s\S]*?\*\//g, '').trim(), /^@media screen\{/);
  assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length);
  assert.ok(!/url\("?https?:/.test(css));
});

test('phone, iPad and the 32-inch desk each have a layout', () => {
  assert.match(css, /@media\(max-width:640px\)/);
  assert.match(css, /@media\(min-width:641px\) and \(max-width:1100px\)/);
  assert.match(css, /@media\(min-width:1800px\)/);
});

test('a feather is as long as its month is large; a loss is hollow', () => {
  const f = fanLayout(months([100, -50, 0, 200]));
  assert.equal(f[3].radius, FAN.outer);
  assert.ok(f[3].radius > f[0].radius && f[0].radius > f[1].radius && f[1].radius > f[2].radius);
  assert.deepEqual(f.map((x) => x.hollow), [false, true, false, false]);
});

test('the fan keeps the last twelve months, oldest left, newest in the brand colour', () => {
  const f = fanLayout(months(Array.from({ length: 14 }, (_, i) => i)));
  assert.equal(f.length, 12);
  assert.equal(f[0].month, '2026-03');
  assert.equal(f.at(-1).color, PLUMAGE.at(-1));
  assert.ok(f[0].angle < f.at(-1).angle);
});

test('no data and all-zero months draw without broken numbers', () => {
  assert.deepEqual(fanLayout([]), []);
  assert.ok(fanLayout(months([0, 0, 0])).every((f) => !/NaN|Infinity/.test(f.path + f.spine)));
});

test('feathers work from the keyboard and stand still on request', () => {
  const fan = read('src/components/FeatherFan.jsx');
  assert.match(fan, /role="button" tabIndex=\{0\} aria-label/);
  assert.match(fan, /e\.key === 'Enter'/);
  assert.match(css, /prefers-reduced-motion:reduce\)\{:is\(#_,html\) \.feather\{animation:none\}/);
});

test('phone: short rows open on touch, fields never zoom the page', () => {
  assert.match(read('src/components/ui.jsx'), /className="row-more" aria-label="Details" aria-expanded=\{open\}/);
  for (const view of ['Finance', 'WorkHours', 'Shopping', 'Market']) {
    assert.match(read(`src/views/${view}.jsx`), /<RowMore \/>/, view);
  }
  assert.match(css, /\.row-more,\.filters-more\{display:none\}/);
  assert.match(css, /select,textarea\):not\(#_\)\{font-size:1rem!important\}/);
  assert.match(css, /env\(safe-area-inset-bottom\)/);
});

test('phone: text sizes follow the iPhone scale, fields stay at 16', () => {
  const phone = css.slice(css.indexOf('@media(max-width:640px)'));
  assert.match(phone, /--t-hero:2\.125rem; --t-2xl:1\.375rem;/);
  assert.match(phone, /&:not\(#_\) body\{font-size:\.9375rem/);
  const sizes = [...phone.matchAll(/font-size:([\d.]+)rem/g)].map((m) => Number(m[1]) * 16);
  assert.ok(Math.min(...sizes) >= 11, 'nothing below 11');
});

test('boxes catch light on a black page, dialogs and fields are solid', () => {
  assert.match(css, /--box:linear-gradient\(/);
  assert.match(css, /body\{background:#000!important/);
  assert.match(css, /\n    \.section-box\{background:var\(--box\)/);
  assert.match(css, /:is\(\.modal,\.sheet,\.picker-popover\)\{background:var\(--panel\)/);
});
