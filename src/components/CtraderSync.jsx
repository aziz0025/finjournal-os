/* FinJournal OS v14.22.0 — two ways for cTrader trades to arrive: the
   direct connection (cTrader's own permission page, view only) and the
   robot for a computer. Nothing here can trade. */
import React, { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../api.js';
import { fmtDate, fmtDateTime, today } from '../utils.js';
import { openCtrader, redirectUri, takeLinkProblem } from '../lib/ctraderLink.js';
import { DateInput, ErrorBox, Field, Loading, Modal } from './ui.jsx';

/** The chosen day began at local midnight; in UTC that is another day. */
const localDay = (iso) => {
  const d = new Date(iso);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};

const startOf = (day) => new Date(`${day}T00:00`).toISOString();
const LINK_ERRORS = {
  reconnect: 'cTrader no longer gives access. Please connect again.',
  app: 'cTrader has not activated the app yet, or the two keys on the server are wrong.',
  unreachable: 'cTrader did not answer. The app tries again by itself.',
  partial: 'Some trades could not be read. All others are in the journal.',
  failed: 'The last check did not finish. The app tries again by itself.',
};

export default function CtraderSync({ isOwner = false }) {
  const [status, setStatus] = useState(undefined); // undefined = loading
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setError('');
    try { setStatus(await api('/ctrader/status')); }
    catch (e) { setStatus((s) => s ?? null); setError(describeError(e)); }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (status === undefined) return <Loading label="Loading…" />;
  return (
    <>
      <ErrorBox message={error} />
      <DirectLink link={status?.link || null} trades={status?.trades} reload={load} isOwner={isOwner} />
      <details className="card ctrader-robot" open={Boolean(status?.robot) && !status?.link}>
        <summary>Another way: the robot on a computer</summary>
        <Robot status={status?.robot || null} trades={status?.trades} reload={load} />
      </details>
    </>
  );
}

function DirectLink({ link, trades, reload, isOwner }) {
  const [config, setConfig] = useState(null);
  // Connecting again goes on from the same day, so nothing is missed.
  const [from, setFrom] = useState(link ? localDay(link.sync_from) : today());
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState(takeLinkProblem);

  useEffect(() => {
    let off = false;
    api('/ctrader/config').then((c) => { if (!off) setConfig(c); })
      .catch(() => { if (!off) setConfig({ configured: false }); });
    return () => { off = true; };
  }, []);
  // While the server is reading, look every few seconds.
  const working = Boolean(link && (link.busy || (!link.last_sync_at && !link.last_error)));
  useEffect(() => {
    if (!working) return undefined;
    const timer = window.setInterval(reload, 4000);
    return () => window.clearInterval(timer);
  }, [working, reload]);

  async function run(work) {
    setBusy(true); setError('');
    try { await work(); } catch (e) { setError(describeError(e)); } finally { setBusy(false); setAsking(false); }
  }
  const syncNow = () => run(async () => {
    await api('/ctrader/sync', { method: 'POST' });
    await new Promise((r) => { window.setTimeout(r, 1500); });
    await reload();
  });
  const unlink = () => run(async () => { await api('/ctrader/link', { method: 'DELETE' }); await reload(); });
  const bad = link && ['reconnect', 'app'].includes(link.last_error);

  return (
    <div className="card">
      <ErrorBox message={error} />
      <div className="list-item"><span>Direct connection</span>
        <span className={`badge ${bad ? 'badge-closed' : working ? 'badge-pending' : link ? 'badge-open' : 'badge-cancelled'}`}>
          {bad ? 'Needs attention' : working ? 'Reading trades…' : link ? 'Connected' : 'Not connected'}</span></div>
      {link && (<>
        {link.accounts.map((a) => (
          <div className="list-item" key={a.number}>
            <span>{a.live ? 'Real account' : 'Demo account'}</span><strong dir="ltr">{a.number}</strong></div>
        ))}
        <div className="list-item"><span>Trades from</span><strong>{fmtDate(localDay(link.sync_from))}</strong></div>
        {link.last_sync_at && <div className="list-item"><span>Last contact</span><strong>{fmtDateTime(link.last_sync_at)}</strong></div>}
        <div className="list-item"><span>Trades received</span><strong>{trades}</strong></div>
        {!link.last_error && <p className="muted small ctrader-note">While the Trading page is open, the app looks every 10 seconds, otherwise every few minutes.</p>}
        {link.last_error && <p className="ctrader-problem" role="status">{LINK_ERRORS[link.last_error] || LINK_ERRORS.failed}</p>}
      </>)}
      {(!link || bad) && config?.configured && (<>
        <Field label="Send trades closed since">
          <DateInput value={from} max={today()} ariaLabel="Send trades closed since" onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <p className="muted small ctrader-note">
          cTrader asks you which accounts the app may see. The permission is view only: the app can never trade, and it never gets your cTrader password. Trades you already logged by hand would appear twice, so choose a day after them. New trades and pending orders arrive every few minutes, without a computer.
        </p>
      </>)}
      {config && !config.configured && !link && (isOwner ? (
        <div className="ctrader-note small">
          <p>One-time set-up for you as the owner:</p>
          <ol className="ctrader-steps">
            <li>Create an app at openapi.ctrader.com and wait until its status is Active.</li>
            <li>Add this redirect address to the app:</li>
          </ol>
          <code className="ctrader-address" dir="ltr">{redirectUri()}</code>
          <ol className="ctrader-steps" start={3}>
            <li>In Supabase, open Edge Functions, then Secrets, and save the two keys of the app as CTRADER_CLIENT_ID and CTRADER_CLIENT_SECRET.</li>
          </ol>
        </div>
      ) : <p className="muted small ctrader-note">The direct cTrader connection is not set up on the server yet.</p>)}
      <div className="row ctrader-actions">
        {(!link || bad) && config?.configured && (
          <button type="button" className="btn btn-gold" disabled={busy || !from}
            onClick={() => openCtrader(config, startOf(from))}>{link ? 'Connect again' : 'Connect cTrader'}</button>)}
        {link && !bad && <button type="button" className="btn btn-gold" disabled={busy || working} onClick={syncNow}>Check now</button>}
        {link && <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setAsking(true)}>Disconnect</button>}
      </div>
      {asking && (
        <Modal title="Disconnect cTrader" onClose={() => setAsking(false)} dismissible={!busy}>
          <p>The app stops reading your cTrader accounts and deletes the permission. Your trades stay in the journal.</p>
          <div className="form-actions">
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setAsking(false)}>Cancel</button>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={unlink}>Disconnect</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Robot({ status, trades, reload }) {
  const [from, setFrom] = useState(today());
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState('');
  const [error, setError] = useState('');

  async function connect() {
    setBusy(true); setError(''); setCopied(false);
    try {
      const r = await api('/ctrader/connect', { method: 'POST', body: { from: startOf(from) } });
      setCode(r.code); await reload();
    } catch (e) { setError(describeError(e)); } finally { setBusy(false); setAsking(''); }
  }
  async function disconnect() {
    setBusy(true); setError('');
    try { await api('/ctrader/connect', { method: 'DELETE' }); setCode(''); await reload(); }
    catch (e) { setError(describeError(e)); } finally { setBusy(false); setAsking(''); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(code); setCopied(true); }
    catch { setError('Copying did not work. Select the code and copy it yourself.'); }
  }

  return (
    <>
      <ErrorBox message={error} />
      <div className="list-item"><span>Connection</span>
        <span className={`badge ${status?.last_sync_at ? 'badge-open' : status ? 'badge-pending' : 'badge-cancelled'}`}>
          {status?.last_sync_at ? 'Connected' : status ? 'Waiting for the robot' : 'Not connected'}</span></div>
      {status && (<>
        <div className="list-item"><span>Trades from</span><strong>{fmtDate(localDay(status.sync_from))}</strong></div>
        {status.last_sync_at && (<>
          <div className="list-item"><span>Last contact</span><strong>{fmtDateTime(status.last_sync_at)}</strong></div>
          <div className="list-item"><span>Trades received</span><strong>{trades}</strong></div>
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
        {status && <button type="button" className="btn btn-ghost" onClick={reload}>Refresh</button>}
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
    </>
  );
}
