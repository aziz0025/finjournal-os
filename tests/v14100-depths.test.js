/* v14.1.0 — light out of the dark: decorative, calm, screen only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/depths.css');

test('the layer is loaded last and shows on screen only', () => {
  const main = read('src/main.jsx');
  assert.ok(main.indexOf("./depths.css") > main.indexOf("./design.css"));
  assert.match(css, /\.depths\{display:none\}\n@media screen\{/);
});

test('reduced motion stops every animation of the layer', () => {
  const calm = css.slice(css.indexOf('prefers-reduced-motion'));
  for (const name of ['.depths-light', '.depths-sky', '.auth-shell', '.launch-leaving .bird', '.section-box', '.hero-balance']) {
    assert.ok(calm.includes(name), name);
  }
  assert.match(read('src/components/Depths.jsx'), /prefers-reduced-motion: reduce/);
});

test('the scene is hidden from screen readers and never takes a click', () => {
  assert.match(read('src/components/Depths.jsx'), /aria-hidden="true"/);
  assert.match(css, /pointer-events:none/);
});

test('the session check never shows the boot shell (its watchdog would reload)', () => {
  assert.ok(!read('src/App.jsx').includes('boot-shell'));
});
