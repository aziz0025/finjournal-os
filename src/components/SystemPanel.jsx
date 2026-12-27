import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, describeError } from '../api.js';
import { fmtBytes, countLabel } from '../utils.js';
import { fmtDateTimeYear, getLocale, getNumberLocale } from '../lib/i18n.js';
import { Empty, ErrorBox, Icon, Loading, SectionHead } from './ui.jsx';

/* Admin "Project & system" panel — Supabase edition.
   There is no host to inspect here (no CPU/RAM/disk/uptime): this shows
   the Supabase project's database and file-storage usage, project
   facts, and who is online now. Auto-refreshes every 30s (pausable).

   Contract — GET /admin/system (api adapter / Edge Function, admin):
   {
     project: { name, ref, region, plan, status, postgres_version,
                app_version },
     database: { size_bytes, limit_bytes|null, used_percent|null,
                 records_total, tables_count,
                 largest_table: { name, records, size_bytes } | null },
     storage: { attachments_bytes, attachments_count,
                backups_bytes, backups_count, last_backup_at,
                size_bytes (= attachments + backups bytes),
                limit_bytes|null, used_percent|null },
     users: { total, approved, pending, blocked, online_count,
              online: [{ id, name, email, role, last_page,
                         last_seen_at }],
              storage: [{ id, name, email, attachments_bytes,
                          attachments_count, records, trades,
                          transactions, data_bytes, backups_bytes,
                          used_bytes }] },
     notes: [string], generated_at
   }
   limit_bytes/used_percent are null when the plan limit is unknown;
   the usage bar is then hidden rather than guessed. */

const num = (v) => (v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
/* Locale percent: Persian digits + ٪, German decimal comma.
 * (utils.fmtPct guesses 0.62-vs-62, so it cannot take a raw
 * percent value below 1 here.) */
const pctText = (v) => (num(v) === null ? '—' : new Intl.NumberFormat(
  getNumberLocale(),
  { style: 'percent', minimumFractionDigits: num(v) >= 100 ? 0 : 1, maximumFractionDigits: num(v) >= 100 ? 0 : 1 },
).format(num(v) / 100));
const localNum = (v) => (num(v) === null ? '—' : num(v).toLocaleString(getNumberLocale()));
const countText = (v, label) => (num(v) === null ? '—' : countLabel(num(v), label));
const toneClass = (pct) => (num(pct) === null ? '' : num(pct) > 90 ? 'danger' : num(pct) > 75 ? 'warn' : '');
const valueTone = (pct) => (num(pct) === null ? '' : num(pct) > 90 ? 'danger-value' : num(pct) > 75 ? 'warn-text' : '');
/** used_percent from the adapter, else size/limit, else null. */
const usedPercent = (part) => {
  if (num(part?.used_percent) !== null) return num(part.used_percent);
  const size = num(part?.size_bytes ?? part?.total_bytes);
  const limit = num(part?.limit_bytes);
  return size !== null && limit > 0 ? (size / limit) * 100 : null;
};

export function fmtUptime(seconds) {
  const s = num(seconds);
  if (s === null) return '—';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${localNum(d)}d ${localNum(h)}h`;
  if (h > 0) return `${localNum(h)}h ${localNum(m)}m`;
  if (m > 0) return `${localNum(m)}m`;
  return `${localNum(Math.floor(s))}s`;
}

export function relativeTime(iso) {
  if (!iso) return '—';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return String(iso);
  const diff = Math.max(0, Date.now() - t);
  if (diff < 45000) return 'just now';
  const mins = Math.round(diff / 60000);
  if (mins < 60) return `${localNum(mins)} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${localNum(hours)} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? '1 day ago' : `${localNum(days)} days ago`;
}

function UsageBar({ pct }) {
  const p = num(pct);
  if (p === null) return null;
  return (
    <div className="storage-bar" role="progressbar" aria-valuenow={Math.round(p)}
      aria-valuemin="0" aria-valuemax="100">
      <div className={toneClass(p)} style={{ width: `${Math.min(100, Math.max(0, p))}%` }} />
    </div>
  );
}

function Row({ label, value }) {
  return <div className="system-row"><span>{label}</span><strong title={typeof value === 'string' ? value : undefined}>{value}</strong></div>;
}

export default function SystemPanel({ refreshKey = 0 }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [paused, setPaused] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const inFlight = useRef(false);

  const load = useCallback(async () => {
    // Never stack overlapping polls: a slow response must not pile up
    // requests, and a hidden tab does not need fresh numbers.
    if (inFlight.current) return;
    inFlight.current = true;
    setRefreshing(true);
    try {
      const res = await api('/admin/system');
      setData(res);
      setError('');
      setUpdatedAt(new Date());
    } catch (e) {
      setError(describeError(e));
    } finally {
      inFlight.current = false;
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { load(); }, [load, refreshKey]);
  useEffect(() => {
    if (paused) return undefined;
    const id = setInterval(() => { if (!document.hidden) load(); }, 30000);
    return () => clearInterval(id);
  }, [paused, load]);

  const project = data?.project || {};
  const database = data?.database || {};
  const storage = data?.storage || {};
  const users = data?.users || {};
  const online = Array.isArray(users.online) ? users.online : [];
  const perUser = [...(Array.isArray(users.storage) ? users.storage : [])]
    .sort((a, b) => Number(b.used_bytes || 0) - Number(a.used_bytes || 0));
  const maxUserTotal = Math.max(1, ...perUser.map((u) => Number(u.used_bytes || 0)));
  const sumUserTotal = perUser.reduce((n, u) => n + Number(u.used_bytes || 0), 0);
  const dbPct = usedPercent(database);
  const storagePct = usedPercent(storage);
  const appParts = [
    ['Database', database.size_bytes],
    ['Uploads & attachments', storage.attachments_bytes],
    ['Backups', storage.backups_bytes],
  ].filter(([, v]) => num(v) !== null);
  const appTotal = appParts.reduce((n, [, v]) => n + Number(v || 0), 0);
  const appPartsTotal = appTotal;

  return (
    <div>
      <SectionHead title="Project & system"
        sub="Supabase project health, FinJournal OS storage, and who is online now."
        action={(
          <span className="row">
            <span className="system-updated">
              {updatedAt ? `Updated ${updatedAt.toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}` : ''}
              {paused ? ' · auto-refresh paused' : ' · refreshes every 30s'}
            </span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPaused((p) => !p)}
              aria-pressed={paused}>
              <Icon name={paused ? 'play' : 'pause'} size={16} />{paused ? 'Resume' : 'Pause'}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={load} disabled={refreshing}>
              <Icon name="refresh" size={16} />{refreshing ? 'Refreshing…' : 'Refresh now'}
            </button>
          </span>
        )} />
      <ErrorBox message={error} onRetry={load} />
      {!data && !error && <Loading label="Loading project status…" />}
      {!data && error && (
        <div className="card"><p className="muted">
          Project status is not available right now. If this persists after updating,
          check that the Supabase project is running and the admin Edge Functions
          are deployed.
        </p></div>
      )}

      {data && (
        <>
          <div className="system-grid">
            <div className="card system-card">
              <h3>Database</h3>
              <p className={`system-big ${valueTone(dbPct)}`}>{fmtBytes(database.size_bytes)}</p>
              <UsageBar pct={dbPct} />
              <div className="system-rows">
                {dbPct !== null && <Row label="Plan limit used" value={pctText(dbPct)} />}
                {num(database.limit_bytes) !== null && (
                  <Row label="Plan limit" value={fmtBytes(database.limit_bytes)} />
                )}
                {num(database.user_data_bytes) !== null && (
                  <>
                    <Row label="Data of all users" value={fmtBytes(database.user_data_bytes)} />
                    <Row label="Database system files" value={fmtBytes(database.system_bytes)} />
                  </>
                )}
                <Row label="Records" value={localNum(database.records_total)} />
                <Row label="Tables" value={localNum(database.tables_count)} />
                {database.largest_table?.name && (
                  <Row label="Largest table"
                    value={`${database.largest_table.name} · ${fmtBytes(database.largest_table.size_bytes)}`} />
                )}
              </div>
            </div>

            <div className="card system-card">
              <h3>File storage</h3>
              <p className={`system-big ${valueTone(storagePct)}`}>
                {fmtBytes(num(storage.attachments_bytes) !== null || num(storage.backups_bytes) !== null
                  ? Number(storage.attachments_bytes || 0) + Number(storage.backups_bytes || 0)
                  : null)}
              </p>
              <UsageBar pct={storagePct} />
              <div className="system-rows">
                {storagePct !== null && <Row label="Plan limit used" value={pctText(storagePct)} />}
                {num(storage.limit_bytes) !== null && (
                  <Row label="Plan limit" value={fmtBytes(storage.limit_bytes)} />
                )}
                <Row label="Attachments"
                  value={`${fmtBytes(storage.attachments_bytes)} · ${countText(storage.attachments_count, 'file')}`} />
                <Row label="Personal backups"
                  value={`${fmtBytes(storage.backups_bytes)} · ${countText(storage.backups_count, 'backup')}`} />
                <Row label="Last backup" value={storage.last_backup_at
                  ? `${fmtDateTimeYear(storage.last_backup_at)} (${relativeTime(storage.last_backup_at)})` : '—'} />
              </div>
            </div>

            <div className="card system-card">
              <h3>Supabase project</h3>
              <p className="muted small" style={{ marginTop: 4 }}>
                Managed by Supabase — there is no server to maintain here.
                Host CPU, memory and disk are not exposed by the platform.
              </p>
              <div className="system-rows">
                <Row label="Project" value={project.name || '—'} />
                <Row label="Project ref" value={project.ref || '—'} />
                <Row label="Region" value={project.region || '—'} />
                <Row label="Plan" value={project.plan || '—'} />
                <Row label="Status" value={project.status || '—'} />
                <Row label="Postgres" value={project.postgres_version || '—'} />
                <Row label="App version" value={project.app_version || '—'} />
              </div>
            </div>

            <div className="card system-card">
              <h3>FinJournal OS storage</h3>
              <p className="system-big">{fmtBytes(appTotal)}</p>
              <div className="system-rows">
                {appParts.map(([label, bytes]) => (
                  <React.Fragment key={label}>
                    <Row label={label} value={`${fmtBytes(bytes)} · ${pctText(appPartsTotal > 0 ? (Number(bytes) / appPartsTotal) * 100 : null)}`} />
                    <div className="storage-bar" aria-hidden="true">
                      <div style={{ width: `${appTotal > 0 ? Math.min(100, (Number(bytes) / appTotal) * 100) : 0}%` }} />
                    </div>
                  </React.Fragment>
                ))}
                <Row label="Backups kept" value={localNum(storage.backups_count)} />
                <Row label="Last backup" value={storage.last_backup_at
                  ? `${fmtDateTimeYear(storage.last_backup_at)} (${relativeTime(storage.last_backup_at)})` : '—'} />
              </div>
            </div>
          </div>

          <SectionHead title="Users online"
            sub={`${countLabel(users.total ?? perUser.length, 'account')} · ${localNum(users.approved)} approved · ${localNum(users.pending)} pending · ${localNum(users.blocked)} blocked`} />
          <div className="card">
            <p style={{ marginBottom: 12 }}>
              <span className="online-dot" />{' '}
              <strong>{`${localNum(users.online_count ?? online.length)} online now`}</strong>
              <span className="muted small"> — active in the last few minutes</span>
            </p>
            {online.length ? (
              <div>
                {online.map((u) => (
                  <div className="list-item" key={u.id ?? u.email}>
                    <span style={{ minWidth: 0 }}>
                      <strong data-no-translate>{u.name || u.email}</strong>
                      {u.name && <span className="muted small"> · <span data-no-translate>{u.email}</span></span>}
                      {u.role && u.role !== 'user' && <span className="badge" style={{ marginInlineStart: 8 }}>{u.role}</span>}
                    </span>
                    <span className="muted small">
                      {u.last_page ? `${u.last_page} · ` : ''}seen {relativeTime(u.last_seen_at)}
                    </span>
                  </div>
                ))}
              </div>
            ) : <p className="muted small">Nobody is online right now.</p>}
          </div>

          <SectionHead title="Storage per user"
            sub="The measured size of each user’s own data and files. The database’s own system files belong to nobody and are not counted here." />
          {perUser.length ? (
            <div className="table-wrap card-table-wrap"><table className="storage-table user-size-table card-table">
              <thead><tr>
                <th>User</th><th>Records</th><th>Data</th>
                <th>Personal backups</th><th>Attachments</th><th>Total</th><th>Share</th>
              </tr></thead>
              <tbody>
                {perUser.map((u) => (
                  <tr key={u.id ?? u.email}>
                    <td data-label="User">
                      <strong data-no-translate>{u.name || '—'}</strong>
                      <div className="muted small" data-no-translate>{u.email}</div>
                    </td>
                    <td className="amount-cell" data-label="Records">{localNum(u.records ?? (u.trades != null && u.transactions != null ? u.trades + u.transactions : null))}
                      <div className="muted small">{`${localNum(u.trades)} trades · ${localNum(u.transactions)} transactions`}</div></td>
                    <td className="amount-cell" data-label="Data">{fmtBytes(u.data_bytes)}</td>
                    <td className="amount-cell" data-label="Personal backups">{fmtBytes(u.backups_bytes)}
                      <div className="muted small">{countText(u.backups_count, 'backup')}</div></td>
                    <td className="amount-cell" data-label="Attachments">{fmtBytes(u.attachments_bytes)}
                      <div className="muted small">{countText(u.attachments_count, 'file')}</div></td>
                    <td className="amount-cell" data-label="Total"><strong>{fmtBytes(u.used_bytes)}</strong></td>
                    <td data-label="Share">
                      <div className="storage-bar" aria-hidden="true">
                        <div style={{ width: `${Math.max(2, (Number(u.used_bytes || 0) / maxUserTotal) * 100)}%` }} />
                      </div>
                      <div className="muted small">{pctText(num(u.used_bytes) !== null && sumUserTotal > 0 ? (Number(u.used_bytes) / sumUserTotal) * 100 : null)} of total</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          ) : (
            <div className="card"><Empty title="No per-user storage yet"
              hint="Storage appears here once users have records or attachments." /></div>
          )}

          {Array.isArray(data.notes) && data.notes.length > 0 && (
            <div className="card" style={{ marginTop: 12 }}>
              <h3>Notes</h3>
              <ul className="system-notes" style={{ margin: 0, paddingInlineStart: 20 }}>
                {data.notes.map((n, i) => <li key={i}>{String(n)}</li>)}
              </ul>
            </div>
          )}
          {data.generated_at && (
            <p className="system-updated" style={{ marginTop: 12 }}>
              Project report generated {fmtDateTimeYear(data.generated_at)}.
            </p>
          )}
        </>
      )}
    </div>
  );
}
