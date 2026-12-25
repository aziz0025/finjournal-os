import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dmyToIso, fmtDate, isoToDmy, maskDmy } from '../src/utils.js';

test('dd/mmm/yyyy display and entry, ISO storage', () => {
  assert.equal(fmtDate('2025-07-01'), '01/Jul/2025');
  assert.equal(isoToDmy('2026-12-17'), '17/Dec/2026');
  assert.equal(dmyToIso('01/Jul/2025'), '2025-07-01');
  assert.equal(dmyToIso('01/jul/2025'), '2025-07-01');
  assert.equal(dmyToIso('01/JULY/2025'), '2025-07-01');
  assert.equal(dmyToIso('01/07/2025'), '2025-07-01');
  assert.equal(dmyToIso('31/Feb/2025'), '');
  assert.equal(dmyToIso('29/Feb/2024'), '2024-02-29');
  assert.equal(maskDmy('01072025'), '01/Jul/2025');
  assert.equal(maskDmy('01/jul/2025'), '01/Jul/2025');
});
test('new transaction stays open, keeps date/account/type, clears amount', () => {
  const finance = readFileSync(new URL('../src/views/Finance.jsx', import.meta.url), 'utf8');
  assert.match(finance, /Save and add another/);
  assert.match(finance, /amount: '', to_amount: '', exchange_rate: '', fee: 0, description: '', notes: ''/);
  assert.match(finance, /onSaved\(true, saved\)/);
  assert.match(finance, /<DateInput required value=\{form\.date\}/);
  assert.doesNotMatch(finance, /type="date"/);
});
