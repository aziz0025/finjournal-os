import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const finance = readFileSync(new URL('../src/views/Finance.jsx', import.meta.url), 'utf8');
const api = readFileSync(new URL('../src/api.js', import.meta.url), 'utf8');
test('Transfer is a Type in Add transaction with from/to fields', () => {
  assert.match(finance, /const txTypes = hierarchy\.types;/);
  assert.doesNotMatch(finance, /Use the Transfers tab/);
  assert.match(finance, /transferMode \? transferFields/);
  assert.match(finance, /label="From account"/);
  assert.match(finance, /label="To account"/);
  assert.match(finance, /Amount received/);
  assert.match(finance, /label=\{`Fee/);
  // New entries go to the table matching the chosen Type; edits keep
  // the original record's endpoint and convert (v13.7.5).
  assert.match(finance, /: \(transferMode \? 'transfers' : kind\);/);
  assert.match(finance, /convert_to: transferMode \? 'transfer' : 'transaction'/);
  assert.match(finance, /Transfer saved\. Add the next one\./);
  assert.match(finance, /amount: '', to_amount: '', exchange_rate: '', fee: 0, description: '', notes: ''/);
});
test('transfers appear in transactions list and edit as transfer', () => {
  assert.match(finance, /__transfer: true/);
  assert.match(finance, /editingTransfer/);
  assert.match(api, /notes: row\.notes \?\? row\.note/);
});
