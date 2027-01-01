import React, { useCallback, useEffect, useState } from 'react';
import { api, asList, describeError } from '../api.js';
import { fmtDate, humanLabel } from '../utils.js';
import { CollapsibleSection, Empty, ErrorBox, Field, Icon, Loading, Modal, SectionNav, Stat, useSections, useNotice } from '../components/ui.jsx';
import SystemPanel from '../components/SystemPanel.jsx';
import FilesAccess from '../components/FilesAccess.jsx';
import AiUsagePanel from '../components/AiUsagePanel.jsx';
import { ROLE_DESCRIPTIONS, ROLE_LABELS, ROLES, assignableRoles, canDeleteTarget, canManageTarget, canSetModules, canSetRole, canViewAudit, isAdminLevel } from '../roles.js';
import { AuditLogCard, BackupsCard, EmailSettingsCard } from '../components/AdminTools.jsx';
import { sectionSearchKeywords } from '../lib/i18n.js';

const MODULES = [
  ['finance', 'Finance'], ['budget', 'Budgets'], ['planning', 'Planning'],
  ['work', 'Work Hours'], ['shopping', 'Shopping'], ['trading', 'Trading'],
  ['ai', 'AI Assistant'], ['reports', 'Reports'],
];

const statusLabel = (u) => humanLabel(u.status, 'Unknown');

export default function Admin({ currentUser, sub, onSubChange }) {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useNotice();
  const [busyId, setBusyId] = useState(null);
  const [deleting, setDeleting] = useState(null); // user being deleted
  const [transferring, setTransferring] = useState(null); // user receiving ownership
  const [transferPassword, setTransferPassword] = useState('');
  const [transferError, setTransferError] = useState('');
  const actorRole = currentUser?.role || 'user';
  const [deleteText, setDeleteText] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [systemRefresh, setSystemRefresh] = useState(0);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      setUsers(asList(await api('/admin/users')));
    } catch (e) { setError(describeError(e)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function patch(user, body, message) {
    setBusyId(user.id); setError(''); setNotice('');
    try {
      const updated = await api(`/admin/users/${user.id}`, { method: 'PATCH', body });
      setUsers((list) => list.map((u) => (u.id === user.id ? { ...u, ...(updated?.user || updated || body) } : u)));
      setNotice(message);
    } catch (e) { setError(describeError(e)); } finally { setBusyId(null); }
  }

  async function deleteUser() {
    if (!deleting || deleteText !== 'DELETE') return;
    setBusyId(deleting.id); setDeleteError('');
    const previous = users;
    const target = deleting;
    setUsers((list) => list.filter((u) => u.id !== target.id)); // optimistic
    try {
      await api(`/admin/users/${target.id}`, { method: 'DELETE', body: { confirmation: 'DELETE' } });
      await load(); // refetch before claiming success
      setSystemRefresh((n) => n + 1);
      setDeleting(null); setDeleteText('');
      setNotice(`${target.email} and all of their data were permanently deleted.`);
    } catch (e) {
      setUsers(previous);
      setDeleteError(describeError(e));
    } finally { setBusyId(null); }
  }

  const adminCount = users.filter((u) => u.role === 'admin').length;

  async function transferOwnership() {
    if (!transferring || !transferPassword) return;
    setBusyId(transferring.id); setTransferError('');
    try {
      await api('/admin/transfer-ownership', { method: 'POST', body: { user_id: transferring.id, password: transferPassword } });
      setNotice(`Ownership transferred to ${transferring.email}. You are now an Admin — please reload the page.`);
      setTransferring(null); setTransferPassword('');
      await load();
    } catch (e) { setTransferError(describeError(e)); } finally { setBusyId(null); }
  }
  const counts = {
    total: users.length,
    unverified: users.filter((u) => u.status === 'unverified' || u.email_verified === false).length,
    pending: users.filter((u) => u.status === 'pending').length,
    active: users.filter((u) => ['active', 'approved'].includes(u.status)).length,
    blocked: users.filter((u) => ['blocked', 'rejected', 'disabled'].includes(u.status)).length,
  };
  // A user can be deleted unless it is you, or the last remaining admin.
  const canDelete = (u) =>
    String(u.id) !== String(currentUser?.id) && canDeleteTarget(actorRole, u.role || 'user');

  const allSections = [
    { id: 'overview', label: 'Overview', keywords: 'project system supabase database storage online users status health' },
    { id: 'ai-usage', label: 'AI usage', keywords: 'ai assistant claude tokens credit cost usage' },
    { id: 'files', label: 'Files', keywords: 'files cubby server address link access' },
    { id: 'email', label: 'Email settings', keywords: 'email verification recovery test delivery resend sender' },
    { id: 'backups', label: 'Project backups', keywords: 'backup supabase platform database restore personal my backup' },
    { id: 'audit', label: 'Audit log', keywords: 'audit history events who did what login backup restore approval' },
    { id: 'users', label: 'Users', keywords: 'approve block activate modules roles pending registration' },
  ];
  const sections = allSections.filter((secDef) => (
    (secDef.id !== 'email' && secDef.id !== 'backups' || isAdminLevel(actorRole))
    && (!['ai-usage', 'files'].includes(secDef.id) || actorRole === 'owner')
    && (secDef.id !== 'audit' || canViewAudit(actorRole))));
  // Search matches the current language too (رمز عبور / Passwort /
  // پشتیبان), not only the English keywords above.
  const searchableSections = sections.map((s) => ({
    ...s, keywords: sectionSearchKeywords(s),
  }));
  const sec = useSections(searchableSections, {
    defaultOpen: ['overview'], activeId: sub, onActiveChange: onSubChange,
  });
  const sectionProps = (id) => ({
    id, open: sec.isOpen(id), hidden: sec.isHidden(id), onToggle: sec.toggle,
  });

  return (
    <div>
      <div className="page-head"><h2>Admin</h2><p className="page-intro intro-text">Approve users and control which modules each person can use. You never see other users&apos; financial data here. Your role: <strong>{ROLE_LABELS[actorRole] || actorRole}</strong> — {ROLE_DESCRIPTIONS[actorRole]}</p></div>
      <SectionNav sections={searchableSections} activeId={sec.active} onSelect={sec.select}
        matchingIds={sec.search.trim() ? sec.visibleSections.map((s) => s.id) : undefined}
        search={sec.search} onSearch={sec.setSearch} searchLabel="Search" />
      <ErrorBox message={error} onRetry={load} />
      {notice && <div className="alert alert-ok" role="status">{notice}</div>}
      {sec.search && !sec.visibleSections.length && (
        <div className="card section-empty">
          No admin sections match “{sec.search}”.{' '}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => sec.setSearch('')}>Clear search</button>
        </div>
      )}
      {loading ? <Loading /> : (
        <>
          <CollapsibleSection {...sectionProps('overview')} title="Overview"
            sub="User counts, project health, storage and who is online now.">
          <div className="grid grid-5 grouped-stats kpi-cards">
            <Stat accent="trading" label="Users" value={counts.total} />
            <Stat accent="debt" label="Email not verified" value={counts.unverified} tone={counts.unverified ? 'gold' : ''} />
            <Stat accent="debt" label="Pending approval" value={counts.pending} tone={counts.pending ? 'gold' : ''} />
            <Stat accent="income" label="Active" value={counts.active} tone="pos" />
            <Stat accent="expense" label="Blocked" value={counts.blocked} tone={counts.blocked ? 'neg' : ''} />
          </div>

          <SystemPanel refreshKey={systemRefresh} />
          </CollapsibleSection>

          {actorRole === 'owner' && (<CollapsibleSection {...sectionProps('ai-usage')} title="AI usage"
            sub="Tokens and credit of the AI assistant, for the whole project and per user. Only you, the Owner, can see this.">
            <AiUsagePanel />
          </CollapsibleSection>)}

          {actorRole === 'owner' && (<CollapsibleSection {...sectionProps('files')} title="Files"
            sub="A link to your own file server in the menu. Only you, the Owner, can change it and choose who sees it.">
            <FilesAccess users={users} />
          </CollapsibleSection>)}

          {isAdminLevel(actorRole) && (<CollapsibleSection {...sectionProps('email')} title="Email settings"
            sub="Verification codes, password recovery, admin notifications and emailed reports — configured once here for the whole project.">
            <EmailSettingsCard adminEmail={currentUser?.email} />
          </CollapsibleSection>)}

          {isAdminLevel(actorRole) && (<CollapsibleSection {...sectionProps('backups')} title="Project backups"
            sub="Database backups are managed by Supabase for the whole project. Each person’s own “My backup” in Settings is a downloadable JSON copy of only their data and only ever affects their own account.">
            <BackupsCard />
          </CollapsibleSection>)}

          {canViewAudit(actorRole) && (<CollapsibleSection {...sectionProps('audit')} title="Audit log"
            sub="Backups, restores and account changes in this project, with who did them and when.">
            <AuditLogCard />
          </CollapsibleSection>)}

          <CollapsibleSection {...sectionProps('users')} title="Users"
            sub="New registrations first verify their email with a 6-digit code, then wait here for your approval. You also get an email notification for each account request.">
          <div className="card" style={{ marginBottom: 12 }}>
            <strong>Roles</strong>
            <div className="stack" style={{ marginTop: 8 }}>
              {ROLES.map((r) => (
                <p className="muted small" key={r} style={{ lineHeight: 1.55, margin: 0 }}>
                  <span className="badge">{ROLE_LABELS[r]}</span> {ROLE_DESCRIPTIONS[r]}
                </p>
              ))}
            </div>
          </div>
          {users.length ? (
            <div className="stack admin-user-list">
              {users.map((u) => {
                const unverified = u.status === 'unverified' || u.email_verified === false;
                const isSelf = String(u.id) === String(currentUser?.id);
                return (
                  <div className={`card admin-user-entry ${unverified ? 'user-unverified' : ''}`} key={u.id}>
                    <div className="row admin-user-head">
                      <div className="admin-user-identity">
                        <strong data-no-translate>{u.full_name || '—'}</strong>
                        <div className="muted small" style={{ overflowWrap: 'anywhere' }}><span data-no-translate>{u.email}</span>{u.created_at ? ` · joined ${fmtDate(u.created_at)}` : ''}</div>
                      </div>
                      <span className="admin-user-badges">
                        <span className="badge badge-nowrap">{ROLE_LABELS[u.role] || humanLabel(u.role || 'user')}</span>
                        <span className={`badge badge-nowrap badge-${u.status}`}>{statusLabel(u)}</span>
                        {u.email_verified != null && (
                          <span className={`badge badge-nowrap ${u.email_verified ? 'badge-open' : 'badge-unverified'}`}>
                            {u.email_verified ? <><Icon name="check" size={16} /> Email verified</> : <><Icon name="x" size={16} /> Email not verified</>}
                          </span>
                        )}
                      </span>
                      <span className="spacer" />
                      {u.status === 'pending' && !unverified && canManageTarget(actorRole, u.role || 'user') && (
                        <>
                          <button className="btn btn-gold btn-sm" disabled={busyId === u.id} onClick={() => patch(u, { status: 'approved' }, `${u.email} approved.`)}>Approve</button>
                          <button className="btn btn-danger btn-sm" disabled={busyId === u.id} onClick={() => patch(u, { status: 'blocked' }, `${u.email} rejected and blocked.`)}>Reject</button>
                        </>
                      )}
                      {['active', 'approved'].includes(u.status) && !isSelf && canManageTarget(actorRole, u.role || 'user') && (
                        <button className="btn btn-danger btn-sm" disabled={busyId === u.id} onClick={() => patch(u, { status: 'blocked' }, `${u.email} blocked.`)}>Block</button>
                      )}
                      {['blocked', 'rejected', 'disabled'].includes(u.status) && !unverified && canManageTarget(actorRole, u.role || 'user') && (
                        <button className="btn btn-gold btn-sm" disabled={busyId === u.id} onClick={() => patch(u, { status: 'approved' }, `${u.email} activated.`)}>Activate</button>
                      )}
                      {canDelete(u) && (
                        <button className="btn btn-danger btn-sm" disabled={busyId === u.id}
                          onClick={() => { setDeleting(u); setDeleteText(''); setDeleteError(''); }}>
                          Delete user
                        </button>
                      )}
                    </div>
                    {unverified && (
                      <p className="muted small" style={{ marginTop: 12, lineHeight: 1.55 }}>
                        This person registered but has not entered the 6-digit verification code
                        emailed to them yet, so the account cannot be approved. Ask them to check
                        their inbox (and spam folder) or use “Resend code” on the sign-in screen.
                        If no email arrives, check Email settings above (Admin → Email settings) and send a test email.
                      </p>
                    )}
                    <div className="module-toggle-grid module-toggle-grid-4x2">
                      {MODULES.map(([key, label]) => (
                        <div className="switch-row" key={key}>
                          <span className="small">{label}</span>
                          <span className="switch">
                            <input type="checkbox" checked={['budget', 'planning', 'work', 'shopping'].includes(key) ? u.modules?.[key] !== false : Boolean(u.modules?.[key])} disabled={busyId === u.id || !canSetModules(actorRole, u.role || 'user')}
                              aria-label={`${label} for ${u.email}`}
                              onChange={(e) => patch(u, { modules: { ...(u.modules || {}), [key]: e.target.checked } }, `${label} ${e.target.checked ? 'enabled' : 'disabled'} for ${u.email}.`)} />
                            <span className="switch-track" />
                          </span>
                        </div>
                      ))}
                    </div>
                    <div className="row admin-user-role-row" style={{ marginTop: 12 }}>
                      <span className="muted small">Role:</span>
                      <select value={u.role || 'user'} disabled={busyId === u.id || isSelf || !assignableRoles(actorRole).length || u.role === 'owner' || (actorRole === 'admin' && u.role === 'admin')} aria-label={`Role for ${u.email}`}
                        onChange={(e) => { if (canSetRole(actorRole, u.role || 'user', e.target.value)) patch(u, { role: e.target.value }, `${u.email} is now ${ROLE_LABELS[e.target.value] || e.target.value}.`); }} style={{ width: 190, padding: '6px 10px' }}>
                        {[...new Set([u.role || 'user', ...assignableRoles(actorRole)])].map((r) => (
                          <option key={r} value={r}>{ROLE_LABELS[r] || r}</option>
                        ))}
                      </select>
                      {u.role === 'owner' && <span className="muted small">Owner (creator) — protected: nobody else can demote, block or delete this account.</span>}
                      {actorRole === 'owner' && !isSelf && ['active', 'approved'].includes(u.status) && u.email_verified !== false && (
                        <button className="btn btn-ghost btn-sm" disabled={busyId === u.id}
                          onClick={() => { setTransferring(u); setTransferPassword(''); setTransferError(''); }}>
                          Transfer ownership
                        </button>
                      )}
                      {isSelf && <span className="muted small">This is you — your own role and status cannot be changed here, and you cannot delete yourself here. Use Settings → Delete my account if you really mean it.</span>}
                      {!isSelf && actorRole === 'admin' && u.role === 'admin' && (
                        <span className="muted small">Only the Owner can manage Admins.</span>
                      )}
                      {actorRole === 'support' && isSelf && (
                        <span className="muted small">Support / Moderator is read-only.</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : <div className="card"><Empty icon="admin" title="No users yet" hint="Registered users awaiting approval will appear here." /></div>}
          </CollapsibleSection>
        </>
      )}

      {transferring && (
        <Modal title="Transfer ownership" dismissible={busyId !== transferring.id}
          onClose={() => { if (busyId !== transferring.id) setTransferring(null); }}>
          <p style={{ lineHeight: 1.6 }}>
            Make <strong data-no-translate>{transferring.full_name || transferring.email}</strong> (<span data-no-translate>{transferring.email}</span>) the
            new <strong>Owner</strong> of FinJournal OS? You will become an Admin and will no longer be
            able to manage Admins or transfer ownership back. Enter your password to confirm.
          </p>
          <div style={{ marginTop: 16 }}>
            <Field label="Your password">
              <input type="password" value={transferPassword} autoComplete="current-password"
                onChange={(e) => setTransferPassword(e.target.value)} />
            </Field>
          </div>
          <ErrorBox message={transferError} />
          <div className="form-actions">
            <button className="btn btn-ghost" disabled={busyId === transferring.id} onClick={() => setTransferring(null)}>Cancel</button>
            <button className="btn btn-gold" disabled={!transferPassword || busyId === transferring.id} onClick={transferOwnership}>
              {busyId === transferring.id ? 'Transferring…' : 'Transfer ownership'}
            </button>
          </div>
        </Modal>
      )}

      {deleting && (
        <Modal title="Delete user permanently" dismissible={busyId !== deleting.id}
          onClose={() => { if (busyId !== deleting.id) setDeleting(null); }}>
          <p style={{ lineHeight: 1.6 }}>
            Delete <strong data-no-translate>{deleting.full_name || deleting.email}</strong> (<span data-no-translate>{deleting.email}</span>) and
            <strong> all of their data</strong> — accounts, transactions, trades and settings?
            This cannot be undone. Ask them to download their own “My backup” first if they might need their records.
          </p>
          <div style={{ marginTop: 16 }}>
            <Field label="Type DELETE to confirm">
              <input value={deleteText} autoComplete="off"
                onChange={(e) => setDeleteText(e.target.value)} placeholder="DELETE" />
            </Field>
          </div>
          <ErrorBox message={deleteError} />
          <div className="form-actions">
            <button className="btn btn-ghost" disabled={busyId === deleting.id} onClick={() => setDeleting(null)}>Cancel</button>
            <button className="btn btn-danger" disabled={deleteText !== 'DELETE' || busyId === deleting.id} onClick={deleteUser}>
              {busyId === deleting.id ? 'Deleting…' : 'Delete user permanently'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
