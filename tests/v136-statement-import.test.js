import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  bankLabel, buildImportPayload, decodeStatementBytes, detectBank,
  guessClassification, importStatementRows, markDuplicates,
  parseAmountToCents, parseStatementCsv, parseStatementDate,
  parseStatementLines, reconcile,
} from '../src/lib/statement-import.js';
import { extractPdfLinesWith } from '../src/lib/statement-pdf.js';
import { APP_VERSION } from '../src/utils.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('v13.14.5 version in every copy, pdf.js dependency declared', () => {
  assert.equal(APP_VERSION, '15.1.0');
  for (const f of ['src/lib/money.js', 'src/lib/compute.js', 'src/utils.js',
    'package.json', 'package-lock.json',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
    assert.ok(!read(f).includes('13.5.0'), `${f} has no stale version`);
  }
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.dependencies['pdfjs-dist'], 'pdfjs-dist dependency');
});

test('strict amount parser: German/English/Soll/Haben exact cents', () => {
  const ok = [
    ['1.234,56', 123456], ['-45,67', -4567], ['45,67-', -4567],
    ['45,67+', 4567], ['45,67 S', -4567], ['S 45,67', -4567],
    ['2.500,00 H', 250000], ['1,234.56', 123456], ['-45.67', -4567],
    ['1234,56', 123456], ['0,01', 1], ['1.234.567,89', 123456789],
    ['(45,67)', -4567], ['45,67 EUR', 4567], ['€45.67', 4567],
    ['1 234,56', 123456], ['45', 4500],
  ];
  for (const [raw, cents] of ok) {
    assert.equal(parseAmountToCents(raw).cents, cents, raw);
  }
  assert.equal(parseAmountToCents('45,67').explicitSign, false);
  assert.equal(parseAmountToCents('45,67 S').explicitSign, true);
  for (const raw of ['1.234', '1,234', '12.34,56', '1.234,567',
    '45,67 EUR S H', '-45,67 H', 'abc', '', '1.2.3,45', '45,678']) {
    assert.ok(parseAmountToCents(raw).error, `${raw} must be rejected`);
  }
});

test('statement dates: German formats and month names, invalid rejected', () => {
  assert.equal(parseStatementDate('02.01.2025'), '2025-01-02');
  assert.equal(parseStatementDate('02/01/2025'), '2025-01-02');
  assert.equal(parseStatementDate('2025-01-02 10:11:12'), '2025-01-02');
  assert.equal(parseStatementDate('02. Jan 2025'), '2025-01-02');
  assert.equal(parseStatementDate('2. Mär 2025'), '2025-03-02');
  assert.equal(parseStatementDate('2 Jan 2025'), '2025-01-02');
  assert.equal(parseStatementDate('Jan 2, 2025'), '2025-01-02');
  assert.equal(parseStatementDate('31.12.', {
    periodStart: '2024-12-01', periodEnd: '2025-01-31',
  }), '2024-12-31');
  assert.equal(parseStatementDate('02.01.'), null, 'no year, no guess');
  assert.equal(parseStatementDate('31.02.2025'), null);
  assert.equal(parseStatementDate('2025-13-01'), null);
});

const VR_CSV = [
  '"Bezeichnung Auftragskonto";"IBAN Auftragskonto";"Buchungstag";"Valutadatum";"Name Zahlungsbeteiligter";"Buchungstext";"Verwendungszweck";"Betrag";"Waehrung";"Saldo nach Buchung"',
  '"Girokonto";"DE001234";"02.01.2025";"02.01.2025";"REWE Markt GmbH";"Lastschrift";"Einkauf";"-45,67";"EUR";"1.188,89"',
  '"Girokonto";"DE001234";"03.01.2025";"03.01.2025";"Arbeitgeber GmbH";"Gutschrift";"Gehalt Januar";"2.500,00";"EUR";"3.688,89"',
  '"Girokonto";"DE001234";"05.01.2025";"05.01.2025";"Vermieter";"Dauerauftrag";"Miete Januar";"-850,00";"EUR";"2.838,89"',
].join('\n');

test('VR Bank CSV: semicolon, German amounts, derived balances reconcile', () => {
  const parsed = parseStatementCsv(VR_CSV);
  assert.equal(parsed.bank, 'vrbank');
  assert.equal(parsed.errors.length, 0);
  assert.deepEqual(parsed.rows.map((r) => [r.date, r.signedCents]), [
    ['2025-01-02', -4567], ['2025-01-03', 250000], ['2025-01-05', -85000],
  ]);
  assert.match(parsed.rows[0].description, /REWE Markt GmbH/);
  assert.equal(parsed.openingCents, 123456);
  assert.equal(parsed.closingCents, 283889);
  assert.equal(parsed.currency, 'EUR');
  const recon = reconcile(parsed.rows, parsed.openingCents, parsed.closingCents);
  assert.equal(recon.matches, true);
  assert.equal(recon.differenceCents, 0);
});

test('N26 CSV: Empfänger/Verwendungszweck, dot and comma amounts', () => {
  const csv = [
    'Datum,Empfänger,Kontonummer,Transaktionstyp,Verwendungszweck,Betrag (EUR)',
    '2025-01-02,REWE Markt,,Lastschrift,Einkauf,-45.67',
    '2025-01-03,Arbeitgeber GmbH,,Gutschrift,Gehalt Januar,2500.00',
  ].join('\n');
  const parsed = parseStatementCsv(csv);
  assert.equal(parsed.bank, 'n26');
  assert.deepEqual(parsed.rows.map((r) => r.signedCents), [-4567, 250000]);
  assert.equal(parsed.rows[0].description, 'REWE Markt — Einkauf');
  assert.equal(parsed.currency, 'EUR');

  const german = [
    'Datum;Empfänger;Verwendungszweck;Betrag',
    '02.01.2025;REWE Markt;Einkauf;-45,67',
    '03.01.2025;Arbeitgeber;Gehalt;2.500,00',
  ].join('\n');
  const parsedDe = parseStatementCsv(german, { bank: 'n26' });
  assert.deepEqual(parsedDe.rows.map((r) => r.signedCents), [-4567, 250000]);
});

test('Revolut CSV: completed date, fee on top, pending excluded', () => {
  const csv = [
    'Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance',
    'CARD_PAYMENT,Current,2025-01-01 23:00:00,2025-01-02 10:00:01,REWE Markt,-45.67,0.00,EUR,COMPLETED,954.33',
    'EXCHANGE,Current,2025-01-03 09:00:00,2025-01-03 09:00:01,Exchanged to EUR,-100.00,1.00,EUR,COMPLETED,853.33',
    // A real pending row has no Completed Date and no Balance yet;
    // it is excluded as pending, not misreported as a date error.
    'CARD_PAYMENT,Current,2025-01-04 09:00:00,,Pending shop,-9.99,0.00,EUR,PENDING,',
  ].join('\n');
  const parsed = parseStatementCsv(csv);
  assert.equal(parsed.bank, 'revolut');
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].date, '2025-01-02', 'completed, not started');
  assert.equal(parsed.rows[1].signedCents, -10100, 'amount minus fee');
  assert.equal(parsed.rows[1].feeCents, 100);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.excluded.length, 1);
  assert.match(parsed.excluded[0].message, /PENDING/);
  assert.equal(parsed.openingCents, 100000);
  assert.equal(parsed.closingCents, 85333);
  assert.equal(reconcile(parsed.rows, parsed.openingCents,
    parsed.closingCents).matches, true);
});

test('generic CSV: Soll/Haben columns, quoted amounts, tab delimiter', () => {
  const csv = [
    'Datum;Beschreibung;Soll;Haben',
    '02.01.2025;REWE Markt;45,67;',
    '03.01.2025;Gehalt;;2.500,00',
  ].join('\n');
  const parsed = parseStatementCsv(csv);
  assert.deepEqual(parsed.rows.map((r) => r.signedCents), [-4567, 250000]);

  const english = 'Date,Description,Amount,Balance\n'
    + '2025-01-02,"Shop, central","-1,234.56","8,765.44"\n';
  const parsedEn = parseStatementCsv(english);
  assert.equal(parsedEn.rows[0].signedCents, -123456);
  assert.equal(parsedEn.rows[0].description, 'Shop, central');
  assert.equal(parsedEn.closingCents, 876544);

  const tab = 'Datum\tBeschreibung\tBetrag\n02.01.2025\tREWE\t-45,67\n';
  assert.equal(parseStatementCsv(tab).rows[0].signedCents, -4567);
});

test('ambiguous CSV rows are errors, never guessed amounts', () => {
  const csv = [
    'Datum;Beschreibung;Betrag',
    '02.01.2025;Unklar;1.234',
    '03.01.2025;REWE Markt;-45,67',
    '04.01.2025;Null;0,00',
  ].join('\n');
  const parsed = parseStatementCsv(csv);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].signedCents, -4567);
  assert.equal(parsed.errors.length, 2);
  assert.match(parsed.errors[0].message, /ambiguous/);

  const both = 'Datum;Beschreibung;Soll;Haben\n02.01.2025;X;10,00;10,00\n';
  const parsedBoth = parseStatementCsv(both);
  assert.equal(parsedBoth.rows.length, 0);
  assert.match(parsedBoth.errors[0].message, /Both/);
});

test('Windows-1252 CSV bytes decode German text exactly', () => {
  const text = 'Datum;Empfänger;Verwendungszweck;Betrag\n'
    + '02.01.2025;Müller GmbH;Überweisung;-45,67\n';
  const bytes = new Uint8Array([...text].map((c) => {
    const code = c.charCodeAt(0);
    return code < 128 ? code : { ü: 0xfc, Ü: 0xdc, ä: 0xe4 }[c];
  }));
  const decoded = decodeStatementBytes(bytes);
  assert.equal(decoded, text);
  const parsed = parseStatementCsv(decoded, { bank: 'n26' });
  assert.match(parsed.rows[0].description, /Müller GmbH/);
  assert.equal(parsed.rows[0].signedCents, -4567);
});

const VR_LINES = [
  'VR Bank Musterstadt Kontoauszug Nr. 1',
  'Auszug vom 31.01.2025 Zeitraum 01.01.2025 bis 31.01.2025',
  'Alter Kontostand 1.234,56 EUR',
  'Buchungstag Wertstellung Vorgang Soll Haben',
  '02.01. 02.01. Lastschrift REWE Markt 45,67-',
  'Einkauf Lebensmittel',
  '03.01. 03.01. Gutschrift Arbeitgeber GmbH 2.500,00 H',
  'Gehalt Januar 2025',
  '05.01. 05.01. Dauerauftrag Vermieter 850,00 S',
  'Miete Januar',
  'Neuer Kontostand 2.838,89 EUR',
];

test('VR Bank PDF lines: dd.mm. dates, trailing minus, S/H, balances', () => {
  const parsed = parseStatementLines(VR_LINES);
  assert.equal(parsed.bank, 'vrbank');
  assert.equal(parsed.errors.length, 0);
  assert.deepEqual(parsed.rows.map((r) => [r.date, r.signedCents]), [
    ['2025-01-02', -4567], ['2025-01-03', 250000], ['2025-01-05', -85000],
  ]);
  assert.match(parsed.rows[0].description, /REWE Markt Einkauf/);
  assert.equal(parsed.openingCents, 123456);
  assert.equal(parsed.closingCents, 283889);
  assert.equal(reconcile(parsed.rows, parsed.openingCents,
    parsed.closingCents).matches, true);
});

test('N26 PDF lines: signed Betrag, Anfangssaldo/Endsaldo', () => {
  const parsed = parseStatementLines([
    'N26 Bank Kontoauszug',
    'Anfangssaldo 1.000,00 €',
    'Datum Beschreibung Betrag',
    '02.01.2025 REWE Markt -45,67 €',
    'Einkauf',
    '03.01.2025 Arbeitgeber GmbH 2.500,00 €',
    'Gehalt Januar',
    'Endsaldo 3.454,33 €',
  ]);
  assert.equal(parsed.bank, 'n26');
  assert.deepEqual(parsed.rows.map((r) => r.signedCents), [-4567, 250000]);
  assert.equal(parsed.openingCents, 100000);
  assert.equal(parsed.closingCents, 345433);
});

test('Revolut PDF lines: Money out/in by column position, balance split', () => {
  const line = (text, items = []) => ({ text, items });
  const parsed = parseStatementLines([
    line('Revolut Account Statement'),
    line('Opening balance €1,000.00'),
    line('Date Description Money out Money in Balance', [
      { str: 'out', x: 300, width: 20 }, { str: 'in', x: 380, width: 15 },
      { str: 'Balance', x: 460, width: 50 },
    ]),
    line('2 Jan 2025 REWE Markt €45.67 €954.33', [
      { str: '€45.67', x: 290, width: 40 }, { str: '€954.33', x: 450, width: 50 },
    ]),
    line('3 Jan 2025 Salary €2,500.00 €3,454.33', [
      { str: '€2,500.00', x: 365, width: 55 }, { str: '€3,454.33', x: 445, width: 60 },
    ]),
    line('Closing balance €3,454.33'),
  ]);
  assert.equal(parsed.bank, 'revolut');
  assert.equal(parsed.errors.length, 0);
  assert.deepEqual(parsed.rows.map((r) => [r.date, r.signedCents, r.balanceCents]), [
    ['2025-01-02', -4567, 95433], ['2025-01-03', 250000, 345433],
  ]);
  assert.equal(reconcile(parsed.rows, parsed.openingCents,
    parsed.closingCents).matches, true);
});

test('unsigned amount without column position is an error, not a guess', () => {
  const parsed = parseStatementLines([
    'Kontoauszug',
    'Buchungstag Wertstellung Vorgang Soll Haben',
    '02.01.2025 02.01.2025 REWE Markt 45,67',
  ], { bank: 'vrbank' });
  assert.equal(parsed.rows.length, 0);
  assert.match(parsed.errors[0].message, /no sign/);

  const twoAmounts = parseStatementLines([
    '02.01.2025 Shop 10,00 EUR 20,00 EUR',
  ], { bank: 'generic' });
  assert.equal(twoAmounts.rows.length, 0);
  assert.match(twoAmounts.errors[0].message, /More than one amount/);
});

function makePdf(lines) {
  const esc = (s) => s.replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const content = lines.map(([x, y, t]) =>
    `BT /F1 10 Tf ${x} ${y} Td (${esc(t)}) Tj ET`).join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R '
      + '/Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica '
      + '/Encoding /WinAnsiEncoding >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
    + offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\n`
    + `startxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

test('real text-layer PDF via pdf.js: Soll/Haben columns decide the sign', async () => {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const bytes = makePdf([
    [40, 800, 'VR Bank Musterstadt Kontoauszug Nr. 1'],
    [40, 780, 'Auszug vom 31.01.2025 Zeitraum 01.01.2025 bis 31.01.2025'],
    [40, 760, 'Alter Kontostand 1.234,56 EUR'],
    [40, 740, 'Buchungstag Wertstellung Vorgang'],
    [400, 740, 'Soll'], [480, 740, 'Haben'],
    [40, 720, '02.01. 02.01. Lastschrift REWE Markt'], [400, 720, '45,67'],
    [60, 705, 'Einkauf Lebensmittel'],
    [40, 685, '03.01. 03.01. Gutschrift Arbeitgeber GmbH'], [480, 685, '2.500,00'],
    [60, 670, 'Gehalt Januar 2025'],
    [40, 640, 'Neuer Kontostand 3.688,89 EUR'],
  ]);
  const lines = await extractPdfLinesWith(pdfjs, Buffer.from(bytes)); // Buffer input must work too
  const parsed = parseStatementLines(lines);
  assert.equal(parsed.bank, 'vrbank');
  assert.equal(parsed.errors.length, 0);
  assert.deepEqual(parsed.rows.map((r) => [r.date, r.signedCents]), [
    ['2025-01-02', -4567], ['2025-01-03', 250000],
  ]);
  assert.equal(parsed.openingCents, 123456);
  assert.equal(parsed.closingCents, 368889);
  assert.equal(reconcile(parsed.rows, parsed.openingCents,
    parsed.closingCents).matches, true);
});

test('dedupe: existing and in-file duplicates excluded by default', () => {
  const rows = [
    { date: '2025-01-02', signedCents: -4567, description: 'REWE Markt — Einkauf' },
    { date: '2025-01-03', signedCents: 250000, description: 'Gehalt Januar' },
    { date: '2025-01-03', signedCents: 250000, description: 'Gehalt Januar' },
    { date: '2025-01-05', signedCents: -85000, description: 'Miete Januar' },
  ];
  const existing = [{
    account_id: 7, date: '2025-01-02', amount: 45.67,
    direction: 'payment', description: 'REWE Markt - Einkauf',
  }, {
    account_id: 8, date: '2025-01-05', amount: 850,
    direction: 'payment', description: 'Miete Januar',
  }];
  const marked = markDuplicates(rows, existing, 7);
  assert.equal(marked[0].duplicate, 'existing');
  assert.equal(marked[0].include, false);
  assert.equal(marked[1].duplicate, null);
  assert.equal(marked[1].include, true);
  assert.equal(marked[2].duplicate, 'in-file');
  assert.equal(marked[2].include, false);
  assert.equal(marked[3].duplicate, null, 'other account does not dedupe');
});

test('reconciliation mismatch reports the exact difference', () => {
  const rows = [
    { signedCents: -4567, include: true },
    { signedCents: 250000, include: false },
  ];
  const recon = reconcile(rows, 100000, 300000);
  assert.equal(recon.sumCents, 245433);
  assert.equal(recon.includedCents, -4567);
  assert.equal(recon.expectedClosingCents, 345433);
  assert.equal(recon.differenceCents, 45433);
  assert.equal(recon.matches, false);
  const unknown = reconcile(rows, null, 300000);
  assert.equal(unknown.matches, null);
  assert.equal(unknown.differenceCents, null);
});

test('classification guesses are sensible and sign-aware', () => {
  assert.deepEqual(guessClassification('Gehalt Januar', 250000),
    { typeKey: 'income', subtypeKey: 'fixed', categoryName: 'Salary' });
  assert.equal(guessClassification('REWE Markt', -4567).categoryName, 'Groceries');
  assert.equal(guessClassification('EDEKA', -1000).typeKey, 'expenses');
  assert.equal(guessClassification('Miete Januar', -85000).categoryName, 'Housing');
  assert.equal(guessClassification('Stadtwerke Strom', -6000).categoryName, 'Utilities');
  assert.equal(guessClassification('Unknown shop', -1000).categoryName, 'Other Expense');
  assert.equal(guessClassification('Unknown credit', 1000).typeKey, 'income');
});

test('payload preserves account/currency and marks the import source', () => {
  const payload = buildImportPayload(
    { date: '2025-01-02', signedCents: -4567, description: 'REWE Markt', feeCents: 0 },
    {
      account: { id: 7, currency: 'EUR' }, bank: 'vrbank',
      fileName: 'kontoauszug.pdf', typeId: 2, subtypeId: 3,
      categoryId: 4, typeKey: 'expenses',
    });
  assert.deepEqual(payload, {
    account_id: 7, type_id: 2, subtype_id: 3, category_id: 4,
    type: 'expense', direction: 'payment', amount: 45.67,
    currency: 'EUR', date: '2025-01-02', description: 'REWE Markt',
    notes: 'Imported from VR Bank (Volksbank / Raiffeisen) statement (kontoauszug.pdf).',
  });
  assert.equal(bankLabel('n26'), 'N26');
  assert.equal(detectBank('Revolut statement'), 'revolut');
});

test('import runner reports partial failures honestly', async () => {
  const prepared = [1, 2, 3].map((n) => ({
    row: { date: '2025-01-02', description: `Row ${n}` },
    payload: { n },
  }));
  const outcome = await importStatementRows(prepared, async (payload) => {
    if (payload.n === 2) throw new Error('Server rejected row 2');
    return { id: payload.n };
  });
  assert.equal(outcome.created.length, 2);
  assert.equal(outcome.failed.length, 1);
  assert.equal(outcome.failed[0].row.description, 'Row 2');
  assert.match(outcome.failed[0].message, /rejected/);
});

test('UI wiring: explicit account, preview, lazy pdf.js chunk', () => {
  const finance = read('src/views/Finance.jsx');
  assert.match(finance, /Import statement/);
  assert.match(finance, /StatementImport/);
  const ui = read('src/components/StatementImport.jsx');
  assert.match(ui, /Choose account/, 'no silent default account');
  assert.match(ui, /Auto-detect bank|STATEMENT_BANKS/);
  assert.match(ui, /Reconciliation/);
  assert.match(ui, /Duplicate/);
  assert.match(ui, /pending excluded/);
  assert.match(ui, /import anyway/);
  assert.match(ui, /api\('\/transactions'/);
  assert.match(ui, /import\('\.\.\/lib\/statement-pdf\.js'\)/,
    'pdf.js loads lazily, not in the main bundle');
  const pdfLib = read('src/lib/statement-pdf.js');
  assert.match(pdfLib, /import\('pdfjs-dist'\)/);
  assert.match(pdfLib, /pdf\.worker\.min\.mjs\?url/);
});

test('Revolut PDF layout: summary table, pending section, legal footer, USD section', () => {
  const L = (text, items = []) => ({ text, items });
  const header = () => L('Date Description Money out Money in Balance', [
    { str: 'Date', x: 43, width: 17 }, { str: 'Description', x: 125, width: 42 },
    { str: 'Money out', x: 335, width: 39 }, { str: 'Money in', x: 417, width: 33 },
    { str: 'Balance', x: 526, width: 29 },
  ]);
  const parsed = parseStatementLines([
    L('EUR Statement'),
    L('Generated on Jan 31, 2025'),
    L('Revolut Bank UAB, Example Street 1'),
    L('Balance summary from Jan 1, 2025 to Jan 31, 2025'),
    L('Closing'),
    L('Product Opening balance Money out Money in'),
    L('balance'),
    L('Account (Current Account) €100.00 €45.67 €200.00 €254.33'),
    L('Savings €0.00 €0.00 €0.00 €0.00'),
    L('Total €100.00 €45.67 €200.00 €254.33'),
    L('The balance on your statement reflects completed transactions only.'),
    L('Pending from Jan 1, 2025 to Jan 31, 2025'),
    L('Start date Description Money out Money in'),
    L('Jan 30, 2025 Pending Shop €9.99', [{ str: '€9.99', x: 335, width: 25 }]),
    L('To: Pending Shop', [{ str: 'To: Pending Shop', x: 125, width: 60 }]),
    L('Account transactions from Jan 1, 2025 to Jan 31, 2025'),
    header(),
    L('Jan 2, 2025 REWE Markt €45.67 €54.33', [
      { str: '€45.67', x: 335, width: 25 }, { str: '€54.33', x: 526, width: 25 },
    ]),
    L('To: REWE Markt, Berlin, DE', [{ str: 'To: REWE Markt', x: 125, width: 80 }]),
    L('Card: 123456******7890', [{ str: 'Card: 123456******7890', x: 125, width: 80 }]),
    L('Report lost or stolen card Revolut Bank UAB is a credit institution.'),
    L('Legal footer text that must not join any description at all.'),
    L('© 2025 Revolut Bank UAB Page 1 of 2'),
    L('EUR Statement'),
    L('Generated on Jan 31, 2025'),
    L('Revolut Bank UAB, Example Street 1'),
    header(),
    L('Jan 3, 2025 Salary Example GmbH €200.00 €254.33', [
      { str: '€200.00', x: 417, width: 30 }, { str: '€254.33', x: 526, width: 30 },
    ]),
    L('Reference: Salary January', [{ str: 'Reference: Salary January', x: 125, width: 90 }]),
    L('USD Statement'),
    L('Balance summary from Jan 1, 2025 to Jan 31, 2025'),
    L('Closing'),
    L('Product Opening balance Money out Money in'),
    L('balance'),
    L('Account (Current Account) $0.00 $0.00 $0.00 $0.00'),
    L('Total $0.00 $0.00 $0.00 $0.00'),
  ]);
  assert.equal(parsed.bank, 'revolut');
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.excluded.length, 1, 'pending booking excluded');
  assert.deepEqual(parsed.rows.map((r) => [r.date, r.signedCents]), [
    ['2025-01-02', -4567], ['2025-01-03', 20000],
  ]);
  assert.equal(parsed.openingCents, 10000, 'summary opening, not the USD section');
  assert.equal(parsed.closingCents, 25433);
  assert.equal(parsed.currency, 'EUR');
  assert.equal(reconcile(parsed.rows, parsed.openingCents,
    parsed.closingCents).differenceCents, 0);
  assert.match(parsed.rows[0].description, /REWE Markt/);
  assert.doesNotMatch(parsed.rows[0].description, /Report lost|Legal footer/);
  assert.match(parsed.rows[1].description, /Reference: Salary January/);
});

test('N26 PDF layout: date+amount on counterparty line, Wertstellung blocks, summary', () => {
  const parsed = parseStatementLines([
    'Kontoauszug Nr. 1/2025',
    '01.01.2025 bis 31.01.2025',
    'Beschreibung Buchungsdatum Betrag',
    'REWE Markt 02.01.2025 -45,67€',
    'Lastschrift • Lebensmittel',
    'IBAN: DE00123456780000000000 • BIC: EXAMPLEX',
    'Wertstellung 02.01.2025',
    'Example Name N26 Bank AG',
    'Example Street 1, 10115 Berlin 31.01.2025',
    'IBAN: DE00999999990000000000 • BIC: NTSBDEB1 Nr. 1/2025',
    '1 / 2',
    'Kontoauszug Nr. 1/2025',
    '01.01.2025 bis 31.01.2025',
    'Beschreibung Buchungsdatum Betrag',
    // A counterparty starting with "Total" is a booking, not a total.
    'Total Example Tankstelle 03.01.2025 -30,00€',
    'Kartenzahlung • Transport',
    'Wertstellung 03.01.2025',
    'Arbeitgeber GmbH 04.01.2025 +2.500,00€',
    'Gutschriften',
    'Gehalt Januar',
    'Wertstellung 04.01.2025',
    'Beschreibung',
    'Dein alter Kontostand +1.000,00€',
    'Ausgehende Überweisungen -75,67€',
    'Eingehende Überweisungen +2.500,00€',
    'Dein neuer Kontostand +3.424,33€',
  ]);
  assert.equal(parsed.bank, 'n26');
  assert.equal(parsed.errors.length, 0);
  assert.deepEqual(parsed.rows.map((r) => [r.date, r.signedCents]), [
    ['2025-01-02', -4567], ['2025-01-03', -3000], ['2025-01-04', 250000],
  ]);
  assert.equal(parsed.openingCents, 100000);
  assert.equal(parsed.closingCents, 342433);
  assert.equal(parsed.currency, 'EUR');
  assert.equal(reconcile(parsed.rows, parsed.openingCents,
    parsed.closingCents).differenceCents, 0);
  assert.match(parsed.rows[0].description, /REWE Markt Lastschrift/);
  assert.doesNotMatch(parsed.rows[0].description, /IBAN|Wertstellung|Example Name/);
  assert.match(parsed.rows[2].description, /Gehalt Januar/);
});

test('VR Bank PDF layout: Bu-Tag header, reference-glued amounts, Übertrag pages', () => {
  const L = (text, items = []) => ({ text, items });
  const header = () => L('Bu-Tag Wert Vorgang', [
    { str: 'Bu-Tag', x: 40, width: 29 }, { str: 'Wert', x: 83, width: 19 },
    { str: 'Vorgang', x: 115, width: 34 },
  ]);
  const cont = (text) => L(text, [{ str: text, x: 115, width: 120 }]);
  const parsed = parseStatementLines([
    L('VR-Bank Beispiel eG'),
    L('EUR-Konto Nr. 1234567'),
    L('Kontoauszug Nr. 1/2025'),
    L('Erstellt am 31.01.2025 22:29 Seite 1 von 2'),
    header(),
    L('alter Kontostand vom 31.12.2024 1.000,00 H'),
    // "Nr:801 123,45 S" must read 123,45, never 801123,45.
    L('02.01. 02.01. SEPA-Lastschrift Nr:801 123,45 S'),
    cont('REWE Markt GmbH'),
    cont('02.01.2025 um 16:40:45 Kartenzahlung Beispiel'),
    L('03.01. 03.01. Gutschrift Nr:931 500,00 H'),
    cont('Arbeitgeber GmbH Gehalt'),
    L('Übertrag auf Seite 2 1.376,55 H'),
    L('Example Name', [{ str: 'Example Name', x: 40, width: 60 }]),
    L('Kontoauszug Nr. 1/2025'),
    L('Erstellt am 31.01.2025 22:29 Seite 2 von 2'),
    header(),
    L('Übertrag von Seite 1 1.376,55 H'),
    L('05.01. 05.01. Dauerauftrag Nr:804 376,55 S'),
    cont('Vermieter Miete Januar'),
    L('neuer Kontostand zum 31.01.2025 1.000,00 H'),
  ]);
  assert.equal(parsed.bank, 'vrbank');
  assert.equal(parsed.errors.length, 0);
  assert.deepEqual(parsed.rows.map((r) => [r.date, r.signedCents]), [
    ['2025-01-02', -12345], ['2025-01-03', 50000], ['2025-01-05', -37655],
  ]);
  assert.equal(parsed.openingCents, 100000);
  assert.equal(parsed.closingCents, 100000);
  assert.equal(parsed.currency, 'EUR', 'currency from the EUR-Konto header');
  assert.equal(reconcile(parsed.rows, parsed.openingCents,
    parsed.closingCents).differenceCents, 0);
  assert.match(parsed.rows[0].description, /REWE Markt GmbH/);
  assert.match(parsed.rows[0].description, /16:40:45/);
  assert.doesNotMatch(parsed.rows[1].description, /Übertrag|Example Name/);
});
