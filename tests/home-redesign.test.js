// Home redesign + phone layout repair: guards against the regressions
// that were fixed (rail on phones, overlapping filters, split figures).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const css = read('src/styles.css');
const layer = css.slice(css.indexOf('Home redesign + phone layout repair'))
  .replace(/^[\s\S]*?\*\//, '').replace(/\/\*[\s\S]*?\*\//g, '');

test('phones show the bottom nav only, never the icon rail as well', () => {
  assert.match(layer,
    /@media\(max-width:640px\)\{\s*\.sidebar\.sidebar-shell\{display:none\}/);
  // Nothing later may switch the sidebar back on.
  assert.doesNotMatch(layer, /\.sidebar(\.sidebar-shell)?\{[^}]*display:(flex|grid|block)/);
});

test('filter labels sit above their buttons; figures scale to the box', () => {
  assert.match(layer, /\.filter-group\{display:flex;flex-direction:column/);
  assert.match(layer, /container-type:inline-size/);
});

test('Home: one income bar, details on demand, translated', () => {
  const dash = read('src/views/Dashboard.jsx');
  assert.equal((dash.match(/<IncomeFlow /g) || []).length, 1);
  assert.equal((dash.match(/<HomeDetails /g) || []).length, 2);
  for (const lang of ['de', 'fa']) {
    const dict = read(`src/lib/i18n-${lang}.js`);
    for (const text of ['Left over', 'Over income', 'Show details', 'Hide details']) {
      assert.ok(dict.includes(`["${text}",`), `${lang}: ${text}`);
    }
  }
});

test('three screen sizes: phone, iPad (both ways up), computer', () => {
  const sizes = css.slice(css.indexOf('Three screen sizes'));
  assert.match(sizes, /@media\(max-width:640px\)/);
  assert.match(sizes, /@media\(min-width:641px\) and \(max-width:1279px\)/);
  // Money in report tables stays on one line; the table scrolls inside its box.
  assert.match(sizes, /\.table-wrap:has\(>\.fit-table\)\{overflow-x:auto\}/);
  assert.match(read('src/views/WorkHours.jsx'), /className="chip-shift"/);
});
