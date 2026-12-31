import React, { useCallback, useEffect, useState } from 'react';
import { api, asList, describeError } from '../api.js';
import { countLabel, fmtDate, fmtMoney, humanLabel, numOrNull, today } from '../utils.js';
import {
  ACCOUNT_PLATFORMS, ACCOUNT_TYPES, LEVERAGE_PRESETS, MOVEMENT_KINDS,
  accountLabel, fmtGrowthPct, fmtLeverage, movementKindLabel, movementSignedAmount,
} from '../tradingMeta.js';
import { ConfirmDelete, CurrencySelect, DateInput, Empty, ErrorBox, Field, Icon, Loading, Modal, toneOf, NumericInput } from './ui.jsx';
import { userText } from '../lib/userText.js';
import { automaticInTotal } from '../lib/compute.js';
import { tradingKey } from '../lib/trading-money.js';

/**
 * Trading -> Accounts (v9.1). Manual records of your broker accounts:
 * broker, number, type, platform label, leverage, balance/equity and
 * money movements (deposits, withdrawals, bonuses, fees, adjustments).
 * There is NO MetaTrader/broker connection and no trading password is
 * ever asked for — platform/server are labels you type yourself, and
 * every figure is calculated by the server from your own records.
 * Lazy-loaded from Trading.jsx so it stays out of first paint.
 */

const CUSTOM = '__custom__';

export default function TradingAccounts({ accounts, accountsError, baseCurrency, onChanged, onNotice }) {
  const [editing, setEditing] = useState(null); // {item|null}
  const [deleting, setDeleting] = useState(null);
  const [movementsFor, setMovementsFor] = useState(null);
  const [showArchived, setShowArchived] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');

  const shown = (accounts || []).filter((a) => showArchived || !a.archived);
  const archivedCount = (accounts || []).filter((a) => a.archived).length;

  async function act(account, fn, notice) {
    if (busyId != null) return;
    setBusyId(account.id); setError('');
    try {
      await fn();
      setError('');
      onNotice?.(notice);
      await onChanged?.();
    } catch (e) { setError(describeError(e)); } finally { setBusyId(null); }
  }

  return (
    <section className="section-box page-section-box" aria-label="Trading accounts">
      <div className="card tools-hero">
        <div>
          <h3>Trading accounts</h3>
          <p className="card-sub" style={{ marginBottom: 0 }}>
            Your broker accounts as manual records — balance, equity, deposits,
            withdrawals and growth, calculated from the trades and movements
            you enter. This is a record only: nothing connects to MetaTrader
            or your broker, and no trading password is ever asked for or stored.
          </p>
        </div>
        <button type="button" className="btn btn-gold" onClick={() => setEditing({ item: null })}>
          <Icon name="plus" size={16} />Add account
        </button>
      </div>

      <ErrorBox message={error || accountsError} onRetry={() => { setError(''); onChanged?.(); }} />

      {archivedCount > 0 && (
        <label className="check-row" style={{ margin: '14px 2px 0' }}>
          <input type="checkbox" checked={showArchived}
            onChange={(e) => setShowArchived(e.target.checked)} />
          Show archived accounts ({archivedCount})
        </label>
      )}

      {shown.length ? (
        <div className="grid grid-2 acct-grid">
          {shown.map((a) => {
            const ccy = a.currency || baseCurrency;
            const counts = a.counts || {};
            const busy = busyId === a.id;
            return (
              <article key={a.id} className={`card acct-card ${a.archived ? 'is-archived' : ''}`}>
                <div className="acct-head">
                  <div className="acct-title">
                    <h3>{a.broker_name || 'Trading account'}</h3>
                    <p className="muted small">
                      {[a.account_number ? `Account #${a.account_number}` : null,
                        a.account_type ? humanLabel(a.account_type) : null,
                        a.platform, a.server_name]
                        .filter(Boolean).join(' · ') || 'Manual record'}
                    </p>
                  </div>
                  <div className="acct-badges">
                    {a.is_default && <span className="badge badge-default">Default</span>}
                    {a.archived && <span className="badge badge-archived">Archived</span>}
                    <span className="badge badge-transfer">{fmtLeverage(a.leverage)}</span>
                    <span className="badge">{ccy}</span>
                  </div>
                </div>

                <div className="acct-balance">
                  <span>Balance</span>
                  <strong>{fmtMoney(a.balance ?? a.initial_balance ?? 0, ccy)}</strong>
                  <span className="muted small">
                    Equity {fmtMoney(a.equity ?? a.balance ?? 0, ccy)}
                    {a.open_pnl != null && Number(a.open_pnl) !== 0
                      ? ` · open PnL ${fmtMoney(a.open_pnl, ccy)}` : ''}
                  </span>
                </div>

                <div className="acct-recon" aria-label={`How the ${ccy} balance is made up`}>
                  {[
                    ['Initial balance', a.initial_balance, 1],
                    ['Deposits', a.total_deposits ?? a.deposits, 1],
                    ['Withdrawals', a.total_withdrawals ?? a.withdrawals, -1],
                    ['Bonus', a.total_bonus ?? a.bonus, 1],
                    ['Fees', a.total_fees ?? a.fees, -1],
                    ['Adjustments', a.total_adjustments ?? a.adjustments, 1],
                    ['Closed PnL', a.closed_pnl ?? a.net_profit, 1],
                  ].filter(([, v]) => v !== null && v !== undefined).map(([label, v, sign]) => {
                    const amount = sign * Math.abs(Number(v) || 0) * (label === 'Adjustments' || label === 'Closed PnL'
                      ? Math.sign(Number(v) || 0) || 1 : 1);
                    const shown = (label === 'Adjustments' || label === 'Closed PnL')
                      ? Number(v) || 0 : amount;
                    return (
                      <div className="acct-recon-row" key={label}>
                        <span>{label}</span>
                        <strong className={toneOf(shown)}>
                          {shown > 0 && label !== 'Initial balance' ? '+' : ''}{fmtMoney(shown, ccy)}
                        </strong>
                      </div>
                    );
                  })}
                  <div className="acct-recon-row is-total">
                    <span>Balance</span>
                    <strong>{fmtMoney(a.balance ?? a.initial_balance ?? 0, ccy)}</strong>
                  </div>
                  {a.open_pnl !== null && a.open_pnl !== undefined && (
                    <div className="acct-recon-row">
                      <span>Open PnL (floating)</span>
                      <strong className={toneOf(a.open_pnl)}>
                        {Number(a.open_pnl) > 0 ? '+' : ''}{fmtMoney(a.open_pnl, ccy)}
                      </strong>
                    </div>
                  )}
                  <div className="acct-recon-row is-total">
                    <span>Equity</span>
                    <strong>{fmtMoney(a.equity ?? a.balance ?? 0, ccy)}</strong>
                  </div>
                  <div className="acct-recon-row">
                    <span>Net profit · growth</span>
                    <strong className={toneOf(a.net_profit ?? a.closed_pnl)}>
                      {fmtMoney(a.net_profit ?? a.closed_pnl ?? 0, ccy)} · {fmtGrowthPct(a.growth_percent)}
                    </strong>
                  </div>
                </div>

                <p className="acct-counts">
                  <span className={`badge ${a.counts_in_total ? 'badge-receive' : ''}`}>
                    {a.counts_in_total ? 'In your total balance' : 'Not in your total balance'}</span>
                  <span className="badge badge-pending">{counts.pending ?? 0} pending</span>
                  <span className="badge badge-open">{counts.open ?? 0} open</span>
                  <span className="badge badge-closed">{counts.closed ?? 0} closed</span>
                  <span className="badge badge-cancelled">{counts.cancelled ?? 0} cancelled</span>
                </p>
                {a.notes && (
                  <p className="muted small acct-notes">
                    <span className="stat-label" style={{ display: 'block', marginBottom: 4 }}>Notes</span>
                    {userText(a.notes)}
                  </p>
                )}

                <div className="acct-actions">
                  {!a.archived && (
                    <button type="button" className="btn btn-gold btn-sm" disabled={busy}
                      onClick={() => setMovementsFor({ ...a, transfer: true })}>Transfer money</button>
                  )}
                  <button type="button" className="btn btn-ghost btn-sm" disabled={busy}
                    onClick={() => setMovementsFor(a)}>Movements</button>
                  {!a.is_default && !a.archived && (
                    <button type="button" className="btn btn-ghost btn-sm" disabled={busy}
                      onClick={() => act(a,
                        () => api(`/trading-accounts/${a.id}/default`, { method: 'POST' }),
                        `${userText(accountLabel(a))} is now your default trading account.`)}>
                      Set default
                    </button>
                  )}
                  <button type="button" className="btn btn-ghost btn-sm" disabled={busy}
                    onClick={() => setEditing({ item: a })}>Edit</button>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={busy}
                    onClick={() => act(a,
                      () => api(`/trading-accounts/${a.id}`,
                        { method: 'PATCH', body: { archived: !a.archived } }),
                      a.archived ? `${userText(accountLabel(a))} unarchived.` : `${userText(accountLabel(a))} archived.`)}>
                    {a.archived ? 'Unarchive' : 'Archive'}
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={busy}
                    onClick={() => setDeleting(a)}>Delete</button>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="card" style={{ marginTop: 16 }}>
          <Empty
            title={accounts?.length ? 'No accounts to show' : 'No trading accounts yet'}
            hint={'Add your first broker account as a manual record — broker, account '
              + 'number, type, leverage and starting balance. It is a label for your '
              + 'journal only: FinJournal OS never connects to MetaTrader or your '
              + 'broker, and never asks for a trading password.'}
            action={(
              <button type="button" className="btn btn-gold" onClick={() => setEditing({ item: null })}>
                <Icon name="plus" size={16} />Add account
              </button>
            )} />
        </div>
      )}

      {editing && (
        <AccountForm item={editing.item} baseCurrency={baseCurrency}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            const wasEdit = Boolean(editing.item?.id);
            setEditing(null);
            onNotice?.(wasEdit ? 'Trading account saved.' : 'Trading account added.');
            await onChanged?.();
          }} />
      )}
      {deleting && (
        <ConfirmDelete name={userText(accountLabel(deleting))}
          note={deleting.transfers_count > 0
            ? `Its ${countLabel(deleting.transfers_count, 'transfer')} with your other accounts will be deleted too, so the balance of those accounts changes. Archive this account instead to keep everything. This cannot be undone.`
            : 'The account record and its money movements are deleted. Archiving keeps the record if you may need it again. This cannot be undone.'}
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            const deletedId = deleting.id;
            await api(`/trading-accounts/${deletedId}`, { method: 'DELETE' });
            setDeleting(null);
            setError('');
            if (movementsFor?.id === deletedId) setMovementsFor(null);
            onNotice?.('Trading account deleted.');
            // Parent drops any journal/analytics filter pointing at the
            // deleted account instead of refetching it (stale 404 banner).
            await onChanged?.(deletedId);
          }} />
      )}
      {movementsFor && (
        <MovementsPanel account={movementsFor} baseCurrency={baseCurrency}
          onClose={() => setMovementsFor(null)} onChanged={onChanged} />
      )}
    </section>
  );
}

function AccountForm({ item, baseCurrency, onClose, onSaved }) {
  const isEdit = Boolean(item?.id);
  const canonicalType = ACCOUNT_TYPES.find(
    (t) => t.toLowerCase() === String(item?.account_type || '').trim().toLowerCase()) || null;
  const knownType = Boolean(canonicalType);
  const knownLeverage = LEVERAGE_PRESETS.includes(Number(item?.leverage));
  const [form, setForm] = useState(() => ({
    broker_name: item?.broker_name || '',
    account_number: item?.account_number || '',
    account_type: item?.account_type ? (knownType ? canonicalType : CUSTOM) : 'Real',
    custom_type: item?.account_type && !knownType ? item.account_type : '',
    platform: ACCOUNT_PLATFORMS.includes(item?.platform) ? item.platform : 'MT5',
    server_name: item?.server_name || '',
    currency: item?.currency || baseCurrency,
    leverage: item?.leverage != null ? (knownLeverage ? String(item.leverage) : CUSTOM) : '100',
    custom_leverage: item?.leverage != null && !knownLeverage ? String(item.leverage) : '',
    initial_balance: item?.initial_balance ?? '',
    notes: item?.notes || '',
    is_default: Boolean(item?.is_default),
    in_total: item?.in_total_balance ?? null, // null = automatic
  }));
  const inTotal = form.in_total ?? automaticInTotal(form.account_type);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e?.target ? e.target.value : e });

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const leverage = form.leverage === CUSTOM
      ? numOrNull(form.custom_leverage) : Number(form.leverage);
    if (!leverage || leverage < 1) {
      setError('Enter a leverage of at least 1 (for example 100 for 1:100).');
      return;
    }
    setBusy(true); setError('');
    try {
      const body = {
        broker_name: form.broker_name.trim(),
        account_number: form.account_number.trim(),
        account_type: form.account_type === CUSTOM
          ? (form.custom_type.trim() || 'Custom') : form.account_type,
        platform: form.platform,
        server_name: form.server_name.trim(),
        currency: form.currency,
        leverage,
        initial_balance: numOrNull(form.initial_balance) ?? 0,
        notes: form.notes,
        is_default: form.is_default,
        ...(form.in_total === (item?.in_total_balance ?? null) ? {} : { in_total_balance: form.in_total }),
      };
      await api(isEdit ? `/trading-accounts/${item.id}` : '/trading-accounts',
        { method: isEdit ? 'PUT' : 'POST', body });
      await onSaved();
    } catch (err) { setError(describeError(err)); } finally { setBusy(false); }
  }

  return (
    <Modal title={isEdit ? 'Edit trading account' : 'Add trading account'} wide
      onClose={onClose} dismissible={!busy}>
      <form onSubmit={submit}>
        <ErrorBox message={error} />
        <p className="muted small" style={{ marginBottom: 16, lineHeight: 1.55 }}>
          A manual record for your journal. Platform and server are labels only —
          nothing connects to MetaTrader or your broker, and no trading
          password is ever asked for.
        </p>
        <div className="form-grid">
          <Field label="Broker"><input required value={form.broker_name} onChange={set('broker_name')} placeholder="e.g. your broker's name" /></Field>
          <Field label="Account number"><input value={form.account_number} onChange={set('account_number')} placeholder="Optional" /></Field>
          <Field label="Account type">
            <select value={form.account_type} onChange={set('account_type')}>
              {ACCOUNT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              <option value={CUSTOM}>Custom…</option>
            </select>
          </Field>
          {form.account_type === CUSTOM && (
            <Field label="Custom account type"><input value={form.custom_type} onChange={set('custom_type')} placeholder="e.g. Raw Spread" /></Field>
          )}
          <Field label="Platform (label only)">
            <select value={form.platform} onChange={set('platform')}>
              {ACCOUNT_PLATFORMS.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </Field>
          <Field label="Server (optional)"><input value={form.server_name} onChange={set('server_name')} placeholder="e.g. Broker-Live01" /></Field>
          <Field label="Currency">
            <CurrencySelect value={form.currency}
              onChange={(v) => setForm({ ...form, currency: v })} />
          </Field>
          <Field label="Leverage">
            <select value={form.leverage} onChange={set('leverage')}>
              {LEVERAGE_PRESETS.map((l) => <option key={l} value={l}>1:{l}</option>)}
              <option value={CUSTOM}>Custom…</option>
            </select>
          </Field>
          {form.leverage === CUSTOM && (
            <Field label="Custom leverage (1 : x)">
              <NumericInput integer min="1" value={form.custom_leverage}
                onChange={set('custom_leverage')} placeholder="e.g. 750" />
            </Field>
          )}
          <Field label={`Initial balance (${form.currency})`}>
            <NumericInput signed value={form.initial_balance}
              onChange={set('initial_balance')} placeholder="0.00" />
          </Field>
          <Field label="Notes" span>
            <textarea value={form.notes} onChange={set('notes')}
              placeholder="Optional note" />
          </Field>
        </div>
        <label className="check-row" style={{ marginTop: 16 }}>
          <input type="checkbox" checked={form.is_default}
            onChange={(e) => setForm({ ...form, is_default: e.target.checked })} />
          Set as default account (labelled in account lists; the planner preselects it — the trade form still asks you to choose)
        </label>
        <label className="check-row" style={{ marginTop: 12 }}>
          <input type="checkbox" checked={inTotal}
            onChange={(e) => setForm({ ...form, in_total: e.target.checked })} />
          Count this account in my total balance in Finance and on Home (leave it off for demo and prop accounts)
        </label>
        <div className="form-actions">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="btn btn-gold" disabled={busy}>
            {busy ? 'Saving…' : isEdit ? 'Save changes' : 'Add account'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function MovementsPanel({ account, baseCurrency, onClose, onChanged }) {
  const ccy = account.currency || baseCurrency;
  const [movements, setMovements] = useState(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null); // movement being edited
  const [deleting, setDeleting] = useState(null);
  const [busy, setBusy] = useState(false);
  const [banks, setBanks] = useState([]); // the user's accounts in Finance
  const [form, setForm] = useState({ kind: 'deposit', amount: '', date: today(), note: '', other: '', otherAmount: '' });
  useEffect(() => {
    api('/accounts').then((rows) => {
      const list = asList(rows).filter((a) => !a.archived);
      setBanks(list);
      if (account.transfer && list.length) {
        setForm((f) => (f.other ? f : { ...f, other: String((list.find((a) => a.is_default) || list[0]).id) }));
      }
    }).catch(() => setBanks([])); // Finance switched off for this user
  }, [account.id, account.transfer]);
  // Deposit and withdrawal can move money from or to another account.
  const linkable = ['deposit', 'withdrawal'].includes(form.kind)
    && banks.length > 0 && (!editing || Boolean(editing.transfer_id));
  const bank = linkable ? banks.find((a) => String(a.id) === String(form.other)) || null : null;
  const cross = bank && bank.currency !== ccy;

  const load = useCallback(async () => {
    setError('');
    try {
      const data = await api(`/trading-accounts/${account.id}/movements`);
      const list = asList(data).slice()
        .sort((x, y) => String(y.date || '').localeCompare(String(x.date || '')));
      setMovements(list);
    } catch (e) { setMovements([]); setError(describeError(e)); }
  }, [account.id]);
  useEffect(() => { load(); }, [load]);

  function startEdit(m) {
    setEditing(m);
    setForm({
      kind: m.kind || 'deposit', amount: m.amount ?? '',
      date: String(m.date || today()).slice(0, 10), note: m.note || '',
      other: m.other_key || '', otherAmount: m.other_amount ?? '',
    });
  }
  function resetForm() {
    setEditing(null);
    setForm({ kind: 'deposit', amount: '', date: today(), note: '', other: '', otherAmount: '' });
  }

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const amount = numOrNull(form.amount);
    if (amount == null || amount === 0) {
      setError('Enter an amount (adjustments may be negative).');
      return;
    }
    if (form.kind !== 'adjustment' && amount < 0) {
      setError('Enter a positive amount — the kind decides whether money moves in or out.');
      return;
    }
    const otherAmount = cross ? numOrNull(form.otherAmount) : null;
    if (cross && !(otherAmount > 0)) {
      setError(`Enter the amount in ${bank.currency} too: the two accounts have different currencies.`);
      return;
    }
    if (editing?.transfer_id && !bank) {
      setError('Choose the other account of this transfer.');
      return;
    }
    setBusy(true); setError('');
    try {
      const date = form.date || today();
      const body = { kind: form.kind, amount, date, note: form.note };
      if (bank) {
        // One transfer: both balances change together.
        const incoming = form.kind === 'deposit';
        const sent = incoming ? (otherAmount ?? amount) : amount;
        await api(editing ? `/transfers/${editing.transfer_id}` : '/transfers', {
          method: editing ? 'PUT' : 'POST',
          body: {
            from_account_id: incoming ? bank.id : tradingKey(account.id),
            to_account_id: incoming ? tradingKey(account.id) : bank.id,
            amount: sent, to_amount: cross ? (incoming ? amount : otherAmount) : null,
            exchange_rate: null, date, description: form.note,
          },
        });
      } else await api(editing
        ? `/trading-accounts/${account.id}/movements/${editing.id}`
        : `/trading-accounts/${account.id}/movements`,
      { method: editing ? 'PUT' : 'POST', body });
      resetForm();
      await load();
      await onChanged?.();
    } catch (err) { setError(describeError(err)); } finally { setBusy(false); }
  }

  return (
    <Modal title={`Movements — ${userText(accountLabel(account))}`} wide
      dismissible={!busy && !deleting}
      onClose={() => { if (!busy && !deleting) onClose(); }}>
      <p className="muted small" style={{ marginBottom: 16, lineHeight: 1.55 }}>
        Deposits, withdrawals, bonuses, fees and adjustments you record by hand.
        They update this account's balance and growth. Amounts are in {ccy};
        only adjustments may be negative.
      </p>
      {banks.length > 0 && (
        <p className="muted small" style={{ marginBottom: 16, lineHeight: 1.55 }}>
          Choose one of your accounts for a deposit or withdrawal, and its balance in Finance changes too.
          Such a transfer is never counted as income or expense.
        </p>
      )}
      <ErrorBox message={error} onRetry={load} />
      <form onSubmit={submit} aria-busy={busy || undefined} className={busy ? 'movements-form is-busy' : 'movements-form'}>
        <div className="form-grid">
          <Field label="Kind">
            <select value={form.kind} disabled={busy} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
              {MOVEMENT_KINDS.filter(([v]) => !editing?.transfer_id || ['deposit', 'withdrawal'].includes(v)).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
          </Field>
          {linkable && (
            <Field label={form.kind === 'deposit' ? 'From account' : 'To account'}>
              <select value={form.other} disabled={busy} onChange={(e) => setForm({ ...form, other: e.target.value })}>
                {!editing && <option value="">None of my accounts</option>}
                {banks.map((a) => <option key={a.id} value={a.id}>{`${userText(a.name)} (${a.currency})`}</option>)}
              </select>
            </Field>
          )}
          {cross && (
            <Field label={form.kind === 'deposit' ? `Amount sent (${bank.currency})` : `Amount received (${bank.currency})`}>
              <NumericInput min="0" required disabled={busy} value={form.otherAmount}
                onChange={(v) => setForm({ ...form, otherAmount: v })} />
            </Field>
          )}
          <Field label={`Amount (${ccy})`}>
            <NumericInput signed required disabled={busy} value={form.amount}
              onChange={(v) => setForm({ ...form, amount: v })}
              placeholder={form.kind === 'adjustment' ? 'e.g. 25 or -25' : 'e.g. 500'} />
          </Field>
          <Field label="Date">
            <DateInput required disabled={busy} value={form.date} ariaLabel="Ledger date"
              onChange={(v) => setForm({ ...form, date: v })} />
          </Field>
          <Field label="Note">
            <input value={form.note} disabled={busy} onChange={(e) => setForm({ ...form, note: e.target.value })}
              placeholder="Optional" />
          </Field>
        </div>
        <div className="form-actions" style={{ marginTop: 16 }}>
          {editing && (
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={resetForm}>
              Cancel edit
            </button>
          )}
          <button className="btn btn-gold" disabled={busy}>
            {busy ? 'Saving…' : editing ? 'Save movement' : 'Add movement'}
          </button>
        </div>
      </form>

      <div style={{ marginTop: 20 }}>
        {movements === null ? <Loading label="Loading movements…" />
          : movements.length ? (
            <div className="table-wrap card-table-wrap"><table className="acct-movements-table card-table">
              <thead><tr><th className="movements-date">Date</th><th>Kind</th><th>Amount</th><th className="movements-note">Note</th><th aria-label="Actions" /></tr></thead>
              <tbody>{movements.map((m) => {
                const signed = movementSignedAmount(m);
                return (
                  <tr key={m.id}>
                    <td className="movements-date date-cell" data-label="Date">{fmtDate(m.date)}</td>
                    <td className="movements-kind" data-label="Kind"><span className={`badge badge-movement-${m.kind}`}>{movementKindLabel(m.kind)}</span>
                      {m.transfer_id && <div className="muted small">{m.transfer_fee ? 'Transfer fee' : `${m.kind === 'deposit' ? 'From' : 'To'}: ${userText(banks.find((a) => String(a.id) === String(m.other_key))?.name || 'another account')}`}</div>}</td>
                    <td className={`amount-cell ${toneOf(signed)}`} data-label="Amount">
                      <strong>{signed > 0 ? '+' : ''}{fmtMoney(signed, ccy)}</strong>
                    </td>
                    <td className="small movements-note" data-label="Note">{userText(m.note) || '—'}</td>
                    <td className="movements-actions actions-cell" data-label="">{!m.transfer_fee && <span className="row row-actions">
                      {!String(m.other_key || '').startsWith('trading:') && (
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => startEdit(m)}>Edit</button>
                      )}
                      <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setDeleting(m)}>Delete</button>
                    </span>}</td>
                  </tr>
                );
              })}</tbody>
            </table></div>
          ) : (
            <Empty title="No movements yet"
              hint="Record your first deposit above so balance and growth start from the right place." />
          )}
      </div>

      {deleting && (
        <ConfirmDelete
          name={`${movementKindLabel(deleting.kind)} of ${fmtMoney(Math.abs(Number(deleting.amount) || 0), ccy)}`}
          note={deleting.transfer_id ? 'This is a transfer: the balance of the other account goes back too.' : undefined}
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            await api(deleting.transfer_id ? `/transfers/${deleting.transfer_id}`
              : `/trading-accounts/${account.id}/movements/${deleting.id}`, { method: 'DELETE' });
            setDeleting(null);
            if (editing?.id === deleting.id) resetForm();
            await load();
            await onChanged?.();
          }} />
      )}
    </Modal>
  );
}
