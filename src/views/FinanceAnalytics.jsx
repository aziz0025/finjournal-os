import React, { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../api.js';
import {
  debtMagnitude, debtMovement, debtSplitLabel, fmtDate, fmtDebtNet, fmtMoney, fxMissingOf, heatmapMonth,
  humanLabel, monthLabel, normalizeDebtRows, today,
} from '../utils.js';
import { directionLabel } from '../financeTypes.js';
import { DateInput, Empty, ErrorBox, Loading, SectionHead, Stat, toneOf } from '../components/ui.jsx';
import {
  CashFlowChart, NetAreaChart, CompositionChart, RankedBars, TrendArea, PlannedActualChart,
} from '../components/charts.jsx';
import { presetText, userText } from '../lib/userText.js';

const firstDefined = (...vals) => vals.find((v) => v !== undefined && v !== null);

// Analytics range (v13.10.0): beside 6/12/24 months, All time and
// Custom (exact inclusive From/To, partial months allowed).
const RANGES = [
  ['6', '6 months'], ['12', '12 months'], ['24', '24 months'],
  ['all', 'All time'], ['custom', 'Custom'],
];

export default function FinanceAnalytics({
  base: baseProp, filterQuery = '', periodLabel = 'All time',
  periodMonth = '', activeFilterCount = 0,
}) {
  const [range, setRange] = useState('12');
  const [customFrom, setCustomFrom] = useState(() => `${today().slice(0, 8)}01`);
  const [customTo, setCustomTo] = useState(() => today());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Same unified Finance top filter as every other tab (v13.7.5),
  // intersected with the analytics range, which ALWAYS applies
  // (v13.10.0). Filtered: filtered-only, cumulative from 0,
  // opening/overall excluded. Unfiltered: totals inside the
  // range, overall balance/trend with opening included.
  const customInvalid = range === 'custom'
    && (!customFrom || !customTo || customFrom > customTo);
  const load = useCallback(async () => {
    if (customInvalid) { setLoading(false); return; }
    setLoading(true); setError('');
    const params = new URLSearchParams({ range });
    if (range === 'custom') {
      params.set('from', customFrom);
      params.set('to', customTo);
    }
    try {
      setData(await api(`/finance/analytics?${params.toString()}${filterQuery ? `&${filterQuery}` : ''}`));
    } catch (e) { setError(describeError(e)); } finally { setLoading(false); }
  }, [range, customFrom, customTo, customInvalid, filterQuery]);
  useEffect(() => { load(); }, [load]);

  const base = data?.base_currency || data?.totals?.base_currency || baseProp || 'EUR';
  const fxMissing = fxMissingOf(data);
  // Debt is always a positive movement magnitude here — never a negative
  // bar or value — with paid/received kept as a labelled split.
  const monthly = normalizeDebtRows(data?.monthly || []);
  // Top spending categories coloured by expense subtype
  // (v13.19.3): category_spending rows are per category+subtype,
  // so merge by category and split Needed (pale) / Wanted (bold);
  // any custom subtype lands in Other.
  const spending = [...(data?.category_spending || []).reduce((acc, r) => {
    const name = r.name ?? r.category ?? r.category_name ?? '—';
    const amount = Math.abs(Number(r.amount ?? r.value ?? r.total ?? 0));
    if (!(amount > 0)) return acc;
    const row = acc.get(name) || {
      name, value: 0, amount: 0, needed: 0, wanted: 0, other: 0, color: r.color,
    };
    const subtype = String(r.subtype_key || r.subtype_name || '').toLowerCase();
    if (subtype === 'needed') row.needed += amount;
    else if (subtype === 'wanted') row.wanted += amount;
    else row.other += amount;
    row.value += amount;
    row.amount += amount;
    acc.set(name, row);
    return acc;
  }, new Map()).values()].sort((a, b) => b.value - a.value);
  const budget = (data?.budget_vs_actual || []).map((b) => ({
    label: `${userText(b.name) || presetText(b.category) || humanLabel(b.kind)}${b.month ? ` · ${monthLabel(b.month)}` : ''}`,
    name: userText(b.name) || presetText(b.category) || humanLabel(b.kind),
    kind: b.kind,
    planned: Number(firstDefined(b.display_planned_base, b.planned_base, b.planned, b.planned_amount, 0)),
    actual: Number(firstDefined(b.display_actual, b.actual, b.actual_amount, 0)),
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
  const monthlyHasTransfers = monthly.some((m) => Number(m.transfers_count ?? 0) > 0);
  const hasAny = monthly.some((m) => Number(m.income) || Number(m.expense) || Number(m.saving ?? m.savings ?? 0) || Number(m.debt ?? 0) || Number(m.transfers_count ?? 0))
    || spending.length || budget.length || balance.length;
  const filterActive = activeFilterCount > 0;
  const rangeOnlyLabel = range === 'all' ? 'All time'
    : range === 'custom'
      ? `Custom ${fmtDate(customFrom)} – ${fmtDate(customTo)}`
      : `${range} months`;
  // A selected filter month intersects the range, so name both.
  const rangeLabel = periodMonth
    ? `${rangeOnlyLabel} · ${periodLabel}` : rangeOnlyLabel;
  const accountScope = data?.account_scope === 'selected'
    ? 'Selected accounts' : 'All accounts';
  const balanceScope = filterActive
    ? `Filtered · ${accountScope}` : `Overall · ${accountScope}`;

  return (
    <section className="section-box analytics-section-box" aria-label="Finance analytics">
      <SectionHead title={`Finance analytics — ${rangeLabel}${filterActive ? ' · Filtered' : ''}`}
        sub={filterActive
          ? `Every chart, total and trend is calculated only from the filtered transactions + transfers inside the selected range (the range and the Finance filters intersect; opening and overall balances excluded) — amounts in ${base}. Debt is a positive movement, never negative; transfers are separate and never income or expenses.`
          : `No filters: cash flow, spending and budgets over the selected range, with overall balance (opening included) — all amounts in ${base}. Debt is shown as a positive movement (paid + received), never negative; transfers are separate.`}
        action={(
          <div className="analytics-range-control">
            <div className="segmented analytics-range" role="group" aria-label="Analytics range">
              {RANGES.map(([value, label]) => (
                <button key={value} type="button"
                  className={range === value ? 'active' : ''}
                  aria-pressed={range === value}
                  onClick={() => setRange(value)}>{label}</button>
              ))}
            </div>
            {range === 'custom' && (
              <div className="analytics-custom-range analytics-custom-range-aligned">
                <label className="analytics-custom-field">
                  <span>From</span>
                  <DateInput required value={customFrom} max={customTo || undefined}
                    ariaLabel="Analytics from date" onChange={setCustomFrom} />
                </label>
                <label className="analytics-custom-field">
                  <span>To</span>
                  <DateInput required value={customTo} min={customFrom || undefined}
                    ariaLabel="Analytics to date" onChange={setCustomTo} />
                </label>
              </div>
            )}
          </div>
        )} />
      {customInvalid && (
        <div className="alert alert-info" role="alert" style={{ marginBottom: 16 }}>
          <span><strong>Choose a valid custom range.</strong>{' '}
            From must be on or before To (dd/mmm/yyyy); analytics update
            as soon as both dates are valid.</span>
        </div>
      )}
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
        <div className="card"><Empty icon="analytics"
          title={activeFilterCount ? 'No analytics match these filters' : 'No analytics yet'}
          hint={activeFilterCount
            ? 'No filtered transactions or transfers inside the selected range — widen the range or clear a filter to see more.'
            : 'Add accounts and record income or expenses — cash flow, category spending, budgets and your balance trend will chart here.'} /></div>
      ) : (
        <>
          <div className="kpi-grid kpi-cards analytics-kpis-reserve">
            <Stat accent="income" label={`Income · ${rangeLabel}${filterActive ? ' · Filtered' : ''}`} value={fmtMoney(totals.income, base)} tone="pos" />
            <Stat accent="expense" label={`Expenses · ${rangeLabel}${filterActive ? ' · Filtered' : ''}`} value={fmtMoney(totals.expense, base)} tone="neg" />
            <Stat accent="trading" label={`Net · ${rangeLabel}${filterActive ? ' · Filtered' : ''}`} value={fmtMoney(totals.net, base)} tone={toneOf(totals.net)} sub="Income minus expenses — transfers are never income or expenses" />
            {savingTotal != null && (
              <Stat label={`Saving movement${filterActive ? ' · Filtered' : ''}`} value={fmtMoney(Math.abs(Number(savingTotal) || 0), base)} sub="Set aside — not an expense" />
            )}
            {debtTotal !== undefined && (
              <Stat label={`Debt movement${filterActive ? ' · Filtered' : ''}`} value={fmtMoney(debtTotal, base)}
                sub={debtSplitLabel(totals, base) || debtSplitLabel(data, base) || 'Received + paid movement, shown positive'} />
            )}
            {totals.transfers_count !== undefined && (
              <Stat label={`Transfers · ${rangeLabel}`}
                value={`${totals.transfers_count} transfer${totals.transfers_count === 1 ? '' : 's'}`}
                sub={`Received ${fmtMoney(totals.transfer_receive || 0, base)} · Paid ${fmtMoney(totals.transfer_payment || 0, base)} · Net ${fmtMoney(totals.transfer_net || 0, base)}`} />
            )}
            <Stat label={`${filterActive ? 'Filtered total balance' : 'Current balance'} · ${balanceScope}`} value={fmtMoney(firstDefined(totals.balance_base, totals.balance, data.total_balance_base), base)}
              tone={toneOf(firstDefined(totals.balance_base, totals.balance, data.total_balance_base))}
              sub={filterActive
                ? `Sum of filtered net movements inside the selected range only — opening and overall balances excluded${fxMissing.length ? ` · excludes unconverted ${fxMissing.join(', ')}` : ''}`
                : `Overall balance of all accounts, opening balances included${fxMissing.length ? ` · excludes unconverted ${fxMissing.join(', ')}` : ''}`} />
          </div>

          <div style={{ marginTop: 16 }}><CashFlowChart rows={monthly} base={base} /></div>

          {monthly.length > 1 && (() => {
            // v13.19.3 user definition: monthly total = expenses
            // + saving set aside + debt paid; the percentage of
            // income is precise (2 decimals), never rounded whole.
            const cells = monthly.map((m) => ({ month: m.month, ...heatmapMonth(m) }));
            const totals = cells.map((c) => c.total);
            const maxTotal = Math.max(...totals, 0);
            const active = totals.filter((v) => v > 0);
            const minTotal = active.length ? Math.min(...active) : 0;
            // Scale between the lightest and heaviest active month so
            // similar months still read as a heatmap, not one flat block.
            const step = (v) => (v <= 0 ? 0
              : 1 + Math.round(((v - minTotal) / ((maxTotal - minTotal) || 1)) * 3));
            return (
              <div className="card" style={{ marginTop: 16 }}>
                <h3>Spending heatmap</h3>
                <p className="card-sub">Monthly total in {base} — expenses + saving set aside + debt paid; darker green means a heavier month. The percentage is that total as a share of the month's income, shown precisely.</p>
                <div className="heatmap" role="img" aria-label={`Spending heatmap: heaviest month ${fmtMoney(maxTotal, base)}`}>
                  {cells.map((c) => (
                    <div className={`heat-cell heat-${step(c.total)}`} key={c.month}
                      title={`${monthLabel(c.month)}: expenses ${fmtMoney(c.expense, base)} + saving ${fmtMoney(c.saving, base)} + debt paid ${fmtMoney(c.debtPaid, base)} = ${fmtMoney(c.total, base)}, income ${fmtMoney(c.income, base)}`}>
                      <span className="heat-month">{monthLabel(c.month)}</span>
                      <span className="heat-value">{fmtMoney(c.total, base)}</span>
                      <span className="heat-sub">{c.pct != null ? `${c.pct.toFixed(2)}% of income` : '—'}</span>
                    </div>
                  ))}
                </div>
                <p className="heat-legend"><span>Lower</span><i className="heat-0" /><i className="heat-1" /><i className="heat-2" /><i className="heat-3" /><i className="heat-4" /><span>Higher spending</span></p>
              </div>
            );
          })()}

          <div className="chart-pair chart-pair-equal" style={{ marginTop: 16 }}>
            <CompositionChart rows={monthly} base={base}
              title="Money composition"
              sub="Every movement of the month, side by side." />
            <RankedBars rows={spending.slice(0, 10).map((r) => ({ ...r, name: presetText(r.name) }))} base={base} limit={10}
              title="Top spending categories" sub={`Largest ${filterActive ? 'filtered ' : ''}expense categories · ${rangeLabel}, in ${base}.`}
              emptyTitle="No categorised spending yet"
              emptyHint="Categorise your expenses and the ranking will appear here." />
          </div>

          <div className="chart-pair chart-pair-equal" style={{ marginTop: 16 }}>
            <NetAreaChart rows={monthly} base={base} />
            <NetAreaChart
              rows={[...balance.reduce((acc, pt) => {
                const month = String(pt.date || '').slice(0, 7);
                if (month) acc.set(month, { month, net: pt.balance });
                return acc;
              }, new Map()).values()]}
              base={base} title={filterActive ? 'Filtered cumulative net movement' : 'Balance trend'}
              sub={filterActive
                ? `Cumulative filtered net movement from 0, in ${base} — opening and overall balances excluded. The final point is the filtered total.`
                : `Overall balance over time, opening balances included, converted to ${base}.`}
              emptyTitle={filterActive ? 'No filtered trend yet' : 'No balance trend yet'}
              emptyHint="Record transactions across at least two months and the trend will chart here."
              minPoints={2} valueName={filterActive ? 'Filtered net movement' : 'Balance'} />
          </div>

          <div className="chart-pair chart-pair-equal" style={{ marginTop: 16 }}>
            <PlannedActualChart rows={budget} base={base} title={filterActive ? 'Budget vs filtered actual' : 'Budget vs actual'}
              sub={filterActive
                ? 'Budgets overlapping the selected range and matching the filters; filtered actual from filtered transactions inside the range only (trading PnL excluded), planned is the budget setting. Full budget management lives in the Budgets view.'
                : 'Budgets overlapping the selected range; actual from entries inside the range against planned. Full budget management lives in the Budgets view.'}
              emptyTitle="No budgets yet"
              emptyHint="Create a budget in the Budgets view and planned vs actual will chart here." />
            <TrendArea
              rows={Object.values((data?.budget_vs_actual || []).reduce((acc, b) => {
                const key = b.month || '';
                if (!key) return acc;
                acc[key] = acc[key] || { month: key, kinds: [] };
                let row = acc[key].kinds.find((k) => k.kind === b.kind);
                if (!row) { row = { kind: b.kind, planned: 0, actual: 0 }; acc[key].kinds.push(row); }
                row.planned += Number(firstDefined(b.display_planned_base, b.planned_base, b.planned, b.planned_amount, 0));
                row.actual += Number(firstDefined(b.display_actual, b.actual, b.actual_amount, 0));
                return acc;
              }, {})).sort((a, b) => String(a.month).localeCompare(String(b.month)))}
              base={base} title={filterActive ? 'Budget trend — filtered actual' : 'Budget trend'}
              sub={filterActive
                ? 'Planned against filtered actual, one kind at a time.'
                : 'Planned against actual, one kind at a time.'} />
          </div>

          {(data.by_type || data.by_subtype || data.by_direction) && (
            <div className="grid grid-3 breakdown-grid" style={{ marginTop: 16 }}>
              {[[filterActive ? 'By type — filtered' : 'By type', data.by_type],
                [filterActive ? 'By subtype — filtered' : 'By subtype', data.by_subtype],
                [filterActive ? 'By direction — filtered' : 'By direction', data.by_direction]]
                .filter(([, rows]) => rows && (Array.isArray(rows) ? rows.length : Object.keys(rows).length))
                .map(([title, rows]) => {
                  const list = Array.isArray(rows) ? rows : Object.entries(rows).map(([name, v]) =>
                    (v && typeof v === 'object' ? { name, ...v } : { name, amount: v }));
                  return (
                    <div className="card breakdown-card" key={title}><h3>{title}</h3>
                      {list.map((r, i) => {
                        const label = r.direction ? directionLabel(r.direction)
                          : (r.type_name || r.subtype_name || r.name
                            || humanLabel(r.type || r.subtype));
                        const raw = Number(r.amount ?? r.value ?? r.total ?? r.net ?? 0);
                        // Debt (and saving) rows are movements: show the magnitude, not a negative.
                        const isMovement = /debt|saving/i.test(String(label));
                        return (
                          <div className="list-item breakdown-list-item" key={`${label}-${i}`}>
                            <span title={label}>{label}</span>
                            <strong className="amount-nowrap">{fmtMoney(isMovement ? Math.abs(raw) : raw, base)}</strong>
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
              <SectionHead title={`Month by month${filterActive ? ' — filtered' : ''}`}
                sub={filterActive
                  ? `Filtered amounts only in ${base}; net movement includes transfer sides, opening excluded.`
                  : `All amounts in ${base}; net movement includes transfer sides, opening excluded.`} />
              <div className="table-wrap card-table-wrap card-table-wrap-wide analytics-monthly-scroll"><table className="monthly-table card-table card-table-wide analytics-monthly-table">
                <thead><tr>
                  <th>Month</th><th>Income</th><th>Expenses</th>
                  {monthlyHasSaving && <th>Saving</th>}
                  {monthlyHasDebt && <th>Debt movement</th>}
                  {monthlyHasDebtSplit && <><th>Debt received</th><th>Debt paid</th><th>Debt net</th></>}
                  {monthlyHasTransfers && <th>Transfers net</th>}
                  <th>Net</th><th>Net movement</th><th>Savings rate</th>
                </tr></thead>
                <tbody>{[...monthly].reverse().map((m) => {
                  const inc = Number(m.income || 0); const net = Number(m.net ?? inc - Number(m.expense || 0));
                  return (
                    <tr key={m.month}>
                      <td className="date-cell" data-label="Month"><strong>{monthLabel(m.month)}</strong></td>
                      <td className="amount-cell pos" data-label="Income">{fmtMoney(inc, base)}</td>
                      <td className="amount-cell neg" data-label="Expenses">{fmtMoney(m.expense, base)}</td>
                      {monthlyHasSaving && <td className="amount-cell" data-label="Saving">{fmtMoney(Math.abs(Number(m.saving ?? m.savings ?? 0)), base)}</td>}
                      {monthlyHasDebt && <td className="amount-cell" data-label="Debt movement">{fmtMoney(debtMovement(m).gross ?? m.debt, base)}</td>}
                      {monthlyHasDebtSplit && <>
                        <td className="amount-cell" data-label="Debt received">{fmtMoney(debtMovement(m).received || 0, base)}</td>
                        <td className="amount-cell" data-label="Debt paid">{fmtMoney(debtMovement(m).paid || 0, base)}</td>
                        <td className="amount-cell" data-label="Debt net">{fmtDebtNet(debtMovement(m).net, base)}</td>
                      </>}
                      {monthlyHasTransfers && (
                        <td className="amount-cell" data-label="Transfers net">{fmtMoney(m.transfer_net || 0, base)}
                          <span className="muted small"> ({m.transfers_count || 0})</span></td>
                      )}
                      <td className={`amount-cell ${toneOf(net)}`} data-label="Net"><strong>{fmtMoney(net, base)}</strong></td>
                      <td className={`amount-cell ${toneOf(m.net_movement)}`} data-label="Net movement">{fmtMoney(m.net_movement ?? net, base)}</td>
                      <td className="amount-cell" data-label="Savings rate">{inc > 0 ? `${((net / inc) * 100).toFixed(1)}%` : '—'}</td>
                    </tr>
                  );
                })}</tbody>
              </table></div>
            </>
          )}
        </>
      )}
    </section>
  );
}
