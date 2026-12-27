/* Emails with a Persian or German subject: one intact header, and
 * text parts in base64 (Edge Functions send-email, admin-actions). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const js = read('supabase/functions/_shared/mime.ts')
  .replace(/: Uint8Array|: string\[\]|: number\[\]|: string/g, '');
const { mimeSubject, mimePart } = await import(
  `data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
const decode = (header) => header.split('\r\n ').map((word) => {
  const [, body] = /^=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=$/.exec(word);
  return Buffer.from(body, 'base64').toString('utf8');
}).join('');

test('a long Persian or German subject is folded and complete', () => {
  for (const subject of ['گزارش ترکیبی FinJournal OS - همه زمان‌ها', 'Größe und Übersicht '.repeat(9).trim(), '🙂'.repeat(80)]) {
    const header = mimeSubject(subject);
    for (const line of header.split('\r\n')) assert.ok(line.length <= 76, line);
    assert.doesNotMatch(header, /\r\n[^ ]/);
    assert.equal(decode(header), subject);
  }
  assert.equal(mimeSubject('FinJournal OS Combined Report - Dec 2026'), 'FinJournal OS Combined Report - Dec 2026');
  assert.doesNotMatch(mimeSubject('a\r\nBcc: x@y.test'), /[\r\n]/);
});

test('text parts keep every letter', () => {
  const text = 'سلام،\n\nدرآمد: ۱۰۶٬۵۳۱٫۴۱ EUR = Größe\n'.repeat(50);
  const part = mimePart('text/plain', text);
  assert.equal(Buffer.from(part.content, 'base64').toString('utf8'), text);
  assert.ok(part.content.split('\r\n').every((line) => line.length <= 76));
});

test('both email functions carry it, in the repo and in the paste files', () => {
  assert.match(read('supabase/functions/_shared/email.ts'), /subject: mimeSubject\(email\.subject\)/);
  for (const name of ['send-email', 'admin-actions']) {
    const bundle = read(`edge-functions/${name}.ts`);
    assert.match(bundle, /function mimeSubject/);
    assert.doesNotMatch(bundle, /from "\.\//);
  }
});
