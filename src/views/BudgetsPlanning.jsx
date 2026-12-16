import React, { useState } from 'react';
import { Field, Empty, ConfirmDelete, CurrencySelect, Progress, SectionHead, Stat, toneOf , NumericInput } from '../components/ui.jsx';
import { PageHead, FormModal, AddButton, RowActions, clean, FxWarning } from '../components/common.jsx';
import { BudgetBars, PlannedActualChart, VarianceChart } from '../components/charts.jsx';
import { db } from '../lib/db.js';
import {
  fmtMoney, fmtPct, currentMonth, monthStart, monthEnd, addMonths,
  actualForRecord, budgetStatus, convertToBase, num,
} from '../lib/money.js';

export const KINDS = ['expense', 'income', 'saving', 'investment', 'debt repayment', 'trading', 'category'];
const PERIODS = ['monthly', 'yearly', 'custom'];

function RecordForm({ ctx, table, record, close, amountField }) {
  const { data, base, userId, reload } = ctx;
  const month = currentMonth();
  const initial = record || {
    name: '', kind: 'expense', period_type: 'monthly',
    period_start: monthStart(month), period_end: monthEnd(month),
    [amountField]: '', currency: base, type_id: '', subtype_id: '', category_id: '',
    account_id: '', goal_id: '', debt_id: '', archived: false,
    ...(table === 'budgets' ? { alert_threshold: 90, max_risk_percent: '', daily_loss_limit: '', weekly_loss_limit: '' } : {}),
  };
  return (
    <FormModal title={`${record ? 'Edit' : 'Add'} ${table === 'budgets' ? 'budget' : 'plan'}`} wide initial={initial} onClose={close}
      onSubmit={async (v) => {
        const row = clean(v, [amountField, 'alert_threshold', 'max_risk_percent', 'daily_loss_limit', 'weekly_loss_limit']);
        const { id, ...rest } = row;
        if (id) await db.update(table, id, rest);
        else await db.insert(table, { ...rest, user_id: userId });
        await reload();
      }}>
      {(v, set) => (
        <div className="form-grid">
          <Field label="Name"><input required value={v.name} onChange={(e) => set('name', e.target.value)} /></Field>
          <Field label="Kind"><select value={v.kind} onChange={(e) => set('kind', e.target.value)}>
            {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}</select></Field>
          <Field label="Period"><select value={v.period_type} onChange={(e) => {
            set('period_type', e.target.value);
            if (e.target.value === 'monthly') { set('period_start', monthStart(month)); set('period_end', monthEnd(month)); }
            if (e.target.value === 'yearly') { set('period_start', `${month.slice(0, 4)}-01-01`); set('period_end', `${month.slice(0, 4)}-12-31`); }
          }}>{PERIODS.map((p) => <option key={p} value={p}>{p}</option>)}</select></Field>
          <Field label={table === 'budgets' ? 'Budget amount' : 'Planned amount'}>
            <NumericInput value={v[amountField]} onChange={(x) => set(amountField, x)} /></Field>
          <Field label="Currency"><CurrencySelect value={v.currency} onChange={(c) => set('currency', c)} /></Field>
          <Field label="Period start"><input type="date" required value={v.period_start} onChange={(e) => set('period_start', e.target.value)} /></Field>
          <Field label="Period end"><input type="date" required value={v.period_end} onChange={(e) => set('period_end', e.target.value)} /></Field>
          <Field label="Type (optional)"><select value={v.type_id || ''} onChange={(e) => { set('type_id', e.target.value); set('subtype_id', ''); set('category_id', ''); }}>
            <option value="">Match by kind</option>{data.transaction_types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
          <Field label="Subtype (optional)"><select value={v.subtype_id || ''} onChange={(e) => { set('subtype_id', e.target.value); set('category_id', ''); }}>
            <option value="">—</option>{data.subtypes.filter((s) => !v.type_id || s.type_id === v.type_id).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
          <Field label="Category (optional)"><select value={v.category_id || ''} onChange={(e) => set('category_id', e.target.value)}>
            <option value="">—</option>{data.categories.filter((c) => !v.subtype_id || c.subtype_id === v.subtype_id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Account (optional)"><select value={v.account_id || ''} onChange={(e) => set('account_id', e.target.value)}>
            <option value="">—</option>{data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
          <Field label="Goal (optional)"><select value={v.goal_id || ''} onChange={(e) => set('goal_id', e.target.value)}>
            <option value="">—</option>{data.goals.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>
          <Field label="Debt (optional)"><select value={v.debt_id || ''} onChange={(e) => set('debt_id', e.target.value)}>
            <option value="">—</option>{data.debts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
          {table === 'budgets' && <>
            <Field label="Alert threshold (%)"><NumericInput value={v.alert_threshold ?? 90} onChange={(x) => set('alert_threshold', x)} /></Field>
            {v.kind === 'trading' && <>
              <Field label="Max risk per trade (%)"><NumericInput value={v.max_risk_percent ?? ''} onChange={(x) => set('max_risk_percent', x)} /></Field>
              <Field label="Daily loss limit"><NumericInput value={v.daily_loss_limit ?? ''} onChange={(x) => set('daily_loss_limit', x)} /></Field>
              <Field label="Weekly loss limit"><NumericInput value={v.weekly_loss_limit ?? ''} onChange={(x) => set('weekly_loss_limit', x)} /></Field>
            </>}
          </>}
          <Field label="Archived"><select value={String(Boolean(v.archived))} onChange={(e) => set('archived', e.target.value === 'true')}>
            <option value="false">No</option><option value="true">Yes</option></select></Field>
        </div>
      )}
    </FormModal>
  );
}

function useRows(ctx, table, amountField) {
  const { data, base, rates } = ctx;
  return data[table].map((rec) => {
    const linked = table === 'plans'
      ? data.plan_links.filter((l) => l.plan_id === rec.id).map((l) => l.transaction_id) : [];
    const { actual, missing } = actualForRecord(rec, {
      transactions: data.transactions, trades: data.trades,
      types: data.transaction_types, base, rates, linkedTxIds: linked,
    });
    const plannedRaw = convertToBase(num(rec[amountField]), rec.currency || base, base, rates, rec.period_start);
    const plannedMissing = plannedRaw === null;
    const planned = plannedMissing ? 0 : plannedRaw; // excluded from totals, flagged below — never 1:1
    const allMissing = [...new Set([...(missing || []), ...(plannedMissing && rec.currency ? [rec.currency] : [])])];
    return { rec, actual, planned, plannedMissing, missing: allMissing, linkedCount: linked.length,
      difference: actual - planned, ...budgetStatus(actual, planned, rec.alert_threshold) };
  });
}

export function Budgets({ ctx }) {
  const { data, base, userId, reload } = ctx;
  const [modal, setModal] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [notice, setNotice] = useState('');
  const rows = useRows(ctx, 'budgets', 'amount');
  const active = rows.filter((r) => !r.rec.archived);

  async function copyPreviousMonth() {
    const prev = addMonths(currentMonth(), -1);
    const source = data.budgets.filter((b) => !b.archived && b.period_type === 'monthly'
      && String(b.period_start).slice(0, 7) === prev);
    if (!source.length) { setNotice(`No monthly budgets found for ${prev} to copy.`); return; }
    const month = currentMonth();
    const copies = source
      .filter((b) => !data.budgets.some((x) => x.name === b.name && String(x.period_start).slice(0, 7) === month))
      .map(({ id, created_at, updated_at, ...b }) => ({
        ...b, user_id: userId, period_start: monthStart(month), period_end: monthEnd(month),
      }));
    if (!copies.length) { setNotice('This month already has copies of last month’s budgets.'); return; }
    await db.insertMany('budgets', copies);
    setNotice(`Copied ${copies.length} budget(s) from ${prev}.`);
    await reload();
  }

  return (
    <div>
      <PageHead title="Budgets" sub={`Expense, income, saving, investment, debt repayment, trading and category budgets · ${base}`}
        action={<span className="row">
          <button type="button" className="btn btn-ghost" onClick={copyPreviousMonth}>Copy previous month</button>
          <AddButton label="Add budget" onClick={() => setModal({})} />
        </span>} />
      {notice && <div className="alert alert-info" role="status">{notice}</div>}
      <FxWarning missing={[...new Set(active.flatMap((r) => r.missing || []))]} />
      <div className="kpi-grid" style={{ marginBottom: 14 }}>
        <Stat label="Active budgets" value={active.length} />
        <Stat label="Planned (active)" value={fmtMoney(active.reduce((s, r) => s + r.planned, 0), base)} />
        <Stat label="Actual (active)" value={fmtMoney(active.reduce((s, r) => s + r.actual, 0), base)} />
        <Stat label="Exceeded" value={active.filter((r) => r.status === 'exceeded').length} tone={active.some((r) => r.status === 'exceeded') ? 'neg' : ''} />
      </div>
      <BudgetBars rows={active.map((r) => ({ name: r.rec.name, actual: r.actual, planned: r.planned }))} base={base} />
      <div className="card" style={{ marginTop: 14 }}>
        {!rows.length && <Empty title="No budgets yet" hint="Create a monthly budget and actuals are computed from your transactions automatically." />}
        {rows.map(({ rec, actual, planned, pct, status }) => (
          <div key={rec.id} style={{ marginBottom: 16 }}>
            <div className="row">
              <strong style={{ flex: 1 }}>{rec.name}</strong>
              <span className="badge">{rec.kind}</span><span className="badge">{rec.period_type}</span>
              <span className={`status-chip status-${status}`}>{status}</span>
              {rec.archived && <span className="badge">Archived</span>}
              <RowActions onEdit={() => setModal({ record: rec })} onDelete={() => setDeleting(rec)} />
            </div>
            <p className="muted small">{rec.period_start} – {rec.period_end} · {fmtMoney(actual, base)} of {fmtMoney(planned, base)} ({fmtPct(pct)})
              {rec.kind === 'trading' && rec.daily_loss_limit ? ` · daily loss limit ${fmtMoney(rec.daily_loss_limit, rec.currency)}` : ''}
              {rec.kind === 'trading' && rec.max_risk_percent ? ` · max risk ${rec.max_risk_percent}%` : ''}</p>
            <Progress value={actual} max={planned} />
          </div>
        ))}
      </div>
      {modal && <RecordForm ctx={ctx} table="budgets" amountField="amount" record={modal.record} close={() => setModal(null)} />}
      {deleting && <ConfirmDelete name={deleting.name} onCancel={() => setDeleting(null)}
        onConfirm={async () => { await db.remove('budgets', deleting.id); setDeleting(null); await reload(); }} />}
    </div>
  );
}

export function Planning({ ctx }) {
  const { data, base, userId, reload } = ctx;
  const [modal, setModal] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [linking, setLinking] = useState(null);
  const rows = useRows(ctx, 'plans', 'planned_amount');
  const active = rows.filter((r) => !r.rec.archived);
  const chartRows = active.map((r) => ({ name: r.rec.name, planned: r.planned, actual: r.actual }));

  return (
    <div>
      <PageHead title="Planning" sub="Planned vs actual. Linked transactions determine the actual; automatic matching applies only when a plan has no links."
        action={<AddButton label="Add plan" onClick={() => setModal({})} />} />
      <FxWarning missing={[...new Set(active.flatMap((r) => r.missing || []))]} />
      <div className="kpi-grid" style={{ marginBottom: 14 }}>
        <Stat label="Planned (active)" value={fmtMoney(active.reduce((s2, r) => s2 + r.planned, 0), base)} />
        <Stat label="Actual (active)" value={fmtMoney(active.reduce((s2, r) => s2 + r.actual, 0), base)} />
        <Stat label="Difference" value={fmtMoney(active.reduce((s2, r) => s2 + r.difference, 0), base)} />
      </div>
      <div className="grid grid-2">
        <PlannedActualChart rows={chartRows} base={base} />
        <VarianceChart rows={chartRows} base={base} />
      </div>
      <div className="card" style={{ marginTop: 14 }}>
        <SectionHead title="Plans" />
        {!rows.length && <Empty title="No plans yet" hint="Plan income, expenses, saving, investment, debt or trading for a month or a year." />}
        {!!rows.length && (
          <div className="table-wrap"><table>
            <thead><tr><th>Name</th><th>Kind</th><th>Period</th><th>Planned</th><th>Actual</th><th>Difference</th><th>Status</th><th aria-label="Actions" /></tr></thead>
            <tbody>{rows.map(({ rec, actual, planned, difference, pct, status }) => (
              <tr key={rec.id}>
                <td><strong>{rec.name}</strong>{rec.archived && <span className="badge"> Archived</span>}</td>
                <td>{rec.kind}</td><td className="muted small">{rec.period_start} – {rec.period_end}</td>
                <td>{fmtMoney(planned, base)}</td><td>{fmtMoney(actual, base)}</td>
                <td className={toneOf(difference)}>{fmtMoney(difference, base)} ({fmtPct(pct)})</td>
                <td><span className={`status-chip status-${status}`}>{status}</span></td>
                <td><span className="row" style={{ flexWrap: 'nowrap' }}>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLinking(rec)}>Link</button>
                  <RowActions onEdit={() => setModal({ record: rec })} onDelete={() => setDeleting(rec)} />
                </span></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      {modal && <RecordForm ctx={ctx} table="plans" amountField="planned_amount" record={modal.record} close={() => setModal(null)} />}
      {linking && (
        <FormModal title={`Link transactions — ${linking.name}`} wide
          initial={{ transaction_id: data.transactions[0]?.id || '' }} onClose={() => setLinking(null)}
          onSubmit={async (v) => {
            if (!v.transaction_id) throw new Error('Choose a transaction.');
            if (data.plan_links.some((l) => l.plan_id === linking.id && l.transaction_id === v.transaction_id)) {
              throw new Error('That transaction is already linked.');
            }
            await db.insert('plan_links', { user_id: userId, plan_id: linking.id, transaction_id: v.transaction_id });
            await reload();
          }} submitLabel="Link transaction">
          {(v, set) => (
            <div className="stack">
              <Field label="Transaction"><select value={v.transaction_id} onChange={(e) => set('transaction_id', e.target.value)}>
                {data.transactions.slice(0, 200).map((t) => (
                  <option key={t.id} value={t.id}>{t.occurred_on} · {fmtMoney(t.amount, t.currency || base)} · {t.note || t.direction}</option>
                ))}</select></Field>
              <div>
                <p className="muted small">Currently linked:</p>
                {data.plan_links.filter((l) => l.plan_id === linking.id).map((l) => {
                  const tx = data.transactions.find((t) => t.id === l.transaction_id);
                  return (
                    <div className="row" key={l.id}>
                      <span style={{ flex: 1 }}>{tx ? `${tx.occurred_on} · ${fmtMoney(tx.amount, tx.currency || base)}` : l.transaction_id}</span>
                      <button type="button" className="btn btn-ghost btn-sm"
                        onClick={async () => { await db.remove('plan_links', l.id); await reload(); }}>Unlink</button>
                    </div>
                  );
                })}
                {!data.plan_links.some((l) => l.plan_id === linking.id) && <p className="muted small">None — automatic matching still applies.</p>}
              </div>
            </div>
          )}
        </FormModal>
      )}
      {deleting && <ConfirmDelete name={deleting.name} onCancel={() => setDeleting(null)}
        onConfirm={async () => { await db.remove('plans', deleting.id); setDeleting(null); await reload(); }} />}
    </div>
  );
}
