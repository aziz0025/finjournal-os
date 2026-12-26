import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTableCache, tablesUntouchedBy } from '../src/lib/tableCache.js';
import { descriptionText, presetText, userText } from '../src/lib/userText.js';
import { setDictionaryEntries, translateText } from '../src/lib/i18n.js';
import { sanitizePdfText } from '../src/lib/adapter-pdf.js';
import { I18N_ENTRIES_FA as fa } from '../src/lib/i18n-fa.js';

const plain = (s) => s.replace(/[\u2068\u2069]/g, '');
const tr = (s) => plain(translateText(s, 'fa'));

test('user names are never translated, built-in names are', () => {
  setDictionaryEntries(fa, 'fa');
  assert.equal(tr('Main'), 'اصلی', 'the dictionary does know the word');
  for (const name of ['Main', 'Income', 'Food · Main', '3 months']) {
    assert.equal(tr(userText(name)), name);
  }
  assert.notEqual(tr(presetText('Income')), 'Income');
  assert.equal(tr(presetText('Main')), 'Main');
  assert.equal(tr(`${presetText('Expenses')} · ${userText('Main')}`),
    `${tr('Expenses')} · Main`);
  assert.equal(tr(`${userText('Income')} (archived)`), `Income ${tr('(archived)')}`);
  assert.equal(userText(''), '');
  assert.equal(userText(null), '');
});

test('descriptions the app wrote translate around the name only', () => {
  setDictionaryEntries(fa, 'fa');
  const own = tr(descriptionText({ debt_event: 'settlement', description: 'Repaid Main' }));
  assert.ok(own.includes('Main') && !own.includes('Repaid'), own);
  assert.equal(tr(descriptionText({ description: 'Repaid Main' })), 'Repaid Main');
});

test('the invisible marks never reach the PDF', () => {
  assert.equal(sanitizePdfText(userText('Main')), 'Main');
});

test('table cache: one shared read, own copies, errors not kept', async () => {
  let clock = 0; let reads = 0;
  const cache = createTableCache({ now: () => clock, freshMs: 100 });
  const load = async () => { reads += 1; return [{ id: reads }]; };
  const [a, b] = await Promise.all([cache.read('u', 't', load), cache.read('u', 't', load)]);
  assert.equal(reads, 1);
  a.push('x');
  assert.equal(b.length, 1);
  assert.equal((await cache.read('u', 't', load)).length, 1);
  clock = 101;
  await cache.read('u', 't', load);
  assert.equal(reads, 2, 'read again after the fresh time');
  await cache.read('other', 't', load);
  assert.equal(reads, 3, 'never shared between users');
  await assert.rejects(cache.read('other', 'bad', async () => { throw new Error('x'); }));
  assert.equal((await cache.read('other', 'bad', load)).length, 1);
});

test('table cache: a change drops what it can touch', async () => {
  const cache = createTableCache();
  for (const t of ['transactions', 'trades', 'debts']) await cache.read('u', t, async () => []);
  cache.clear(tablesUntouchedBy('/trades/1'));
  assert.equal(cache.size, 1);
  assert.deepEqual(tablesUntouchedBy('/auth/me/settings'), []);
  assert.deepEqual(tablesUntouchedBy('/debts/1/payment').includes('transactions'), false);
});

test('long tables page by id; lists ask for everything', () => {
  const api = readFileSync('src/api.js', 'utf8');
  assert.match(api, /query\.gt\('id', lastId\)/);
  assert.ok(!/\.range\(from,/.test(api));
  for (const f of ['src/views/Finance.jsx', 'src/views/Trading.jsx',
    'src/views/Reports.jsx', 'src/lib/prefetch.js']) {
    assert.ok(!/limit[=:] ?'?2000/.test(readFileSync(f, 'utf8')), f);
  }
});
