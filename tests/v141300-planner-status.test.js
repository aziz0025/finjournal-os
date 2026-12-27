/* v14.13.0 — a plan can be saved as a pending, open or closed order. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { plannedExit, plannedPnl, plannedTradeError } from '../src/lib/plannedTrade.js';

const plan = { entry: '3646.96', lots: 0.02, contractSize: 100 };

test('the exit follows how the trade closed', () => {
  const levels = { takeProfit: '3627.27', stopLoss: '3649.52' };
  assert.equal(plannedExit('take_profit', levels), '3627.27');
  assert.equal(plannedExit('stop_loss', levels), '3649.52');
  assert.equal(plannedExit('manual_close', levels), '');
  assert.equal(plannedExit('take_profit', { takeProfit: '' }), '');
});

test('profit and loss have the right sign for buy and sell', () => {
  assert.equal(plannedPnl({ ...plan, exit: '3627.27', direction: 'sell' }).toFixed(2), '39.38');
  assert.equal(plannedPnl({ ...plan, exit: '3649.52', direction: 'sell' }).toFixed(2), '-5.12');
  assert.equal(plannedPnl({ ...plan, exit: '3627.27', direction: 'buy' }).toFixed(2), '-39.38');
  assert.equal(plannedPnl({ ...plan, exit: '', direction: 'sell' }), null);
});

test('an incomplete open or closed order is not saved', () => {
  const at = new Date('2026-12-27T10:00:00Z');
  const later = new Date('2026-12-27T12:00:00Z');
  const closed = { status: 'closed', openedAt: at, closedAt: later, exit: '3627.27', pnl: '-5' };
  assert.equal(plannedTradeError({ status: 'pending' }), '');
  assert.equal(plannedTradeError({ status: 'open', openedAt: at }), '');
  assert.notEqual(plannedTradeError({ status: 'open', openedAt: null }), '');
  assert.equal(plannedTradeError(closed), '');
  assert.equal(plannedTradeError({ ...closed, pnl: 0 }), '');
  for (const bad of [{ closedAt: null }, { openedAt: later, closedAt: at }, { exit: '' }, { pnl: '' }]) {
    assert.notEqual(plannedTradeError({ ...closed, ...bad }), '');
  }
});
