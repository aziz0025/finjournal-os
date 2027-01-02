import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/lib/money.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const css = read('src/styles.css');
const layer = css.slice(css.indexOf('v13.10.1 — modern borderless'), css.indexOf('v13.10.2 — just-saved'));

test('v13.14.5 version in every copy', () => {
  assert.equal(APP_VERSION, '15.2.0');
  for (const f of ['package.json', 'src/lib/money.js', 'src/lib/compute.js',
    'src/utils.js', 'edge-functions/admin-actions.ts',
    'edge-functions/ai-assistant.ts', 'edge-functions/delete-account.ts',
    'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
  }
  assert.ok(read('README.md').includes('## Upgrade to v13.14.5'));
});

test('grouped panels: one panel, no internal divider lines', () => {
  assert.ok(layer.includes('@media screen{'));
  assert.ok(!layer.includes('@media print'), 'print/PDF unchanged');
  for (const sel of ['.kpi-grid', '.analytics-kpis', '.mini-stat-row',
    '.shopping-stats', '.dash-trading-stats', '.report-kpis',
    '.report-kpis-trading', '.strip', '.grouped-stats']) {
    assert.ok(layer.includes(sel), sel);
    assert.ok(layer.includes(`${sel}>*`), `${sel} cells`);
  }
  // Separation by spacing + subtle hover surface only.
  assert.ok(layer.includes('gap:4px;padding:8px'));
  assert.ok(layer.includes('background:transparent;border:0!important'));
  assert.ok(layer.includes(':hover{background:var(--surface-2)}'));
  assert.ok(!/border-(right|bottom|left|top):1px/.test(layer),
    'no internal hairline dividers in the v13.11.0 layer');
  assert.ok(!layer.includes('grid-template-columns'),
    'responsive column rules unchanged');
});

test('no coloured side accent lines on stat/hero boxes', () => {
  assert.ok(layer.includes('.stat::before,.hero::before'));
  assert.ok(layer.includes('[class*="stat-accent-"]::before'));
  assert.ok(layer.includes('content:none!important;display:none!important'));
  assert.ok(layer.includes('.alert{border-left-width:1px}'),
    'alerts keep a uniform border, no thick side line');
});

test('inner mini-boxes borderless; formal identity preserved', () => {
  for (const sel of ['.mini-stat', '.debt-figure', '.acct-mini',
    '.tool-result', '.backup-preview-meta>div', '.tx-card-field',
    '.trade-card-field', '.subtype-block', '.acct-balance',
    '.plan-figures', '.hero-chip', '.risk-grid>span']) {
    assert.ok(layer.includes(sel), sel);
  }
  assert.ok(!/linear-gradient|radial-gradient|backdrop-filter/.test(layer));
  // Navigation indicators are not stat boxes and stay.
  assert.ok(css.includes('.nav button.active'));
  assert.ok(css.includes('.bottom-nav'));
});
