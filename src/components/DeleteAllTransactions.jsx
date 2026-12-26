import React, { useEffect, useState } from 'react';
import { api, apiBlob, asList, describeError, saveBlob } from '../api.js';
import { countLabel, fmtDate, fmtMoney } from '../utils.js';
import { ErrorBox, Field, Icon, Loading, Modal, Scrollable } from './ui.jsx';
import { userText } from '../lib/userText.js';

/**
 * Delete all transactions (v13.6.1) — Finance → Transactions and
 * Settings → Danger zone open this same dialog.
 *
 * Scope: all accounts or one selected account. The preview (exact
 * count, date range, per-currency receive/payment/net and
 * income/expenses totals, transfers counted separately) comes from
 * the adapter, which recomputes it from the user's own rows and
 * rechecks the counts on delete. Transfers are excluded unless the
 * checkbox is ticked (default off). Deleting needs the account
 * password again plus typing DELETE exactly. Accounts, categories,
 * types, budgets, plans, goals and debts are kept.
 */
export default function DeleteAllTransactions({
  accounts: accountsProp, go, onClose, onDone, onRefresh,
}) {
  const [accounts, setAccounts] = useState(accountsProp || null);
  const [scope, setScope] = useState('all'); // 'all' | account id
  const [includeTransfers, setIncludeTransfers] = useState(false);
  const [preview, setPreview] = useState(null);
  const [loadingPreview, setLoadingPreview] = useState(true);
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMsg, setBackupMsg] = useState('');

  useEffect(() => { if (accountsProp) setAccounts(accountsProp); }, [accountsProp]);
  useEffect(() => {
    if (accountsProp) return undefined;
    let cancelled = false;
    api('/accounts')
      .then((res) => { if (!cancelled) setAccounts(asList(res)); })
      .catch(() => { if (!cancelled) setAccounts([]); });
    return () => { cancelled = true; };
  }, [accountsProp]);

  // Any scope change invalidates the typed confirmation: the user
  // must confirm the preview they are actually looking at.
  const changeScope = (value) => {
    setScope(value); setPassword(''); setConfirmation(''); setError('');
  };
  const changeIncludeTransfers = (value) => {
    setIncludeTransfers(value); setPassword(''); setConfirmation(''); setError('');
  };

  useEffect(() => {
    let cancelled = false;
    setLoadingPreview(true);
    const params = new URLSearchParams();
    if (scope !== 'all') params.set('account_id', scope);
    if (includeTransfers) params.set('include_transfers', 'true');
    api(`/transactions/bulk-delete-preview?${params.toString()}`)
      .then((res) => { if (!cancelled) { setPreview(res); setError(''); } })
      .catch((err) => { if (!cancelled) { setPreview(null); setError(describeError(err)); } })
      .finally(() => { if (!cancelled) setLoadingPreview(false); });
    return () => { cancelled = true; };
  }, [scope, includeTransfers]);

  async function createBackup() {
    if (backupBusy || busy) return;
    setBackupBusy(true); setBackupMsg(''); setError('');
    try {
      const res = await api('/my-backups', {
        method: 'POST',
        body: { label: 'Before deleting transactions' },
        timeoutMs: 120000,
      });
      const made = res?.backup || res;
      if (made?.filename) {
        try {
          const { blob, filename } = await apiBlob(
            `/my-backups/${encodeURIComponent(made.filename)}/download`,
            made.filename);
          saveBlob(blob, filename);
          setBackupMsg(`Backup created and download started: ${filename}. `
            + 'Keep that file somewhere safe, away from this site, before deleting.');
        } catch {
          setBackupMsg(`Backup created (${made.filename}) and stored in `
            + 'Settings → My backup, but the download did not start. '
            + 'Download it from My backup before deleting.');
        }
      } else {
        setBackupMsg('Backup created. Download a copy from Settings → My backup before deleting.');
      }
    } catch (err) {
      setError(`The backup could not be created, so please do not delete yet: ${describeError(err)}`);
    } finally {
      setBackupBusy(false);
    }
  }

  const txCount = preview?.transactions?.count ?? 0;
  const transferCount = preview?.transfers?.count ?? 0;
  const totalToDelete = preview?.total_to_delete ?? 0;
  const canDelete = Boolean(preview) && !loadingPreview && !busy && !backupBusy
    && totalToDelete > 0 && confirmation === 'DELETE' && password.length > 0;
  const otherAccountNames = (preview?.transfers?.other_account_ids || [])
    .map((id) => (accounts || []).find((a) => String(a.id) === String(id))?.name)
    .filter(Boolean);

  async function submit(e) {
    e.preventDefault();
    if (!canDelete) return;
    setBusy(true); setError('');
    try {
      // skipAuthRedirect: a wrong password returns 401 and must stay
      // a friendly in-dialog error, never an abrupt sign-out.
      const res = await api('/transactions/bulk-delete', {
        method: 'POST', skipAuthRedirect: true, timeoutMs: 120000,
        body: {
          account_id: scope === 'all' ? null : scope,
          include_transfers: includeTransfers,
          password,
          confirmation,
          expected_transaction_count: txCount,
          expected_transfer_count: includeTransfers ? transferCount : 0,
        },
      });
      onDone?.(res?.message
        || `Deleted ${res?.deleted_transactions ?? txCount} transaction(s).`);
    } catch (err) {
      setPassword(''); setConfirmation('');
      if (err.status === 401) {
        setError('Your password is incorrect. Nothing was deleted — please check your password and try again, or cancel.');
      } else if (err.code === 'preview_changed' && err.data?.preview) {
        setPreview(err.data.preview);
        setError(describeError(err));
      } else {
        setError(describeError(err));
        // A partial delete already removed rows: refresh the lists
        // behind the dialog and show a fresh preview of what is left.
        if (err.data && Number.isFinite(Number(err.data.deleted_transactions))) {
          onRefresh?.();
          const params = new URLSearchParams();
          if (scope !== 'all') params.set('account_id', scope);
          if (includeTransfers) params.set('include_transfers', 'true');
          api(`/transactions/bulk-delete-preview?${params.toString()}`)
            .then((res) => setPreview(res))
            .catch(() => {});
        }
      }
    } finally {
      setBusy(false);
    }
  }

  const dateRange = (part) => (part?.date_min
    ? (part.date_min === part.date_max
      ? fmtDate(part.date_min)
      : `${fmtDate(part.date_min)} – ${fmtDate(part.date_max)}`)
    : '—');
  const moneyLines = (rows) => (rows || [])
    .map((r) => fmtMoney(r.amount, r.currency)).join(' · ');

  return (
    <Modal title="Delete all transactions" onClose={onClose} wide
      dismissible={!busy && !backupBusy}>
      <form onSubmit={submit}>
        <div className="alert alert-warn" role="alert">
          <span>
            <strong>This permanently deletes transactions and cannot be undone.</strong>{' '}
            Create a backup first and keep the downloaded file somewhere safe.
            Your accounts, categories, types, budgets, plans, goals and debts stay —
            only the transactions in the scope below are removed
            {includeTransfers ? ', plus the transfers you included' : ''}.
          </span>
        </div>
        <div className="row bulk-delete-backup">
          <button type="button" className="btn" disabled={backupBusy || busy}
            onClick={createBackup}>
            <Icon name="archive" size={16} />
            {backupBusy ? 'Creating backup…' : 'Create backup now'}
          </button>
          {go && (
            <button type="button" className="btn btn-ghost" disabled={busy || backupBusy}
              onClick={() => { onClose?.(); go('settings', 'my-backup'); }}>
              Open My backup
            </button>
          )}
        </div>
        {backupMsg && (
          <div className="alert alert-ok" role="status"><span>{backupMsg}</span></div>
        )}

        <div className="stack" style={{ marginTop: 16 }}>
          <Field label="Delete transactions from">
            <select value={scope} disabled={busy}
              onChange={(e) => changeScope(e.target.value)}>
              <option value="all">All accounts</option>
              {(accounts || []).map((a) => (
                <option key={a.id} value={a.id}>
                  {userText(a.name)}{a.currency ? ` (${a.currency})` : ''}{a.archived ? ' — archived' : ''}
                </option>
              ))}
            </select>
          </Field>
          <label className="statement-confirm bulk-delete-transfers">
            <input type="checkbox" checked={includeTransfers} disabled={busy}
              onChange={(e) => changeIncludeTransfers(e.target.checked)} />
            <span>
              <strong>Also delete transfers</strong>
              {preview
                ? ` — ${countLabel(transferCount, 'transfer')} in this scope`
                  + `${transferCount ? ` (${dateRange(preview.transfers)})` : ''}.`
                : '.'}
              {' '}Transfers are kept unless you tick this.
              {scope !== 'all' && transferCount > 0 && (
                <>
                  {' '}A transfer counts when the selected account is either side,
                  so deleting it also changes the balance of the other account
                  {otherAccountNames.length
                    ? ` (${otherAccountNames.join(', ')})` : ''}.
                </>
              )}
            </span>
          </label>
        </div>

        {loadingPreview && !preview ? <Loading /> : preview && (
          <div className="bulk-delete-preview" aria-live="polite">
            <h3 style={{ marginBottom: 8 }}>
              Preview — {scope === 'all'
                ? 'all accounts'
                : (userText(preview.account_name) || 'selected account')}
            </h3>
            {txCount === 0 && (!includeTransfers || transferCount === 0) ? (
              <p className="muted" style={{ lineHeight: 1.55 }}>
                There are no transactions to delete in this scope
                {transferCount > 0 && !includeTransfers
                  ? ` (${countLabel(transferCount, 'transfer')} here would be kept).`
                  : '.'}
              </p>
            ) : (
              <>
                <p style={{ lineHeight: 1.55, marginTop: 0 }}>
                  <strong>{countLabel(txCount, 'transaction')}</strong>
                  {txCount > 0 && <> · {dateRange(preview.transactions)}</>}
                  {includeTransfers && (
                    <> and <strong>{countLabel(transferCount, 'transfer')}</strong>
                      {transferCount > 0 && <> · {dateRange(preview.transfers)}</>}</>
                  )}
                  {' '}will be permanently deleted.
                  {!includeTransfers && transferCount > 0 && (
                    <> {countLabel(transferCount, 'transfer')} in this scope will be kept.</>
                  )}
                </p>
                {preview.transactions.by_currency.length > 0 && (
                  <Scrollable innerClassName="table-wrap card-table-wrap" label="Totals per currency">
                    <table className="bulk-delete-table card-table">
                      <thead>
                        <tr>
                          <th>Currency</th><th>Count</th><th>Receive (+)</th>
                          <th>Payment (−)</th><th>Net</th><th>Income</th><th>Expenses</th>
                        </tr>
                      </thead>
                      <tbody>
                        {preview.transactions.by_currency.map((row) => (
                          <tr key={row.currency}>
                            <td data-label="Currency"><strong>{row.currency}</strong></td>
                            <td className="amount-cell" data-label="Count">{row.count}</td>
                            <td className="amount-cell pos" data-label="Receive (+)">{fmtMoney(row.receive, row.currency)}</td>
                            <td className="amount-cell neg" data-label="Payment (−)">{fmtMoney(row.payment, row.currency)}</td>
                            <td className="amount-cell" data-label="Net"><strong>{fmtMoney(row.net, row.currency)}</strong></td>
                            <td className="amount-cell" data-label="Income">{fmtMoney(row.income, row.currency)}</td>
                            <td className="amount-cell" data-label="Expenses">{fmtMoney(row.expense, row.currency)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </Scrollable>
                )}
                <p className="muted small" style={{ lineHeight: 1.55 }}>
                  Totals are per currency and are not converted. Receive/Payment
                  include Saving and Debt movements; Income/Expenses do not.
                  {preview.transactions.planning_link_count > 0 && (
                    <> {countLabel(preview.transactions.planning_link_count, 'Planning link')} to
                      these transactions will be removed; the plans themselves stay.</>
                  )}
                  {(preview.transactions.goal_linked_count > 0
                    || preview.transactions.debt_linked_count > 0) && (
                    <> Linked goal/debt amounts will be adjusted back; the goals
                      and debts themselves stay.</>
                  )}
                </p>
                {includeTransfers && transferCount > 0 && (
                  <p className="muted small" style={{ lineHeight: 1.55 }}>
                    Transfers: sent {moneyLines(preview.transfers.sent_by_currency) || '—'}
                    {' · '}received {moneyLines(preview.transfers.received_by_currency) || '—'}
                    {preview.transfers.fees_by_currency.length > 0 && (
                      <> · fees {moneyLines(preview.transfers.fees_by_currency)}</>
                    )}.
                  </p>
                )}
              </>
            )}
          </div>
        )}

        <div className="stack" style={{ marginTop: 16 }}>
          <Field label="Your password">
            <input required type="password" autoComplete="current-password"
              value={password} disabled={busy}
              onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Field label="Type DELETE to confirm">
            <input required autoComplete="off" value={confirmation} disabled={busy}
              onChange={(e) => setConfirmation(e.target.value)}
              placeholder="DELETE" />
          </Field>
        </div>
        <ErrorBox message={error} />
        <div className="form-actions">
          <button type="button" className="btn btn-ghost" disabled={busy || backupBusy}
            onClick={onClose}>Cancel</button>
          <button className="btn btn-danger" disabled={!canDelete}>
            <Icon name="trash" size={16} />
            {busy
              ? 'Deleting…'
              : `Delete ${countLabel(txCount, 'transaction')}`
                + `${includeTransfers && transferCount
                  ? ` and ${countLabel(transferCount, 'transfer')}` : ''} permanently`}
          </button>
        </div>
      </form>
    </Modal>
  );
}
