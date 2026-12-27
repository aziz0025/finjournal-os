import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';

const reports = readFileSync(new URL('../src/views/Reports.jsx', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

test('v13.11.0 print: iOS opens generated PDF, desktop window.print', () => {
  assert.equal(APP_VERSION, '14.18.0');
  assert.match(reports, /async function printReport\(\)/);
  assert.match(reports, /iPhone\|iPad\|iPod/);
  assert.match(reports, /MacIntel.*maxTouchPoints > 1/);
  assert.match(reports, /if \(!isIOS\) \{[\s\S]*?setPrinting\(true\);[\s\S]*?window\.print\(\);\s*return;\s*\}/);
  // viewer opened synchronously inside the tap, then PDF blob loaded
  assert.ok(reports.indexOf("window.open('', '_blank')") < reports.indexOf("apiBlob(`/reports/pdf?${query}${appendixQuery}`", reports.indexOf('printReport')));
  assert.match(reports, /navigator\.canShare\(\{ files: \[file\] \}\)/);
  assert.match(reports, /viewer\.location\.href = url/);
  assert.match(reports, /onClick=\{printReport\}/);
  assert.doesNotMatch(reports, /onClick=\{\(\) => window\.print\(\)\}/);
});

test('v13.11.0 print CSS: no blank-page pagination traps', () => {
  const tail = styles.slice(styles.indexOf('v13.0.1 — print must never render blank'));
  assert.match(tail, /\.shell\{display:block!important/);
  assert.match(tail, /\.card,\.table-wrap,\.print-block[\s\S]*?break-inside:auto!important/);
  assert.match(tail, /\.stat,\.mini-stat,\.chart-card[\s\S]*?break-inside:avoid/);
  assert.match(tail, /visibility:visible!important/);
});
