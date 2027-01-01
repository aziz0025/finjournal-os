import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';

// v13.1 pale-turquoise report palette was superseded in v13.2.0,
// then v13.3.0 put every report colour at 40% (see
// tests/v133-colors.test.js). This file now only guards that the
// old palette does not return and that report geometry is intact.
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const pdf = read('src/lib/adapter-pdf.js');
const reports = read('src/views/Reports.jsx');
const styles = read('src/styles.css');
const printCss = reports.slice(reports.indexOf('@media print{'));
const genericPrint = styles.slice(styles.indexOf('v13.3 — report colours only'));

test('v13.14.5 version in every copy', () => {
  assert.equal(APP_VERSION, '15.0.3');
  for (const f of ['src/lib/money.js', 'src/lib/compute.js', 'src/utils.js',
    'package.json', 'package-lock.json',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
    assert.ok(!read(f).includes('13.2.0'), `${f} has no stale version`);
  }
});

test('v13.1 pale-turquoise palette is gone from report surfaces', () => {
  for (const hex of ['#DCEEED', '#E6F1F1', '#45938B', '#7FB5AE',
    '#A9CACC', '#2C6E68', '#0E7A75', '#C2434F', '#8F6214']) {
    assert.ok(!pdf.includes(hex), `adapter-pdf drops ${hex}`);
    assert.ok(!printCss.includes(hex), `Reports print CSS drops ${hex}`);
    assert.ok(!genericPrint.includes(hex), `styles print CSS drops ${hex}`);
  }
});

test('report geometry unchanged since v13.0/v13.1 (colours only)', () => {
  for (const token of ['const PAGE_W = 595.28', 'const PAGE_H = 841.89',
    'const MARGIN = 38', 'const BOTTOM = PAGE_H - 48',
    'const PAGE_TOP = 50', 'CONTENT_W, 34, 3, MAIN',
    "size: 14.5, font: 'F2', color: NAVY", "size: 12.5, font: 'F2', color: NAVY",
    'fontSize = 8.2']) {
    assert.ok(pdf.includes(token), `adapter-pdf keeps ${token}`);
  }
  for (const token of ['.fj-print-title{font-size:14.5pt',
    '.fj-doc{--text:#202C39', 'font-size:8.8pt;line-height:1.36',
    'padding:5px 7px!important', 'table-layout:fixed',
    '.fj-doc .chart-box-lg{height:160px!important}']) {
    assert.ok(printCss.includes(token), `Reports print CSS keeps ${token}`);
  }
  assert.ok(styles.includes('@page{size:A4 portrait;margin:11mm 11mm 13mm;'));
});
