import React, { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../api.js';
import { fmtDateTimeYear, getNumberLocale } from '../lib/i18n.js';
import { aiCreditStatus } from '../lib/aiUsage.js';
import { Empty, ErrorBox, Field, Loading, SectionHead, Stat } from './ui.jsx';

/* Admin "AI usage" — Owner only (v13.21.0). The database function
   behind GET /admin/ai-usage refuses everybody else, so hiding the
   section is a convenience, not the protection. Counts only: no
   question, answer or financial figure is ever stored or shown. */

const count = (v) => (v == null ? '—' : Number(v).toLocaleString(getNumberLocale()));
const usd = (v) => (v == null ? '—' : new Intl.NumberFormat(getNumberLocale(), {
  style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol',
  minimumFractionDigits: 2, maximumFractionDigits: Math.abs(v) > 0 && Math.abs(v) < 1 ? 4 : 2,
}).format(v));
const pct = (v) => new Intl.NumberFormat(getNumberLocale(), {
  style: 'percent', maximumFractionDigits: 1,
}).format(v / 100);

export default function AiUsagePanel() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [amount, setAmount] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    setBusy(true); setError('');
    try { setData(await api('/admin/ai-usage')); } catch (e) { setError(describeError(e)); } finally { setBusy(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function saveCredit(e) {
    e.preventDefault();
    if (saving) return;
    setSaving(true); setError(''); setSaved(false);
    try {
      setData(await api('/admin/ai-credit', { method: 'POST', body: { amount_usd: amount } }));
      setAmount(''); setSaved(true);
    } catch (err) { setError(describeError(err)); } finally { setSaving(false); }
  }

  if (!data) {
    return <>{error ? <ErrorBox message={error} onRetry={load} /> : <Loading label="Loading AI usage…" />}</>;
  }
  const t = data.totals;
  const credit = aiCreditStatus(data);
  const low = credit.usedPercent !== null && credit.usedPercent >= 80;
  return (
    <div>
      <ErrorBox message={error} onRetry={load} />
      <div className="grid grid-4 grouped-stats kpi-cards">
        <Stat accent="income" label="Tokens left (estimate)" value={count(credit.remainingTokens)} tone={low ? 'neg' : ''} />
        <Stat accent="trading" label="Credit left (estimate)" value={usd(credit.remainingUsd)} tone={low ? 'neg' : ''} />
        <Stat accent="debt" label="Tokens used this month" value={count(t.month_tokens)} />
        <Stat accent="expense" label="Tokens used in total" value={count(t.input_tokens + t.output_tokens)} />
      </div>

      <div className="system-grid" style={{ marginTop: 12 }}>
        <div className="card system-card">
          <h3>Credit</h3>
          {credit.usedPercent !== null && (
            <div className="storage-bar" role="progressbar" aria-label="Credit used"
              aria-valuenow={Math.round(credit.usedPercent)} aria-valuemin="0" aria-valuemax="100">
              <div className={low ? 'danger' : ''} style={{ width: `${credit.usedPercent}%` }} />
            </div>
          )}
          <div className="system-rows">
            {credit.usedPercent !== null && <div className="system-row"><span>Credit used</span><strong>{pct(credit.usedPercent)}</strong></div>}
            <div className="system-row"><span>Balance you entered</span><strong>{usd(data.credit?.amount_usd)}</strong></div>
            {data.credit && <div className="system-row"><span>Entered on</span><strong>{fmtDateTimeYear(data.credit.set_at)}</strong></div>}
          </div>
          <p className="muted small" style={{ lineHeight: 1.55, marginTop: 12 }}>
            Claude does not tell apps how much credit is left. Copy the balance from the
            Claude Console here, and again after every top-up. The app then subtracts
            what is used.
          </p>
          <form onSubmit={saveCredit} className="stack" style={{ marginTop: 12 }}>
            <Field label="Current balance in US dollars">
              <input inputMode="decimal" value={amount} placeholder="5.00" autoComplete="off"
                onChange={(e) => { setAmount(e.target.value); setSaved(false); }} />
            </Field>
            <div className="row">
              <button type="submit" className="btn btn-gold btn-sm" disabled={saving || !amount.trim()}>
                {saving ? 'Saving…' : 'Save balance'}
              </button>
              {saved && <span className="muted small" role="status">Balance saved.</span>}
            </div>
          </form>
        </div>

        <div className="card system-card">
          <h3>Usage</h3>
          <div className="system-rows">
            <div className="system-row"><span>Tokens today</span><strong>{count(t.today_tokens)}</strong></div>
            <div className="system-row"><span>Questions answered</span><strong>{count(t.requests)}</strong></div>
            <div className="system-row"><span>Tokens sent to the AI</span><strong>{count(t.input_tokens)}</strong></div>
            <div className="system-row"><span>Tokens written by the AI</span><strong>{count(t.output_tokens)}</strong></div>
            <div className="system-row"><span>Cost this month (estimate)</span><strong>{usd(t.month_cost_usd)}</strong></div>
            <div className="system-row"><span>Cost in total (estimate)</span><strong>{usd(t.cost_usd)}</strong></div>
            <div className="system-row"><span>AI model</span><strong data-no-translate>{data.last_model || '—'}</strong></div>
          </div>
          {t.unpriced > 0 && (
            <p className="muted small" style={{ marginTop: 12 }}>
              Some answers came from a model whose price the app does not know, so the
              real cost is higher than shown.
            </p>
          )}
        </div>
      </div>

      <SectionHead title="Usage per user"
        sub="Counted from the day this version was installed. Questions and answers are never stored."
        action={(
          <button type="button" className="btn btn-ghost btn-sm" onClick={load} disabled={busy}>
            {busy ? 'Refreshing…' : 'Refresh now'}
          </button>
        )} />
      {data.users.length ? (
        <div className="table-wrap card-table-wrap"><table className="storage-table card-table">
          <thead><tr>
            <th>User</th><th>Tokens this month</th><th>Tokens in total</th>
            <th>Questions</th><th>Cost (estimate)</th><th>Last used</th>
          </tr></thead>
          <tbody>
            {data.users.map((u) => (
              <tr key={u.user_id || 'deleted'}>
                <td data-label="User">
                  {u.user_id
                    ? <strong data-no-translate>{u.name || u.email}</strong>
                    : <strong>Deleted users</strong>}
                  {u.user_id && u.name && <div className="muted small" data-no-translate>{u.email}</div>}
                </td>
                <td className="amount-cell" data-label="Tokens this month">{count(u.month_tokens)}</td>
                <td className="amount-cell" data-label="Tokens in total"><strong>{count(u.total_tokens)}</strong></td>
                <td className="amount-cell" data-label="Questions">{count(u.requests)}</td>
                <td className="amount-cell" data-label="Cost (estimate)">{usd(u.cost_usd)}</td>
                <td data-label="Last used">{u.last_at ? fmtDateTimeYear(u.last_at) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      ) : <div className="card"><Empty icon="ai" title="No users yet" hint="Registered users awaiting approval will appear here." /></div>}
    </div>
  );
}
