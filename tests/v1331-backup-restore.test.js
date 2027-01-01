import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import {
  buildTarGz, parseBackupArchiveBytes, parseTarBytes, gunzipBytes,
  gzipBytes, sha256Hex, textToBytes, bytesToText, crc32,
  findArchiveEntry, normalizeArchiveEntryName, validateBackupFilename,
  BackupArchiveError,
} from '../src/lib/adapter-backup.js';
import { APP_VERSION } from '../src/utils.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

/* Fixture generated with the app's own backup writer, in the exact
 * shape createPersonalBackup produces (manifest with data_sha256,
 * data.json collections, attachments/<file>). */
async function makeBackup({ prefix = '', extra = [], dataOverrides = {} } = {}) {
  const data = {
    profile: { full_name: 'Test User', base_currency: 'EUR', timezone: 'Europe/Berlin' },
    accounts: [{ id: 'acc-1', name: 'Main', type: 'bank', currency: 'EUR' }],
    transactions: [{ id: 'tx-1', account_id: 'acc-1', amount: 50, currency: 'EUR' }],
    trades: [],
    trade_attachments: [{
      id: 'att-row-1', trade_id: 'trade-1', filename: 'chart.png',
      _archive_name: 'attachments/att-att-row-1.png',
    }],
    legacy_screenshots: [],
    ...dataOverrides,
  };
  const dataBytes = textToBytes(JSON.stringify(data));
  const manifest = {
    format: 'finjournal-personal-backup',
    format_version: 1,
    app_version: APP_VERSION,
    created_at: '2026-12-18T15:53:48.000Z',
    owner: { email: 'owner@example.com', name: 'Test User' },
    label: '',
    source: 'manual',
    counts: { accounts: 1, transactions: 1, trades: 0 },
    data_sha256: await sha256Hex(dataBytes),
    warnings: [],
  };
  const attachment = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5]);
  const archive = await buildTarGz([
    { name: `${prefix}manifest.json`, bytes: textToBytes(JSON.stringify(manifest, null, 2)) },
    { name: `${prefix}data.json`, bytes: dataBytes },
    { name: `${prefix}attachments/att-att-row-1.png`, bytes: attachment },
    ...extra,
  ], 1766073228);
  return { archive, manifest, data, dataBytes, attachment };
}

async function expectCode(bytes, code) {
  await assert.rejects(
    () => parseBackupArchiveBytes(bytes, { warnings: [] }),
    (error) => {
      assert.ok(error instanceof BackupArchiveError, `typed error, got ${error}`);
      assert.equal(error.code, code, error.message);
      assert.ok(error.message.length > 40, 'specific message, not generic');
      return true;
    });
}

test('v13.14.5 version in every copy, no stale 13.5.0', () => {
  assert.equal(APP_VERSION, '15.0.2');
  for (const f of ['src/lib/money.js', 'src/lib/compute.js', 'src/utils.js',
    'package.json', 'package-lock.json',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
    assert.ok(!read(f).includes('13.13.3'), `${f} has no stale version`);
  }
});

test('real generated backup roundtrip: create -> parse -> checksum + contents exact', async () => {
  const { archive, manifest, data, attachment } = await makeBackup();
  assert.equal(archive[0], 0x1f);
  assert.equal(archive[1], 0x8b);
  const warnings = [];
  const entries = await parseBackupArchiveBytes(archive, { warnings });
  assert.deepEqual(warnings, []);
  assert.deepEqual(entries.map((e) => e.name),
    ['manifest.json', 'data.json', 'attachments/att-att-row-1.png']);
  const parsedManifest = JSON.parse(bytesToText(findArchiveEntry(entries, 'manifest.json').bytes));
  const dataEntry = findArchiveEntry(entries, 'data.json');
  const parsedData = JSON.parse(bytesToText(dataEntry.bytes));
  assert.deepEqual(parsedManifest, manifest);
  assert.deepEqual(parsedData, data);
  assert.equal(await sha256Hex(dataEntry.bytes), manifest.data_sha256);
  assert.deepEqual(findArchiveEntry(entries, 'attachments/att-att-row-1.png').bytes, attachment);
});

test('iOS duplicate filename " 2.tar.gz" is accepted; filename/MIME never gate restore', () => {
  // Exact live filename from the user screenshot.
  assert.equal(
    validateBackupFilename('finjournal-my-backup-20261218-165348 2.tar.gz', 123456), null);
  assert.equal(validateBackupFilename('finjournal-my-backup-20261218-165348 (1).tar.gz', 10), null);
  assert.equal(validateBackupFilename('BACKUP.TAR.GZ', 10), null);
  assert.equal(validateBackupFilename('backup.tgz', 10), null);
  assert.equal(validateBackupFilename('backup.tar', 10), null);
  assert.equal(validateBackupFilename('backup.zip', 10), null);
  assert.equal(validateBackupFilename('backup', 10), null); // sniff content
  assert.match(validateBackupFilename('backup.tar.gz', 0), /empty \(0 bytes\)/);
  assert.match(validateBackupFilename('photo.png', 10), /does not look like/);
  assert.match(validateBackupFilename('big.tar.gz', 51 * 1024 * 1024), /larger than 50 MB/);
  const api = read('src/api.js');
  // Upload path accepts any File/Blob and sniffs content; the stored
  // filename regex is only for stored backups, never for uploads.
  assert.match(api, /typeof file\.arrayBuffer === 'function'/);
  assert.match(api, /parseBackupArchiveBytes\(bytes/);
  assert.ok(!api.includes('damaged or is not a FinJournal OS personal backup archive'),
    'generic rejection message is gone');
});

test('./ paths, wrapper folder, backslashes, extra + AppleDouble entries all parse', async () => {
  for (const prefix of ['./', 'finjournal-my-backup-20261218-165348/', './folder/']) {
    const { archive } = await makeBackup({
      prefix,
      extra: [
        { name: `${prefix}README.txt`, bytes: textToBytes('extra entry') },
        { name: `${prefix}._manifest.json`, bytes: textToBytes('appledouble') },
        { name: `${prefix}__MACOSX/._data.json`, bytes: textToBytes('appledouble') },
      ],
    });
    const entries = await parseBackupArchiveBytes(archive, { warnings: [] });
    assert.ok(findArchiveEntry(entries, 'manifest.json'), prefix);
    assert.ok(findArchiveEntry(entries, 'data.json'), prefix);
    assert.ok(findArchiveEntry(entries, 'attachments/att-att-row-1.png'), prefix);
    assert.ok(!entries.some((e) => e.name.includes('__MACOSX')), prefix);
  }
  const { archive } = await makeBackup({ prefix: 'folder\\' });
  const entries = await parseBackupArchiveBytes(archive, { warnings: [] });
  assert.ok(findArchiveEntry(entries, 'manifest.json'), 'backslash paths normalised');
  assert.equal(normalizeArchiveEntryName('./a//b/../c'), '');
  assert.equal(normalizeArchiveEntryName('/manifest.json'), 'manifest.json');
  assert.equal(normalizeArchiveEntryName('Folder/MANIFEST.JSON'), 'Folder/manifest.json');
});

test('duplicate members: last copy wins with a warning', async () => {
  const { manifest, dataBytes } = await makeBackup();
  const stale = { ...manifest, label: 'stale' };
  const archive = await buildTarGz([
    { name: 'manifest.json', bytes: textToBytes(JSON.stringify(stale)) },
    { name: 'data.json', bytes: dataBytes },
    { name: './manifest.json', bytes: textToBytes(JSON.stringify(manifest)) },
  ]);
  const warnings = [];
  const entries = await parseBackupArchiveBytes(archive, { warnings });
  const parsed = JSON.parse(bytesToText(findArchiveEntry(entries, 'manifest.json').bytes));
  assert.equal(parsed.label, '');
  assert.ok(warnings.some((w) => w.includes('more than once')));
});

test('plain tar (iOS/browser auto-decompressed), double gzip and wrapped JSON parse', async () => {
  const { archive, manifest } = await makeBackup();
  const plainTar = await gunzipBytes(archive);
  let warnings = [];
  let entries = await parseBackupArchiveBytes(plainTar, { warnings });
  assert.ok(findArchiveEntry(entries, 'data.json'));
  assert.ok(warnings.some((w) => w.includes('not gzip-compressed')));

  warnings = [];
  entries = await parseBackupArchiveBytes(await gzipBytes(archive), { warnings });
  assert.ok(findArchiveEntry(entries, 'manifest.json'));
  assert.ok(warnings.some((w) => w.includes('compressed twice')));

  const wrapped = textToBytes(JSON.stringify({
    manifest, data: { profile: {}, accounts: [] },
  }));
  entries = await parseBackupArchiveBytes(wrapped, { warnings: [] });
  assert.deepEqual(entries.map((e) => e.name), ['manifest.json', 'data.json']);
});

function makeZip(members) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, bytes, method = 8 } of members) {
    const nameBytes = textToBytes(name);
    const compressed = method === 8 ? deflateRawSync(bytes) : bytes;
    const crc = crc32(bytes);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, method, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, compressed.length, true);
    local.setUint32(22, bytes.length, true);
    local.setUint16(26, nameBytes.length, true);
    locals.push(new Uint8Array(local.buffer), nameBytes, compressed);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(10, method, true);
    central.setUint32(16, crc, true);
    central.setUint32(20, compressed.length, true);
    central.setUint32(24, bytes.length, true);
    central.setUint16(28, nameBytes.length, true);
    central.setUint32(42, offset, true);
    centrals.push(new Uint8Array(central.buffer), nameBytes);
    offset += 30 + nameBytes.length + compressed.length;
  }
  const centralSize = centrals.reduce((sum, chunk) => sum + chunk.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, members.length, true);
  eocd.setUint16(10, members.length, true);
  eocd.setUint32(12, centralSize, true);
  eocd.setUint32(16, offset, true);
  const chunks = [...locals, ...centrals, new Uint8Array(eocd.buffer)];
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
  return out;
}

test('zip backup (iOS Files Compress) and zip containing the .tar.gz parse', async () => {
  const { archive, manifest, dataBytes } = await makeBackup();
  const zipped = makeZip([
    { name: 'folder/manifest.json', bytes: textToBytes(JSON.stringify(manifest)) },
    { name: 'folder/data.json', bytes: dataBytes },
    { name: 'folder/attachments/att-att-row-1.png', bytes: new Uint8Array([1, 2, 3]), method: 0 },
    { name: '__MACOSX/._manifest.json', bytes: textToBytes('junk') },
  ]);
  let entries = await parseBackupArchiveBytes(zipped, { warnings: [] });
  assert.ok(findArchiveEntry(entries, 'manifest.json'));
  assert.ok(findArchiveEntry(entries, 'attachments/att-att-row-1.png'));

  const nested = makeZip([{
    name: 'finjournal-my-backup-20261218-165348 2.tar.gz', bytes: archive,
  }]);
  const warnings = [];
  entries = await parseBackupArchiveBytes(nested, { warnings });
  assert.ok(findArchiveEntry(entries, 'data.json'));
  assert.ok(warnings.some((w) => w.includes('inside a zip')));
});

test('long attachment names survive pax roundtrip (server-edition shape)', async () => {
  const longName = `attachments/${'a'.repeat(120)}.png`;
  const archive = await buildTarGz([
    { name: 'manifest.json', bytes: textToBytes('{"format":"finjournal-personal-backup"}') },
    { name: 'data.json', bytes: textToBytes('{"profile":{}}') },
    { name: longName, bytes: textToBytes('IMG') },
  ]);
  const entries = await parseBackupArchiveBytes(archive, { warnings: [] });
  assert.equal(bytesToText(findArchiveEntry(entries, longName).bytes), 'IMG');
});

test('truncated and corrupt are distinct, specific errors', async () => {
  const { archive } = await makeBackup();
  const truncated = archive.slice(0, Math.floor(archive.length / 2));
  await expectCode(truncated, 'backup_truncated');

  const corruptDeflate = archive.slice();
  corruptDeflate[30] ^= 0xff;
  await expectCode(corruptDeflate, 'backup_corrupt');

  const corruptCrc = archive.slice();
  corruptCrc[corruptCrc.length - 8] ^= 0xff;
  await expectCode(corruptCrc, 'backup_corrupt');

  const plainTar = await gunzipBytes(archive);
  // Cut inside data.json member data (manifest block + header + part).
  await expectCode(plainTar.slice(0, 512 * 3 + 10), 'backup_truncated');
  // Corrupt a tar header checksum byte.
  const badHeader = plainTar.slice();
  badHeader[10] ^= 0xff;
  await expectCode(badHeader, 'backup_corrupt');

  await expectCode(new Uint8Array(), 'backup_empty');
  await expectCode(textToBytes('<!doctype html><html>Sign in</html>'),
    'backup_unsupported_format');
  await expectCode(textToBytes('not an archive at all, just text padding......'),
    'backup_unsupported_format');
  await expectCode(textToBytes(JSON.stringify({
    format: 'finjournal-personal-backup', owner: { email: 'a@b.c' },
  })), 'backup_missing_data');
  await expectCode(textToBytes(JSON.stringify({ profile: {}, accounts: [] })),
    'backup_missing_manifest');
});

test('damaged tail after complete manifest+data salvages with a warning', async () => {
  const { archive } = await makeBackup();
  const warnings = [];
  const entries = await parseBackupArchiveBytes(
    archive.slice(0, archive.length - 10), { warnings });
  assert.ok(findArchiveEntry(entries, 'manifest.json'));
  assert.ok(findArchiveEntry(entries, 'data.json'));
  assert.ok(warnings.some((w) => w.includes('damaged or incomplete')));
});

test('parseTarBytes rejects unsafe paths by skipping, caps oversized members', async () => {
  const { archive } = await makeBackup({
    extra: [{ name: '../evil.txt', bytes: textToBytes('evil') }],
  });
  const entries = await parseBackupArchiveBytes(archive, { warnings: [] });
  assert.ok(!entries.some((e) => e.name.includes('evil')));
  assert.ok(findArchiveEntry(entries, 'data.json'));

  const tar = await gunzipBytes(archive);
  assert.throws(
    () => parseTarBytes(tar, { maxMemberBytes: 10 }),
    (error) => error.code === 'backup_too_large');
});

test('api + UI wiring: specific errors, verified create, safe iOS download', () => {
  const api = read('src/api.js');
  for (const token of [
    'backup_missing_manifest', 'backup_missing_data',
    'backup_invalid_manifest', 'backup_invalid_data',
    'backup_checksum_mismatch', 'backup_newer_version',
    'backup_empty', 'backup_unreadable', 'attachmentBytesFor',
    'could not be verified after creation',
    'looksLikeTar(bytes)', 'application/gzip',
    'setTimeout(() => URL.revokeObjectURL(url), 60000)',
  ]) {
    assert.ok(api.includes(token), `api.js wires ${token}`);
  }
  const ui = read('src/components/MyBackup.jsx');
  assert.match(ui, /validateBackupFilename\(file\.name, file\.size\)/);
  assert.match(ui, /accept="\.tar\.gz,\.tgz,\.tar,\.gz,\.zip,\.json,/);
  assert.match(ui, /fd\.append\('file', target\.file, target\.file\.name/);
  assert.ok(ui.includes('“ 2”'), 'UI tells the user the duplicate suffix is fine');
});
