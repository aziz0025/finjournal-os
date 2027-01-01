import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  accountBankId, accountBankMismatch, buildImportPayload,
  buildTransferImportPayload, detectRobotCsv, markDuplicatesByMappedAccount,
  markTransferDuplicates, parseRobotCsv, parseStatementCsv,
  parseStatementDate, robotBankGroups, suggestAccountForBank,
} from '../src/lib/statement-import.js';
import { APP_VERSION } from '../src/utils.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('v13.14.5 version in every copy', () => {
  assert.equal(APP_VERSION, '15.0.2');
  for (const f of ['src/lib/money.js', 'src/lib/compute.js', 'src/utils.js',
    'package.json', 'package-lock.json',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
    assert.ok(!read(f).includes('13.7.1'), `${f} has no stale version`);
  }
});

test('parseStatementDate accepts dd/mmm/yyyy and friends', () => {
  assert.equal(parseStatementDate('23/Jul/2025'), '2025-07-23');
  assert.equal(parseStatementDate('23-Jul-2025'), '2025-07-23');
  assert.equal(parseStatementDate('23.Jul.2025'), '2025-07-23');
  assert.equal(parseStatementDate('3/Jul/2025'), '2025-07-03');
  assert.equal(parseStatementDate('03/Dec/2025'), '2025-12-03');
  assert.equal(parseStatementDate('Jul/23/2025'), '2025-07-23');
  assert.equal(parseStatementDate('23/Jul/25'), '2025-07-23');
  assert.equal(parseStatementDate('23/Xyz/2025'), null);
  assert.equal(parseStatementDate('31/Feb/2025'), null);
  // Existing formats unchanged.
  assert.equal(parseStatementDate('23.07.2025'), '2025-07-23');
  assert.equal(parseStatementDate('2025-07-23'), '2025-07-23');
});

// Anonymized robot output: semicolon-delimited, UTF-8 BOM,
// dd/mmm/yyyy dates, mixed banks in one file.
const ROBOT_TX = '﻿' + [
  'date;date_iso;bank;account;amount;signed_amount;currency;direction;type;subtype;category;description;source_file',
  '23/Jul/2025;2025-07-23;Revolut;Revolut …5448;45.67;-45.67;EUR;Payment;Expenses;Needed;Groceries;Example Market;revolut-statement.csv',
  '24/Jul/2025;2025-07-24;Revolut;Revolut …5448;2500.00;2500.00;EUR;Receive;Income;Fixed;Salary;Example Employer Salary;revolut-statement.csv',
  '25/Jul/2025;2025-07-25;N26;N26;850.00;-850.00;EUR;Payment;Expenses;Needed;Housing;Example Rent;n26-statement.pdf',
  '26/Jul/2025;2025-07-26;VR Bank;VR Bank …1234;100.00;-100.00;EUR;Payment;Saving;Fixed;Savings;Example Savings Plan;vrbank-statement.pdf',
  '27/Jul/2025;2025-07-27;VR Bank;VR Bank …1234;50.00;50.00;EUR;Receive;Debt;Debt I Owe;Loan;Example Loan Received;vrbank-statement.pdf',
].join('\n');

test('robot transactions.csv: detected by header, no date errors, per-bank rows', () => {
  assert.equal(detectRobotCsv(ROBOT_TX).kind, 'transactions');
  // Even with a wrong manually selected bank, the robot signature wins.
  const parsed = parseStatementCsv(ROBOT_TX, { bank: 'n26' });
  assert.equal(parsed.robot.kind, 'transactions');
  assert.equal(parsed.errors.length, 0, 'valid robot file has no row errors');
  assert.equal(parsed.rows.length, 5);
  assert.deepEqual(parsed.rows.map((r) => [r.bankId, r.date, r.signedCents, r.direction]), [
    ['revolut', '2025-07-23', -4567, 'payment'],
    ['revolut', '2025-07-24', 250000, 'receive'],
    ['n26', '2025-07-25', -85000, 'payment'],
    ['vrbank', '2025-07-26', -10000, 'payment'],
    ['vrbank', '2025-07-27', 5000, 'receive'],
  ]);
  assert.equal(parsed.rows[0].bankLabel, 'Revolut');
  assert.equal(parsed.rows[0].accountHint, 'Revolut …5448');
  assert.deepEqual(parsed.rows[0].classification,
    { typeName: 'Expenses', subtypeName: 'Needed', categoryName: 'Groceries' });
  assert.equal(parsed.rows[3].typeName, 'Saving');
  assert.equal(parsed.rows[4].subtypeName, 'Debt I Owe');
  const groups = robotBankGroups(parsed.rows.map((r) => ({ ...r, include: true })));
  assert.deepEqual(groups.map((g) => [g.bankId, g.count]),
    [['revolut', 2], ['n26', 1], ['vrbank', 2]]);
});

test('robot transactions.csv: mismatch rows are errors, never guessed', () => {
  const bad = [
    'date;date_iso;bank;account;amount;signed_amount;currency;direction;type;subtype;category;description;source_file',
    // date vs date_iso disagree
    '23/Jul/2025;2025-07-24;Revolut;Revolut …5448;10.00;-10.00;EUR;Payment;Expenses;Needed;Groceries;Bad Date;x.csv',
    // amount abs vs signed_amount disagree
    '23/Jul/2025;2025-07-23;Revolut;Revolut …5448;11.00;-10.00;EUR;Payment;Expenses;Needed;Groceries;Bad Amount;x.csv',
    // direction vs sign disagree
    '23/Jul/2025;2025-07-23;N26;N26;10.00;-10.00;EUR;Receive;Income;Variable;Other Income;Bad Direction;x.csv',
    // unknown bank
    '23/Jul/2025;2025-07-23;Other Bank;Other;10.00;-10.00;EUR;Payment;Expenses;Needed;Groceries;Bad Bank;x.csv',
    // the one good row still parses
    '23/Jul/2025;2025-07-23;N26;N26;10.00;-10.00;EUR;Payment;Expenses;Needed;Groceries;Good Row;x.csv',
  ].join('\n');
  const parsed = parseRobotCsv(bad);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].description, 'Good Row');
  assert.equal(parsed.errors.length, 4);
  assert.match(parsed.errors[0].message, /disagree/);
  assert.match(parsed.errors[1].message, /disagree/);
  assert.match(parsed.errors[2].message, /Direction/);
  assert.match(parsed.errors[3].message, /not VR Bank, Revolut or N26/);
});

const ROBOT_TRANSFERS = '﻿' + [
  'date;date_iso;to_date;to_date_iso;from_bank;from_account;to_bank;to_account;amount;currency;description;confidence;reason;source_files',
  '23/Jul/2025;2025-07-23;24/Jul/2025;2025-07-24;VR Bank;VR Bank …1234;Revolut;Revolut …5448;500.00;EUR;Own account top up;high;amount and date match;vr.pdf + revolut.csv',
  '25/Jul/2025;2025-07-25;25/Jul/2025;2025-07-25;Revolut;Revolut …5448;N26;N26;200.00;EUR;Own account move;medium;same amount;revolut.csv + n26.pdf',
].join('\n');

test('robot transfers.csv: parsed with from/to banks, hints, confidence', () => {
  assert.equal(detectRobotCsv(ROBOT_TRANSFERS).kind, 'transfers');
  const parsed = parseStatementCsv(ROBOT_TRANSFERS);
  assert.equal(parsed.robot.kind, 'transfers');
  assert.equal(parsed.errors.length, 0);
  assert.deepEqual(parsed.rows.map((r) => [
    r.fromBankId, r.toBankId, r.date, r.toDate, r.amountCents,
  ]), [
    ['vrbank', 'revolut', '2025-07-23', '2025-07-24', 50000],
    ['revolut', 'n26', '2025-07-25', '2025-07-25', 20000],
  ]);
  assert.equal(parsed.rows[0].fromAccountHint, 'VR Bank …1234');
  assert.equal(parsed.rows[0].confidence, 'high');
  const payload = buildTransferImportPayload(parsed.rows[0], {
    fromAccount: { id: 3 }, toAccount: { id: 1 }, fileName: 'transfers.csv',
  });
  assert.deepEqual(
    Object.keys(payload).sort(),
    ['amount', 'category_id', 'date', 'description', 'exchange_rate', 'fee',
      'from_account_id', 'notes', 'to_account_id', 'to_amount'].sort());
  assert.equal(payload.from_account_id, 3);
  assert.equal(payload.to_account_id, 1);
  assert.equal(payload.category_id, null);
  assert.equal(payload.amount, 500);
  assert.equal(payload.fee, 0);
  assert.equal(payload.date, '2025-07-23');
  assert.equal(payload.to_amount, null);
  assert.equal(payload.exchange_rate, null);
  assert.match(payload.notes, /FinJournal Bank Tool \(transfers\.csv\)/);
});

test('bank-account matching: auto-suggest and wrong-bank block helpers', () => {
  const accounts = [
    { id: 1, name: 'Revolut', currency: 'EUR', notes: '' },
    { id: 2, name: 'N26', currency: 'EUR', notes: '' },
    { id: 3, name: 'VR Bank Giro', currency: 'EUR', notes: '' },
    { id: 4, name: 'Cash', currency: 'EUR', notes: '' },
  ];
  assert.equal(suggestAccountForBank(accounts, 'revolut', 'Revolut …5448').id, 1);
  assert.equal(suggestAccountForBank(accounts, 'n26', 'N26').id, 2);
  assert.equal(suggestAccountForBank(accounts, 'vrbank', 'VR Bank …1234').id, 3);
  assert.equal(accountBankId({ name: 'Volksbank Beispiel' }), 'vrbank');
  assert.equal(accountBankId({ name: 'Raiffeisenbank' }), 'vrbank');
  assert.equal(accountBankId({ name: 'Cash' }), null);
  // The reported bug: Revolut rows mapped to the N26 account blocks.
  assert.equal(accountBankMismatch(accounts[1], 'revolut'), 'n26');
  assert.equal(accountBankMismatch(accounts[0], 'n26'), 'revolut');
  assert.equal(accountBankMismatch(accounts[0], 'revolut'), null);
  assert.equal(accountBankMismatch(accounts[3], 'revolut'), null,
    'a neutral account name is allowed (user choice)');
  // Last-4 hint narrows between two accounts of the same bank.
  const twoRevolut = [
    { id: 5, name: 'Revolut', notes: 'card 9999' },
    { id: 6, name: 'Revolut Savings', notes: 'account …5448' },
  ];
  assert.equal(suggestAccountForBank(twoRevolut, 'revolut', 'Revolut …5448').id, 6);
  assert.equal(suggestAccountForBank(twoRevolut, 'revolut', ''), null,
    'ambiguous same-bank accounts are left for the user to choose');
  assert.equal(suggestAccountForBank(accounts, 'revolut', 'Revolut …0000').id, 1);
});

test('robot dedupe is per mapped account, transfers dedupe vs existing', () => {
  const parsed = parseRobotCsv(ROBOT_TX);
  const mapping = { revolut: 1, n26: 2, vrbank: 3 };
  const existingByAccount = {
    1: [{ // same Revolut grocery row already in the Revolut account
      account_id: 1, date: '2025-07-23', amount: 45.67,
      direction: 'payment', description: 'Example Market',
    }],
    2: [{ // same description/date/amount but in N26: must NOT dedupe Revolut
      account_id: 2, date: '2025-07-23', amount: 45.67,
      direction: 'payment', description: 'Example Market',
    }],
    3: [],
  };
  const marked = markDuplicatesByMappedAccount(parsed.rows, existingByAccount, mapping);
  assert.equal(marked[0].duplicate, 'existing');
  assert.equal(marked[0].include, false);
  assert.equal(marked[1].duplicate, null);
  assert.equal(marked[2].duplicate, null);

  const transfers = parseRobotCsv(ROBOT_TRANSFERS).rows.map((r, i) => ({
    ...r,
    fromAccountId: [3, 1][i],
    toAccountId: [1, 2][i],
  }));
  const markedT = markTransferDuplicates(transfers, [{
    from_account_id: 3, to_account_id: 1, date: '2025-07-23',
    amount: 500, description: 'Own account top up',
  }]);
  assert.equal(markedT[0].duplicate, 'existing');
  assert.equal(markedT[0].include, false);
  assert.equal(markedT[1].duplicate, null);
  assert.equal(markedT[1].include, true);
});

test('robot transaction payload goes to the mapped account with robot note', () => {
  const row = parseRobotCsv(ROBOT_TX).rows[0];
  const payload = buildImportPayload(row, {
    account: { id: 1, currency: 'EUR' }, bank: row.bankId,
    fileName: 'transactions.csv', typeId: 2, subtypeId: 3,
    categoryId: 4, typeKey: 'expenses',
  });
  assert.equal(payload.account_id, 1);
  assert.equal(payload.direction, 'payment');
  assert.equal(payload.amount, 45.67);
  assert.equal(payload.date, '2025-07-23');
  assert.match(payload.notes, /FinJournal Bank Tool \(transactions\.csv\)/);
  assert.match(payload.notes, /Revolut/);
});

test('generic statement CSV with dd/mmm/yyyy dates also parses', () => {
  const csv = 'Date;Description;Amount\n23/Jul/2025;Example Market;-45,67\n';
  const parsed = parseStatementCsv(csv);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.rows[0].date, '2025-07-23');
  assert.equal(parsed.rows[0].signedCents, -4567);
});

test('UI wiring: per-bank mapping, block, Bank column, transfers import', () => {
  const ui = read('src/components/StatementImport.jsx');
  assert.match(ui, /FinJournal Bank Tool file detected/);
  assert.match(ui, /Account for each bank/);
  assert.match(ui, /suggestAccountForBank/);
  assert.match(ui, /accountBankMismatch/);
  assert.match(ui, /Import is blocked/);
  assert.match(ui, /import is blocked/);
  assert.match(ui, /every included bank is mapped|every\s+included bank/);
  assert.match(ui, /<th>Bank<\/th>/, 'preview shows a Bank column in robot mode');
  assert.match(ui, /api\('\/transfers'/, 'transfers import via POST /transfers');
  assert.match(ui, /markDuplicatesByMappedAccount/);
  assert.match(ui, /markTransferDuplicates/);
  assert.match(ui, /resolveClassification/);
  assert.match(ui, /typeName/, 'classification resolved from robot names');
  assert.ok(!/\bmultiple\b/.test(ui), 'still one file at a time');
  const styles = read('src/styles.css');
  assert.match(styles, /statement-bank-group/);
});
