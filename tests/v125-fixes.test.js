import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FxContext, serializeBudget, serializePlan, workSummary,
  tradingAccountPayload, tradeRiskReward, realizedRiskReward,
  tradeAnalytics, marketClock,
} from '../src/lib/compute.js';
import { sanitizeRestoreRow } from '../src/lib/restore-sanitize.js';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const fx = () => new FxContext('EUR', []);
const emptyCtx = (transactions = []) => ({
  transactions, trades: [], planLinks: new Map(),
  typesById: new Map(), subtypesById: new Map(),
  categoriesById: new Map(), categories: [],
});

test('#8 serializeBudget: progress_percent alias + own alert_threshold', () => {
  const tx = {
    id: 't1', type: 'expense', direction: 'payment', amount: 60,
    currency: 'EUR', date: '2026-12-05',
  };
  const budget = {
    id: 'b1', kind: 'monthly', month: '2026-12', planned_amount: 100,
    currency: 'EUR', alert_threshold: 50,
  };
  const out = serializeBudget(budget, emptyCtx([tx]), fx(), '2026-12-10');
  assert.equal(out.progress, 60);
  assert.equal(out.progress_percent, 60);
  // 60% is near the limit only because this budget's threshold is 50.
  assert.equal(out.status, 'near_limit');
  assert.equal(out.alert_threshold, 50);
  const legacy = serializeBudget(
    { ...budget, alert_threshold: null }, emptyCtx([tx]), fx(), '2026-12-10');
  assert.equal(legacy.alert_threshold, 80);
  assert.equal(legacy.status, 'on_track');
});

test('#8 serializePlan: progress_percent alias', () => {
  const plan = {
    id: 'p1', kind: 'monthly', title: 'Food', month: '2026-12',
    planned_amount: 200, currency: 'EUR',
  };
  const out = serializePlan(plan, emptyCtx(), fx(), '2026-12-10');
  assert.equal(out.progress_percent, out.progress);
});

test('#9 workSummary: month_totals, week progress, absence/holiday aliases', () => {
  const settings = {
    contract_hours_per_week: 40, contract_hours_per_month: 160,
    daily_overtime_threshold_hours: 8, hourly_wage: 20, wage_currency: 'EUR',
  };
  const entries = [
    { id: '1', date: '2026-12-07', entry_type: 'work', start_time: '09:00', end_time: '17:00', break_minutes: 0, paid: true },
    { id: '2', date: '2026-12-08', entry_type: 'absence_sick', paid: true },
    { id: '3', date: '2026-12-25', entry_type: 'holiday_public', paid: true },
    { id: '4', date: '2026-12-24', entry_type: 'holiday_personal', paid: true },
  ];
  const out = workSummary(entries, settings, '2026-12', '2026-12-07');
  assert.equal(out.month_totals.contract_hours, 160);
  assert.equal(out.month_totals.progress_percent, out.month_progress);
  assert.equal(out.month_totals.hours, 8);
  assert.equal(out.month_totals.estimated_earnings, out.estimated_earnings);
  assert.equal(out.month_totals.earnings_currency, 'EUR');
  assert.equal(out.week.progress_percent, out.week.progress);
  assert.equal(out.absence.sick_days, 1);
  assert.equal(out.absence.vacation_days, 0);
  assert.equal(out.absence.unpaid_days, 0);
  assert.equal(out.absence.other_days, 0);
  assert.equal(out.holidays.public_days, 1);
  assert.equal(out.holidays.personal_days, 1);
});

test('#10 tradingAccountPayload: counts object', () => {
  const account = { id: 'a1', currency: 'USD', initial_balance: 1000 };
  const trades = [
    { id: '1', trading_account_id: 'a1', status: 'pending' },
    { id: '2', trading_account_id: 'a1', status: 'open', open_profit_loss: 5 },
    { id: '3', trading_account_id: 'a1', status: 'closed', profit_loss: 50 },
    { id: '4', trading_account_id: 'a1', status: 'cancelled' },
    { id: '5', trading_account_id: 'other', status: 'closed', profit_loss: 999 },
  ];
  const out = tradingAccountPayload(account, [], trades);
  assert.deepEqual(out.counts, { pending: 1, open: 1, closed: 1, cancelled: 1 });
});

test('#12 RR fallbacks: exit magnitude, loss = -planned, never assumed -1', () => {
  // No risk amount, no TP: signed |exit-entry| / |entry-SL|.
  const win = { entry_price: 100, exit_price: 110, stop_loss: 95, profit_loss: 50 };
  const loss = { entry_price: 100, exit_price: 97.5, stop_loss: 95, profit_loss: -25 };
  assert.equal(tradeRiskReward(win), 2);
  assert.equal(tradeRiskReward(loss), -0.5);
  assert.equal(realizedRiskReward(win), 2);
  assert.equal(realizedRiskReward(loss), -0.5);
  // TP present, risk missing: loss is -planned (planned = 2), not -1.
  const plannedLoss = {
    entry_price: 100, exit_price: 95, stop_loss: 95, take_profit: 110, profit_loss: -50,
  };
  assert.equal(realizedRiskReward(plannedLoss), -2);
  // Risk amount still wins when recorded.
  assert.equal(realizedRiskReward({ ...win, risk_amount: 25 }), 2);
  assert.equal(tradeRiskReward({ profit_loss: 10 }), null);
});

test('#12/#13 analytics: average_rr alias/null, drawdown_curve, bucket labels', () => {
  const trades = [
    {
      id: '1', status: 'closed', profit_loss: 100, currency: 'EUR',
      entry_price: 100, exit_price: 110, stop_loss: 95,
      opened_at: '2026-12-07T09:00:00Z', closed_at: '2026-12-07T10:00:00Z',
    },
    {
      id: '2', status: 'closed', profit_loss: -50, currency: 'EUR',
      entry_price: 100, exit_price: 97.5, stop_loss: 95,
      opened_at: '2026-12-08T09:00:00Z', closed_at: '2026-12-08T10:00:00Z',
    },
  ];
  const out = tradeAnalytics(trades, fx(), 'UTC');
  assert.equal(out.average_rr, out.average_risk_reward);
  assert.equal(out.average_rr, 0.75); // (2 + -0.5) / 2 via exit magnitude
  assert.deepEqual(out.drawdown_curve, [
    { date: '2026-12-07', drawdown: 0 },
    { date: '2026-12-08', drawdown: 50 },
  ]);
  assert.equal(out.by_weekday[0].label, 'Mon');
  assert.equal(out.by_weekday[6].label, 'Sun');
  assert.equal(out.by_hour[9].label, '09:00');
  assert.equal(out.by_hour[0].label, '00:00');

  const none = tradeAnalytics([], fx(), 'UTC');
  assert.equal(none.average_rr, null);
  assert.equal(none.average_risk_reward, null);
  assert.deepEqual(none.drawdown_curve, []);
});

test('#16 marketClock: city, local hours, Ubuntu overlap names/is_active', () => {
  // Monday 2026-12-07 14:00 UTC: London (08-17) and New York (08-17
  // EST = 13-22 UTC) are both open.
  const out = marketClock('Europe/Berlin', new Date('2026-12-07T14:00:00Z'));
  const london = out.sessions.find((s) => s.name === 'London');
  assert.equal(london.city, 'London');
  assert.equal(london.open_local, '08:00');
  assert.equal(london.close_local, '17:00');
  assert.equal(out.sessions.find((s) => s.name === 'Sydney').open_local, '07:00');
  assert.deepEqual(out.overlaps.map((o) => o.name),
    ['Sydney / Tokyo', 'Tokyo / London', 'London / New York']);
  assert.equal(out.overlaps[2].is_active, true);
  assert.equal(out.overlaps[0].is_active, false);
});

test('#11 restore-sanitize: cent/standard/ecn/pro keep their type', () => {
  const typeOf = (v) => sanitizeRestoreRow('trading_accounts', { account_type: v }).account_type;
  assert.equal(typeOf('Cent'), 'cent');
  assert.equal(typeOf('Standard'), 'standard');
  assert.equal(typeOf('ECN'), 'ecn');
  assert.equal(typeOf('Pro'), 'prop');
  assert.equal(typeOf('Real'), 'real');
  assert.equal(typeOf('whatever'), 'other');
});

test('api.js guards: #1/#2 admin, #4 calendar, #5 seeds/archived, #6 deleteRows', () => {
  const api = read('../src/api.js');
  // #6 verified deletes, bulk sites expect 0.
  assert.match(api, /unwrap\(query\.select\('id'\)\)/);
  assert.match(api, /if \(expect >= 1 && count === 0\) notFound\(\)/);
  assert.ok((api.match(/\{ expect: 0 \}/g) || []).length >= 7);
  // #5 seed RPC param name + include_archived default true.
  // finance types seed + shopping hierarchy seed (v13.18.1).
  assert.equal((api.match(/\{ p_user_id: ctx\.user\.id \}/g) || []).length, 3);
  assert.doesNotMatch(api, /\{ uid: ctx\.user\.id \}/);
  assert.match(api, /async function typesList[\s\S]{0,200}includeArchivedDefaultTrue\(query\)/);
  assert.match(api, /async function subtypesList[\s\S]{0,200}includeArchivedDefaultTrue\(query\)/);
  // #4 calendar by_category from the month rows.
  assert.match(api, /by_category: categoryBreakdown\(rows, context, fx\)/);
  // #8 budget alert_threshold defaults + overview active-only totals.
  assert.match(api, /alert_threshold: cleanNumber\(body\?\.alert_threshold[^\n]*\?\? 80/);
  assert.match(api, /alert_threshold: budget\.alert_threshold \?\? 80/);
  assert.match(api, /const activePayloads = payloads\.filter\(\(p\) => !p\.archived\)/);
  assert.match(api, /totals: itemKindTotals\(activePayloads\)/);
  // #11 lowercase + widened allowlist.
  assert.match(api, /TRADING_ACCOUNT_TYPES = \['real', 'demo', 'cent', 'standard', 'ecn', 'prop', 'other'\]/);
  assert.match(api, /\.toLowerCase\(\)/);
  // #1 real counts + proportional db estimate + total estimate.
  assert.match(api, /records: hasCounts|records,\n/);
  assert.match(api, /Math\.floor\(\(databaseBytes \* records\) \/ totalRecords\)/);
  assert.match(api, /total_estimate_bytes: dbEstimate === null/);
  assert.doesNotMatch(api, /records: null, trades: null, transactions: null/);
  // #2 backups status from RPC rows.
  assert.match(api, /users_with_backups: storageRows\.length/);
  assert.match(api, /storageRows\.filter\(\(row\) => num\(row\.backup_count\) > 0\)\.length/);
  assert.doesNotMatch(api, /users_with_backups: null/);
  // #17 backupSummary null version + lazy manifest backfill.
  assert.match(api, /app_version: row\.app_version \|\| null/);
  assert.doesNotMatch(api, /app_version: row\.app_version \|\| APP_VERSION/);
  assert.match(api, /enrichBackupSummary/);
  assert.match(api, /manifest\.json/);
});

test('SQL: v12.5 delta in setup/upgrade + standalone, widened check', () => {
  const delta = read('../upgrade-v12.5.sql');
  const setup = read('../setup.sql');
  const upgrade = read('../upgrade.sql');
  for (const sql of [delta, setup, upgrade]) {
    assert.match(sql, /records_count bigint/);
    assert.match(sql, /last_backup_at timestamptz/);
    assert.match(sql, /max\(b\.created_at\)/);
    assert.match(sql, /drop function if exists public\.user_storage_stats\(\)/);
    assert.match(sql, /security definer/);
    assert.match(sql, /is_staff\(\)/);
    assert.match(sql, /'real', 'demo', 'cent', 'standard', 'ecn', 'prop', 'other'/);
  }
  assert.ok(setup.includes(delta), 'setup.sql carries the v12.5 delta');
  assert.ok(upgrade.includes(delta), 'upgrade.sql carries the v12.5 delta');
  // Fresh-install inline check is widened too.
  assert.match(setup, /check \(account_type in \('real', 'demo', 'cent', 'standard', 'ecn', 'prop', 'other'\)\)/);
});
