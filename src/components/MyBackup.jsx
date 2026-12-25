import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, apiBlob, apiUpload, describeError, saveBlob, setToken } from '../api.js';
import { countLabel, fmtBytes } from '../utils.js';
import { validateBackupFilename } from '../lib/adapter-backup.js';
import { ConfirmDelete, Empty, ErrorBox, Field, Icon, Loading, Modal, SectionHead, useNotice } from './ui.jsx';
import { fmtDateTimeYear, getNumberLocale } from '../lib/i18n.js';

/* ------------------------------------------------------------------ *
 * My backup & restore — Supabase edition.
 *
 * A personal .tar.gz backup of only the signed-in user's own data.
 * Restoring replaces ONLY their data; other users are never affected,
 * and nobody (not even an admin) can restore another user's backup.
 * Whole-project database backups are managed by Supabase itself —
 * see AdminTools BackupsCard. Attachment files are inside the
 * .tar.gz archive; a wrapped-JSON backup has records only.
 *
 * Contract (api adapter / Edge Functions):
 *  GET    /my-backups                      -> {backups, retention}
 *  POST   /my-backups {label?}             -> 201 {backup}
 *  GET    /my-backups/{filename}/download  (authenticated .tar.gz blob)
 *  DELETE /my-backups/{filename}
 *  POST   /my-backups/preview  multipart (file OR filename)
 *         -> {preview:{filename,created_at,owner_email,owner_name,
 *              app_version,format_version,size_bytes,counts,
 *              owner_match,warnings:[]}}
 *  POST   /my-backups/restore  multipart (file OR filename, password,
 *         confirmation) -> {message,restored_counts,
 *              safety_backup:{filename,label},relogin_required}
 *  backup: {filename (.tar.gz),label,source,created_at,size_bytes,
 *           app_version,counts}
 * ------------------------------------------------------------------ */

const COUNT_LABELS = {
  accounts: 'account', transactions: 'transaction', trades: 'trade',
  attachments: 'attachment', budgets: 'budget', plans: 'plan',
  work_entries: 'work entry', shopping_lists: 'shopping list',
  shopping_items: 'shopping item', shopping_types: 'shopping type',
  shopping_categories: 'shopping category', categories: 'category', types: 'type',
  subtypes: 'subtype', exchange_rates: 'exchange rate',
  savings_goals: 'savings goal', goals: 'goal', debts: 'debt',
  users: 'user', settings: 'setting',
};
const COUNT_ORDER = Object.keys(COUNT_LABELS);
/** 'null'/'None'/'' versions are not versions. */
const versionLabel = (v) => {
  const s = v === null || v === undefined ? '' : String(v).trim();
  return s && !['null', 'none', 'undefined'].includes(s.toLowerCase()) ? s : '';
};
const pluralOf = (key, n) => {
  const singular = COUNT_LABELS[key] || key.replace(/_/g, ' ').replace(/s$/, '');
  const plural = singular.endsWith('y') ? `${singular.slice(0, -1)}ies`
    : singular.endsWith('entry') ? 'entries' : `${singular}s`;
  return countLabel(n, singular, plural);
};

/** [[key, value], ...] for a counts object, known keys first, numbers only. */
export function countsEntries(counts) {
  if (!counts || typeof counts !== 'object') return [];
  const entries = Object.entries(counts)
    .filter(([k, v]) => v !== null && v !== undefined && Number.isFinite(Number(v))
      && (Number(v) > 0 || ['accounts', 'transactions', 'trades'].includes(k)));
  entries.sort((a, b) => {
    const ia = COUNT_ORDER.indexOf(a[0]); const ib = COUNT_ORDER.indexOf(b[0]);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a[0].localeCompare(b[0]);
  });
  return entries;
}

export function countsSummary(counts) {
  return countsEntries(counts).map(([k, v]) => pluralOf(k, Number(v))).join(' · ');
}

export function CountsTable({ counts }) {
  const entries = countsEntries(counts);
  if (!entries.length) {
    return <p className="muted small" style={{ marginTop: 12 }}>Contents not recorded for this backup.</p>;
  }
  return (
    <div className="table-wrap backup-table-wrap">
      <table className="table-compact table-narrow fit-table">
        <thead><tr><th>Contents</th><th>Records</th></tr></thead>
        <tbody>
          {entries.map(([k, v]) => (
            <tr key={k}>
              <td>{pluralOf(k, 2).replace(/^\d+\s+/, '').replace(/^./, (c) => c.toUpperCase())}</td>
              <td><strong>{Number(v).toLocaleString(getNumberLocale())}</strong></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const SOURCE_LABELS = {
  manual: ['Manual', 'badge-transfer'],
  user: ['Manual', 'badge-transfer'],
  safety: ['Before restore', 'badge-pending'],
  pre_restore: ['Before restore', 'badge-pending'],
  before_restore: ['Before restore', 'badge-pending'],
  restore_safety: ['Before restore', 'badge-pending'],
  auto: ['Automatic', ''],
  automatic: ['Automatic', ''],
  scheduled: ['Automatic', ''],
  daily: ['Automatic', ''],
  upload: ['Uploaded', ''],
  imported: ['Uploaded', ''],
};
export function SourceBadge({ source }) {
  if (!source) return null;
  const [label, cls] = SOURCE_LABELS[String(source).toLowerCase()]
    || [String(source).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()), ''];
  return <span className={`badge ${cls}`}>{label}</span>;
}

/**
 * Friendly client-side check before a backup file is even read.
 * The content is sniffed in the api adapter, so iOS duplicate
 * names ("finjournal-my-backup-20261218-165348 2.tar.gz"), spaces,
 * .tgz/.tar/.zip variants and wrong MIME types are accepted; only
 * empty/oversized/obviously-wrong files are rejected here.
 */
export function validateBackupFile(file) {
  if (!file) return 'Choose a backup file first.';
  return validateBackupFilename(file.name, file.size);
}

/** Drag-and-drop / click-to-choose zone for a single backup file. */
export function BackupUploadZone({ title, hint, disabled, onFile }) {
  const [drag, setDrag] = useState(false);
  const inputRef = useRef(null);
  const pick = (files) => { const f = files && files[0]; if (f) onFile(f); };
  return (
    <div className={`drop-zone backup-upload ${drag ? 'is-drag' : ''}`} role="button" tabIndex={0}
      aria-label={title} aria-disabled={disabled || undefined}
      onClick={() => !disabled && inputRef.current?.click()}
      onKeyDown={(e) => {
        if (!disabled && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); inputRef.current?.click(); }
      }}
      onDragOver={(e) => { e.preventDefault(); if (!disabled) setDrag(true); }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => { e.preventDefault(); setDrag(false); if (!disabled) pick(e.dataTransfer.files); }}>
      <strong><Icon name="archive" size={16} /> {title}</strong>
      <span className="small">{hint}</span>
      <input ref={inputRef} type="file" accept=".tar.gz,.tgz,.tar,.gz,.zip,.json,application/gzip,application/x-gzip,application/x-tar,application/zip,application/json"
        onChange={(e) => { pick(e.target.files); e.target.value = ''; }} />
    </div>
  );
}

function signOutWithMessage(message, onLogout) {
  // The login screen does not read a notice yet; stash it so it can, and
  // rely on the success summary shown just before signing out.
  try { sessionStorage.setItem('finjournal_restore_notice', message || ''); } catch { /* private mode */ }
  if (onLogout) { onLogout(); return; }
  setToken(null);
  window.dispatchEvent(new Event('finjournal:unauthorized'));
}

/* ---------------- shared restore flow ---------------- */

/**
 * Preview -> confirm (password + type RESTORE) -> progress -> result.
 * Personal scope only: restoring replaces only the signed-in user's data.
 * Props:
 *  targetLabel: what is being restored (label or filename), for the title
 *  onPreview(): Promise<preview object>
 *  onRestore(password, onProgress): Promise<result object>
 *  onDone(result): called after a successful restore (reload lists)
 *  onLogout(): sign out to the login screen when relogin is required
 *  onClose()
 */
export function RestoreFlowModal({ targetLabel, onPreview, onRestore, onDone, onLogout, onClose }) {
  const [phase, setPhase] = useState('previewing'); // previewing|ready|restoring|success|preview-error
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [progress, setProgress] = useState(null);
  const startedRef = useRef(false);

  const loadPreview = useCallback(async () => {
    setPhase('previewing'); setError('');
    try {
      const p = await onPreview();
      setPreview(p?.preview || p || {});
      setPhase('ready');
    } catch (e) {
      setError(describeError(e));
      setPhase('preview-error');
    }
    // onPreview is recreated by the parent each render; run once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (startedRef.current) return; // StrictMode double-mount: preview once
    startedRef.current = true;
    loadPreview();
  }, [loadPreview]);

  const restoring = phase === 'restoring';
  const close = () => {
    if (restoring) return;
    // A restore that requires re-login signs out however the dialog is
    // dismissed — never leave a stale session behind.
    if (phase === 'success' && result?.relogin_required) {
      signOutWithMessage(result.message || 'Backup restored. Please sign in again.', onLogout);
      return;
    }
    onClose();
  };
  const blocked = preview && preview.owner_match === false;
  const canRestore = phase === 'ready' && !blocked && password.length > 0 && confirmation === 'RESTORE';

  async function doRestore(e) {
    e.preventDefault();
    if (!canRestore) return;
    setPhase('restoring'); setError(''); setProgress(null);
    try {
      const res = await onRestore(password, (pct) => setProgress(pct));
      setResult(res || {});
      setPassword(''); setConfirmation('');
      setPhase('success');
      onDone?.(res);
    } catch (err) {
      setError(describeError(err));
      setPhase('ready');
    } finally { setProgress(null); }
  }

  const manifest = preview?.manifest && typeof preview.manifest === 'object' ? preview.manifest : null;
  const previewCounts = preview?.counts || manifest?.counts || null;
  const manifestRows = manifest
    ? Object.entries(manifest).filter(([k, v]) => !['counts', 'app_version', 'format_version'].includes(k) && v !== null && v !== '' && !['null', 'none', 'undefined'].includes(String(v).trim().toLowerCase()) && typeof v !== 'object')
    : [];
  const warnings = Array.isArray(preview?.warnings) ? preview.warnings : [];
  const safety = result?.safety_backup || null;
  const relogin = Boolean(result?.relogin_required);

  return (
    <Modal wide onClose={close} dismissible={!restoring}
      title="Restore my backup">
      {targetLabel && phase !== 'success' && (
        <p className="muted small backup-target" title={targetLabel} data-no-translate>{targetLabel}</p>
      )}

      {phase === 'previewing' && <Loading label="Checking this backup…" />}

      {phase === 'preview-error' && (
        <>
          <ErrorBox message={error} />
          <p style={{ lineHeight: 1.6 }}>
            This backup could not be checked, so nothing was restored and your
            existing data is unchanged. Make sure you chose a FinJournal OS
            personal backup file (.tar.gz) and try again. If the file was
            downloaded on this phone and may be incomplete, download the
            backup again first and choose the new copy.
          </p>
          <div className="form-actions">
            <button type="button" className="btn btn-ghost" onClick={close}>Close</button>
            <button type="button" className="btn btn-gold" onClick={loadPreview}>Try again</button>
          </div>
        </>
      )}

      {(phase === 'ready' || restoring) && preview && (
        <form onSubmit={doRestore}>
          <div className="alert alert-warn" role="alert">
            <span>
              <strong>Only your data will be replaced.</strong> Restoring replaces your
              accounts, transactions, trades and settings with this backup. Other users
              are never affected. A safety snapshot of your current data is
              taken first, so you can undo this restore. Any warning below
              (for example missing attachment files) applies to this backup.
            </span>
          </div>

          <div className="backup-preview-meta">
            {preview.filename && <div><span>Backup file</span><strong className="backup-filename" data-no-translate>{preview.filename}</strong></div>}
            {preview.created_at && <div><span>Created</span><strong>{fmtDateTimeYear(preview.created_at)}</strong></div>}
            {preview.size_bytes != null && <div><span>Size</span><strong>{fmtBytes(preview.size_bytes)}</strong></div>}
            {(preview.owner_name || preview.owner_email) && (
              <div><span>Owner</span><strong data-no-translate>{preview.owner_name || preview.owner_email}
                {preview.owner_name && preview.owner_email ? ` (${preview.owner_email})` : ''}</strong></div>
            )}
            <div><span>App version</span><strong>{versionLabel(preview.app_version) || 'Not recorded'}</strong></div>
            {versionLabel(preview.format_version) && <div><span>Backup format</span><strong>{versionLabel(preview.format_version)}</strong></div>}
            {manifestRows.map(([k, v]) => (
              <div key={k}><span>{k.replace(/_/g, ' ')}</span><strong>{String(v)}</strong></div>
            ))}
          </div>

          <CountsTable counts={previewCounts} />

          {warnings.length > 0 && (
            <div className="alert alert-warn" role="alert" style={{ marginTop: 16 }}>
              <span>{warnings.map((w, i) => <span key={i} style={{ display: 'block' }}>{String(w)}</span>)}</span>
            </div>
          )}

          {blocked ? (
            <>
              <div className="alert alert-error" role="alert" style={{ marginTop: 16 }}>
                <span>
                  <strong>This backup belongs to a different account</strong>
                  {preview.owner_email ? <> (<span data-no-translate>{preview.owner_email}</span>)</> : null}, so it cannot be
                  restored into your account. Sign in with the account that created it, or
                  choose one of your own backups. Nothing has been changed.
                </span>
              </div>
              <div className="form-actions">
                <button type="button" className="btn btn-ghost" onClick={close}>Close</button>
              </div>
            </>
          ) : restoring ? (
            <div className="backup-restoring" role="status" aria-live="polite">
              <div className="spinner" />
              <p><strong>Restoring… do not close this window.</strong></p>
              <p className="muted small">
                {progress != null && progress < 100
                  ? `Uploading the backup file — ${progress.toLocaleString(getNumberLocale())}%`
                  : 'Replacing your data. This can take a few moments.'}
              </p>
              {progress != null && (
                <div className="progress" role="progressbar" aria-valuenow={progress}
                  aria-valuemin="0" aria-valuemax="100">
                  <div className="progress-fill" style={{ width: `${progress}%` }} />
                </div>
              )}
            </div>
          ) : (
            <>
              {error && (
                <>
                  <ErrorBox message={error} />
                  <p className="muted small" style={{ lineHeight: 1.55, marginTop: -8 }}>
                    The restore did not complete, and your existing data was not replaced.
                    Check your password and try again.
                  </p>
                </>
              )}
              <div className="stack" style={{ marginTop: 16 }}>
                <Field label="Your password">
                  <input required type="password" autoComplete="current-password"
                    value={password} onChange={(e) => setPassword(e.target.value)} />
                </Field>
                <Field label="Type RESTORE to confirm">
                  <input required autoComplete="off" placeholder="RESTORE"
                    value={confirmation} onChange={(e) => setConfirmation(e.target.value)} />
                </Field>
              </div>
              <div className="form-actions">
                <button type="button" className="btn btn-ghost" onClick={close}>Cancel</button>
                <button className="btn btn-danger" disabled={!canRestore}>
                  Restore my backup
                </button>
              </div>
            </>
          )}
        </form>
      )}

      {phase === 'success' && result && (
        <>
          <div className="alert alert-ok" role="status">
            <span>{result.message || 'Your backup was restored. Only your data was replaced.'}</span>
          </div>
          <CountsTable counts={result.restored_counts || result.counts} />
          {safety && (safety.filename || safety.label) && (
            <p style={{ lineHeight: 1.6, marginTop: 16 }}>
              A safety backup of the data from before this restore was saved
              {safety.label ? <> as <strong data-no-translate>{safety.label}</strong></> : null}
              {safety.filename ? <> (<span className="backup-filename" data-no-translate>{safety.filename}</span>)</> : null}.
              {' You can restore it from “My backup” below if you need to undo this.'}
            </p>
          )}
          {relogin && (
            <p style={{ lineHeight: 1.6 }}>
              {'For your security you will now be signed out. Sign in again to see your restored data.'}
            </p>
          )}
          <div className="form-actions">
            {relogin ? (
              <button type="button" className="btn btn-gold"
                onClick={() => signOutWithMessage(
                  result.message || 'Backup restored. Please sign in again.', onLogout)}>
                Sign in again
              </button>
            ) : (
              <button type="button" className="btn btn-gold" onClick={close}>Done</button>
            )}
          </div>
        </>
      )}
    </Modal>
  );
}

/* ---------------- My backup (Settings) ---------------- */

export default function MyBackup({ user, onLogout, embedded = false }) {
  const [backups, setBackups] = useState([]);
  const [retention, setRetention] = useState(10);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useNotice();
  const [label, setLabel] = useState('');
  const [creating, setCreating] = useState(false);
  const [downloading, setDownloading] = useState('');
  const [deleting, setDeleting] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState(null); // {filename,label} | {file}

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const res = await api('/my-backups');
      setBackups(Array.isArray(res) ? res : (res?.backups || []));
      if (res?.retention != null) setRetention(res.retention);
    } catch (e) { setError(describeError(e)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function createBackup(e) {
    e.preventDefault();
    setCreating(true); setError(''); setNotice('');
    try {
      const body = label.trim() ? { label: label.trim() } : {};
      const res = await api('/my-backups', { method: 'POST', body, timeoutMs: 120000 });
      const made = res?.backup || res;
      setNotice(made?.label
        ? `My backup created: ${made.label}. Download a copy to keep it safe away from this site.`
        : 'My backup created. Download a copy to keep it safe away from this site.');
      setLabel('');
      await load();
    } catch (err) { setError(describeError(err)); } finally { setCreating(false); }
  }

  async function download(backup) {
    setDownloading(backup.filename); setError(''); setNotice('');
    try {
      const { blob, filename } = await apiBlob(
        `/my-backups/${encodeURIComponent(backup.filename)}/download`, backup.filename);
      saveBlob(blob, filename);
      setNotice(`Downloaded ${filename}. It contains only your data — keep it somewhere safe.`);
    } catch (err) { setError(describeError(err)); } finally { setDownloading(''); }
  }

  async function doDelete() {
    if (!deleting) return;
    setDeleteBusy(true); setError(''); setNotice('');
    try {
      // Throws on failure: ConfirmDelete keeps the dialog open with the error.
      await api(`/my-backups/${encodeURIComponent(deleting.filename)}`, { method: 'DELETE' });
      setNotice('Backup deleted.');
      setDeleting(null);
      await load();
    } finally { setDeleteBusy(false); }
  }

  function chooseUpload(file) {
    const problem = validateBackupFile(file);
    if (problem) { setError(problem); setNotice(''); return; }
    setError(''); setNotice('');
    setRestoreTarget({ file });
  }

  const formDataFor = (target, extra = {}) => {
    const fd = new FormData();
    if (target.file) fd.append('file', target.file, target.file.name || 'finjournal-my-backup.tar.gz');
    else fd.append('filename', target.filename);
    Object.entries(extra).forEach(([k, v]) => fd.append(k, v));
    return fd;
  };

  return (
    <>
      {!embedded && (
        <SectionHead title="My backup"
          sub="A backup of only your own data — your accounts, transactions, trades, attachments, budgets, plans, work hours and shopping lists. Restoring it replaces only your data; other users are never affected." />
      )}
      <div className="card">
        <div className="row" style={{ alignItems: 'flex-start' }}>
          <div style={{ minWidth: 0 }}>
            <h3 style={{ marginBottom: 4 }}>My backup</h3>
            <p className="card-sub" style={{ marginBottom: 0 }}>
              Only your data{user?.email ? <> (<span data-no-translate>{user.email}</span>)</> : null}, as a downloadable
              .tar.gz file. This is separate from the Supabase project backups, which cover
              everyone and are managed by the platform. The latest {retention.toLocaleString(getNumberLocale())} of your
              backups are kept for your account; older ones are removed automatically —
              download any backup you want to keep for longer. Attachment files
              (trade photos) are inside the .tar.gz backup.
            </p>
          </div>
          <span className="spacer" />
          <span className="badge badge-saving">Only you</span>
        </div>

        {loading ? <Loading label="Loading my backups…" /> : (
          <>
            <ErrorBox message={error} onRetry={load} />
            {notice && <div className="alert alert-ok" role="status"><span>{notice}</span></div>}

            <form onSubmit={createBackup}>
              <div className="row backup-create-row">
                <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                  <Field label="Label (optional)">
                    <input value={label} maxLength={120} placeholder="e.g. Before changing phone"
                      onChange={(e) => setLabel(e.target.value)} />
                  </Field>
                </div>
                <button className="btn btn-gold" disabled={creating}>
                  <Icon name="archive" size={16} />
                  {creating ? 'Creating my backup…' : 'Create my backup now'}
                </button>
                <button type="button" className="btn btn-ghost btn-sm" disabled={loading} onClick={load}>
                  <Icon name="refresh" size={16} />Refresh
                </button>
              </div>
            </form>

            <div style={{ marginTop: 8 }}>
              {backups.length ? backups.map((b) => (
                <div className="list-item" key={b.filename}>
                  <span style={{ minWidth: 0, flex: '1 1 260px' }}>
                    <span className="row" style={{ gap: 8 }}>
                      <strong className="small" {...(b.label ? { 'data-no-translate': '' } : {})}>{b.label || 'My backup'}</strong>
                      <SourceBadge source={b.source} />
                    </span>
                    <span className="muted small" style={{ display: 'block', marginTop: 4, lineHeight: 1.5 }}>
                      {fmtDateTimeYear(b.created_at)} · {fmtBytes(b.size_bytes)}
                      {versionLabel(b.app_version) ? ` · app ${versionLabel(b.app_version)}` : ''}
                      {countsSummary(b.counts) ? <><br />{countsSummary(b.counts)}</> : <><br />Contents not recorded</>}
                      <br /><span className="backup-filename" data-no-translate>{b.filename}</span>
                    </span>
                  </span>
                  <span className="row backup-item-actions">
                    <button className="btn btn-ghost btn-sm" disabled={downloading === b.filename}
                      onClick={() => download(b)}>
                      <Icon name="download" size={16} />
                      {downloading === b.filename ? 'Downloading…' : 'Download'}
                    </button>
                    <button className="btn btn-ghost btn-sm"
                      onClick={() => { setError(''); setNotice(''); setRestoreTarget({ filename: b.filename, label: b.label }); }}>
                      Restore
                    </button>
                    <button className="btn btn-ghost btn-sm" onClick={() => setDeleting(b)}>
                      <Icon name="trash" size={16} />Delete
                    </button>
                  </span>
                </div>
              )) : (
                <Empty title="No backup of your data yet"
                  hint="Choose “Create my backup now” above to make the first one. If you already downloaded a personal backup file (.tar.gz) earlier, upload it below to restore it." />
              )}
            </div>

            <BackupUploadZone
              title="Upload a backup file to restore"
              hint="Use this when no backup exists for your account, or to restore a personal backup file (.tar.gz) you downloaded earlier. A copy renamed by the phone (for example with “ 2” at the end) is fine. You will see exactly what it contains before anything is replaced."
              onFile={chooseUpload} />
          </>
        )}
      </div>

      {deleting && (
        <ConfirmDelete busy={deleteBusy}
          name={`the backup “${deleting.label || deleting.filename}” from ${fmtDateTimeYear(deleting.created_at)}`}
          onCancel={() => setDeleting(null)} onConfirm={doDelete} />
      )}

      {restoreTarget && (
        <RestoreFlowModal
          targetLabel={restoreTarget.file
            ? restoreTarget.file.name
            : (restoreTarget.label || restoreTarget.filename)}
          onClose={() => setRestoreTarget(null)}
          onLogout={onLogout}
          onDone={() => { load(); }}
          onPreview={() => api('/my-backups/preview', {
            method: 'POST', body: formDataFor(restoreTarget), timeoutMs: 120000,
          })}
          onRestore={(password, onProgress) => apiUpload('/my-backups/restore',
            formDataFor(restoreTarget, { password, confirmation: 'RESTORE' }), onProgress,
            { skipAuthRedirect: true })}
        />
      )}
    </>
  );
}
