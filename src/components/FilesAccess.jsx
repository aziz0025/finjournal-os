import React, { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../api.js';
import { Empty, ErrorBox, Field, Loading } from './ui.jsx';

/* Admin "Files" — Owner only (v15.1.0). The address of the file server
   and who may see it. The database refuses everybody else, so hiding
   this section is a convenience, not the protection. */
export default function FilesAccess({ users = [] }) {
  const [data, setData] = useState(null);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await api('/admin/files');
      setData(res); setUrl(res.url);
    } catch (e) { setError(describeError(e)); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function send(body) {
    if (busy) return false;
    setBusy(true); setError(''); setSaved(false);
    try {
      setData(await api('/admin/files', { method: 'PATCH', body }));
      window.dispatchEvent(new Event('fj:files-changed'));
      return true;
    } catch (e) { setError(describeError(e)); return false; } finally { setBusy(false); }
  }
  async function saveUrl(e) {
    e.preventDefault();
    if (await send({ url })) { setUrl(url.trim()); setSaved(true); }
  }

  if (!data) return <>{error ? <ErrorBox message={error} onRetry={load} /> : <Loading label="Loading…" />}</>;
  const people = users.filter((u) => u.role !== 'owner' && ['active', 'approved'].includes(u.status));
  return (
    <div>
      <ErrorBox message={error} />
      <form onSubmit={saveUrl}>
        <Field label="Address of your file server (CUBBY_URL)"
          hint="Starts with https://. Leave it empty to hide Files from everybody. Never put a password in the address.">
          <input type="text" inputMode="url" dir="ltr" autoComplete="off" autoCapitalize="none" spellCheck={false}
            value={url} placeholder="https://" maxLength={500}
            onChange={(e) => { setUrl(e.target.value); setSaved(false); }} />
        </Field>
        <div className="form-actions">
          <button className="btn btn-gold" disabled={busy || url.trim() === data.url}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
        {saved && <p className="muted small" role="status">{data.url ? 'Saved. Files is now in your menu.' : 'Saved. Files is hidden from everybody.'}</p>}
      </form>
      <h4 style={{ margin: '20px 0 4px' }}>Who else can see Files</h4>
      <p className="muted small" style={{ marginBottom: 12 }}>
        Off for everybody until you switch it on. Each person still signs in to the file server with their own login.
      </p>
      {people.length ? (
        <div className="module-toggle-grid">
          {people.map((u) => (
            <div className="switch-row" key={u.id}>
              <span className="small" data-no-translate style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{u.full_name || u.email}
                {u.full_name && <span className="muted" style={{ display: 'block' }}>{u.email}</span>}</span>
              <span className="switch">
                <input type="checkbox" checked={data.user_ids.includes(u.id)} disabled={busy}
                  aria-label={`Files for ${u.email}`}
                  onChange={(e) => send({ user_id: u.id, enabled: e.target.checked })} />
                <span className="switch-track" />
              </span>
            </div>
          ))}
        </div>
      ) : <Empty icon="admin" title="No other approved users" />}
    </div>
  );
}
