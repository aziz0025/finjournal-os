/* v14.26.0: commission and swap count in every trading number. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FxContext, SESSION_LABELS, netProfitLoss, sessionLabelAt, tradeAnalytics, tradeResult, tradingAccountPayload,
} from '../src/lib/compute.js';
import { SESSION_NAMES } from '../src/lib/sessions.js';
import { sanitizeRestoreRow } from '../src/lib/restore-sanitize.js';
import { buildCsv } from '../src/utils.js';
import { isSameTrade, readTradeFile, readTrades } from '../src/lib/trade-import.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
/** As mapTrade builds it: profit_loss net, the row's own value gross. */
const trade = (id, gross, commission, swap) => ({
  id, trading_account_id: 'a', instrument: 'XAUUSD', direction: 'buy', order_type: 'buy',
  status: 'closed', currency: 'EUR', entry_price: 1, lot_size: 1, risk_amount: 10,
  gross_profit_loss: gross, commission, swap, profit_loss: netProfitLoss(gross, commission, swap),
  opened_at: `2026-12-0${id}T08:00:00Z`, closed_at: `2026-12-0${id}T10:00:00Z`,
});

test('net result: gross plus signed costs; empty costs change nothing', () => {
  assert.equal(netProfitLoss(150, -2.1, -0.4), 147.5);
  assert.equal(netProfitLoss(32.89, null, null), 32.89);
  assert.equal(netProfitLoss(0.3, -0.1, -0.2), 0);
  assert.equal(netProfitLoss(null, -2, null), null);
  assert.equal(netProfitLoss(-45, null, 1.5), -43.5);
});

test('a small win that costs more than it brought is a loss, everywhere', () => {
  const trades = [trade(1, 100, -4, -1), trade(2, 2, -3, null), trade(3, 50, null, null)];
  assert.equal(tradeResult(trades[1]), 'loss');
  const a = tradeAnalytics(trades, new FxContext('EUR', []), 'UTC');
  assert.equal(a.net_pnl, 144);
  assert.equal(a.wins, 2);
  assert.equal(a.losses, 1);
  assert.equal(a.gross_profit, 145);
  assert.equal(a.gross_loss, -1);
  assert.equal(a.commission_total, -7);
  assert.equal(a.swap_total, -1);
  // The balance uses the same net amount, once.
  assert.equal(tradingAccountPayload({ id: 'a', currency: 'EUR', initial_balance: 1000 }, [], trades).balance, 1144);
});

test('trades CSV: gross, costs and net; total of the net; reads back the same', () => {
  const t = trade(1, 100, -4, -1);
  const csv = buildCsv([{
    instrument: t.instrument, direction: t.direction, entry_price: 1, exit_price: 2, lot_size: 1,
    gross_profit_loss: 100, commission: -4, swap: -1, profit_loss: 95, currency: 'EUR', status: 'closed',
    opened_at: t.opened_at, closed_at: t.closed_at, strategy: '', emotions: '',
  }]);
  assert.match(csv, /Gross profit \/ loss,Commission,Swap,Net profit \/ loss/);
  assert.match(csv, /Total.*,,,,95\.00,EUR/);
  const file = readTradeFile(csv);
  const [row] = readTrades(file, {
    columns: file.columns, zone: 'UTC', order: 'dmy', currency: 'EUR',
  }).trades;
  assert.equal(row.trade.profit_loss, 100);
  assert.equal(row.trade.commission, -4);
  assert.equal(row.trade.swap, -1);
  assert.ok(isSameTrade(row.trade, t), 'found again in the journal');
});

test('stored and sent as gross; a cTrader result is never reduced twice', () => {
  const api = read('src/api.js');
  assert.match(api, /profit_loss: netProfitLoss\(row\.pnl, row\.commission, row\.swap\)/);
  assert.match(api, /pnl: values\.gross_profit_loss,/);
  assert.match(api, /: existing\?\.gross_profit_loss \?\? null/);
  const view = read('src/views/Trading.jsx');
  assert.match(view, /!fromCtrader && <CostFields/);
  assert.match(view, /status === 'closed' && !fromCtrader \?/);
});

test('every session the clock can name is accepted by the app and the table', () => {
  const sql = read('supabase/migrations/0043_v14_26_0_trade_sessions.sql');
  const seen = new Set();
  for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2027, 0, 1); t += 9e5) seen.add(sessionLabelAt(new Date(t)));
  assert.ok(seen.has('Sydney–New York overlap'));
  for (const name of [...seen, ...SESSION_LABELS]) {
    assert.ok(SESSION_LABELS.includes(name), name);
    assert.ok(SESSION_NAMES.includes(name), name);
    assert.equal(sql.split(`'${name}'`).length, 3, `${name} in both checks`);
    assert.equal(sanitizeRestoreRow('trades', { session: name }).session, name);
  }
});
