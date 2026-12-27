import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildReportEmail } from '../src/lib/adapter-pdf.js';
import { planCounts, planGroups, planGroupText } from '../src/lib/planSummary.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const rows = [
  { kind: 'expense', planned: 1800, actual: 2700 },
  { kind: 'income', planned: 2900, actual: 4300 },
  { kind: 'saving', planned: 300, actual: 250 },
  { kind: 'investment', planned: 100, actual: 0 },
  { kind: 'monthly', planned: 2000, actual: 2700 },
];

test('income, spending and saving are never one sum', () => {
  const g = planGroups(rows);
  assert.deepEqual(g.map((x) => [x.id, x.planned, x.actual, x.tone]), [
    ['spending', 1800, 2700, 'neg'], ['income', 2900, 4300, 'pos'],
    ['saving', 400, 250, ''], ['overall', 2000, 2700, 'neg'],
  ]);
  assert.match(planGroupText(g[0], 'EUR'), /900\.00 EUR over the limit$/);
  assert.match(planGroupText(g[1], 'EUR'), /1,400\.00 EUR more than the target$/);
  assert.match(planGroupText(g[2], 'EUR'), /150\.00 EUR to go$/);
});

test('single rows: base amounts only, a missing rate is never counted 1:1', () => {
  const [g] = planGroups([
    { kind: 'expense', planned_base: 100, planned_amount: 110, actual_amount: 40 },
    { kind: 'expense', planned_base: null, planned_amount: 5000, actual_amount: 0 },
    { kind: 'something_new', planned_base: 10, actual_amount: 5 },
  ]);
  assert.deepEqual([g.id, g.planned, g.actual], ['spending', 110, 45]);
  assert.deepEqual(planGroups([]), []);
  assert.deepEqual(planGroups(undefined), []);
});

test('counts: passed limits and reached targets', () => {
  assert.deepEqual(planCounts([
    { kind: 'expense', planned_base: 10, actual_amount: 11 },
    { kind: 'income', planned_base: 10, actual_amount: 11 },
    { kind: 'saving', planned_base: 10, actual_amount: 1 },
    { kind: 'expense', planned_base: 1, actual_amount: 9, archived: true },
  ]), { over: 1, targets: 2, reached: 1 });
});

test('report email: one line per kind', () => {
  const mail = JSON.stringify(buildReportEmail({
    base_currency: 'EUR', scope: 'combined', period: { start: '2026-12-01', end: '2026-12-31' },
    budgets: { by_kind: rows },
  }, 'A', 'a.pdf'));
  assert.match(mail, /Budgets · Spending/);
  assert.match(mail, /4,300\.00[^/]*\/ 2,900\.00/);
  assert.doesNotMatch(mail, /planned \/ actual/);
});

test('every place uses the same groups', () => {
  for (const f of ['views/Planning.jsx', 'views/Budgets.jsx', 'views/Dashboard.jsx', 'views/Reports.jsx', 'lib/adapter-pdf.js']) {
    assert.match(read(`src/${f}`), /planGroups\(/, f);
  }
});
