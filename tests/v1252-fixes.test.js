import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pipMoves, pipValue } from '../src/lib/tradingTools.js';
import {
  backupCountsNeedEnrichment, mergeBackupCounts, dataJsonCounts, findArchiveEntry,
} from '../src/lib/adapter-backup.js';
import { fmtMoney } from '../src/utils.js';
const read = (r) => readFileSync(new URL(r, import.meta.url), 'utf8');

test('pip moves: exact live shape 50-pip = 100 EUR implies 100-pip = 200 EUR, never blank', () => {
  // Live: 50-pip move showed 100 EUR, 100-pip value blank.
  // per-lot 10 (XAUUSD contract 100 x pip 0.1) at 0.2 lots => total 2.
  const pip = pipMoves({ contractSize: 100, pipSize: 0.1, lots: 0.2 });
  assert.equal(pip.perLot, 10);
  assert.equal(pip.total, 2);
  assert.equal(pip.move50, 100);
  assert.equal(pip.move100, 200);
  assert.equal(pip.move100, pip.move50 * 2);
  assert.equal(fmtMoney(pip.move50, 'EUR'), '100.00 EUR');
  assert.equal(fmtMoney(pip.move100, 'EUR'), '200.00 EUR');
});

test('pip moves: persisted string / decimal-comma inputs still compute', () => {
  const pip = pipMoves({ contractSize: '100', pipSize: '0,1', lots: '0,20' });
  assert.equal(pip.move50, 100);
  assert.equal(pip.move100, 200);
  // Zero lots falls back to per-lot, never blank/zero moves.
  const fallback = pipMoves({ contractSize: 100, pipSize: 0.1, lots: 0 });
  assert.equal(fallback.move50, 500);
  assert.equal(fallback.move100, 1000);
  assert.equal(pipValue({ contractSize: 100, pipSize: 0.1, lots: 1 }).total, 10);
  const tools = read('../src/components/TradingTools.jsx');
  assert.match(tools, /pipMoves\(\{ contractSize: effContractSize/);
  assert.match(tools, /value=\{money\(pipMove100, quote\)\}/);
});

test('old backup counts: core present-but-zero beside positive others needs enrichment', () => {
  // Exact live shape: categories etc. recorded, core three are 0.
  const live = {
    accounts: 0, transactions: 0, trades: 0,
    categories: 43, subtypes: 9, transaction_types: 5, work_entries: 13,
  };
  assert.equal(backupCountsNeedEnrichment(live), true);
  assert.equal(backupCountsNeedEnrichment({ categories: 43 }), true); // core missing
  assert.equal(backupCountsNeedEnrichment({ accounts: 0, transactions: 0, trades: 0 }), true);
  assert.equal(backupCountsNeedEnrichment(null), true);
  assert.equal(backupCountsNeedEnrichment({ accounts: 8, transactions: 252, trades: 8 }), false);
});

test('old backup counts: stored zeros never overwrite manifest/data.json positives', () => {
  const row = { accounts: 0, transactions: 0, trades: 0, categories: 43, subtypes: 9 };
  const manifest = { accounts: 8, transactions: 2, trades: 8, categories: 43 };
  const data = { accounts: [{}, {}, {}, {}, {}, {}, {}, {}], transactions: [{}, {}],
    trades: [{}, {}, {}, {}, {}, {}, {}, {}], categories: new Array(43).fill({}) };
  const merged = mergeBackupCounts(manifest, row, dataJsonCounts(data));
  assert.equal(merged.accounts, 8);
  assert.equal(merged.transactions, 2);
  assert.equal(merged.trades, 8);
  assert.equal(merged.categories, 43);
  assert.equal(merged.subtypes, 9);
  // Manifest itself stale-zero core, data.json ground truth wins.
  const merged2 = mergeBackupCounts({ accounts: 0, transactions: 0, trades: 0 }, row,
    dataJsonCounts(data));
  assert.equal(merged2.accounts, 8);
  assert.equal(merged2.trades, 8);
});

test('archive entry lookup tolerates ./ prefix; api uses ground-truth merge + path fallbacks', () => {
  const entries = [{ name: './manifest.json', bytes: new Uint8Array() },
    { name: 'data.json', bytes: new Uint8Array() }];
  assert.ok(findArchiveEntry(entries, 'manifest.json'));
  assert.ok(findArchiveEntry(entries, 'data.json'));
  assert.equal(findArchiveEntry(entries, 'nope.json'), null);
  const api = read('../src/api.js');
  assert.match(api, /mergeBackupCounts\(manifest\.counts, row\.counts, dataCounts\)/);
  assert.match(api, /downloadBackupBlob/);
  assert.match(api, /backupCountsNeedEnrichment/);
});
