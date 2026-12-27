/* v14.5.0 — the admin page shows what each user really uses. The
 * access rule and the measuring run in tests/schema.test.mjs. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('SQL 0037: verbatim, additive, staff only', () => {
  const sql = read('supabase/migrations/0037_v14_5_0_user_data_sizes.sql');
  assert.equal(read('upgrade-v14.5.0.sql'), sql);
  assert.ok(read('setup.sql').includes(sql) && read('upgrade.sql').includes(sql));
  assert.match(sql, /if not public\.is_staff\(\) then/);
  assert.match(sql, /revoke all on function public\.user_data_sizes\(\) from public, anon/);
  assert.doesNotMatch(sql, /drop |delete from|alter table/i);
});

test('the page: measured sizes, system files apart, no guessed share', () => {
  const panel = read('src/components/SystemPanel.jsx');
  assert.match(panel, /Database system files/);
  assert.doesNotMatch(panel, /\(estimate\)|estimate_bytes/);
  const api = read('src/api.js');
  assert.match(api, /used_bytes: dataBytes === null \? null/, 'unknown stays unknown, never a guess');
});
