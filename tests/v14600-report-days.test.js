/* v14.6.0 — report of one month: a chart point per day. All time:
 * from the first to the last record. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FxContext, dailyFinanceEntries, recordedPeriod, reportDays, resolveReportPeriod,
} from '../src/lib/compute.js';

const month = (m) => resolveReportPeriod({ period: 'month', month: m }, '2026-12-27');

test('a month has exactly its own days', () => {
  for (const [m, n] of [['2026-02', 28], ['2028-02', 29], ['2026-04', 30], ['2026-12', 31]]) {
    const days = reportDays(month(m));
    assert.equal(days.length, n);
    assert.deepEqual([days[0], days[n - 1]], [`${m}-01`, `${m}-${n}`]);
  }
  assert.equal(reportDays(resolveReportPeriod({ period: 'year', year: 2026 }, '2026-12-27')), null);
  const custom = (start, end) => reportDays(resolveReportPeriod({ period: 'custom', start, end }, end));
  assert.equal(custom('2026-01-20', '2026-02-10').length, 22);
  assert.equal(custom('2026-01-01', '2026-03-31'), null);
});

test('each day holds its own movements; empty days stay zero', () => {
  const types = new Map([['i', { id: 'i', key: 'income', slug: 'income' }], ['e', { id: 'e', key: 'expenses', slug: 'expenses' }]]);
  const tx = (date, type_id, type, direction, amount) => ({ date, type_id, type, direction, amount, currency: 'EUR' });
  const fx = new FxContext('EUR', []);
  const rows = dailyFinanceEntries([
    tx('2026-02-01', 'i', 'income', 'receive', 100), tx('2026-02-28', 'e', 'expense', 'payment', 30),
    tx('2026-02-28', 'e', 'expense', 'payment', 5),
  ], reportDays(month('2026-02')), types, new Map(), fx);
  assert.equal(rows.length, 28);
  assert.equal(rows[0].income, 100);
  assert.equal(rows[1].income + rows[1].expense, 0);
  assert.equal(rows[27].expense, 35);
});

test('All time runs from the first to the last record', () => {
  const all = resolveReportPeriod({ period: 'all' }, '2026-12-27');
  const { start, end, label } = recordedPeriod(all, ['2026-03-05', null, '2025-01-01', '2027-01-04T10:00:00Z'], '2026-12-27');
  assert.deepEqual([start, end, label], ['2025-01-01', '2027-01-04', 'All time']);
  const none = recordedPeriod(all, [], '2026-12-27');
  assert.deepEqual([none.start, none.end], ['2026-12-27', '2026-12-27']);
  assert.equal(recordedPeriod(month('2026-02'), ['2020-01-01'], '2026-12-27').start, '2026-02-01');
});

test('axis labels: even steps, first and last day always shown', () => {
  const source = readFileSync(new URL('../src/components/charts.jsx', import.meta.url), 'utf8');
  const code = source.slice(source.indexOf('export function axisTicks'));
  const axisTicks = new Function(`return ${code.slice(7, code.indexOf('\n}\n') + 2)}`)();
  for (const n of [28, 29, 30, 31]) {
    const ticks = axisTicks(Array.from({ length: n }, (_, i) => ({ date: 'd', month: 'm', label: i + 1 })));
    assert.deepEqual([ticks[0], ticks.at(-1)], [1, n]);
    assert.ok(ticks.every((t, i) => i === 0 || t - ticks[i - 1] >= 2));
  }
  const months = Array.from({ length: 24 }, (_, i) => `${2025 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`);
  assert.deepEqual(axisTicks(months.map((month) => ({ month, label: month }))).slice(3, 5), ['2025-10', '2026-01']);
  assert.equal(axisTicks(months.slice(0, 12).map((month) => ({ month, label: month }))), null);
});
