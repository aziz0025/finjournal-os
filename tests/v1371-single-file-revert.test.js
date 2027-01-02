import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('v13.14.5 version in every copy', () => {
  assert.equal(APP_VERSION, '15.2.0');
  for (const f of ['src/lib/money.js', 'src/lib/compute.js', 'src/utils.js',
    'package.json', 'package-lock.json',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
    assert.ok(!read(f).includes('13.7.0'), `${f} has no stale version`);
  }
});

test('v13.11.0 statement import is single-file again, no transfer matching', () => {
  assert.equal(existsSync(new URL('../src/lib/statement-match.js', import.meta.url)), false);
  const dialog = read('src/components/StatementImport.jsx');
  assert.ok(!dialog.includes('statement-match'));
  assert.ok(!/\bmultiple\b/.test(dialog), 'file input must not accept several files');
  assert.ok(dialog.includes('type="file"'));
  const finance = read('src/views/Finance.jsx');
  assert.ok(finance.includes('from bank statement'));
  assert.ok(!read('src/styles.css').includes('statement-file-card'));
});

test('v13.11.0 keeps delete all transactions', () => {
  assert.ok(read('src/views/Finance.jsx').includes('DeleteAllTransactions'));
  assert.ok(read('src/components/DeleteAllTransactions.jsx').includes('DELETE'));
  assert.ok(read('src/lib/bulk-delete.js').length > 0);
});
