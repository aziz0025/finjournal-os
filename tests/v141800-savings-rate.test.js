import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { savingsRates } from '../src/lib/savingsRate.js';

test('share of income left after expenses', () => {
  const { months, average } = savingsRates([
    { month: '2026-01', income: 1000, expense: 750 },
    { month: '2026-02', income: 100, expense: 200 },
    { month: '2026-03', income: 0, expense: 50 },
  ]);
  assert.deepEqual(months.map((m) => m.rate), [25, -100, null]);
  assert.equal(months[2].left, -50);
  // 100 left of 1100 income: not the mean of the percentages.
  assert.ok(Math.abs(average - (100 / 1100) * 100) < 1e-9);
});

test('no income: no rate and no crash', () => {
  assert.equal(savingsRates([]).average, null);
  assert.equal(savingsRates(undefined).average, null);
});

test('Home shows it in place of Money composition, analytics keeps that', () => {
  const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  assert.match(read('src/views/Dashboard.jsx'), /<SavingsRateChart /);
  assert.doesNotMatch(read('src/views/Dashboard.jsx'), /CompositionChart/);
  assert.match(read('src/views/FinanceAnalytics.jsx'), /<CompositionChart /);
});
