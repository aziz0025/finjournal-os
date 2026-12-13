import React, { useEffect, useState } from 'react';
import { Empty, Loading, ErrorBox, SectionHead, Stat } from '../components/ui.jsx';
import { PageHead } from '../components/common.jsx';
import { db, friendlyError } from '../lib/db.js';
import { fmtBytes, fmtDateTime, fmtMoney, monthlyFinance, tradeAnalytics } from '../lib/money.js';

const MODULES = ['finance', 'budgets', 'planning', 'work', 'trading', 'ai', 'reports'];
const isOnline = (p) => p.last_seen_at && (Date.now() - new Date(p.last_seen_at).getTime()) < 5 * 60 * 1000;

export function Admin({ ctx }) {
  const [users, setUsers] = useState(null);
  const [stats, setStats] = useState(null);
  const [storage, setStorage] = useState(null);
  const [audit, setAudit] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState(null);

  async function load() {
    setError('');
    try {
      const profiles = await db.list('profiles', { order: 'created_at', ascending: false });
      setUsers(profiles);
    } catch (err) { setError(friendlyError(err)); setUsers([]); }
    db.rpc('project_stats').then(setStats).catch(() => setStats(null));
    db.rpc('user_storage_stats').then(setStorage).catch(() => setStorage(null));
    db.list('audit_log', { order: 'created_at', ascending: false })
      .then((rows) => setAudit(rows.slice(0, 50))).catch(() => setAudit([]));
  }
  useEffect(() => { load(); }, []);

  /* The schema deliberately gives admins NO direct update policy on other
     profiles (protect_profile_privileges trigger), so approve / reject /
     block / unblock / set_modules / delete_user all go through the
     admin-actions Edge Function, which verifies the caller is an admin. */
  async function setStatus(user, status) {
    setBusyId(user.id); setError(''); setNotice('');
    try {
      const action = { approved: 'approve', rejected: 'reject', blocked: 'block', unblock: 'unblock' }[status];
      await db.invokeFn('admin-actions', { action, user_id: user.id });
      const kind = status === 'approved' ? 'approval' : status === 'rejected' ? 'rejection' : null;
      if (kind) db.invokeFn('send-email', { kind, user_id: user.id }).catch(() => {});
      setNotice(`${user.email} is now ${status === 'unblock' ? 'approved' : status}.`);
      await load();
    } catch (err) { setError(friendlyError(err)); } finally { setBusyId(null); }
  }
  async function toggleModule(user, mod) {
    const modules = { ...(user.modules || {}), [mod]: !(user.modules || {})[mod] };
    setBusyId(user.id); setError('');
    try {
      await db.invokeFn('admin-actions', { action: 'set_modules', user_id: user.id, modules });
      setUsers((list) => list.map((u) => (u.id === user.id ? { ...u, modules } : u)));
    } catch (err) { setError(friendlyError(err)); } finally { setBusyId(null); }
  }
  async function deleteUser(user) {
    if (!window.confirm(`Delete ${user.email} and all their data permanently?`)) return;
    setBusyId(user.id); setError(''); setNotice('');
    try {
      await db.invokeFn('admin-actions', { action: 'delete_user', user_id: user.id });
      setNotice(`${user.email} deleted.`);
      await load();
    } catch (err) { setError(friendlyError(err)); } finally { setBusyId(null); }
  }

  if (users === null) return <Loading label="Loading users…" />;
  const online = users.filter(isOnline);
  const storageByUser = new Map((storage || []).map((r) => [r.user_id || r.id, r]));
  const statEntries = stats && typeof stats === 'object' ? Object.entries(stats) : [];

  return (
    <div className="stack">
      <PageHead title="Admin" sub="Users, approvals, modules, project statistics and audit log." />
      <ErrorBox message={error} onRetry={load} />
      {notice && <div className="alert alert-ok" role="status">{notice}</div>}
      <div className="kpi-grid">
        <Stat label="Users" value={users.length} sub={`${users.filter((u) => u.status === 'pending').length} pending · ${users.filter((u) => u.status === 'approved').length} approved`} />
        <Stat label="Online now" value={online.length} sub={online.map((u) => u.email).join(', ') || 'Nobody in the last 5 minutes'} />
        {statEntries.slice(0, 6).map(([k, v]) => (
          <Stat key={k} label={k.replace(/_/g, ' ')}
            value={typeof v === 'number' && /bytes|storage|size/.test(k) ? fmtBytes(v) : String(v)} />
        ))}
        {!statEntries.length && <Stat label="Project stats" value="—" sub="project_stats() RPC not available yet" />}
      </div>

      <div className="card">
        <SectionHead title="Users" />
        {!users.length && <Empty title="No users yet" />}
        {!!users.length && (
          <div className="table-wrap"><table>
            <thead><tr><th>User</th><th>Status</th><th>Last seen</th><th>Storage</th><th>Modules</th><th>Actions</th></tr></thead>
            <tbody>{users.map((u) => {
              const st = storageByUser.get(u.id);
              return (
                <tr key={u.id}>
                  <td><strong>{u.name || '—'}</strong><span className="muted small"> {u.email} · {u.role}</span>
                    {isOnline(u) && <span className="badge badge-open"> online{u.current_page ? ` · ${u.current_page}` : ''}</span>}</td>
                  <td><span className={`badge ${u.status === 'approved' ? 'badge-open' : u.status === 'pending' ? 'badge-pending' : 'badge-closed'}`}>{u.status}</span></td>
                  <td className="muted small">{u.last_seen_at ? fmtDateTime(u.last_seen_at) : '—'}</td>
                  <td className="muted small">{st ? fmtBytes(st.total_bytes ?? st.storage_bytes ?? st.bytes) : '—'}</td>
                  <td>{MODULES.map((mod) => (
                    <label key={mod} className="switch-row" style={{ display: 'inline-flex', marginRight: 8 }}>
                      <input type="checkbox" style={{ width: 'auto' }} disabled={busyId === u.id}
                        checked={Boolean((u.modules || {})[mod])} onChange={() => toggleModule(u, mod)} /> {mod}
                    </label>
                  ))}</td>
                  <td><span className="row" style={{ flexWrap: 'nowrap' }}>
                    {u.status !== 'approved' && <button type="button" className="btn btn-gold btn-sm" disabled={busyId === u.id} onClick={() => setStatus(u, 'approved')}>Approve</button>}
                    {u.status === 'pending' && <button type="button" className="btn btn-ghost btn-sm" disabled={busyId === u.id} onClick={() => setStatus(u, 'rejected')}>Reject</button>}
                    {u.status !== 'blocked'
                      ? <button type="button" className="btn btn-ghost btn-sm" disabled={busyId === u.id} onClick={() => setStatus(u, 'blocked')}>Block</button>
                      : <button type="button" className="btn btn-ghost btn-sm" disabled={busyId === u.id} onClick={() => setStatus(u, 'unblock')}>Unblock</button>}
                    {u.id !== ctx.userId && <button type="button" className="btn btn-danger btn-sm" disabled={busyId === u.id} onClick={() => deleteUser(u)}>Delete</button>}
                  </span></td>
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
        <p className="muted small" style={{ marginTop: 10 }}>
          Account actions run through the admin-actions Edge Function, which verifies
          you are an approved administrator before changing anything.
        </p>
      </div>

      <div className="card">
        <SectionHead title="Audit log" sub="Latest 50 events." />
        {!audit.length && <Empty title="No audit events yet" />}
        {!!audit.length && (
          <div className="table-wrap"><table>
            <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Details</th></tr></thead>
            <tbody>{audit.map((a) => (
              <tr key={a.id}><td className="muted small">{fmtDateTime(a.created_at)}</td>
                <td className="muted small">{users.find((u) => u.id === a.actor_id)?.email || a.actor_id || '—'}</td>
                <td>{a.action}</td>
                <td className="muted small">{typeof a.details === 'string' ? a.details : JSON.stringify(a.details || {})}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </div>
  );
}

export function AiAssistant({ ctx }) {
  const { data, base, rates } = ctx;
  const [messages, setMessages] = useState([{
    role: 'ai',
    text: 'Ask me about your finances or trading. I only see a summary of your own data, and only when the AI Edge Function is configured.',
  }]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  function summary() {
    const rows = monthlyFinance(data.transactions, data.transaction_types, base, rates, []);
    const last = rows[rows.length - 1] || {};
    const analytics = tradeAnalytics(data.trades, base, rates);
    return {
      base_currency: base,
      accounts: data.accounts.length,
      transactions: data.transactions.length,
      latest_month: last,
      trading: {
        closed: analytics.closedCount, win_rate: Math.round(analytics.winRate * 10) / 10,
        net_pnl: Math.round(analytics.netPnl * 100) / 100,
        profit_factor: analytics.profitFactor === Infinity ? null : Math.round(analytics.profitFactor * 100) / 100,
        max_drawdown: Math.round(analytics.maxDrawdown * 100) / 100,
        by_strategy: analytics.byStrategy.slice(0, 5),
      },
      budgets: data.budgets.filter((b) => !b.archived).length,
      goals: data.goals.map((g) => ({ name: g.name, target: g.target_amount, currency: g.currency })),
    };
  }

  async function send() {
    const text = input.trim();
    if (!text || busy) return;
    setMessages((m) => [...m, { role: 'user', text }]);
    setInput(''); setBusy(true);
    try {
      const res = await db.invokeFn('ai-assistant', { question: text, message: text, summary: summary() });
      if (res?.ok === false) throw new Error(res.message || 'The AI assistant is not set up.');
      const reply = res?.answer || res?.reply || res?.message || res?.text || 'No reply was returned.';
      setMessages((m) => [...m, { role: 'ai', text: String(reply) }]);
    } catch (err) {
      setUnavailable(true);
      setMessages((m) => [...m, {
        role: 'ai',
        text: `The AI assistant is not available: ${friendlyError(err)} Your data summary was not sent anywhere else.`,
      }]);
    } finally { setBusy(false); }
  }

  return (
    <div>
      <PageHead title="AI Assistant" sub="Optional. Uses the ai-assistant Edge Function with a summary of your own data only." />
      {unavailable && (
        <div className="alert alert-info" role="status">
          AI is not configured on this project yet. Deploy the ai-assistant Edge Function to enable it — everything else works without it.
        </div>
      )}
      <div className="card">
        <div className="chat-log">
          {messages.map((m, i) => <div key={i} className={`msg msg-${m.role}`}>{m.text}</div>)}
          {busy && <div className="msg msg-ai muted">Thinking…</div>}
        </div>
        <div className="chat-input">
          <textarea value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ask about your budget, saving or trading…"
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
          <button type="button" className="btn btn-gold" disabled={busy || !input.trim()} onClick={send}>Send</button>
        </div>
        <p className="muted small" style={{ marginTop: 10 }}>
          Summary sent with each question: account/transaction counts, latest month totals in {base}
          {' '}({fmtMoney(summary().latest_month?.net || 0, base)} net), trading statistics and goal names. No passwords, no other users' data.
        </p>
      </div>
    </div>
  );
}
