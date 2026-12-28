import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k),
};
const L = await import('../src/lib/appLock.js');

test('the code is kept only as a salted hash', async () => {
  await L.setPin('u', '4711');
  assert.doesNotMatch(mem.get('fj-lock-u'), /4711/);
  const one = L.readLock('u').hash;
  await L.setPin('u', '4711');
  assert.notEqual(L.readLock('u').hash, one);
  await assert.rejects(L.setPin('u', '12'));
});

test('five wrong codes: only the password opens, even with the right code', async () => {
  await L.setPin('u', '4711');
  assert.deepEqual(await L.checkPin('u', '0000'), { ok: false, left: 4 });
  assert.equal((await L.checkPin('u', '4711')).ok, true);
  for (let i = 4; i >= 0; i -= 1) assert.deepEqual(await L.checkPin('u', '0000'), { ok: false, left: i });
  assert.equal(L.readLock('u').out, true);
  assert.deepEqual(await L.checkPin('u', '4711'), { ok: false, left: 0 });
  assert.equal(await L.checkBio('u'), false);
  L.markAsked('u'); L.afterSignIn('u');
  assert.equal(L.readLock('u'), null);
  assert.equal(L.wasAsked('u'), false); // offered again
});

test('a good lock stays after a sign-in; a damaged one never opens the app', async () => {
  await L.setPin('v', '1234'); L.afterSignIn('v');
  assert.ok(L.readLock('v').hash);
  mem.set('fj-lock-v', '{broken');
  assert.deepEqual(L.readLock('v'), { out: true });
  assert.equal(L.readLock('someone-else'), null);
});

test('Persian and Arabic digits are the same code', () => {
  assert.equal(L.pinDigits('۱۲٣٤'), '1234');
  assert.equal(L.pinDigits('1a2 345'), '1234');
});

test('locked at the start: the app behind is not drawn at all', () => {
  const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  const gate = app.indexOf("if (locked === 'start') return");
  assert.ok(gate > 0 && gate < app.indexOf('<div className="shell">'));
});
