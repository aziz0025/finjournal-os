// FinJournal OS roles (v12.4.0) — single permission matrix shared by the
// frontend (both editions) and the Supabase api.js adapter. The server
// (Ubuntu backend / Supabase Edge Functions + SQL triggers) enforces the
// same rules; this file only decides what the UI shows and pre-checks.
//
// owner   Creator of the app. Exactly one. Cannot be demoted, blocked,
//         deleted or role-changed by anyone else; ownership moves only
//         through Transfer ownership with the owner's password.
// admin   Manages users, modules and system settings. Cannot touch the
//         Owner or other Admins, cannot create Admins/Owners.
// manager Approves/rejects/blocks regular users, views system + audit.
//         No role changes, no module or email settings.
// support Read-only: users list + system status. No changes at all.
// user    Own finance/trading data only.

export const ROLES = ['owner', 'admin', 'manager', 'support', 'user'];

export const ROLE_LABELS = {
  owner: 'Owner',
  admin: 'Admin',
  manager: 'Manager',
  support: 'Support / Moderator',
  user: 'User',
};

export const ROLE_DESCRIPTIONS = {
  owner: 'Creator of this app. Full control, including Admins. Nobody else can demote, block or delete the Owner; ownership can only be transferred by the Owner with their password.',
  admin: 'Manages users, module access and system settings. Cannot touch the Owner or other Admins, and cannot create Admins.',
  manager: 'Approves, rejects and blocks regular users; can view system status and the audit log. Cannot change roles, modules or email settings.',
  support: 'Read-only help role: can view the users list and system status, but cannot change anything.',
  user: 'Uses the app with their own private finance and trading data.',
};

export const STAFF_ROLES = ['owner', 'admin', 'manager', 'support'];

export const isStaff = (role) => STAFF_ROLES.includes(role);
export const isAdminLevel = (role) => role === 'owner' || role === 'admin';
export const canViewAudit = (role) => ['owner', 'admin', 'manager'].includes(role);

/** Roles this actor may assign through the role dropdown (never owner). */
export function assignableRoles(actorRole) {
  if (actorRole === 'owner') return ['admin', 'manager', 'support', 'user'];
  if (actorRole === 'admin') return ['manager', 'support', 'user'];
  return [];
}

/** Status actions (approve/reject/block/activate) on this target.
 * Nobody acts on the Owner (so the Owner cannot change their own
 * status); only the Owner acts on an Admin; a Manager only on
 * Support/User. Callers must still refuse acting on themselves. */
export function canManageTarget(actorRole, targetRole) {
  if (actorRole === 'owner') {
    return ['admin', 'manager', 'support', 'user'].includes(targetRole);
  }
  if (actorRole === 'admin') {
    return ['manager', 'support', 'user'].includes(targetRole);
  }
  if (actorRole === 'manager') return ['support', 'user'].includes(targetRole);
  return false;
}

/** Delete a user: Owner/Admin only; an Admin cannot delete the Owner
 * or another Admin. Self-deletion is refused by callers. */
export function canDeleteTarget(actorRole, targetRole) {
  if (actorRole === 'owner') {
    return ['admin', 'manager', 'support', 'user'].includes(targetRole);
  }
  if (actorRole === 'admin') {
    return ['manager', 'support', 'user'].includes(targetRole);
  }
  return false;
}

/** Module access: Owner/Admin only, an Admin only on Manager/Support/
 * User targets, and never on the Owner — the Owner's modules cannot be
 * restricted (enforced by the SQL owner-protection trigger too). */
export function canSetModules(actorRole, targetRole) {
  if (actorRole === 'owner') {
    return ['admin', 'manager', 'support', 'user'].includes(targetRole);
  }
  if (actorRole === 'admin') {
    return ['manager', 'support', 'user'].includes(targetRole);
  }
  return false;
}

/** Assign newRole to a target: Owner assigns Admin/Manager/Support/User
 * to non-Owner targets; Admin assigns only Manager/Support/User and
 * only to Manager/Support/User targets. 'owner' is never assignable
 * here — ownership moves only through transfer_ownership. */
export function canSetRole(actorRole, targetRole, newRole) {
  if (targetRole === 'owner' || newRole === 'owner') return false;
  if (!assignableRoles(actorRole).includes(newRole)) return false;
  if (actorRole === 'owner') {
    return ['admin', 'manager', 'support', 'user'].includes(targetRole);
  }
  if (actorRole === 'admin') {
    return ['manager', 'support', 'user'].includes(targetRole);
  }
  return false;
}

/** Generic dispatcher: can(actorRole, action, targetRole?, newRole?).
 * Actions: view_users, view_system, view_audit, status, delete,
 * set_modules, set_role, email_settings, email_test, backups,
 * transfer_ownership. */
export function can(actorRole, action, targetRole = null, newRole = null) {
  switch (action) {
    case 'view_users':
    case 'view_system':
      return isStaff(actorRole);
    case 'view_audit':
      return canViewAudit(actorRole);
    case 'status':
      return canManageTarget(actorRole, targetRole);
    case 'delete':
      return canDeleteTarget(actorRole, targetRole);
    case 'set_modules':
      return canSetModules(actorRole, targetRole);
    case 'set_role':
      return canSetRole(actorRole, targetRole, newRole);
    case 'email_settings':
    case 'email_test':
    case 'backups':
      return isAdminLevel(actorRole);
    case 'transfer_ownership':
      return actorRole === 'owner' && targetRole !== 'owner'
        && ROLES.includes(targetRole);
    default:
      return false;
  }
}
