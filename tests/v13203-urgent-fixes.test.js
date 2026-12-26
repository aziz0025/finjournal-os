// v13.20.3: AI key routing, atomic goal/debt totals, all-or-nothing
// restore, one menu on phones, Finance filter layout.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const api = read('src/api.js');
const css = read('src/styles.css');
const sql = read('supabase/migrations/0034_v13_20_3_atomic_money.sql');

test('AI: the server key never goes to a caller-chosen address', () => {
  for (const f of ['supabase/functions/ai-assistant/index.ts', 'edge-functions/ai-assistant.ts']) {
    const src = read(f);
    assert.match(src, /const rawBase = userKey && typeof body\.ai_base_url === "string"/, f);
    assert.equal((src.match(/body\.ai_base_url/g) || []).length, 3, f);
    assert.match(src, /chat\/completions`, \{[^}]*redirect: "error"/, f);
  }
});

test('SQL 0034: verbatim upgrade file, in setup/upgrade, additive', () => {
  assert.equal(read('upgrade-v13.20.3.sql'), sql);
  for (const f of ['setup.sql', 'upgrade.sql']) assert.ok(read(f).trimEnd().endsWith(sql.trimEnd()), f);
  const body = sql.replace(/^\s*--.*$/gm, '');
  assert.doesNotMatch(body, /drop table|drop column|create policy|drop policy|cascade|security definer/i);
  // Runs as the caller: RLS applies, anonymous has no access.
  assert.match(body, /revoke all on function public\.restore_user_data\([^)]*\) from public, anon/);
  assert.match(body, /revoke all on function public\.record_transaction_effects\(jsonb\) from public, anon/);
});

test('restore RPC covers every backup collection', () => {
  const block = api.slice(api.indexOf('const BACKUP_COLLECTIONS'), api.indexOf('function backupRowToServer'));
  const tables = [...block.matchAll(/table: '([a-z_]+)'/g)].map((m) => m[1]);
  assert.ok(tables.length > 20);
  for (const t of tables) assert.ok(sql.includes(`'${t}'`), t);
});

test('api: linked saves use recorded effects, old schema still works', () => {
  assert.match(api, /async function effectsSupported/);
  assert.match(api, /\^\(42703\|PGRST204\)\$/);
  for (const fn of ['transactionCreate', 'transactionUpdate', 'debtPayment']) {
    const at = api.indexOf(`async function ${fn}(`);
    const src = api.slice(at, api.indexOf('\nasync function ', at + 20));
    assert.match(src, /effectsSupported\(\)/, fn);
    assert.match(src, /linkedEffects\(/, fn);
  }
});

test('restore message never claims "not changed" when that is unknown', () => {
  const src = api.slice(api.indexOf('async function myBackupRestore('));
  assert.match(src, /state === 'unchanged'[\s\S]{0,200}current data was not changed/);
  assert.match(src, /state === 'unknown'[\s\S]{0,200}connection was lost/);
  assert.match(src, /stopped part-way[\s\S]{0,260}safety\.filename/);
});

test('CSS: phones hide the side menu; filter group is not a grid', () => {
  const show = css.lastIndexOf('.sidebar{display:flex;flex-direction:column}');
  assert.ok(css.indexOf('@media(max-width:640px){.sidebar{display:none}}', show) > show);
  assert.doesNotMatch(css, /\.filter-bar-row,\.filter-group\{display:grid/);
  assert.match(css, /\.filter-bar-row\{display:grid;\s*grid-template-columns:repeat\(3/);
});

test('AI: no temperature is sent to Claude models', () => {
  for (const f of ['supabase/functions/ai-assistant/index.ts', 'edge-functions/ai-assistant.ts']) {
    assert.match(read(f), /\^claude-\/i\.test\(model\) \? \{\} : \{ temperature: 0\.3 \}/, f);
  }
});
