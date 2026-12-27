import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { framedCandleLayout } from '../src/utils.js';
import { gapTone, planTone, targetBarTone } from '../src/lib/planTone.js';
import { totalsByKind } from '../src/lib/compute.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('lines are straight: no chart invents values between two points', () => {
  for (const f of ['components/charts.jsx', 'components/TradingAnalytics.jsx', 'views/Settings.jsx']) {
    assert.ok(!read(`src/${f}`).includes('type="monotone"'), f);
  }
});

test('more income than planned is good, more spending is not', () => {
  const over = { planned: 100, actual: 150 };
  assert.equal(planTone({ ...over, kind: 'income' }), 'pos');
  assert.equal(planTone({ ...over, kind: 'saving' }), 'pos');
  assert.equal(planTone({ ...over, kind: 'expense' }), 'over');
  assert.equal(planTone({ ...over, kind: 'trading' }), 'actual');
  assert.equal(planTone({ planned: 100, actual: 90, kind: 'expense' }), 'actual');
  assert.equal(planTone(null), 'actual');
  assert.equal(gapTone('income', 50), 'pos');
  assert.equal(gapTone('expense', 50), 'neg');
  assert.equal(gapTone('expense', -50), 'pos');
  assert.equal(gapTone('saving', 0), '');
  assert.equal(targetBarTone('income', 150), 'complete');
  assert.equal(targetBarTone('expense', 150), undefined);
});

test('the trend keeps income and spending apart', () => {
  const kinds = totalsByKind([
    { kind: 'income', planned_base: 2900, actual_amount: 4300 },
    { kind: 'expense', planned_base: 1800, actual_amount: 2700 },
  ]);
  assert.deepEqual(kinds.map((k) => [k.kind, k.planned, k.actual]),
    [['expense', 1800, 2700], ['income', 2900, 4300]]);
  assert.equal((read('src/api.js').match(/kinds: totalsByKind\(rows\)/g) || []).length, 2);
});

test('narrow months: weighted bars stay inside their slot, heights stay true', () => {
  const { bars } = framedCandleLayout([
    { key: 'income', value: 100, weight: 4 }, { key: 'expense', value: 50, weight: 4 },
    { key: 'saving', value: 10 }, { key: 'debt', value: 5 },
  ], { x: 0, y: 0, width: 30, height: 100, flush: true, tight: true });
  assert.ok(bars[0].width > bars[2].width * 2);
  assert.equal(bars[1].height, 50);
  assert.ok(bars[3].x + bars[3].width <= 30.001);
});

test('paper keeps flat ink', () => {
  const css = read('src/design.css');
  assert.match(css, /@media print\{[\s\S]*\.chart-sheen,\.chart-halo\{display:none!important\}/);
});
