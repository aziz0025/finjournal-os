/* FinJournal OS v14.21.0 — connects the user's own cTrader robot.
   The robot sends trades one way; nothing here signs in to a broker. */
import React, { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../api.js';
import { fmtDate, fmtDateTime, today } from '../utils.js';
import { DateInput, ErrorBox, Field, Loading, Modal } from './ui.jsx';

/** The chosen day began at local midnight; in UTC that is another day. */
const localDay = (iso) => {
  const d = new Date(iso);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};

export default function CtraderSync() {
  const [status, setStatus] = useState(undefined); // undefined = loading
  const [from, setFrom] = useState(today());
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try { setStatus(await api('/ctrader/status')); }
    catch (e) { setStatus(null); setError(describeError(e)); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function connect() {
    setBusy(true); setError(''); setCopied(false);
    try {
      const r = await api('/ctrader/connect', { method: 'POST', body: { from: new Date(`${from}T00:00`).toISOString() } });
      setCode(r.code); setStatus(r.status);
    } catch (e) { setError(describeError(e)); } finally { setBusy(false); setAsking(''); }
  }
  async function disconnect() {
    setBusy(true); setError('');
    try { await api('/ctrader/connect', { method: 'DELETE' }); setCode(''); setStatus(null); }
    catch (e) { setError(describeError(e)); } finally { setBusy(false); setAsking(''); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(code); setCopied(true); }
    catch { setError('Copying did not work. Select the code and copy it yourself.'); }
  }

  if (status === undefined) return <Loading label="Loading…" />;
  return (
    <div className="card">
      <ErrorBox message={error} />
      <div className="list-item"><span>Connection</span>
        <span className={`badge ${status?.last_sync_at ? 'badge-open' : status ? 'badge-pending' : 'badge-cancelled'}`}>
          {status?.last_sync_at ? 'Connected' : status ? 'Waiting for the robot' : 'Not connected'}</span></div>
      {status && (<>
        <div className="list-item"><span>Trades from</span><strong>{fmtDate(localDay(status.sync_from))}</strong></div>
        {status.last_sync_at && (<>
          <div className="list-item"><span>Last contact</span><strong>{fmtDateTime(status.last_sync_at)}</strong></div>
          <div className="list-item"><span>Trades received</span><strong>{status.trades}</strong></div>
        </>)}
      </>)}
      <ol className="ctrader-steps">
        <li>Download the robot on your computer and open the file. cTrader installs it.</li>
        <li>Choose the day from which trades are sent and create a connection code.</li>
        <li>In cTrader, open Algo, add FinJournalSync to any chart, paste the code and press Start.</li>
      </ol>
      <Field label="Send trades closed since">
        <DateInput value={from} max={today()} ariaLabel="Send trades closed since" onChange={(e) => setFrom(e.target.value)} />
      </Field>
      <p className="muted small" style={{ lineHeight: 1.6, margin: '10px 0 14px' }}>
        Trades you already logged by hand would appear twice, so choose a day after them. The robot only reads and sends: it never trades, and your cTrader password is never needed. It works while cTrader is open on your computer and catches up on the rest at the next start.
      </p>
      {code && (
        <div className="ctrader-code">
          <Field label="Connection code">
            <textarea readOnly rows={3} dir="ltr" value={code} onFocus={(e) => e.target.select()} />
          </Field>
          <p className="muted small">Shown only once. Treat it like a password.</p>
        </div>
      )}
      <div className="row ctrader-actions">
        <a className="btn" href={[import.meta.env.BASE_URL, 'ctrader/FinJournalSync.algo'].join('')} download>Download the robot</a>
        {code
          ? <button type="button" className="btn btn-gold" onClick={copy}>{copied ? 'Copied' : 'Copy the code'}</button>
          : <button type="button" className="btn btn-gold" disabled={busy || !from} onClick={() => (status ? setAsking('new') : connect())}>
            {status ? 'New connection code' : 'Create connection code'}</button>}
        {status && <button type="button" className="btn btn-ghost" onClick={load}>Refresh</button>}
        {status && <button type="button" className="btn btn-ghost" onClick={() => setAsking('off')}>Disconnect</button>}
      </div>
      {asking && (
        <Modal title={asking === 'new' ? 'New connection code' : 'Disconnect cTrader'} onClose={() => setAsking('')} dismissible={!busy}>
          <p>{asking === 'new' ? 'The old code stops working at once. Your trades stay.'
            : 'The robot can no longer send trades. Your trades stay in the journal.'}</p>
          <div className="form-actions">
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setAsking('')}>Cancel</button>
            <button type="button" className={`btn ${asking === 'new' ? 'btn-gold' : 'btn-danger'}`} disabled={busy}
              onClick={asking === 'new' ? connect : disconnect}>{asking === 'new' ? 'Create code' : 'Disconnect'}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
