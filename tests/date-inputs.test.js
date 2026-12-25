import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fmtBytes } from '../src/utils.js';

const read = (rel) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');
const ui = read('components/ui.jsx');
const css = read('styles.css');

test('custom touch date/month/time pickers replace native pickers', () => {
  assert.match(ui, /export function DateInput/);
  assert.match(ui, /export function MonthPicker/);
  assert.match(ui, /export function DateTimeInput/);
  assert.match(ui, /export function TimeInput/);
  assert.match(ui, /createPortal/);
  assert.match(ui, /picker-backdrop/);
  assert.doesNotMatch(ui, /showPicker|type="date"|type="month"|type="datetime-local"|type="time"/);
  // Editing text is not wiped by the controlled value.
  assert.match(ui, /editingRef/);
  assert.match(ui, /if \(!editingRef\.current\) setText\(isoToDmy\(value\)\)/);
  // Calendar: Mon-first, month/year jump, Today/Clear, min/max, Esc.
  // Weekday names come from the UI locale, Monday first.
  assert.match(ui, /localeWeekdayNames/);
  assert.match(ui, /weekday: 'short'/);
  assert.match(ui, /aria-label="Month"/);
  assert.match(ui, /aria-label="Year"/);
  assert.match(ui, />Today</);
  assert.match(ui, />Clear</);
  assert.match(ui, /Escape/);
  // Month popover: year stepper, This month, Clear only when not
  // required and no placeholder (All time) option replaces it.
  assert.match(ui, /Previous year/);
  assert.match(ui, /This month/);
  assert.match(ui, /\{!required && !placeholder && \(/);
  assert.match(ui, /\{placeholder && !required && \(/);
  // Bottom sheet + 44px targets + 16px text, no transparent month hack.
  assert.match(css, /\.picker-popover\{left:0!important;right:0!important;top:auto!important;bottom:0!important/);
  assert.match(css, /\.picker-day\{min-height:44px/);
  assert.match(css, /\.date-input>input\[type="text"\]\{[^}]*font-size:16px/);
  assert.doesNotMatch(css, /month-picker input\[type="month"\]/);
});

test('no bare native date/time inputs anywhere in src views/components', () => {
  const dirs = ['views', 'components'];
  for (const dir of dirs) {
    for (const file of readdirSync(new URL(`../src/${dir}`, import.meta.url))) {
      if (!file.endsWith('.jsx')) continue;
      const src = read(`${dir}/${file}`);
      assert.doesNotMatch(src, /type="(date|month|time|datetime-local)"/, `${dir}/${file}`);
    }
  }
  assert.match(read('components/TradingAccounts.jsx'), /<DateInput required disabled=\{busy\} value=\{form\.date\}/);
  assert.match(read('views/Reports.jsx'), /<DateInput value=\{start\} max=\{end/);
  assert.match(read('views/Settings.jsx'), /<DateInput required value=\{form\.date\}/);
  assert.match(read('views/Budgets.jsx'), /<DateInput required value=\{form\.start_date/);
  assert.match(read('views/Planning.jsx'), /<DateInput required value=\{form\.end_date/);
  assert.match(read('views/WorkHours.jsx'), /<TimeInput required=\{isWork\} value=\{form\.start_time/);
  assert.equal((read('views/Trading.jsx').match(/<DateTimeInput/g) || []).length, 4);
});

test('fmtBytes null is an em dash, zero is zero', () => {
  assert.equal(fmtBytes(null), '—');
  assert.equal(fmtBytes(undefined), '—');
  assert.equal(fmtBytes(''), '—');
  assert.equal(fmtBytes(0), '0 B');
});

test('shared bug fixes are present', () => {
  const finance = read('views/Finance.jsx');
  assert.match(finance, /normalizeBreakdown\(calendar\?\.by_category\)/);
  assert.match(finance, /name="save-action" value="close"/);
  assert.match(finance, /name="save-action" value="another"/);
  assert.match(finance, /submitter\?\.value === 'another'/);
  const types = read('financeTypes.js');
  assert.match(types, /\/finance\/types\?include_archived=true/);
  assert.match(types, /\/finance\/subtypes\?include_archived=true/);
  const manager = read('components/TypesManager.jsx');
  assert.match(manager, /archivedSubs/);
  assert.match(manager, /archivedCats/);
  assert.match(manager, /Optimistic removal/);
  const admin = read('views/Admin.jsx');
  assert.match(admin, /module-toggle-grid/);
  assert.match(admin, /refreshKey=\{systemRefresh\}/);
  assert.match(css, /\.module-toggle-grid\{/);
  const analytics = read('components/TradingAnalytics.jsx');
  assert.match(analytics, /rrRows\.every\(\(r\) => !\(r\.count > 0\)\)/);
  assert.match(analytics, /Math\.sign\(pnl\) \* Math\.abs/);
  assert.match(analytics, /average_rr \?\? extra\.averageRr/);
  assert.match(analytics, /derive drawdown from the equity curve/);
  const tools = read('components/TradingTools.jsx');
  assert.match(tools, /positiveOr\(planOverride\.contractSize/);
  assert.match(tools, /await onPlannedSaved\?\.\(\)/);
  const backup = read('components/MyBackup.jsx');
  assert.match(backup, /Number\(v\) > 0/);
  assert.match(backup, /Contents not recorded/);
  assert.match(backup, /Not recorded/);
  const accounts = read('components/TradingAccounts.jsx');
  assert.match(accounts, /t\.toLowerCase\(\) === String\(item\?\.account_type/);
  const panel = read('components/SystemPanel.jsx');
  assert.match(panel, /of total/);
  assert.match(panel, /localNum\(users\.pending\)/);
});
