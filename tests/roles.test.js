import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ROLES, ROLE_LABELS, ROLE_DESCRIPTIONS, STAFF_ROLES,
  isStaff, isAdminLevel, canViewAudit, assignableRoles,
  canManageTarget, canDeleteTarget, canSetModules, canSetRole, can,
} from '../src/roles.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/* Expected 5x5 matrices, actor rows in ROLES order
 * [owner, admin, manager, support, user], target columns same order. */
const MANAGE = [
  [false, true, true, true, true], // owner: everyone except owner
  [false, false, true, true, true], // admin: manager/support/user
  [false, false, false, true, true], // manager: support/user
  [false, false, false, false, false], // support: read-only
  [false, false, false, false, false], // user
];
const DELETE = [
  [false, true, true, true, true],
  [false, false, true, true, true], // admin cannot delete owner/admin
  [false, false, false, false, false],
  [false, false, false, false, false],
  [false, false, false, false, false],
];
const MODULES = [
  [false, true, true, true, true], // never on the owner
  [false, false, true, true, true], // admin not on owner/admin
  [false, false, false, false, false],
  [false, false, false, false, false],
  [false, false, false, false, false],
];

test('v12.4.0 roles: five roles, labels, staff, admin level, audit', () => {
  assert.deepEqual(ROLES, ['owner', 'admin', 'manager', 'support', 'user']);
  assert.deepEqual(ROLE_LABELS, {
    owner: 'Owner', admin: 'Admin', manager: 'Manager',
    support: 'Support / Moderator', user: 'User',
  });
  for (const role of ROLES) assert.ok(ROLE_DESCRIPTIONS[role].length > 20, role);
  assert.deepEqual(STAFF_ROLES, ['owner', 'admin', 'manager', 'support']);
  assert.deepEqual(ROLES.map(isStaff), [true, true, true, true, false]);
  assert.deepEqual(ROLES.map(isAdminLevel), [true, true, false, false, false]);
  assert.deepEqual(ROLES.map(canViewAudit), [true, true, true, false, false]);
  assert.equal(isStaff('bogus'), false);
  assert.equal(isAdminLevel(undefined), false);
  assert.equal(canViewAudit(null), false);
});

test('assignableRoles: owner never assignable, manager/support none', () => {
  assert.deepEqual(assignableRoles('owner'), ['admin', 'manager', 'support', 'user']);
  assert.deepEqual(assignableRoles('admin'), ['manager', 'support', 'user']);
  assert.deepEqual(assignableRoles('manager'), []);
  assert.deepEqual(assignableRoles('support'), []);
  assert.deepEqual(assignableRoles('user'), []);
  assert.deepEqual(assignableRoles('bogus'), []);
});

test('status matrix canManageTarget (nobody acts on the owner)', () => {
  ROLES.forEach((actor, i) => ROLES.forEach((target, j) => {
    assert.equal(canManageTarget(actor, target), MANAGE[i][j],
      `${actor} -> ${target}`);
  }));
  assert.equal(canManageTarget('owner', 'bogus'), false);
  assert.equal(canManageTarget('bogus', 'user'), false);
});

test('delete matrix canDeleteTarget (admin cannot delete owner/admin)', () => {
  ROLES.forEach((actor, i) => ROLES.forEach((target, j) => {
    assert.equal(canDeleteTarget(actor, target), DELETE[i][j],
      `${actor} -> ${target}`);
  }));
});

test('modules matrix canSetModules (owner/admin only, never on owner)', () => {
  ROLES.forEach((actor, i) => ROLES.forEach((target, j) => {
    assert.equal(canSetModules(actor, target), MODULES[i][j],
      `${actor} -> ${target}`);
  }));
});

test('set_role matrix canSetRole', () => {
  // Owner assigns admin/manager/support/user to any non-owner target.
  for (const target of ['admin', 'manager', 'support', 'user']) {
    for (const next of ['admin', 'manager', 'support', 'user']) {
      assert.equal(canSetRole('owner', target, next), true, `owner ${target}->${next}`);
    }
  }
  // Admin assigns only manager/support/user, only to those targets.
  for (const target of ['manager', 'support', 'user']) {
    for (const next of ['manager', 'support', 'user']) {
      assert.equal(canSetRole('admin', target, next), true, `admin ${target}->${next}`);
    }
    assert.equal(canSetRole('admin', target, 'admin'), false,
      'admin cannot create an admin');
  }
  assert.equal(canSetRole('admin', 'admin', 'user'), false,
    'admin cannot demote another admin');
  // Nobody demotes/assigns the owner; owner is never a set_role value.
  for (const actor of ROLES) {
    assert.equal(canSetRole(actor, 'owner', 'user'), false, `${actor} demote owner`);
    assert.equal(canSetRole(actor, 'user', 'owner'), false, `${actor} assign owner`);
  }
  // Manager/support/user assign nothing.
  for (const actor of ['manager', 'support', 'user']) {
    for (const target of ROLES) {
      for (const next of ROLES) {
        assert.equal(canSetRole(actor, target, next), false,
          `${actor} ${target}->${next}`);
      }
    }
  }
  assert.equal(canSetRole('owner', 'user', 'bogus'), false);
});

test('can() dispatcher mirrors the matrix', () => {
  assert.equal(can('support', 'view_users'), true);
  assert.equal(can('support', 'view_system'), true);
  assert.equal(can('support', 'view_audit'), false);
  assert.equal(can('manager', 'view_audit'), true);
  assert.equal(can('user', 'view_users'), false);
  assert.equal(can('manager', 'status', 'user'), true);
  assert.equal(can('manager', 'status', 'admin'), false);
  assert.equal(can('admin', 'delete', 'owner'), false);
  assert.equal(can('owner', 'delete', 'admin'), true);
  assert.equal(can('admin', 'set_modules', 'user'), true);
  assert.equal(can('manager', 'set_modules', 'user'), false);
  assert.equal(can('admin', 'set_role', 'user', 'manager'), true);
  assert.equal(can('admin', 'email_settings'), true);
  assert.equal(can('manager', 'email_test'), false);
  assert.equal(can('support', 'backups'), false);
  assert.equal(can('owner', 'transfer_ownership', 'admin'), true);
  assert.equal(can('admin', 'transfer_ownership', 'user'), false);
  assert.equal(can('owner', 'bogus_action', 'user'), false);
});

test('SQL 0007: five-role check, one owner, helpers, policies, triggers, RPC', () => {
  const sql = read('supabase/migrations/0007_v12_4.sql');
  assert.match(sql, /check \(role in \('owner', 'admin', 'manager', 'support', 'user'\)\)/);
  assert.match(sql, /pg_get_constraintdef\(oid\) ilike '%role%'/,
    'finds the existing (unnamed-in-source) role constraint by pattern');
  assert.match(sql, /where role = 'admin' and status = 'approved'\s+order by created_at asc, id asc/,
    'earliest approved admin promoted');
  assert.match(sql, /not exists \(select 1 from public\.profiles where role = 'owner'\)/);
  assert.match(sql, /create unique index if not exists profiles_one_owner_idx/);
  assert.match(sql, /role in \('owner', 'admin'\) and status = 'approved'/, 'is_admin');
  assert.match(sql, /create or replace function public\.is_staff\(\)/);
  assert.match(sql, /create or replace function public\.can_view_audit\(\)/);
  assert.match(sql, /create policy profiles_select_staff[\s\S]*?using \(public\.is_staff\(\)\)/);
  assert.match(sql, /create policy audit_log_select_audit[\s\S]*?using \(public\.can_view_audit\(\)\)/);
  // Direct client privilege changes blocked for everyone (no admin exception).
  assert.doesNotMatch(sql, /not \(public\.is_admin\(\) and old\.id <> auth\.uid\(\)\)/);
  assert.match(sql, /can only be changed through the admin actions/);
  // Owner protection binds service_role too: only the transfer flag passes.
  assert.match(sql, /current_setting\('app\.transfer_ownership', true\)/);
  assert.match(sql, /before update or delete on public\.profiles/);
  assert.match(sql, /The owner account cannot be deleted\. Transfer ownership first\./);
  // Transfer RPC: atomic swap, service_role only.
  assert.match(sql, /create or replace function public\.transfer_ownership\(p_old uuid, p_new uuid\)/);
  assert.match(sql, /set_config\('app\.transfer_ownership', '1', true\)/);
  assert.match(sql, /update public\.profiles set role = 'admin' where id = p_old;/);
  assert.match(sql, /update public\.profiles set role = 'owner' where id = p_new;/);
  assert.match(sql, /revoke all on function public\.transfer_ownership\(uuid, uuid\)\s+from public, anon, authenticated;/);
  assert.match(sql, /grant execute on function public\.transfer_ownership\(uuid, uuid\)\s+to service_role;/);
  assert.doesNotMatch(sql, /grant execute on function public\.transfer_ownership\(uuid, uuid\)\s+to authenticated/);
  // Stats RPCs are staff-viewable.
  assert.equal((sql.match(/if not public\.is_staff\(\) then/g) || []).length, 2);
  assert.match(sql, /\('schema_version', '12\.4\.0'\)/);
});

test('SQL files: upgrade-v12.4 = 0007 verbatim; setup/upgrade carry the delta', () => {
  const mig = read('supabase/migrations/0007_v12_4.sql');
  assert.equal(read('upgrade-v12.4.sql'), mig);
  const setup = read('setup.sql');
  assert.match(setup, /v13\.20\.3 -- complete database setup/);
  assert.match(setup, /set role = 'owner', status = 'approved'/,
    'fresh install promotes first user to owner');
  assert.ok(setup.includes(mig), 'setup.sql ends with the 0007 body');
  assert.ok(read('upgrade.sql').includes(mig), 'upgrade.sql carries the 0007 body');
  assert.match(read('scripts/build-sql.py'), /0007_v12_4\.sql/);
});

test('Edge admin-actions enforces the matrix + transfer_ownership', () => {
  const fn = read('supabase/functions/admin-actions/index.ts');
  assert.match(fn, /STAFF_ROLES\.includes\(callerProfile\.role\)/);
  assert.match(fn, /canManageTarget\(actorRole, target\.role\)/);
  assert.match(fn, /canDeleteTarget\(actorRole, target\.role\)/);
  assert.match(fn, /canSetModules\(actorRole, target\.role\)/);
  assert.match(fn, /canSetRole\(actorRole, target\.role, role\)/);
  assert.match(fn, /STAFF_ROLES\.includes\(role\)/,
    'staff roles need approved + verified');
  assert.match(fn, /Ownership cannot be assigned as a role/);
  assert.match(fn, /action === "transfer_ownership"/);
  assert.match(fn, /actorRole !== "owner"/);
  assert.match(fn, /anon\.auth\.signInWithPassword/);
  assert.match(fn, /svc\.rpc\("transfer_ownership", \{\s+p_old: caller\.id,\s+p_new: userId,/);
  assert.match(fn, /admin_transfer_ownership/);
  assert.match(fn, /ownership_received/);
  assert.match(fn, /ownership_transferred/);
  const bundle = read('edge-functions/admin-actions.ts');
  assert.match(bundle, /FinJournal OS v13.18.1 — admin-actions/);
  assert.match(bundle, /transfer_ownership/);
});

test('Edge send-email / delete-account / ai-assistant role gates', () => {
  const mail = read('supabase/functions/send-email/index.ts');
  assert.match(mail, /callerProfile\.role === "owner" \|\|\s+callerProfile\.role === "admin"/,
    'status/test/notices owner+admin only');
  assert.match(mail, /\.in\("role", \["owner", "admin", "manager"\]\)/,
    'new-request notice goes to owner/admin/manager');
  const del = read('supabase/functions/delete-account/index.ts');
  assert.match(del, /profile\?\.role === "owner"/);
  assert.match(del, /owner_cannot_delete/);
  assert.match(del, /Transfer ownership to another approved user first/);
  const ai = read('supabase/functions/ai-assistant/index.ts');
  assert.match(ai, /profile\.role !== "owner" && profile\.role !== "admin"/,
    'module bypass owner/admin only');
  const email = read('supabase/functions/_shared/email.ts');
  for (const role of ['owner', 'admin', 'manager', 'support', 'user']) {
    assert.match(email, new RegExp(`${role}: "You are|${role}: "Your FinJournal`),
      `role_changed notice covers ${role}`);
  }
});

test('api.js: roles import, route levels, transfer route, owner guards', () => {
  const api = read('src/api.js');
  assert.match(api, /from '\.\/roles\.js'/);
  assert.match(api, /role: ROLES\.includes\(profile\.role\) \? profile\.role : 'user'/,
    'serializeUser passes the five roles through');
  assert.match(api, /isAdmin: isAdminLevel\(role\)/, 'module bypass owner/admin');
  assert.match(api, /isStaff: isStaff\(role\)/);
  assert.match(api, /canViewAudit: canViewAudit\(role\)/);
  assert.match(api, /adminUsers\(await requireContext\(\{ staff: true \}\)/);
  assert.match(api, /adminSystem\(await requireContext\(\{ staff: true \}\)\)/);
  assert.match(api, /adminAuditLog\(await requireContext\(\{ audit: true \}\)/);
  assert.match(api, /adminEmailTest\(await requireContext\(\{ admin: true \}\)\)/);
  assert.match(api, /adminBackupsStatus\(await requireContext\(\{ admin: true \}\)\)/);
  assert.match(api, /is\('admin', 'transfer-ownership'\) && method === 'POST'/);
  assert.match(api, /action: 'transfer_ownership', user_id: userId, password/);
  assert.match(api, /canManageTarget\(ctx\.role, targetRole\)/);
  assert.match(api, /canSetRole\(ctx\.role, targetRole, nextRole\)/);
  assert.match(api, /canSetModules\(ctx\.role, targetRole\)/);
  assert.match(api, /canDeleteTarget\(ctx\.role, targetRole\)/);
  assert.match(api, /cleanEnum\(body\.role, ROLES/);
  assert.match(api, /ctx\.isOwner/, 'owner self-delete pre-check');
});
