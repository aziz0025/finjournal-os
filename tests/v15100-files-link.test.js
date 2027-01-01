/* v15.1.0: "Files" opens the Owner's file server; the database decides
 * who gets the address. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { translateText } from '../src/lib/i18n.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const sql = read('supabase/migrations/0044_v15_1_0_files_link.sql');
const app = read('src/App.jsx');
const api = read('src/api.js');

test('v15.1 the address can only be had from files_link()', () => {
  assert.match(sql, /alter table public\.private_settings enable row level security/);
  assert.match(sql, /revoke all on public\.private_settings, public\.files_access from public, anon, authenticated/);
  assert.doesNotMatch(sql, /create policy|grant (select|all|insert)/i);
  const link = sql.slice(sql.indexOf('function public.files_link'), sql.indexOf('function public.files_require_owner'));
  assert.match(link, /p\.status = 'approved'/);
  assert.match(link, /p\.role = 'owner'\s+or exists \(select 1 from public\.files_access/);
  assert.doesNotMatch(link, /is_admin|is_staff/);
  for (const fn of ['files_settings', 'set_cubby_url', 'set_files_access']) {
    const body = sql.slice(sql.indexOf(`function public.${fn}`));
    assert.match(body.slice(0, body.indexOf('$$;')), /perform public\.files_require_owner\(\)/, fn);
  }
  for (const [, name] of sql.matchAll(/function public\.(\w+)\([^)]*\)\s+returns/g)) {
    assert.match(sql, new RegExp(`revoke all on function public\\.${name}\\(`), name);
  }
});

test('v15.1 the menu item is a safe link and hidden without an address', () => {
  assert.match(app, /href=\{filesUrl\} target="_blank" rel="noopener noreferrer"/);
  assert.equal(app.match(/n\.id === 'guide' && filesUrl && filesLink/g).length, 2, 'side menu and More');
  assert.match(app, /files\.userId === user\.id \? files\.url : ''/);
  assert.doesNotMatch(app, /(local|session)Storage[^\n]*files/i);
  assert.match(api, /https\?:\\\/\\\/\/i\.test\(url \|\| ''\)/);
});

test('v15.1 the address is not in the build or in a backup; label in three languages', () => {
  assert.doesNotMatch(read('src/lib/adapter-backup.js'), /private_settings|files_access/);
  assert.equal(existsSync(new URL('../.env', import.meta.url)), false);
  assert.match(read('src/lib/i18n-de.js'), /\["Files", "Dateien"\]/);
  assert.match(read('src/lib/i18n-fa.js'), /\["Files", "فایل‌ها"\]/);
  assert.equal(translateText('Files'), 'Files');
});
