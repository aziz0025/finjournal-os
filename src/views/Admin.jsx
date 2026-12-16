import React, { useCallback, useEffect, useState } from 'react';
import { api, asList, describeError } from '../api.js';
import { fmtDate, humanLabel } from '../utils.js';
import { CollapsibleSection, Empty, ErrorBox, Field, Icon, Loading, Modal, SectionNav, Stat, useSections, useNotice } from '../components/ui.jsx';
import SystemPanel from '../components/SystemPanel.jsx';
import { AuditLogCard, BackupsCard, EmailSettingsCard } from '../components/AdminTools.jsx';

const MODULES = [
  ['finance', 'Finance'], ['budget', 'Budgets'], ['planning', 'Planning'],
  ['work', 'Work Hours'], ['trading', 'Trading'], ['ai', 'AI Assistant'], ['reports', 'Reports'],
];

const statusLabel = (u) => humanLabel(u.status, 'Unknown');

export default function Admin({ currentUser, sub, onSubChange }) {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useNotice();
  const [busyId, setBusyId] = useState(null);
  const [deleting, setDeleting] = useState(null); // user being deleted
  const [deleteText, setDeleteText] = useState('');
  const [deleteError, setDeleteError] = useState('');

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
    try {
      await api(`/admin/users/${deleting.id}`, { method: 'DELETE', body: { confirmation: 'DELETE' } });
      setUsers((list) => list.filter((u) => u.id !== deleting.id));
      setNotice(`${deleting.email} and all of their data were permanently deleted.`);
      setDeleting(null); setDeleteText('');
    } catch (e) { setDeleteError(describeError(e)); } finally { setBusyId(null); }
  }

  const adminCount = users.filter((u) => u.role === 'admin').length;
  const counts = {
    total: users.length,
    unverified: users.filter((u) => u.status === 'unverified' || u.email_verified === false).length,
    pending: users.filter((u) => u.status === 'pending').length,
    active: users.filter((u) => ['active', 'approved'].includes(u.status)).length,
    blocked: users.filter((u) => ['blocked', 'rejected', 'disabled'].includes(u.status)).length,
  };
  // A user can be deleted unless it is you, or the last remaining admin.
  const canDelete = (u) =>
    String(u.id) !== String(currentUser?.id) && !(u.role === 'admin' && adminCount <= 1);

  const sections = [
    { id: 'overview', label: 'Overview', keywords: 'project system supabase database storage online users status health' },
    { id: 'email', label: 'Email settings', keywords: 'email verification recovery test delivery resend sender' },
    { id: 'backups', label: 'Project backups', keywords: 'backup supabase platform database restore personal my backup' },
    { id: 'audit', label: 'Audit log', keywords: 'audit history events who did what login backup restore approval' },
    { id: 'users', label: 'Users', keywords: 'approve block activate modules roles pending registration' },
  ];
  const sec = useSections(sections, {
    defaultOpen: ['overview', 'users'], activeId: sub, onActiveChange: onSubChange,
  });
  const sectionProps = (id) => ({
    id, open: sec.isOpen(id), hidden: sec.isHidden(id), onToggle: sec.toggle,
  });

  return (
    <div>
      <div className="page-head"><h2>Admin</h2><p>Approve users and control which modules each person can use. You never see other users&apos; financial data here.</p></div>
      <SectionNav sections={sections} activeId={sec.active} onSelect={sec.select}
        search={sec.search} onSearch={sec.setSearch} searchLabel="Search admin…" />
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
          <div className="grid grid-5">
            <Stat accent="trading" label="Users" value={counts.total} />
            <Stat accent="debt" label="Email not verified" value={counts.unverified} tone={counts.unverified ? 'gold' : ''} />
            <Stat accent="debt" label="Pending approval" value={counts.pending} tone={counts.pending ? 'gold' : ''} />
            <Stat accent="income" label="Active" value={counts.active} tone="pos" />
            <Stat accent="expense" label="Blocked" value={counts.blocked} tone={counts.blocked ? 'neg' : ''} />
          </div>

          <SystemPanel />
          </CollapsibleSection>

          <CollapsibleSection {...sectionProps('email')} title="Email settings"
            sub="Verification codes, password recovery, admin notifications and emailed reports — configured once here for the whole project.">
            <EmailSettingsCard adminEmail={currentUser?.email} />
          </CollapsibleSection>

          <CollapsibleSection {...sectionProps('backups')} title="Project backups"
            sub="Database backups are managed by Supabase for the whole project. Each person’s own “My backup” in Settings is a downloadable JSON copy of only their data and only ever affects their own account.">
            <BackupsCard />
          </CollapsibleSection>

          <CollapsibleSection {...sectionProps('audit')} title="Audit log"
            sub="Backups, restores and account changes in this project, with who did them and when.">
            <AuditLogCard />
          </CollapsibleSection>

          <CollapsibleSection {...sectionProps('users')} title="Users"
            sub="New registrations first verify their email with a 6-digit code, then wait here for your approval. You also get an email notification for each account request.">
          {users.length ? (
            <div className="stack">
              {users.map((u) => {
                const unverified = u.status === 'unverified' || u.email_verified === false;
                const isSelf = String(u.id) === String(currentUser?.id);
                return (
                  <div className={`card ${unverified ? 'user-unverified' : ''}`} key={u.id}>
                    <div className="row">
                      <div>
                        <strong>{u.full_name || '—'}</strong>
                        <div className="muted small" style={{ overflowWrap: 'anywhere' }} title={u.email}>{u.email}{u.created_at ? ` · joined ${fmtDate(u.created_at)}` : ''}</div>
                      </div>
                      <span className="badge">{humanLabel(u.role || 'user')}</span>
                      <span className={`badge badge-${u.status}`}>{statusLabel(u)}</span>
                      {u.email_verified != null && (
                        <span className={`badge ${u.email_verified ? 'badge-open' : 'badge-unverified'}`}>
                          {u.email_verified ? <><Icon name="check" size={13} /> Email verified</> : <><Icon name="x" size={13} /> Email not verified</>}
                        </span>
                      )}
                      <span className="spacer" />
                      {u.status === 'pending' && !unverified && (
                        <>
                          <button className="btn btn-gold btn-sm" disabled={busyId === u.id} onClick={() => patch(u, { status: 'approved' }, `${u.email} approved.`)}>Approve</button>
                          <button className="btn btn-danger btn-sm" disabled={busyId === u.id} onClick={() => patch(u, { status: 'blocked' }, `${u.email} rejected and blocked.`)}>Reject</button>
                        </>
                      )}
                      {['active', 'approved'].includes(u.status) && !isSelf && (
                        <button className="btn btn-danger btn-sm" disabled={busyId === u.id} onClick={() => patch(u, { status: 'blocked' }, `${u.email} blocked.`)}>Block</button>
                      )}
                      {['blocked', 'rejected', 'disabled'].includes(u.status) && !unverified && (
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
                      <p className="muted small" style={{ marginTop: 10, lineHeight: 1.55 }}>
                        This person registered but has not entered the 6-digit verification code
                        emailed to them yet, so the account cannot be approved. Ask them to check
                        their inbox (and spam folder) or use “Resend code” on the sign-in screen.
                        If no email arrives, check Email settings above (Admin → Email settings) and send a test email.
                      </p>
                    )}
                    <div className="grid grid-4" style={{ marginTop: 14 }}>
                      {MODULES.map(([key, label]) => (
                        <div className="switch-row" key={key}>
                          <span className="small">{label}</span>
                          <span className="switch">
                            <input type="checkbox" checked={['budget', 'planning', 'work'].includes(key) ? u.modules?.[key] !== false : Boolean(u.modules?.[key])} disabled={busyId === u.id}
                              aria-label={`${label} for ${u.email}`}
                              onChange={(e) => patch(u, { modules: { ...(u.modules || {}), [key]: e.target.checked } }, `${label} ${e.target.checked ? 'enabled' : 'disabled'} for ${u.email}.`)} />
                            <span className="switch-track" />
                          </span>
                        </div>
                      ))}
                    </div>
                    <div className="row" style={{ marginTop: 10 }}>
                      <span className="muted small">Role:</span>
                      <select value={u.role || 'user'} disabled={busyId === u.id || isSelf} aria-label={`Role for ${u.email}`}
                        onChange={(e) => patch(u, { role: e.target.value }, `${u.email} is now ${humanLabel(e.target.value)}.`)} style={{ width: 150, padding: '6px 10px' }}>
                        <option value="user">User</option><option value="admin">Admin</option>
                      </select>
                      {isSelf && <span className="muted small">This is you — your own role and status cannot be changed here, and you cannot delete yourself here. Use Settings → Delete my account if you really mean it.</span>}
                      {!isSelf && u.role === 'admin' && adminCount <= 1 && (
                        <span className="muted small">The last admin cannot be deleted.</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : <div className="card"><Empty title="No users yet" hint="Registered users awaiting approval will appear here." /></div>}
          </CollapsibleSection>
        </>
      )}

      {deleting && (
        <Modal title="Delete user permanently" dismissible={busyId !== deleting.id}
          onClose={() => { if (busyId !== deleting.id) setDeleting(null); }}>
          <p style={{ lineHeight: 1.6 }}>
            Delete <strong>{deleting.full_name || deleting.email}</strong> ({deleting.email}) and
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
