import React, { useMemo, useState } from 'react';
import { Field, Empty, ConfirmDelete, CurrencySelect, Progress, SectionHead, Stat, toneOf, NumericInput, Icon } from '../components/ui.jsx';
import { PageHead, FormModal, AddButton, RowActions, FxWarning, clean } from '../components/common.jsx';
import { CompositionChart, DonutChart, RankedBars, NetAreaChart } from '../components/charts.jsx';
import { db } from '../lib/db.js';
import {
  fmtMoney, fmtSignedMoney, today, currentMonth, addMonths, monthlyFinance,
  balancesByAccount, convertToBase, crossRate, num, typeKeyOf, dailySpending, monthLabel,
} from '../lib/money.js';

const ACCOUNT_KINDS = ['bank', 'cash', 'wallet', 'savings', 'investment', 'trading', 'other'];

export default function Finance({ ctx, sub, onSubChange }) {
  const { data, base, rates, userId, reload } = ctx;
  const TAB_KEYS = ['transactions', 'accounts', 'transfers', 'types', 'goals', 'calendar', 'analytics'];
  const [tab, setTabState] = useState(TAB_KEYS.includes(sub) ? sub : 'transactions');
  const setTab = (k) => { setTabState(k); onSubChange?.(k); };
  // v11.1: filters default to NO filtering (all time, all Types/Subtypes)
  const [filterMonth, setFilterMonth] = useState('');
  const [filterYear, setFilterYear] = useState('');
  const [filterTypes, setFilterTypes] = useState([]);
  const [filterSubtypes, setFilterSubtypes] = useState([]);
  const [modal, setModal] = useState(null); // {kind, record?}
  const [deleting, setDeleting] = useState(null); // {table, record, label}
  const [search, setSearch] = useState('');

  const types = data.transaction_types.filter((t) => !t.archived);
  const subtypesOf = (typeId) => data.subtypes.filter((s) => s.type_id === typeId && !s.archived);
  const categoriesOf = (subtypeId) => data.categories.filter((c) => c.subtype_id === subtypeId && !c.archived);
  const nameOf = (list, id) => list.find((x) => x.id === id)?.name || '—';
  const balances = useMemo(() => balancesByAccount(data.accounts, data.transactions, data.transfers), [data]);

  const save = (table) => async (values) => {
    const { id, ...row } = values;
    if (id) await db.update(table, id, row);
    else await db.insert(table, { ...row, user_id: userId });
    await reload();
  };

  const toggleIn = (list, setList, id) => setList(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const txs = data.transactions.filter((t) =>
    (!filterMonth || String(t.occurred_on).slice(0, 7) === filterMonth)
    && (!filterYear || String(t.occurred_on).slice(0, 4) === filterYear)
    && (!filterTypes.length || filterTypes.includes(t.type_id))
    && (!filterSubtypes.length || filterSubtypes.includes(t.subtype_id))
    && (!search || `${nameOf(types, t.type_id)} ${t.note || ''} ${nameOf(data.categories, t.category_id)}`.toLowerCase().includes(search.toLowerCase())));

  return (
    <div>
      <PageHead title="Finance" sub={`Accounts, transactions and transfers · totals in ${base}`}
        action={tab === 'transactions' && <AddButton label="Add transaction" onClick={() => setModal({ kind: 'tx' })} />} />
      <div className="tabs" role="tablist">
        {[['transactions', 'Transactions'], ['accounts', 'Accounts'], ['transfers', 'Transfers'],
          ['types', 'Types & categories'], ['goals', 'Goals & debts'], ['calendar', 'Calendar'],
          ['analytics', 'Analytics']].map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>

      {tab === 'transactions' && (
        <div className="card">
          <div className="filter-bar">
            <Field label="Month (blank = all time)"><input type="month" value={filterMonth}
              onChange={(e) => { setFilterMonth(e.target.value); if (e.target.value) setFilterYear(''); }} /></Field>
            <Field label="Year (blank = all)"><NumericInput integer value={filterYear}
              onChange={(x) => { setFilterYear(x.slice(0, 4)); if (x) setFilterMonth(''); }} placeholder="2026" /></Field>
            <Field label="Search"><input placeholder="Search transactions…" value={search} onChange={(e) => setSearch(e.target.value)} /></Field>
            {(filterMonth || filterYear || filterTypes.length > 0 || filterSubtypes.length > 0 || search) && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => {
                setFilterMonth(''); setFilterYear(''); setFilterTypes([]); setFilterSubtypes([]); setSearch('');
              }}>Clear filters</button>)}
            <span className="spacer" /><span className="muted small">{txs.length} transactions</span>
          </div>
          <div className="row" style={{ marginBottom: 8 }} aria-label="Filter by type">
            <span className="muted small">Types:</span>
            {types.map((t) => (
              <label key={t.id} className={`check-chip ${filterTypes.includes(t.id) ? 'on' : ''}`}>
                <input type="checkbox" checked={filterTypes.includes(t.id)}
                  onChange={() => toggleIn(filterTypes, setFilterTypes, t.id)} /> {t.name}
              </label>))}
            {!filterTypes.length && <span className="muted small">(none selected = all)</span>}
          </div>
          <div className="row" style={{ marginBottom: 12 }} aria-label="Filter by subtype">
            <span className="muted small">Subtypes:</span>
            {data.subtypes.filter((st) => !st.archived && (!filterTypes.length || filterTypes.includes(st.type_id))).map((st) => (
              <label key={st.id} className={`check-chip ${filterSubtypes.includes(st.id) ? 'on' : ''}`}>
                <input type="checkbox" checked={filterSubtypes.includes(st.id)}
                  onChange={() => toggleIn(filterSubtypes, setFilterSubtypes, st.id)} /> {st.name}
              </label>))}
          </div>
          {!txs.length && <Empty title="No transactions yet" hint="Add income, expenses, saving or debt movements." />}
          {!!txs.length && (
            <div className="table-wrap"><table>
              <thead><tr><th>Date</th><th>Type</th><th>Category</th><th>Account</th><th>Note</th><th>Amount</th><th aria-label="Actions" /></tr></thead>
              <tbody>{txs.slice(0, 200).map((t) => (
                <tr key={t.id}>
                  <td>{t.occurred_on}</td>
                  <td>{nameOf(data.transaction_types, t.type_id)}<span className="muted small"> · {nameOf(data.subtypes, t.subtype_id)}</span></td>
                  <td>{nameOf(data.categories, t.category_id)}</td>
                  <td>{nameOf(data.accounts, t.account_id)}</td>
                  <td className="muted">{t.note || ''}</td>
                  <td className={t.direction === 'receive' ? 'pos' : 'neg'}><strong>{fmtSignedMoney(t.amount, t.currency || base, t.direction)}</strong></td>
                  <td><RowActions onEdit={() => setModal({ kind: 'tx', record: t })}
                    onDelete={() => setDeleting({ table: 'transactions', record: t, label: 'this transaction' })} /></td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      )}

      {tab === 'accounts' && (
        <>
          <div className="row" style={{ marginBottom: 12 }}><span className="spacer" />
            <AddButton label="Add account" onClick={() => setModal({ kind: 'account' })} /></div>
          {!data.accounts.length && <div className="card"><Empty title="No accounts yet" hint="Add a bank, cash or wallet account to start." /></div>}
          <div className="grid grid-3">
            {data.accounts.map((a) => {
              const bal = balances.get(a.id) || 0;
              const inBase = convertToBase(bal, a.currency, base, rates);
              return (
                <div className="card" key={a.id}>
                  <div className="row"><strong style={{ flex: 1 }}>{a.name}</strong>
                    {a.archived && <span className="badge">Archived</span>}
                    <RowActions onEdit={() => setModal({ kind: 'account', record: a })}
                      onDelete={() => setDeleting({ table: 'accounts', record: a, label: a.name })} /></div>
                  <p className="muted small">{a.kind} · {a.currency}</p>
                  <p className={`stat-value ${toneOf(bal)}`} style={{ marginTop: 8 }}>{fmtMoney(bal, a.currency)}</p>
                  <p className="muted small">{a.currency === base ? 'Base currency'
                    : inBase === null ? `No ${a.currency} rate — add one in Settings` : `≈ ${fmtMoney(inBase, base)}`}</p>
                </div>
              );
            })}
          </div>
        </>
      )}

      {tab === 'transfers' && (
        <div className="card">
          <SectionHead title="Transfers" sub="Move money between your own accounts, including cross-currency."
            action={<AddButton label="Add transfer" onClick={() => setModal({ kind: 'transfer' })} />} />
          {!data.transfers.length && <Empty title="No transfers yet" />}
          {!!data.transfers.length && (
            <div className="table-wrap"><table>
              <thead><tr><th>Date</th><th>From</th><th>To</th><th>Rate</th><th>Note</th><th aria-label="Actions" /></tr></thead>
              <tbody>{data.transfers.map((t) => (
                <tr key={t.id}><td>{t.occurred_on}</td>
                  <td>{nameOf(data.accounts, t.from_account_id)} · {fmtMoney(t.from_amount, data.accounts.find((a) => a.id === t.from_account_id)?.currency || base)}</td>
                  <td>{nameOf(data.accounts, t.to_account_id)} · {fmtMoney(t.to_amount, data.accounts.find((a) => a.id === t.to_account_id)?.currency || base)}</td>
                  <td>{t.rate ?? '—'}</td><td className="muted">{t.note || ''}</td>
                  <td><RowActions onEdit={() => setModal({ kind: 'transfer', record: t })}
                    onDelete={() => setDeleting({ table: 'transfers', record: t, label: 'this transfer' })} /></td></tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      )}

      {tab === 'types' && (
        <TypesManager ctx={ctx} setModal={setModal} setDeleting={setDeleting} />
      )}

      {tab === 'goals' && (
        <GoalsDebts ctx={ctx} setModal={setModal} setDeleting={setDeleting} />
      )}

      {tab === 'calendar' && <FinanceCalendar ctx={ctx} />}
      {tab === 'analytics' && <FinanceAnalytics ctx={ctx} />}

      {modal?.kind === 'tx' && (
        <FormModal title={modal.record ? 'Edit transaction' : 'Add transaction'} wide
          initial={modal.record || { occurred_on: today(), direction: 'payment', currency: base, amount: '',
            account_id: data.accounts[0]?.id || '', type_id: types[0]?.id || '', subtype_id: '', category_id: '', goal_id: '', debt_id: '', note: '' }}
          onClose={() => setModal(null)}
          onSubmit={(v) => save('transactions')(clean({ ...v, amount: Math.abs(num(v.amount)) }, ['amount']))}>
          {(v, set) => (
            <div className="form-grid">
              <Field label="Type"><select value={v.type_id} required onChange={(e) => {
                const st = subtypesOf(e.target.value)[0];
                set('type_id', e.target.value); set('subtype_id', st?.id || ''); set('category_id', '');
                if (st?.default_direction) set('direction', st.default_direction);
              }}>{types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
              <Field label="Subtype"><select value={v.subtype_id || ''} onChange={(e) => {
                const st = data.subtypes.find((s) => s.id === e.target.value);
                set('subtype_id', e.target.value); set('category_id', '');
                if (st?.default_direction) set('direction', st.default_direction);
              }}><option value="">—</option>{subtypesOf(v.type_id).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
              <Field label="Category"><select value={v.category_id || ''} onChange={(e) => set('category_id', e.target.value)}>
                <option value="">—</option>{categoriesOf(v.subtype_id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
              <Field label="Account"><select value={v.account_id || ''} required onChange={(e) => {
                set('account_id', e.target.value);
                const acc = data.accounts.find((a) => a.id === e.target.value);
                if (acc) set('currency', acc.currency);
              }}><option value="">Select account</option>{data.accounts.filter((a) => !a.archived).map((a) => <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>)}</select></Field>
              <Field label="Direction"><select value={v.direction} onChange={(e) => set('direction', e.target.value)}>
                <option value="receive">Receive (+)</option><option value="payment">Payment (−)</option></select></Field>
              <Field label="Amount"><NumericInput required value={v.amount} onChange={(x) => set('amount', x)} /></Field>
              <Field label="Currency"><CurrencySelect value={v.currency || base} onChange={(c) => set('currency', c)} /></Field>
              <Field label="Date"><input type="date" required value={v.occurred_on} onChange={(e) => set('occurred_on', e.target.value)} /></Field>
              <Field label="Goal (optional)"><select value={v.goal_id || ''} onChange={(e) => set('goal_id', e.target.value)}>
                <option value="">—</option>{data.goals.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>
              <Field label="Debt (optional)"><select value={v.debt_id || ''} onChange={(e) => set('debt_id', e.target.value)}>
                <option value="">—</option>{data.debts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
              <Field label="Note" span><input value={v.note || ''} onChange={(e) => set('note', e.target.value)} /></Field>
            </div>
          )}
        </FormModal>
      )}

      {modal?.kind === 'account' && (
        <FormModal title={modal.record ? 'Edit account' : 'Add account'}
          initial={modal.record || { name: '', kind: 'bank', currency: base, opening_balance: 0, archived: false }}
          onClose={() => setModal(null)}
          onSubmit={(v) => save('accounts')(clean(v, ['opening_balance']))}>
          {(v, set) => (
            <div className="form-grid">
              <Field label="Name"><input required value={v.name} onChange={(e) => set('name', e.target.value)} /></Field>
              <Field label="Kind"><select value={v.kind} onChange={(e) => set('kind', e.target.value)}>
                {ACCOUNT_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}</select></Field>
              <Field label="Currency"><CurrencySelect value={v.currency} onChange={(c) => set('currency', c)} /></Field>
              <Field label="Opening balance"><NumericInput signed value={v.opening_balance} onChange={(x) => set('opening_balance', x)} /></Field>
              <Field label="Archived"><select value={String(Boolean(v.archived))} onChange={(e) => set('archived', e.target.value === 'true')}>
                <option value="false">No</option><option value="true">Yes</option></select></Field>
            </div>
          )}
        </FormModal>
      )}

      {modal?.kind === 'transfer' && (
        <FormModal title={modal.record ? 'Edit transfer' : 'Add transfer'} wide
          initial={modal.record || { occurred_on: today(), from_account_id: data.accounts[0]?.id || '', to_account_id: data.accounts[1]?.id || '', from_amount: '', to_amount: '', rate: '', note: '' }}
          onClose={() => setModal(null)}
          onSubmit={(v) => {
            if (v.from_account_id === v.to_account_id) throw new Error('Choose two different accounts.');
            return save('transfers')(clean(v, ['from_amount', 'to_amount', 'rate']));
          }}>
          {(v, set) => {
            const fromAcc = data.accounts.find((a) => a.id === v.from_account_id);
            const toAcc = data.accounts.find((a) => a.id === v.to_account_id);
            const suggested = fromAcc && toAcc ? crossRate(fromAcc.currency, toAcc.currency, base, rates, v.occurred_on) : null;
            return (
              <div className="form-grid">
                <Field label="From account"><select required value={v.from_account_id} onChange={(e) => set('from_account_id', e.target.value)}>
                  {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>)}</select></Field>
                <Field label="To account"><select required value={v.to_account_id} onChange={(e) => set('to_account_id', e.target.value)}>
                  {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>)}</select></Field>
                <Field label={`Amount sent (${fromAcc?.currency || ''})`}><input type="text" inputMode="decimal" required value={v.from_amount}
                  onChange={(e) => { set('from_amount', e.target.value); if (suggested) { set('to_amount', Math.round(num(e.target.value) * suggested * 100) / 100); set('rate', suggested); } }} /></Field>
                <Field label={`Amount received (${toAcc?.currency || ''})`}><input type="text" inputMode="decimal" required value={v.to_amount}
                  onChange={(e) => { set('to_amount', e.target.value); if (num(v.from_amount)) set('rate', num(e.target.value) / num(v.from_amount)); }} /></Field>
                <Field label="Rate (received ÷ sent)"><NumericInput value={v.rate ?? ''} onChange={(x) => set('rate', x)} /></Field>
                <Field label="Date"><input type="date" required value={v.occurred_on} onChange={(e) => set('occurred_on', e.target.value)} /></Field>
                <Field label="Note" span><input value={v.note || ''} onChange={(e) => set('note', e.target.value)} /></Field>
                {suggested && fromAcc.currency !== toAcc.currency && (
                  <p className="muted small field-span">Suggested rate from your exchange rates: 1 {fromAcc.currency} = {suggested.toFixed(4)} {toAcc.currency}. Adjust the received amount to the real bank rate.</p>
                )}
              </div>
            );
          }}
        </FormModal>
      )}

      {(modal?.kind === 'type' || modal?.kind === 'subtype' || modal?.kind === 'category'
        || modal?.kind === 'goal' || modal?.kind === 'debt') && (
        <SimpleForm ctx={ctx} modal={modal} close={() => setModal(null)} save={save} />
      )}

      {deleting && (
        <ConfirmDelete name={deleting.label} onCancel={() => setDeleting(null)}
          onConfirm={async () => { await db.remove(deleting.table, deleting.record.id); setDeleting(null); await reload(); }} />
      )}
    </div>
  );
}

function SimpleForm({ ctx, modal, close, save }) {
  const { data, base } = ctx;
  const kind = modal.kind;
  const table = { type: 'transaction_types', subtype: 'subtypes', category: 'categories', goal: 'goals', debt: 'debts' }[kind];
  const defaults = {
    type: { name: '', system_key: '', archived: false, sort_order: data.transaction_types.length },
    subtype: { name: '', type_id: modal.parentId || data.transaction_types[0]?.id || '', default_direction: 'payment', archived: false, sort_order: 0 },
    category: { name: '', subtype_id: modal.parentId || data.subtypes[0]?.id || '', archived: false },
    goal: { name: '', target_amount: '', currency: base, deadline: '', status: 'active' },
    debt: { name: '', counterparty: '', kind: 'owe', amount: '', currency: base, due_date: '', status: 'active' },
  }[kind];
  return (
    <FormModal title={`${modal.record ? 'Edit' : 'Add'} ${kind}`} initial={modal.record || defaults}
      onClose={close}
      onSubmit={(v) => save(table)(clean(v, ['sort_order', 'target_amount', 'amount']))}>
      {(v, set) => (
        <div className="form-grid">
          <Field label="Name"><input required value={v.name} onChange={(e) => set('name', e.target.value)} /></Field>
          {kind === 'type' && <>
            <Field label="System key (income, expenses, saving, debt, transfer)"><input value={v.system_key || ''} onChange={(e) => set('system_key', e.target.value.toLowerCase())} /></Field>
            <Field label="Sort order"><NumericInput value={v.sort_order ?? 0} onChange={(x) => set('sort_order', x)} /></Field>
          </>}
          {kind === 'subtype' && <>
            <Field label="Type"><select value={v.type_id} onChange={(e) => set('type_id', e.target.value)}>
              {data.transaction_types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
            <Field label="Default direction"><select value={v.default_direction} onChange={(e) => set('default_direction', e.target.value)}>
              <option value="receive">Receive (+)</option><option value="payment">Payment (−)</option></select></Field>
          </>}
          {kind === 'category' && (
            <Field label="Subtype"><select value={v.subtype_id} onChange={(e) => set('subtype_id', e.target.value)}>
              {data.subtypes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
          )}
          {kind === 'goal' && <>
            <Field label="Target amount"><NumericInput value={v.target_amount} onChange={(x) => set('target_amount', x)} /></Field>
            <Field label="Currency"><CurrencySelect value={v.currency} onChange={(c) => set('currency', c)} /></Field>
            <Field label="Deadline"><input type="date" value={v.deadline || ''} onChange={(e) => set('deadline', e.target.value)} /></Field>
            <Field label="Status"><select value={v.status} onChange={(e) => set('status', e.target.value)}>
              {['active', 'reached', 'paused', 'cancelled'].map((s) => <option key={s} value={s}>{s}</option>)}</select></Field>
          </>}
          {kind === 'debt' && <>
            <Field label="Counterparty"><input value={v.counterparty || ''} onChange={(e) => set('counterparty', e.target.value)} /></Field>
            <Field label="Kind"><select value={v.kind} onChange={(e) => set('kind', e.target.value)}>
              <option value="owe">Debt I owe</option><option value="owed">Debt owed to me</option></select></Field>
            <Field label="Amount"><NumericInput required value={v.amount} onChange={(x) => set('amount', x)} /></Field>
            <Field label="Currency"><CurrencySelect value={v.currency} onChange={(c) => set('currency', c)} /></Field>
            <Field label="Due date"><input type="date" value={v.due_date || ''} onChange={(e) => set('due_date', e.target.value)} /></Field>
            <Field label="Status"><select value={v.status} onChange={(e) => set('status', e.target.value)}>
              {['active', 'settled', 'overdue'].map((s) => <option key={s} value={s}>{s}</option>)}</select></Field>
          </>}
          {(kind === 'type' || kind === 'subtype' || kind === 'category') && (
            <Field label="Archived"><select value={String(Boolean(v.archived))} onChange={(e) => set('archived', e.target.value === 'true')}>
              <option value="false">No</option><option value="true">Yes</option></select></Field>
          )}
        </div>
      )}
    </FormModal>
  );
}

function TypesManager({ ctx, setModal, setDeleting }) {
  const { data } = ctx;
  return (
    <div className="card">
      <SectionHead title="Types, subtypes & categories"
        sub="Income (Fixed, Variable) · Expenses (Needed, Wanted) · Saving (Fixed, Variable) · Debt (Debt I Owe, Debt Owed To Me) · Transfer (Internal Transfer), each with Receive (+) / Payment (−)."
        action={<AddButton label="Add type" onClick={() => setModal({ kind: 'type' })} />} />
      {!data.transaction_types.length && <Empty title="No types yet" hint="Types are normally created automatically for a new account." />}
      {data.transaction_types.map((t) => (
        <div key={t.id} style={{ borderTop: '1px solid var(--border)', padding: '12px 0' }}>
          <div className="row"><strong style={{ flex: 1 }}>{t.name} {t.system_key && <span className="badge">{t.system_key}</span>} {t.archived && <span className="badge">Archived</span>}</strong>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setModal({ kind: 'subtype', parentId: t.id })}>Add subtype</button>
            <RowActions onEdit={() => setModal({ kind: 'type', record: t })}
              onDelete={() => setDeleting({ table: 'transaction_types', record: t, label: t.name })} /></div>
          {data.subtypes.filter((s) => s.type_id === t.id).map((s) => (
            <div key={s.id} style={{ marginLeft: 18, marginTop: 8 }}>
              <div className="row"><span style={{ flex: 1 }}>{s.name} <span className={`badge badge-${s.default_direction}`}>{s.default_direction === 'receive' ? 'Receive (+)' : 'Payment (−)'}</span></span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setModal({ kind: 'category', parentId: s.id })}>Add category</button>
                <RowActions onEdit={() => setModal({ kind: 'subtype', record: s })}
                  onDelete={() => setDeleting({ table: 'subtypes', record: s, label: s.name })} /></div>
              <div className="row" style={{ marginLeft: 18, marginTop: 4 }}>
                {data.categories.filter((c) => c.subtype_id === s.id).map((c) => (
                  <span key={c.id} className="badge" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                    {c.name}
                    <button type="button" className="link-btn" aria-label={`Edit ${c.name}`} onClick={() => setModal({ kind: 'category', record: c })}>edit</button>
                    <button type="button" className="link-btn" aria-label={`Delete ${c.name}`} onClick={() => setDeleting({ table: 'categories', record: c, label: c.name })}>delete</button>
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function GoalsDebts({ ctx, setModal, setDeleting }) {
  const { data, base, rates } = ctx;
  const goalSaved = (g) => data.transactions.filter((t) => t.goal_id === g.id)
    .reduce((s, t) => s + (convertToBase(Math.abs(num(t.amount)), t.currency || base, g.currency, rates, t.occurred_on) || 0), 0);
  const debtPaid = (d) => data.transactions.filter((t) => t.debt_id === d.id)
    .reduce((s, t) => s + (convertToBase(Math.abs(num(t.amount)), t.currency || base, d.currency, rates, t.occurred_on) || 0), 0);
  return (
    <div className="grid grid-2">
      <div className="card">
        <SectionHead title="Savings goals" action={<AddButton label="Add goal" onClick={() => setModal({ kind: 'goal' })} />} />
        {!data.goals.length && <Empty title="No goals yet" />}
        {data.goals.map((g) => {
          const saved = goalSaved(g);
          return (
            <div key={g.id} style={{ marginBottom: 16 }}>
              <div className="row"><strong style={{ flex: 1 }}>{g.name}</strong><span className="badge">{g.status}</span>
                <RowActions onEdit={() => setModal({ kind: 'goal', record: g })}
                  onDelete={() => setDeleting({ table: 'goals', record: g, label: g.name })} /></div>
              <p className="muted small">{fmtMoney(saved, g.currency)} of {fmtMoney(g.target_amount, g.currency)}{g.deadline ? ` · by ${g.deadline}` : ''}</p>
              <Progress value={saved} max={num(g.target_amount)} />
            </div>
          );
        })}
      </div>
      <div className="card">
        <SectionHead title="Debts" sub="Remaining = amount − linked debt transactions."
          action={<AddButton label="Add debt" onClick={() => setModal({ kind: 'debt' })} />} />
        {!data.debts.length && <Empty title="No debts recorded" />}
        {data.debts.map((d) => {
          const paid = debtPaid(d);
          const remaining = Math.max(0, num(d.amount) - paid);
          return (
            <div key={d.id} style={{ marginBottom: 16 }}>
              <div className="row"><strong style={{ flex: 1 }}>{d.name}</strong>
                <span className="badge">{d.kind === 'owe' ? 'I owe' : 'Owed to me'}</span><span className="badge">{d.status}</span>
                <RowActions onEdit={() => setModal({ kind: 'debt', record: d })}
                  onDelete={() => setDeleting({ table: 'debts', record: d, label: d.name })} /></div>
              <p className="muted small">{d.counterparty ? `${d.counterparty} · ` : ''}Remaining {fmtMoney(remaining, d.currency)} of {fmtMoney(d.amount, d.currency)}{d.due_date ? ` · due ${d.due_date}` : ''}</p>
              <Progress value={paid} max={num(d.amount)} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

function FinanceCalendar({ ctx }) {
  const { data, base, rates } = ctx;
  const [month, setMonth] = useState(currentMonth());
  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const startOffset = (new Date(y, m - 1, 1).getDay() + 6) % 7;
  const spending = dailySpending(data.transactions, data.transaction_types, base, rates, month);
  const maxSpend = Math.max(0, ...[...spending.values()].map((r) => r.amount));
  const cells = [];
  for (let i = 0; i < startOffset; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);
  const dayTx = (d) => data.transactions.filter((t) => t.occurred_on === `${month}-${String(d).padStart(2, '0')}`);
  return (
    <div className="stack">
      <div className="card">
        <div className="row" style={{ marginBottom: 12 }}>
          <button type="button" className="icon-btn" aria-label="Previous month" onClick={() => setMonth(addMonths(month, -1))}><Icon name="chevronLeft" size={16} /></button>
          <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} style={{ maxWidth: 180 }} />
          <button type="button" className="icon-btn" aria-label="Next month" onClick={() => setMonth(addMonths(month, 1))}><Icon name="chevronRight" size={16} /></button>
          <span className="spacer" /><strong>{monthLabel(month)}</strong>
        </div>
        <div className="cal-grid" style={{ marginBottom: 6 }}>
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="muted small" style={{ textAlign: 'center' }}>{d}</div>)}
        </div>
        <div className="cal-grid">
          {cells.map((d, i) => d === null ? <div key={`x${i}`} /> : (
            <div key={d} className={`cal-day ${`${month}-${String(d).padStart(2, '0')}` === today() ? 'today' : ''}`}>
              <span className="small">{d}</span>
              {dayTx(d).slice(0, 3).map((t) => (
                <span key={t.id} className={`work-chip ${t.direction === 'receive' ? '' : 'absence'}`}>
                  {fmtSignedMoney(t.amount, t.currency || base, t.direction)}
                </span>))}
              {dayTx(d).length > 3 && <span className="muted small">+{dayTx(d).length - 3} more</span>}
            </div>))}
        </div>
      </div>
      <div className="card">
        <SectionHead title="Monthly spending heatmap"
          sub={`Daily expenses in ${base}. Darker blue = more spent that day.`} />
        <div className="heatmap">
          {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((d) => {
            const row = spending.get(d);
            const intensity = row && maxSpend ? 0.12 + 0.78 * (row.amount / maxSpend) : 0;
            return (
              <div key={d} className={`heatmap-cell ${row ? 'has-spend' : ''}`}
                title={row ? `${month}-${String(d).padStart(2, '0')}: ${fmtMoney(row.amount, base)}${row.missing.length ? ` (missing ${row.missing.join(', ')} rate)` : ''}` : `${month}-${String(d).padStart(2, '0')}: no expenses`}
                style={row ? { background: `rgba(47,155,240,${intensity.toFixed(2)})` } : undefined}>
                {d}
              </div>);
          })}
        </div>
        <p className="muted small" style={{ marginTop: 10 }}>
          Total expenses this month: {fmtMoney([...spending.values()].reduce((s, r) => s + r.amount, 0), base)}
          {[...spending.values()].some((r) => r.missing.length)
            ? ' · some amounts excluded — missing exchange rate (never converted 1:1).' : ''}
        </p>
      </div>
    </div>
  );
}

function FinanceAnalytics({ ctx }) {
  const { data, base, rates } = ctx;
  const months = Array.from({ length: 12 }, (_, i) => addMonths(currentMonth(), i - 11));
  const rows = monthlyFinance(data.transactions, data.transaction_types, base, rates, months);
  const byType = data.transaction_types.map((t) => ({
    name: t.name,
    amount: data.transactions.filter((tx) => tx.type_id === t.id)
      .reduce((s, tx) => s + Math.abs(convertToBase(num(tx.amount), tx.currency || base, base, rates, tx.occurred_on) || 0), 0),
  })).filter((r) => r.amount > 0);
  const byCategory = data.categories.map((c) => ({
    name: c.name,
    amount: data.transactions.filter((tx) => tx.category_id === c.id)
      .reduce((s, tx) => s + Math.abs(convertToBase(num(tx.amount), tx.currency || base, base, rates, tx.occurred_on) || 0), 0),
  })).filter((r) => r.amount > 0);
  const debtRows = rows.filter((r) => r.debt > 0);
  return (
    <div className="stack">
      <div className="grid grid-2">
        <CompositionChart rows={rows} base={base} title="Monthly composition" />
        <NetAreaChart rows={rows} base={base} title="Net cash flow" />
      </div>
      <div className="grid grid-2">
        <DonutChart rows={byType} base={base} title="By type" sub="All time, positive magnitudes." />
        <RankedBars rows={byCategory} base={base} title="Top categories" />
      </div>
      <div className="card">
        <SectionHead title="Debt movement" sub="Debt is always shown as a positive amount, split into paid and received — never as a negative bar." />
        {!debtRows.length && <Empty title="No debt movement yet" />}
        {!!debtRows.length && (
          <div className="table-wrap"><table>
            <thead><tr><th>Month</th><th>Debt paid</th><th>Debt received</th><th>Total movement</th></tr></thead>
            <tbody>{debtRows.map((r) => (
              <tr key={r.month}><td>{r.month}</td><td>{fmtMoney(r.debt_paid, base)}</td>
                <td>{fmtMoney(r.debt_received, base)}</td><td><strong>{fmtMoney(r.debt, base)}</strong></td></tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      <p className="muted small">Type keys in use: {[...new Set(data.transaction_types.map(typeKeyOf))].join(', ') || '—'}</p>
    </div>
  );
}
