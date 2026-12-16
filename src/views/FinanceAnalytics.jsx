import React, { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../api.js';
import {
  debtMagnitude, debtMovement, debtSplitLabel, fmtDate, fmtDebtNet, fmtMoney, fxMissingOf, humanLabel,
  monthLabel, normalizeDebtRows,
} from '../utils.js';
import { directionLabel } from '../financeTypes.js';
import { Empty, ErrorBox, Loading, SectionHead, Stat, toneOf } from '../components/ui.jsx';
import {
  CashFlowChart, NetAreaChart, CompositionChart, RankedBars, TrendArea, PlannedActualChart,
} from '../components/charts.jsx';

const firstDefined = (...vals) => vals.find((v) => v !== undefined && v !== null);

export default function FinanceAnalytics({ base: baseProp }) {
  const [months, setMonths] = useState(12);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try { setData(await api(`/finance/analytics?months=${months}`)); }
    catch (e) { setError(describeError(e)); } finally { setLoading(false); }
  }, [months]);
  useEffect(() => { load(); }, [load]);

  const base = data?.base_currency || data?.totals?.base_currency || baseProp || 'EUR';
  const fxMissing = fxMissingOf(data);
  // Debt is always a positive movement magnitude here — never a negative
  // bar or value — with paid/received kept as a labelled split.
  const monthly = normalizeDebtRows(data?.monthly || []);
  const spending = (data?.category_spending || []).map((r) => ({
    ...r,
    name: r.name ?? r.category ?? r.category_name ?? '—',
    value: Math.abs(Number(r.amount ?? r.value ?? r.total ?? 0)),
    amount: Math.abs(Number(r.amount ?? r.value ?? r.total ?? 0)),
  })).filter((r) => r.value > 0).sort((a, b) => b.value - a.value);
  const budget = (data?.budget_vs_actual || []).map((b) => ({
    label: `${b.name || b.category || humanLabel(b.kind)}${b.month ? ` · ${monthLabel(b.month)}` : ''}`,
    name: b.name || b.category || humanLabel(b.kind),
    planned: Number(firstDefined(b.planned, b.planned_amount, 0)),
    actual: Number(firstDefined(b.actual, b.actual_amount, 0)),
  }));
  const balance = (data?.balance_trend || []).map((p) => ({
    label: fmtDate(p.date), date: p.date,
    value: Number(firstDefined(p.balance_base, p.balance, p.value, 0)),
    balance: Number(firstDefined(p.balance_base, p.balance, p.value, 0)),
  }));
  const totals = data?.totals || {};
  const savingTotal = totals.saving ?? totals.savings ?? totals.saving_net;
  const debtTotal = debtMagnitude(totals) ?? debtMagnitude(data);
  const monthlyHasSaving = monthly.some((m) => Number(m.saving ?? m.savings ?? 0) !== 0);
  const monthlyHasDebt = monthly.some((m) => Number(m.debt ?? 0) !== 0);
  const monthlyHasDebtSplit = monthly.some((m) => m.debt_paid != null || m.debt_received != null);
  const hasAny = monthly.some((m) => Number(m.income) || Number(m.expense) || Number(m.saving ?? m.savings ?? 0) || Number(m.debt ?? 0))
    || spending.length || budget.length || balance.length;

  return (
    <div>
      <SectionHead title="Finance analytics" sub={`Cash flow, spending, budgets and balance over time — all amounts in ${base}. Debt is shown as a positive movement (paid + received), never negative.`}
        action={(
          <div className="segmented" role="group" aria-label="Range in months">
            {[6, 12, 24].map((m) => (
              <button key={m} className={months === m ? 'active' : ''} onClick={() => setMonths(m)}>{m} months</button>
            ))}
          </div>
        )} />
      <ErrorBox message={error} onRetry={load} />
      {fxMissing.length > 0 && (
        <div className="alert alert-info fx-warning" role="alert" style={{ marginBottom: 16 }}>
          <span>
            <strong>Exchange rate missing for {fxMissing.join(', ')}.</strong>{' '}
            Those amounts could not be converted into {base}, so totals below may be incomplete.
            Add a dated rate in Settings → Exchange rates (1 {base} = ? {fxMissing[0]}), dated on or
            before the transactions it should convert.
          </span>
        </div>
      )}
      {loading ? <Loading label="Loading analytics…" /> : !data ? null : !hasAny ? (
        <div className="card"><Empty title="No analytics yet"
          hint="Add accounts and record income or expenses — cash flow, category spending, budgets and your balance trend will chart here." /></div>
      ) : (
        <>
          <div className="kpi-grid">
            <Stat accent="income" label={`Income · ${months} months`} value={fmtMoney(totals.income, base)} tone="pos" />
            <Stat accent="expense" label="Expenses" value={fmtMoney(totals.expense, base)} tone="neg" />
            <Stat accent="trading" label="Net" value={fmtMoney(totals.net, base)} tone={toneOf(totals.net)} sub="Income minus expenses" />
            {savingTotal != null && (
              <Stat label="Saving movement" value={fmtMoney(Math.abs(Number(savingTotal) || 0), base)} sub="Set aside — not an expense" />
            )}
            {debtTotal !== undefined && (
              <Stat label="Debt movement" value={fmtMoney(debtTotal, base)}
                sub={debtSplitLabel(totals, base) || debtSplitLabel(data, base) || 'Received + paid movement, shown positive'} />
            )}
            <Stat label="Current balance" value={fmtMoney(firstDefined(totals.balance_base, totals.balance, data.total_balance_base), base)}
              tone={toneOf(firstDefined(totals.balance_base, totals.balance, data.total_balance_base))}
              sub={fxMissing.length ? `Excludes unconverted ${fxMissing.join(', ')} — no exchange rate yet` : `Across your accounts, converted to ${base}`} />
          </div>

          <div style={{ marginTop: 16 }}><CashFlowChart rows={monthly} base={base} /></div>

          {monthly.length > 1 && (() => {
            const expenses = monthly.map((m) => Math.abs(Number(m.expense || 0)));
            const maxExpense = Math.max(...expenses, 0);
            const active = expenses.filter((v) => v > 0);
            const minExpense = active.length ? Math.min(...active) : 0;
            // Scale between the lightest and heaviest active month so
            // similar months still read as a heatmap, not one flat block.
            const step = (v) => (v <= 0 ? 0
              : 1 + Math.round(((v - minExpense) / ((maxExpense - minExpense) || 1)) * 3));
            return (
              <div className="card" style={{ marginTop: 16 }}>
                <h3>Spending heatmap</h3>
                <p className="card-sub">Monthly expenses in {base} — darker blue means a heavier spending month. Debt and saving are movements and are not counted here.</p>
                <div className="heatmap" role="img" aria-label={`Spending heatmap: heaviest month ${fmtMoney(maxExpense, base)}`}>
                  {monthly.map((m) => {
                    const expense = Math.abs(Number(m.expense || 0));
                    const income = Number(m.income || 0);
                    return (
                      <div className={`heat-cell heat-${step(expense)}`} key={m.month}
                        title={`${monthLabel(m.month)}: expenses ${fmtMoney(expense, base)}, income ${fmtMoney(income, base)}`}>
                        <span className="heat-month">{monthLabel(m.month)}</span>
                        <span className="heat-value">{fmtMoney(expense, base)}</span>
                        <span className="heat-sub">{income > 0 ? `${Math.round((expense / income) * 100)}% of income` : 'No income recorded'}</span>
                      </div>
                    );
                  })}
                </div>
                <p className="heat-legend"><span>Lower</span><i className="heat-0" /><i className="heat-1" /><i className="heat-2" /><i className="heat-3" /><i className="heat-4" /><span>Higher spending</span></p>
              </div>
            );
          })()}

          <div className="grid grid-2" style={{ marginTop: 16 }}>
            <CompositionChart rows={monthly} base={base}
              title="Money composition"
              sub={`How each month is made up in ${base} — saving and debt are positive movements, separate from income and expenses.`} />
            <RankedBars rows={spending.slice(0, 10)} base={base} limit={10}
              title="Top spending categories" sub={`Largest expense categories in the last ${months} months, in ${base}.`}
              emptyTitle="No categorised spending yet"
              emptyHint="Categorise your expenses and the ranking will appear here." />
          </div>

          <div className="grid grid-2" style={{ marginTop: 16 }}>
            <NetAreaChart rows={monthly} base={base} />
            <NetAreaChart
              rows={[...balance.reduce((acc, pt) => {
                const month = String(pt.date || '').slice(0, 7);
                if (month) acc.set(month, { month, net: pt.balance });
                return acc;
              }, new Map()).values()]}
              base={base} title="Balance trend"
              sub={`Your total balance over time, converted to ${base}.`}
              emptyTitle="No balance trend yet"
              emptyHint="Record transactions across at least two months and your balance trend will chart here."
              minPoints={2} valueName="Balance" />
          </div>

          <div className="grid grid-2" style={{ marginTop: 16 }}>
            <PlannedActualChart rows={budget} base={base} title="Budget vs actual"
              sub="Planned against real spending per budget. Full budget management lives in the Budgets view."
              emptyTitle="No budgets yet"
              emptyHint="Create a budget in the Budgets view and planned vs actual will chart here." />
            <TrendArea
              rows={Object.values((data?.budget_vs_actual || []).reduce((acc, b) => {
                const key = b.month || '';
                if (!key) return acc;
                acc[key] = acc[key] || { month: key, planned: 0, actual: 0 };
                acc[key].planned += Number(firstDefined(b.planned, b.planned_amount, 0));
                acc[key].actual += Number(firstDefined(b.actual, b.actual_amount, 0));
                return acc;
              }, {})).sort((a, b) => String(a.month).localeCompare(String(b.month)))}
              base={base} title="Budget trend"
              sub="Total planned vs actual budget per month." />
          </div>

          {(data.by_type || data.by_subtype || data.by_direction) && (
            <div className="grid grid-3" style={{ marginTop: 16 }}>
              {[['By type', data.by_type], ['By subtype', data.by_subtype], ['By direction', data.by_direction]]
                .filter(([, rows]) => rows && (Array.isArray(rows) ? rows.length : Object.keys(rows).length))
                .map(([title, rows]) => {
                  const list = Array.isArray(rows) ? rows : Object.entries(rows).map(([name, v]) =>
                    (v && typeof v === 'object' ? { name, ...v } : { name, amount: v }));
                  return (
                    <div className="card" key={title}><h3>{title}</h3>
                      {list.map((r, i) => {
                        const label = r.direction ? directionLabel(r.direction)
                          : (r.type_name || r.subtype_name || r.name
                            || humanLabel(r.type || r.subtype));
                        const raw = Number(r.amount ?? r.value ?? r.total ?? r.net ?? 0);
                        // Debt (and saving) rows are movements: show the magnitude, not a negative.
                        const isMovement = /debt|saving/i.test(String(label));
                        return (
                          <div className="list-item" key={`${label}-${i}`}>
                            <span>{label}</span>
                            <strong>{fmtMoney(isMovement ? Math.abs(raw) : raw, base)}</strong>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
            </div>
          )}

          {monthly.length > 0 && (
            <>
              <SectionHead title="Month by month" sub={`All amounts in ${base}.`} />
              <div className="table-wrap"><table>
                <thead><tr>
                  <th>Month</th><th>Income</th><th>Expenses</th>
                  {monthlyHasSaving && <th>Saving</th>}
                  {monthlyHasDebt && <th>Debt movement</th>}
                  {monthlyHasDebtSplit && <><th>Debt received</th><th>Debt paid</th><th>Debt net</th></>}
                  <th>Net</th><th>Savings rate</th>
                </tr></thead>
                <tbody>{[...monthly].reverse().map((m) => {
                  const inc = Number(m.income || 0); const net = Number(m.net ?? inc - Number(m.expense || 0));
                  return (
                    <tr key={m.month}>
                      <td className="date-cell"><strong>{monthLabel(m.month)}</strong></td>
                      <td className="pos">{fmtMoney(inc, base)}</td>
                      <td className="neg">{fmtMoney(m.expense, base)}</td>
                      {monthlyHasSaving && <td>{fmtMoney(Math.abs(Number(m.saving ?? m.savings ?? 0)), base)}</td>}
                      {monthlyHasDebt && <td>{fmtMoney(debtMovement(m).gross ?? m.debt, base)}</td>}
                      {monthlyHasDebtSplit && <>
                        <td>{fmtMoney(debtMovement(m).received || 0, base)}</td>
                        <td>{fmtMoney(debtMovement(m).paid || 0, base)}</td>
                        <td>{fmtDebtNet(debtMovement(m).net, base)}</td>
                      </>}
                      <td className={toneOf(net)}><strong>{fmtMoney(net, base)}</strong></td>
                      <td>{inc > 0 ? `${((net / inc) * 100).toFixed(1)}%` : '—'}</td>
                    </tr>
                  );
                })}</tbody>
              </table></div>
            </>
          )}
        </>
      )}
    </div>
  );
}
