// FinJournal OS v13.19.0 — Trading journal desktop table
// overflow regression (found in live verification of v13.18.3):
// nowrap Opened/Entry cells spilled over Instrument/Lot and
// Strategy wrapped unbounded. Frontend only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('v13.19.9 stamps; schema/Edge stay v13.18.1', () => {
  assert.equal(APP_VERSION, '14.13.0');
  assert.equal(JSON.parse(read('package.json')).version, '14.13.0');
  assert.equal(JSON.parse(read('public/version.json')).version, '14.13.0');
  assert.match(read('public/sw.js'), /SW_VERSION = '14\.13\.0'/);
  assert.match(read('index.html'), /name="app-version" content="14\.13\.0"/);
  const stamps = [...read('src/styles.css')
    .matchAll(/--fj-css-version:"?([\d.]+)/g)].map((m) => m[1]);
  assert.equal(stamps[stamps.length - 1], '14.13.0');
  assert.ok(read('setup.sql').includes("'schema_version','13.18.1'"));
});

test('journal column shares sum to 100 and widen Opened/Strategy', () => {
  const css = read('src/styles.css');
  const layer = css.slice(css.indexOf('v13.18.4 — Trading journal'), css.indexOf('v13.19.0 — Stage 2'));
  const shares = [...layer.matchAll(
    /\.journal-table th:nth-child\((\d+)\),\.journal-table td:nth-child\(\1\)\{width:([\d.]+)%\}/g,
  )].map((m) => [Number(m[1]), Number(m[2])]);
  assert.equal(shares.length, 13);
  assert.deepEqual(shares.map(([n]) => n),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  const sum = shares.reduce((a, [, w]) => a + w, 0);
  assert.ok(Math.abs(sum - 100) < 0.01, `shares sum ${sum}`);
  const byCol = Object.fromEntries(shares);
  // At the 1280px table minimum these give Opened ~154px and
  // Strategy ~166px, Entry ~115px for one stacked price line.
  assert.ok(byCol[1] >= 12, 'Opened column widened');
  assert.ok(byCol[10] >= 13, 'Strategy column widened');
  assert.ok(byCol[5] >= 9, 'Entry column fits one price line');
  assert.ok(layer.includes('.journal-table{table-layout:fixed;width:100%;min-width:1280px}'),
    'narrow widths scroll inside the box instead of squeezing');
});

test('no nowrap cell without overflow containment in journal', () => {
  const css = read('src/styles.css');
  const layer = css.slice(css.indexOf('v13.18.4 — Trading journal'), css.indexOf('v13.19.0 — Stage 2'));
  // The v13.18.3 spill rule must be overridden: Opened/Entry wrap.
  assert.ok(layer.includes('.journal-when{white-space:normal'));
  assert.ok(layer.includes('.journal-entry{white-space:normal}'));
  assert.ok(!/\.journal-when,\.journal-entry\{white-space:nowrap\}/.test(layer));
  // Every cell contains its own overflow; nothing superimposes.
  assert.match(layer, /\.journal-table td\{overflow:hidden/);
  // Stacked entry/exit lines are the only nowrap, and contained.
  assert.match(layer,
    /\.journal-entry-line\{display:block;white-space:nowrap;\s*overflow:hidden;text-overflow:ellipsis;text-align:right;/);
  // Strategy bounded to two lines, session to one contained line.
  assert.match(layer, /\.journal-strategy-name\{display:-webkit-box;\s*-webkit-line-clamp:2;/);
  assert.match(layer, /\.journal-session\{white-space:nowrap;overflow:hidden;/);
  // Numeric right alignment and one-line actions kept.
  assert.ok(layer.includes('.journal-table .num-cell{text-align:right'));
  assert.ok(layer.includes('.journal-actions{display:flex;flex-wrap:nowrap'));
});

test('journal markup stacks entry/exit and titles strategy', () => {
  const src = read('src/views/Trading.jsx');
  assert.ok(src.includes('className="journal-entry-line"'));
  assert.ok(src.includes('className="journal-entry-line muted"'));
  assert.ok(!src.includes('` → ${fmtNum(t.exit_price, 5)}`'),
    'entry and exit no longer share one nowrap line');
  assert.ok(src.includes('className="journal-strategy-name" title={userText(t.strategy)'));
  assert.ok(src.includes('className="muted journal-session"'));
  // Mobile cards untouched: still rendered after the table.
  assert.ok(src.includes('className="journal-cards"'));
});
