/* v15.2.0 — calm phone: main figures first, the rest on request. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/calm.css');
const phone = css.slice(css.indexOf('@media(max-width:640px)'));

test('the layer is loaded last and balanced', () => {
  const main = read('src/main.jsx');
  assert.ok(main.indexOf("'./calm.css'") > main.indexOf("'./plumage.css'"));
  assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length);
});

test('phone text uses only the sizes of the scale', () => {
  const allowed = [34, 22, 17, 15, 13];
  for (const [, size] of phone.matchAll(/font-size:([\d.]+)rem/g)) assert.ok(allowed.includes(Number(size) * 16), size);
});

test('nothing is removed: what is folded has a button that opens it', () => {
  const ui = read('src/components/ui.jsx');
  assert.match(ui, /className="fold-btn" aria-expanded=\{open\}/);
  for (const view of ['Dashboard', 'Finance']) assert.match(read(`src/views/${view}.jsx`), /<ShowMore \/>/);
  // Hidden only on the phone and only beside a closed button
  const before = css.slice(0, css.indexOf('@media(max-width:640px)'));
  assert.ok(!before.includes('fold-extra'));
  for (const line of phone.split('\n').filter((l) => l.includes('.fold-extra'))) assert.match(line, /aria-expanded="false"/);
});

test('the bar under Net is the part of the income that is left', () => {
  const src = read('src/components/ui.jsx').match(/export const leftOf = ([\s\S]*?);\n/)[1];
  const leftOf = new Function(`return ${src}`)();
  assert.equal(leftOf(200, 50), 0.75);
  assert.equal(leftOf(200, -50), 0.75);
  assert.equal(leftOf(100, 300), 0);
  assert.equal(leftOf(0, 50), null);
});

test('labels exist in German and Persian', () => {
  for (const lang of ['de', 'fa']) {
    const dict = read(`src/lib/i18n-${lang}.js`);
    assert.match(dict, /\["Show more", "/);
    assert.match(dict, /\["Show less", "/);
  }
});
