import React, { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../api.js';
import { countLabel, fmtBytes } from '../utils.js';
import { fmtDateTimeYear, getNumberLocale } from '../lib/i18n.js';
import {
  auditActor, auditEventType, auditEventTypesOf, auditFooter, auditLabel, auditRange,
  auditWhen, filterAuditItems, groupAuditItems, normalizeAuditResponse, paginate,
} from '../audit.js';
import { Empty, ErrorBox, Field, Icon, Loading, Scrollable } from './ui.jsx';

/* Admin tools — Supabase edition. Email is sent by an Edge Function
   (provider secrets live in the Supabase project, never in this app);
   database backups are managed by Supabase itself, so there is no
   whole-server backup/restore here — see BackupsCard below.

   Contracts (api adapter / Edge Functions, admin only):
   GET  /admin/email-settings -> { configured: true|false|null
          (null = status unknown, function unreachable/older),
          provider: 'resend'|'smtp'|null, from_address, sender_name,
          host, port, missing: [secret names], last_test_at,
          last_test_ok }
   POST /admin/email-test {}  -> { sent_to, message }
   GET  /admin/backups        -> { platform: { plan,
          backups_available: bool|null, retention_days|null,
          last_backup_at|null },
          personal_backups: { total_backups, users_with_backups,
          total_users, total_bytes, last_backup_at } } */

const localNum = (v) => (v == null || Number.isNaN(Number(v))
  ? '—' : Number(v).toLocaleString(getNumberLocale()));

/** Admin-only email settings summary + precise test-email result. */
export function EmailSettingsCard({ adminEmail }) {
  const [settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [testResult, setTestResult] = useState(null); // {ok, text}
  const [testing, setTesting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try { setSettings(await api('/admin/email-settings')); }
    catch (e) { setError(describeError(e)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function sendTest() {
    setTesting(true); setTestResult(null); setError('');
    try {
      const res = await api('/admin/email-test', { method: 'POST', body: {}, timeoutMs: 90000 });
      const to = res?.sent_to || res?.to || adminEmail;
      setTestResult({
        ok: true,
        text: res?.message || `Test email sent${to ? ` to ${to}` : ''}. Check that inbox (and the spam folder).`,
      });
      load();
    } catch (e) {
      // Precise Edge Function message + error_code + hint — never generic.
      setTestResult({ ok: false, text: describeError(e) });
    } finally { setTesting(false); }
  }

  const missing = settings?.missing || [];
  const provider = settings?.provider || null;
  const rows = settings ? [
    ['Provider', provider === 'resend' ? 'Resend (HTTPS API)'
      : provider === 'smtp' ? 'SMTP'
      : settings.configured === null ? 'Unknown' : 'Not configured'],
    ['From address', settings.from_address || '—', true],
    ...(settings.host ? [['Server', settings.port
      ? `${settings.host}:${settings.port}` : settings.host, true]] : []),
    ...(settings.sender_name ? [['Sender name', settings.sender_name, true]] : []),
    ...(settings.last_test_at ? [[
      'Last test email',
      `${fmtDateTimeYear(settings.last_test_at)}${settings.last_test_ok === true
        ? ' · delivered' : settings.last_test_ok === false ? ' · failed' : ''}`,
    ]] : []),
  ] : [];

  return (
    <div className="card">
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <div>
          <p className="card-sub" style={{ marginBottom: 0 }}>
            Used for registration verification codes, password recovery, admin
            notifications and emailed PDF reports. Email is sent by a Supabase
            Edge Function; provider keys are kept as Edge Function secrets in
            the Supabase project and are never shown here.
          </p>
        </div>
        <span className="spacer" />
        {settings && (
          <span className={`badge ${settings.configured ? 'badge-open' : 'badge-pending'}`}>
            {settings.configured ? 'Configured'
              : settings.configured === null ? 'Status unknown' : 'Not configured'}
          </span>
        )}
      </div>

      {loading ? <Loading label="Loading email settings…" /> : (
        <>
          <ErrorBox message={error} onRetry={load} />
          {settings && (
            <div style={{ marginTop: 12 }}>
              {rows.map(([k, v, raw]) => (
                <div className="list-item" key={k} style={{ padding: '9px 0' }}>
                  <span className="muted small">{k}</span>
                  <strong className="small" {...(raw ? { 'data-no-translate': '' } : {})}>{String(v)}</strong>
                </div>
              ))}
            </div>
          )}
          {missing.length > 0 && (
            <div className="alert alert-error" role="alert" style={{ marginTop: 16, marginBottom: 0 }}>
              <span>
                Missing in the Supabase project: <strong data-no-translate>{missing.join(', ')}</strong>. Add them
                as Edge Function secrets (Supabase Dashboard → Edge Functions → Secrets),
                then send a test email below — verification codes, recovery codes and
                report emails cannot be sent until then.
              </span>
            </div>
          )}
          {testResult && (
            <div className={`alert ${testResult.ok ? 'alert-ok' : 'alert-error'}`} role="status"
              style={{ marginTop: 16, marginBottom: 0 }}>
              <span>{testResult.text}</span>
            </div>
          )}
          <div className="row" style={{ marginTop: 16 }}>
            <button className="btn btn-gold btn-sm" disabled={testing} onClick={sendTest}>
              <Icon name="mail" size={16} />{testing ? 'Sending test email…' : 'Send test email'}
            </button>
            <button className="btn btn-ghost btn-sm" disabled={loading} onClick={load}>
              <Icon name="refresh" size={16} />Refresh
            </button>
            <span className="muted small">
              The test goes to your admin account email{adminEmail ? ` (${adminEmail})` : ''}.
            </span>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Admin-only PROJECT backups — the honest Supabase equivalent of the
 * Ubuntu edition's whole-server backups. Supabase manages database
 * backups for the whole project (availability and retention depend on
 * the project plan; they are viewed/restored in the Supabase
 * Dashboard, not from this app). Nobody can download or restore
 * another user's data here: each person's downloadable copy is their
 * own "My backup" JSON in Settings, which only ever affects their
 * own account. This card reports both layers' status.
 */
export function BackupsCard() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try { setData(await api('/admin/backups')); }
    catch (e) { setError(describeError(e)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const platform = data?.platform || {};
  const personal = data?.personal_backups || {};

  return (
    <div className="card">
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <div>
          <p className="card-sub" style={{ marginBottom: 0 }}>
            Database backups for the whole project — <strong>every user’s data</strong> —
            are managed by Supabase and are viewed or restored in the Supabase
            Dashboard (Database → Backups), not from this app. This is separate from
            “My backup” in Settings, the downloadable JSON copy of each person’s own
            data, which only ever affects their own account.
          </p>
        </div>
        <span className="spacer" />
        <span className="badge badge-debt">All users</span>
        <span className={`badge ${platform.backups_available ? 'badge-open' : 'badge-pending'}`}>
          {platform.backups_available ? 'Platform backups on' : 'Check your plan'}
        </span>
      </div>

      {loading ? <Loading label="Loading backups…" /> : (
        <>
          <ErrorBox message={error} onRetry={load} />
          <div className="grid grid-3 grouped-stats kpi-cards" style={{ marginTop: 8 }}>
            <div className="mini-stat">
              <p className="stat-label">Last platform backup</p>
              <p className="mini-stat-value">
                {platform.last_backup_at ? fmtDateTimeYear(platform.last_backup_at) : 'Not reported'}
              </p>
              <p className="muted small">
                {platform.plan ? `Supabase plan: ${platform.plan}. ` : ''}
                See Supabase Dashboard → Database → Backups for the exact list.
              </p>
            </div>
            <div className="mini-stat">
              <p className="stat-label">Automatic schedule</p>
              <p className="mini-stat-value">Managed by Supabase</p>
              <p className="muted small">
                {platform.backups_available
                  ? `Daily platform backups${platform.retention_days != null
                    ? `, kept ${countLabel(platform.retention_days, 'day')}` : ''}.`
                  : 'Whether daily backups are included depends on your Supabase plan — check Database → Backups in the Dashboard.'}
              </p>
            </div>
            <div className="mini-stat">
              <p className="stat-label">Personal backups</p>
              <p className="mini-stat-value">{personal.total_backups == null ? '—' : countLabel(personal.total_backups, 'backup')}</p>
              <p className="muted small">
                {localNum(personal.users_with_backups)} of {localNum(personal.total_users)} users have a
                “My backup”{personal.total_bytes != null ? ` · ${fmtBytes(personal.total_bytes)} stored` : ''}
                {personal.last_backup_at ? ` · latest ${fmtDateTimeYear(personal.last_backup_at)}` : ''}.
              </p>
            </div>
          </div>

          <p className="muted small" style={{ lineHeight: 1.6, marginTop: 16 }}>
            For a copy you control, download your own “My backup” from Settings regularly
            and keep it away from this site, and remind each user to do the same — a
            platform restore replaces the whole project database, while a personal
            backup restores only that person’s account.
          </p>
          <div className="row" style={{ marginTop: 16 }}>
            <button className="btn btn-ghost btn-sm" disabled={loading} onClick={load}>
              <Icon name="refresh" size={16} />Refresh
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Admin audit log (v10.1): event-type filter, repeated legacy events
 * (e.g. hundreds of metatrader.sync rows) collapsed into one group,
 * and pagination. Uses the paginated endpoint when the server offers
 * it — GET /admin/audit-log?limit=&offset=&event_type=&grouped=true
 * -> {items/entries, total, event_types} — and otherwise falls back
 * to the legacy GET /admin/audit-log -> {entries}, filtering /
 * grouping / paginating client-side. Either shape renders the same.
 */
const AUDIT_PAGE_SIZE = 25;

export function AuditLogCard() {
  const [items, setItems] = useState([]);
  const [serverTotal, setServerTotal] = useState(null); // null = client mode
  const [serverTypes, setServerTypes] = useState(null);
  // Grouped-unit footer figures from the server (v11.1): showing
  // from/to/count and the group total, never raw entry counts.
  const [serverShowing, setServerShowing] = useState(null);
  // Filter/page survive navigating away and back to #/admin/audit.
  const [savedAudit] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem('fj-audit-filter') || 'null') || {}; }
    catch { return {}; }
  });
  const [eventType, setEventType] = useState(savedAudit.eventType || '');
  const [page, setPage] = useState(Number(savedAudit.page) || 0);
  useEffect(() => {
    try {
      sessionStorage.setItem('fj-audit-filter', JSON.stringify({ eventType, page }));
    } catch { /* storage unavailable */ }
  }, [eventType, page]);
  const [expanded, setExpanded] = useState(() => new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async (type, pageNo) => {
    setLoading(true); setError('');
    const params = new URLSearchParams({
      limit: String(AUDIT_PAGE_SIZE), offset: String(pageNo * AUDIT_PAGE_SIZE),
      grouped: 'true',
    });
    if (type) params.set('event_type', type);
    try {
      const res = normalizeAuditResponse(await api(`/admin/audit-log?${params.toString()}`));
      if (res.total === null && !res.eventTypes) throw new Error('legacy shape');
      setItems(res.items); setServerTotal(res.total); setServerTypes(res.eventTypes);
      setServerShowing(res.grouped || res.showingFrom !== null ? res : null);
    } catch {
      // Older server (or legacy shape): one bigger fetch, client-side
      // filter/group/paginate below.
      try {
        const res = normalizeAuditResponse(await api('/admin/audit-log?limit=500'));
        setItems(res.items); setServerTotal(null); setServerTypes(null); setServerShowing(null);
      } catch (e) { setError(describeError(e)); setItems([]); }
    } finally { setLoading(false); }
  }, []);

  const serverMode = serverTotal !== null || Boolean(serverTypes);
  useEffect(() => {
    // In client mode the full list is already here; only refetch when
    // the server is doing the paging/filtering.
    if (serverMode || (!items.length && !error)) load(eventType, page);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventType, page]);

  const eventTypes = serverTypes?.length ? serverTypes : auditEventTypesOf(items);
  // Group BEFORE paginating in client mode too, so the footer counts
  // the same grouped rows that are displayed. Server-grouped rows are
  // never re-merged (two runs split by another event stay two rows).
  const clientPage = paginate(
    groupAuditItems(filterAuditItems(items, eventType)), page, AUDIT_PAGE_SIZE);
  const groups = serverMode
    ? groupAuditItems(items, { serverGrouped: Boolean(serverShowing?.grouped) })
    : clientPage.items;
  const pageItems = groups;
  const total = serverMode ? (serverTotal ?? items.length) : clientPage.total;
  const pages = Math.max(1, Math.ceil(total / AUDIT_PAGE_SIZE));
  // A restored page can outlive the rows (deletions): clamp it.
  useEffect(() => {
    if (!loading && total > 0 && page >= pages) setPage(pages - 1);
  }, [loading, total, page, pages]);
  const footer = auditFooter({
    visibleRows: groups.length, total, page, pageSize: AUDIT_PAGE_SIZE,
    showingFrom: serverMode ? serverShowing?.showingFrom : null,
    showingTo: serverMode ? serverShowing?.showingTo : null,
    showingCount: serverMode ? serverShowing?.showingCount : null,
  });
  const rangeFrom = footer.from;
  const rangeTo = footer.to;

  // Details arrive as objects, JSON strings, or "key: value · key: value"
  // text. Render every shape as readable label:value lines — never raw
  // JSON wrapping mid-token.
  const detailLines = (details) => {
    if (details == null || details === '') return [];
    let value = details;
    if (typeof value === 'string') {
      const text = value.trim();
      if (/^[[{]/.test(text)) {
        try { value = JSON.parse(text); } catch { value = text; }
      }
      if (typeof value === 'string') {
        const pairs = text.split(/\s*[·;]\s*/).filter(Boolean);
        const parsed = pairs.map((pair) => {
          const m = /^([^:=]{1,60})[:=]\s*(.+)$/.exec(pair);
          return m ? [m[1].trim(), m[2].trim()] : null;
        });
        if (parsed.length > 1 && parsed.every(Boolean)) value = Object.fromEntries(parsed);
        else return [[null, text]];
      }
    }
    if (Array.isArray(value)) {
      return value.length ? value.map((v, i) => [String(i + 1), formatDetailValue(v)]) : [];
    }
    if (typeof value === 'object') {
      const lines = [];
      const walk = (obj, prefix) => {
        Object.entries(obj).forEach(([k, v]) => {
          if (v === null || v === undefined || v === '') return;
          const label = `${prefix}${k.replace(/_/g, ' ')}`;
          if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, `${label} · `);
          else lines.push([label, formatDetailValue(v)]);
        });
      };
      walk(value, '');
      return lines;
    }
    return [[null, String(value)]];
  };
  const formatDetailValue = (v) => {
    if (Array.isArray(v)) return v.map(formatDetailValue).join(', ');
    if (v && typeof v === 'object') {
      return Object.entries(v)
        .filter(([, x]) => x !== null && x !== undefined && x !== '')
        .map(([k, x]) => `${k.replace(/_/g, ' ')}: ${formatDetailValue(x)}`).join(' · ');
    }
    return String(v);
  };
  const entryDetailLines = (e) => detailLines(e.details ?? e.detail ?? e.message ?? e.meta);
  const renderDetails = (e) => {
    const lines = entryDetailLines(e);
    if (!lines.length) return '—';
    if (lines.length === 1 && !lines[0][0]) {
      return <span className="audit-detail-text" data-no-translate>{lines[0][1]}</span>;
    }
    return (
      <dl className="audit-details">
        {lines.map(([label, text], i) => (
          <div className="audit-detail-line" key={`${label}-${i}`}>
            <dt>{label}</dt><dd data-no-translate>{text}</dd>
          </div>
        ))}
      </dl>
    );
  };

  return (
    <div className="card">
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <div style={{ minWidth: 0 }}>
          <p className="card-sub" style={{ marginBottom: 0 }}>
            Important actions in this project — backups, restores and account changes —
            with who did them and when. Repeated identical events are grouped together.
          </p>
        </div>
        <span className="spacer" />
        <button className="btn btn-ghost btn-sm" disabled={loading}
          onClick={() => load(eventType, page)}>
          <Icon name="refresh" size={16} />Refresh
        </button>
      </div>

      <div className="audit-controls">
        <Field label="Event type">
          <select value={eventType} aria-label="Filter audit log by event type"
            onChange={(e) => { setEventType(e.target.value); setPage(0); setExpanded(new Set()); }}>
            <option value="">All event types</option>
            {eventTypes.map((t) => (
              <option key={t} value={t}>{auditLabel(t)} ({t})</option>
            ))}
          </select>
        </Field>
        {eventType && (
          <button type="button" className="btn btn-ghost"
            onClick={() => { setEventType(''); setPage(0); }}>
            Clear filter
          </button>
        )}
      </div>

      {loading ? <Loading label="Loading audit log…" /> : (
        <>
          <ErrorBox message={error} onRetry={() => load(eventType, page)} />
          {pageItems.length ? (
            <>
              <Scrollable innerClassName="table-wrap card-table-wrap" label="Audit log table">
                <table className="audit-table card-table audit-table-wide-who">
                  <colgroup>
                    <col className="audit-col-when" /><col className="audit-col-who" />
                    <col className="audit-col-event" /><col className="audit-col-details" />
                  </colgroup>
                  <thead><tr><th>When</th><th>Who</th><th>Event</th><th>Details</th></tr></thead>
                  <tbody>
                    {groups.map((group, gi) => {
                      const entry = group.entry;
                      const key = `${auditEventType(entry)}-${auditActor(entry)}-${auditWhen(entry)}-${gi}`;
                      const isOpen = expanded.has(key);
                      return (
                        <tr key={entry.id ?? key} className={group.count > 1 ? 'audit-group-row' : ''}>
                          <td className="audit-when" data-label="When">
                            {group.count > 1 ? (
                              <>
                                {fmtDateTimeYear(auditRange(group)[0])}
                                <div className="muted small">{`to ${fmtDateTimeYear(auditRange(group)[1])}`}</div>
                              </>
                            ) : fmtDateTimeYear(auditWhen(entry))}
                          </td>
                          <td className="audit-cell audit-who" data-label="Who"><span data-no-translate>{auditActor(entry)}</span></td>
                          <td className="audit-cell audit-event" data-label="Event">
                            <span className="badge badge-nowrap audit-event-badge" title={auditEventType(entry)}>
                              {auditLabel(auditEventType(entry))}
                            </span>
                            {group.count > 1 && (
                              <>
                                <span className="badge badge-pending badge-nowrap" style={{ marginInlineStart: 8 }}>
                                  ×{localNum(group.count)} repeated
                                </span>
                                <button type="button" className="btn btn-ghost btn-sm audit-expand"
                                  aria-expanded={isOpen}
                                  onClick={() => setExpanded((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(key)) next.delete(key); else next.add(key);
                                    return next;
                                  })}>
                                  {isOpen ? 'Hide entries' : group.entries.length >= group.count ? `Show ${localNum(group.count)} entries` : 'Show range'}
                                </button>
                              </>
                            )}
                          </td>
                          <td className="audit-cell audit-details-cell muted" data-label="Details">
                            {renderDetails(entry)}
                            {group.count > 1 && isOpen && (
                              <ul className="audit-group-entries">
                                {group.entries.length >= group.count
                                  ? group.entries.map((e, i) => (
                                    <li key={e.id ?? i}>
                                      {fmtDateTimeYear(auditWhen(e))} — {renderDetails(e)}
                                    </li>
                                  ))
                                  : (
                                    <>
                                      <li>Newest: {fmtDateTimeYear(auditRange(group)[1])} — {renderDetails(entry)}</li>
                                      <li>Oldest: {fmtDateTimeYear(auditRange(group)[0])}</li>
                                      <li>{`${localNum(group.count)} identical events in a row, grouped automatically.`}</li>
                                    </>
                                  )}
                              </ul>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </Scrollable>
              <div className="audit-pager">
                <span className="muted small">
                  Showing {localNum(rangeFrom)}–{localNum(rangeTo)} of {countLabel(footer.total, 'row')}
                  {eventType ? ` · ${auditLabel(eventType)} only` : ''}
                  {pages > 1 ? ` · page ${localNum(page + 1)} of ${localNum(pages)}` : ''}
                </span>
                <span className="row">
                  <button type="button" className="btn btn-ghost btn-sm" disabled={page <= 0}
                    onClick={() => setPage((p) => Math.max(0, p - 1))}>
                    <Icon name="chevronLeft" size={16} />Newer
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={page >= pages - 1}
                    onClick={() => setPage((p) => Math.min(pages - 1, p + 1))}>
                    Older<Icon name="chevronRight" size={16} />
                  </button>
                </span>
              </div>
            </>
          ) : !error && (
            <Empty title={eventType ? 'No entries of this type' : 'No audit entries yet'}
              hint={eventType
                ? 'Choose “All event types” to see the whole audit log again.'
                : 'Backups, restores and account changes will be recorded here.'} />
          )}
        </>
      )}
    </div>
  );
}

/** Access & invitations help (admin detail; short version for other users). */
export function AccessHelpCard({ isAdmin }) {
  if (!isAdmin) {
    return (
      <div className="card help-card">
        <h3>Using FinJournal OS on other devices</h3>
        <p>
          Open this site’s address on your phone, tablet or computer and sign in with
          the same account email and password everywhere. On a phone you can also add
          it to your home screen from the browser menu for an app-like shortcut.
        </p>
      </div>
    );
  }
  return (
    <div className="card help-card">
      <h3>Access &amp; invitations (admin)</h3>
      <p>
        FinJournal OS runs on Supabase, so there is no home server to reach — anyone
        with this site’s address can open the sign-in screen, but nobody gets in
        without an account you approve.
      </p>
      <ol className="help-steps">
        <li>Share this site’s address with the friend or family member.</li>
        <li>They register with their own email and enter the 6-digit verification code emailed to them.</li>
        <li>Approve the account here in Admin → Users, and choose which modules they can use. Each person only ever sees their own data.</li>
        <li>Keep the Supabase project itself private: never share the service-role key, database password or Edge Function secrets — they bypass every account boundary.</li>
        <li>On a free Supabase plan the project can pause after a period of inactivity; if the site stops responding, open the Supabase Dashboard and restore/unpause the project.</li>
      </ol>
      <p>Email delivery, project backups and storage are summarised in the Admin section above.</p>
    </div>
  );
}
