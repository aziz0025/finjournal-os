import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  sideKey, tradingBalanceEvents, tradingIdOf, transferMovements, withTradingSides,
} from '../src/lib/trading-money.js';
import { countsInTotal, tradeEffectiveDate, tradeStatus } from '../src/lib/compute.js';
import { transferSideAmounts } from '../src/lib/finance-filter.js';
import {
  dayOrder, findDuplicates, parseTradeNumber, parseTradeTime, readTradeFile, readTrades,
} from '../src/lib/trade-import.js';
import { buildCsv } from '../src/utils.js';

const read = (text, options = {}) => {
  const file = readTradeFile(text);
  return { file, ...readTrades(file, {
    columns: file.columns, zone: file.hints.offset || 'Europe/Berlin', order: 'dmy',
    currency: file.hints.currency || 'EUR', ...options,
  }) };
};

test('v14.25 a transfer is a deposit, a withdrawal and its fee', () => {
  const rows = transferMovements([
    { id: 1, from_account_id: 'b', to_trading_account_id: 't', amount: 110, to_amount: 100, fee: 3 },
    { id: 2, from_trading_account_id: 't', to_account_id: 'b', amount: 50, fee: 2 },
    { id: 3, from_account_id: 'b', to_account_id: 'c', amount: 9 },
  ]);
  assert.deepEqual(rows.map((r) => [r.kind, r.amount, r.other_key]),
    [['deposit', 100, 'b'], ['withdrawal', 50, 'b'], ['fee', 2, 'b']]);
  const events = tradingBalanceEvents({ id: 't' }, rows, [
    { trading_account_id: 't', status: 'closed', profit_loss: 8, commission: -1, swap: -1, closed_at: '2026-12-01T10:00:00Z' },
    { trading_account_id: 't', status: 'open', open_profit_loss: 99 },
  ], { statusOf: tradeStatus, dateOf: tradeEffectiveDate });
  assert.equal(events.reduce((sum, e) => sum + e.amount, 0), 100 - 50 - 2 + 8);
});

test('v14.25 what counts in the total', () => {
  assert.equal(countsInTotal({ account_type: 'real' }), true);
  assert.equal(countsInTotal({ account_type: 'demo' }), false);
  assert.equal(countsInTotal({ account_type: 'prop', in_total_balance: true }), true);
  assert.equal(countsInTotal({ account_type: 'real', in_total_balance: false }), false);
  const [t] = withTradingSides([{ from_account_id: 'b', to_trading_account_id: 'd', amount: 5 }],
    [{ id: 'd', broker_name: 'X', account_type: 'demo', currency: 'USD' }]);
  assert.equal(t.to_currency, 'USD');
  const sides = transferSideAmounts(t, {});
  assert.equal(sides.fromSelected, true);
  assert.equal(sides.toSelected, false);
  assert.equal(tradingIdOf(sideKey(t, 'to')), 'd');
  assert.equal(tradingIdOf('b'), null);
});

test('v14.25 cTrader history: offset from the header, net result, units', () => {
  const { file, trades, errors } = read(`Symbol,Opening direction,Opening time (UTC+1),Closing time (UTC+1),Entry price,Closing price,Closing Quantity,Net €,Balance €
XAUUSD,Buy,28/12/2026 10:05:11.123,28/12/2026 11:00:00.000,4321.5,4325.1,0.10 Lots,36.10,"10,036.10"
XAUUSD,Buy,xx,28/12/2026 11:00:00.000,4321.5,4325.1,0.10 Lots,36.10,"10,036.10"`);
  assert.equal(file.format, 'ctrader');
  assert.deepEqual(errors.map((e) => e.line), [3]);
  const { trade } = trades[0];
  assert.equal(trade.opened_at, '2026-12-28T09:05:11.000Z');
  assert.deepEqual([trade.lot_size, trade.profit_loss, trade.commission, trade.currency], [0.1, 36.1, null, 'EUR']);
});

test('v14.25 MetaTrader 5 (German CSV) stops at the next section', () => {
  const { trades, errors } = read(`Trade History Report;;;;;;;;;;;;
Positionen;;;;;;;;;;;;
Zeit;Position;Symbol;Typ;Volumen;Preis;S / L;T / P;Zeit;Preis;Kommission;Swap;Gewinn
2026.12.01 10:00:00;1;EURUSD;buy;0,10;1,16500;1,16000;;2026.12.01 12:00:00;1,16600;-0,70;0,00;1 210,00
Orders;;;;;;;;;;;;
2026.12.01 10:00:00;1;EURUSD;buy;0,10 / 0,10;market;;;2026.12.01 10:00:00;filled;;;`, { zone: 'Europe/Athens' });
  assert.equal(errors.length, 0);
  assert.equal(trades.length, 1);
  const { trade } = trades[0];
  assert.deepEqual([trade.entry_price, trade.exit_price, trade.profit_loss, trade.commission, trade.stop_loss, trade.take_profit],
    [1.165, 1.166, 1210, -0.7, 1.16, null]);
  assert.equal(trade.opened_at, '2026-12-01T08:00:00.000Z');
});

test('v14.25 MetaTrader HTML: deposits and unfilled orders are no trades', () => {
  const cells = (list) => `<tr>${list.map((c) => `<td>${c}</td>`).join('')}</tr>`;
  const { trades, money, errors } = read(`<html><table>${cells(['Ticket', 'Open Time', 'Type', 'Size', 'Item', 'Price', 'S / L', 'T / P', 'Close Time', 'Price', 'Commission', 'Taxes', 'Swap', 'Profit'])
  }${cells(['1', '2026.01.02 01:00', 'balance', 'Deposit', '1000'])
  }${cells(['2', '2026.01.02 01:00', 'sell', '1.00', 'eurusd', '1.2', '0', '0', '2026.01.03 01:00', '1.1', '-7', '0', '-1', '10 000.00'])
  }${cells(['3', '2026.01.02 01:00', 'buy limit', '1.00', 'eurusd', '1.1', '0', '0', '2026.01.03 01:00', '1.2', 'cancelled'])}</table></html>`);
  assert.deepEqual([trades.length, money, errors.length], [1, 1, 0]);
  assert.equal(trades[0].trade.profit_loss, 10000);
});

test('v14.25 the own trades CSV can be read back', () => {
  const row = {
    instrument: 'EURUSD', direction: 'sell', entry_price: 1.1, exit_price: 1.09, stop_loss: '', take_profit: '',
    lot_size: 0.5, risk_amount: '', gross_profit_loss: 500, commission: -3, swap: '', profit_loss: 497, currency: 'EUR',
    status: 'closed', order_type: 'sell', strategy: '=SUM', session: 'London',
    opened_at: '2026-11-03T10:00:00+00:00', closed_at: '2026-11-03T12:00:00+00:00', emotions: '', notes: 'a; "b"',
  };
  const { file, trades } = read(buildCsv([row]));
  assert.equal(file.format, 'finjournal');
  const { trade } = trades[0];
  assert.deepEqual([trade.opened_at, trade.closed_at, trade.commission, trade.profit_loss, trade.notes, trade.strategy],
    ['2026-11-03T10:00:00.000Z', '2026-11-03T12:00:00.000Z', -3, 500, 'a; "b"', '=SUM']);
});

test('v14.25 numbers and dates are never guessed', () => {
  assert.equal(parseTradeNumber('1.234,56', ','), 1234.56);
  assert.equal(parseTradeNumber('(12.5)'), -12.5);
  assert.ok(Number.isNaN(parseTradeNumber('1,5', '.')));
  assert.equal(parseTradeNumber('$1,000.25'), 1000.25);
  assert.deepEqual(dayOrder(['12/30/2026']), { order: 'mdy', certain: true });
  assert.deepEqual(dayOrder(['01/02/2026']), { order: 'dmy', certain: false });
  assert.equal(parseTradeTime('31/02/2026 10:00', { zone: 'UTC' }), false);
  assert.equal(parseTradeTime('12/30/2026 1:05 PM', { zone: 'UTC', order: 'mdy' }).iso, '2026-12-30T13:05:00.000Z');
  assert.equal(parseTradeTime('02 Dec 2026 10:00', { zone: '+2' }).iso, '2026-12-02T08:00:00.000Z');
});

test('v14.25 duplicates: another time zone does not hide one, equal partial closes both count', () => {
  const t = { instrument: 'XAUUSD', direction: 'buy', status: 'closed', lot_size: 0.1, entry_price: 4321.5, exit_price: 4325.1, profit_loss: 36, opened_at: '2026-12-28T09:05:00Z' };
  assert.deepEqual(findDuplicates([t, t], [{ ...t, opened_at: '2026-12-28T11:05:00Z' }]), [true, false]);
  assert.deepEqual(findDuplicates([t], [{ ...t, profit_loss: 37, opened_at: '2026-12-28T11:05:00Z' }]), [false]);
  assert.deepEqual(findDuplicates([t], [{ ...t, direction: 'sell' }]), [false]);
});

test('v14.25 migration, backup order and the backup of work settings', () => {
  const sql = fs.readFileSync('supabase/migrations/0042_v14_25_0_trading_money.sql', 'utf8');
  assert.match(sql, /transfers_one_account_per_side/);
  assert.match(sql, /in_total_balance/);
  const api = fs.readFileSync('src/api.js', 'utf8');
  const list = api.slice(api.indexOf('const BACKUP_COLLECTIONS'));
  assert.ok(list.indexOf("key: 'trading_accounts'") < list.indexOf("key: 'transfers'"));
  assert.match(api, /if \(table === 'work_settings'\) \{\s+const query/);
});
