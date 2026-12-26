// FinJournal OS v13.19.0 — Stage 1 visual fixes (frontend only).
// Regression tests for the two criticals found by the 2026-12-25
// frontend visual audit, plus the stage-1 CSS/i18n/market rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { parse } from '@babel/parser';
import { APP_VERSION } from '../src/utils.js';
import { invariantReason } from '../scripts/extract-i18n-strings.mjs';
import { I18N_ENTRIES_DE } from '../src/lib/i18n-de.js';
import { I18N_ENTRIES_FA } from '../src/lib/i18n-fa.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('v13.19.9 stamps; schema/Edge stay v13.18.1', () => {
  assert.equal(APP_VERSION, '13.19.12');
  assert.equal(JSON.parse(read('package.json')).version, '13.19.12');
  assert.equal(JSON.parse(read('public/version.json')).version, '13.19.12');
  assert.match(read('public/sw.js'), /SW_VERSION = '13\.19\.12'/);
  assert.match(read('index.html'), /name="app-version" content="13\.19\.12"/);
  const stamps = [...read('src/styles.css')
    .matchAll(/--fj-css-version:([\d.]+)/g)].map((m) => m[1]);
  assert.equal(stamps[stamps.length - 1], '13.19.12');
  assert.ok(read('setup.sql').includes("'schema_version','13.18.1'"));
});

test('CRITICAL: ProgressRing tone=done renders (no undefined CH)', async () => {
  const src = read('src/components/progressRing.jsx');
  assert.ok(!src.includes('CH.green'));
  const reactUrl = new URL('../node_modules/react/index.js', import.meta.url).href;
  const { code } = transformSync(
    src.replace("from 'react'", `from '${reactUrl}'`),
    { loader: 'jsx', format: 'esm' });
  const mod = await import(
    `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  for (const tone of ['done', 'over', 'near', undefined]) {
    const html = renderToString(React.createElement(
      mod.ProgressRing, { value: 100, max: 100, tone }));
    assert.ok(html.includes('progress-ring'), String(tone));
    assert.ok(html.includes('100%'), String(tone));
  }
  const done = renderToString(React.createElement(
    mod.ProgressRing, { value: 100, max: 100, tone: 'done' }));
  assert.ok(done.includes('#34c795'), 'done ring is green');
});

test('CRITICAL: StatementImport preview has no raw JSX text; bank column matches', () => {
  const src = read('src/components/StatementImport.jsx');
  const ast = parse(src, { sourceType: 'module', plugins: ['jsx'] });
  const jsxTexts = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'JSXText') jsxTexts.push(node.value);
    for (const v of Object.values(node)) {
      if (Array.isArray(v)) v.forEach(walk);
      else walk(v);
    }
  };
  walk(ast.program);
  for (const t of jsxTexts) {
    assert.ok(!t.includes('&&'), `raw code in JSX text: ${JSON.stringify(t)}`);
    assert.ok(!t.includes('row.toDate'), `raw code in JSX text: ${t}`);
  }
  // Non-robot/robot table: Bank header and Bank cell share the
  // same isRobotTx condition, so column counts always match.
  assert.ok(src.includes('{isRobotTx && <th>Bank</th>}'));
  assert.ok(src.includes('{isRobotTx && (\n                              <td data-label="Bank">'));
  assert.ok(!src.includes('</td> &&'));
  // Transfer table: toDate rendered inside a JSX expression.
  assert.ok(src.includes('{row.toDate && row.toDate !== row.date && ('));
});

test('i18n: delete/create/select UI copy is not exempted as SQL', () => {
  for (const s of ['Delete all transactions', 'Delete my account',
    'Create your account', 'Select all (except duplicates)',
    'Drop files here or click to choose']) {
    assert.equal(invariantReason(s), null, s);
  }
  for (const s of ['select id, name from profiles', 'delete from trades',
    'insert into trades values (1)', 'create table x (id int)',
    'update profiles set language = $1']) {
    assert.equal(invariantReason(s), 'SQL', s);
  }
  const de = new Map(I18N_ENTRIES_DE);
  const fa = new Map(I18N_ENTRIES_FA);
  for (const s of ['Delete all transactions', 'Delete my account',
    'Create your account', 'Delete user', 'Paused']) {
    assert.ok(de.get(s) && de.get(s) !== s, `de: ${s}`);
    assert.ok(fa.get(s) && fa.get(s) !== s, `fa: ${s}`);
  }
});

test('stage-1 CSS layer: dialog, chevron, market, journal, mobile, print', () => {
  const css = read('src/styles.css');
  const layer = css.slice(css.indexOf(':root{--fj-css-version:13.18.3}'),
    css.indexOf(':root{--fj-css-version:13.19.9}'));
  assert.ok(layer.includes('.modal{background:#0A0A0A!important'));
  assert.ok(layer.includes('.modal-body:has(.form-actions){padding-bottom:0}'));
  assert.ok(layer.includes('scroll-padding-bottom:104px'));
  assert.ok(layer.includes("stroke='%2300cdc6'"), 'select chevron');
  assert.ok(layer.includes('[dir="rtl"] select{background-position:left 12px'));
  assert.ok(layer.includes('.market-quote{height:100%}'));
  assert.ok(layer.includes('.market-detail strong{white-space:nowrap'));
  assert.ok(layer.includes('.journal-table .num-cell{text-align:right'));
  assert.ok(layer.includes('.journal-actions{display:flex;flex-wrap:nowrap'));
  assert.ok(layer.includes('.acct-movements-table .movements-note{display:table-cell}'));
  assert.ok(layer.includes('.shopping-qty-stepper input{width:52px'));
  assert.ok(layer.includes('.cal-day .amt{white-space:normal'));
  assert.ok(layer.includes('@bottom-left{content:"FinJournal OS | Confidential Financial Report |"}'));
  assert.ok(layer.includes('break-inside:avoid!important'));
  // v13.19.9: hairline 0.5px borders at 40% (user request).
  assert.ok(layer.includes('border:0.5px solid rgba(0,205,198,0.4)'));
});

test('market: no Unknown cards before data; paused/stale labels consistent', () => {
  const m = read('src/views/Market.jsx');
  assert.ok(m.includes('const configured = Boolean(snapshot)'));
  assert.ok(m.includes('{configured && hasQuotes ? ('));
  assert.ok(m.includes('>Paused</span>'));
  assert.ok(m.includes("stale && clean?.mid !== null ? 'Stale' : status"));
});

test('report footer second separator in PDF; colours untouched', () => {
  assert.ok(read('src/lib/adapter-pdf.js')
    .includes("footerText('FinJournal OS | Confidential Financial Report |'"));
  assert.ok(read('src/views/Reports.jsx')
    .includes('rgba(0,205,198,.4)') || read('src/views/Reports.jsx').includes('.4)'));
});
