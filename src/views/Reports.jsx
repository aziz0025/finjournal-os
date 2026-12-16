import React, { useMemo, useState } from 'react';
import { Field, Empty, SectionHead, Stat, toneOf, Icon, ErrorBox , NumericInput } from '../components/ui.jsx';
import { PageHead, FxWarning } from '../components/common.jsx';
import { CompositionChart, MonthlyBars, BreakdownChart } from '../components/charts.jsx';
import { db, friendlyError } from '../lib/db.js';
import { orderTypeOf, orderTypeLabel, closeResultLabel } from '../lib/tradingMeta.js';
import {
  fmtMoney, fmtPct, currentMonth, monthStart, monthEnd, monthlyFinance,
  tradeAnalytics, downloadCsv, inRange, convertToBase, num, APP_VERSION, EDITION, actualForRecord,
} from '../lib/money.js';

export default function Reports({ ctx }) {
  const { data, base, rates, profile } = ctx;
  const [kind, setKind] = useState('combined'); // finance | trading | combined
  const [rangeType, setRangeType] = useState('month');
  const [month, setMonth] = useState(currentMonth());
  const [year, setYear] = useState(currentMonth().slice(0, 4));
  const [start, setStart] = useState(monthStart(currentMonth()));
  const [end, setEnd] = useState(monthEnd(currentMonth()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const range = rangeType === 'month' ? [monthStart(month), monthEnd(month)]
    : rangeType === 'year' ? [`${year}-01-01`, `${year}-12-31`] : [start, end];

  const txs = data.transactions.filter((t) => inRange(t.occurred_on, range[0], range[1]));
  const months = useMemo(() => {
    const out = [];
    let cur = range[0].slice(0, 7);
    while (cur <= range[1].slice(0, 7) && out.length < 36) {
      out.push(cur);
      const [y, m] = cur.split('-').map(Number);
      cur = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range[0], range[1]]);
  const rows = monthlyFinance(txs, data.transaction_types, base, rates, months);
  const totals = rows.reduce((s, r) => ({
    income: s.income + r.income, expenses: s.expenses + r.expenses,
    saving: s.saving + r.saving, debt: s.debt + r.debt,
    debt_paid: s.debt_paid + r.debt_paid, debt_received: s.debt_received + r.debt_received,
    net: s.net + r.net,
  }), { income: 0, expenses: 0, saving: 0, debt: 0, debt_paid: 0, debt_received: 0, net: 0 });

  const tradesInRange = data.trades.filter((t) => t.status === 'closed'
    && inRange(String(t.closed_at || '').slice(0, 10), range[0], range[1]));
  const analytics = tradeAnalytics(tradesInRange, base, rates);
  const monthlyPnl = months.map((m) => ({
    month: m,
    net_pnl: tradesInRange.filter((t) => String(t.closed_at).slice(0, 7) === m)
      .reduce((s, t) => s + (convertToBase(num(t.pnl), t.currency || base, base, rates, String(t.closed_at).slice(0, 10)) || 0), 0),
    trades: tradesInRange.filter((t) => String(t.closed_at).slice(0, 7) === m).length,
  }));

  const budgetRows = data.budgets.filter((b) => !b.archived).map((b) => {
    const { actual, missing } = actualForRecord(b, { transactions: data.transactions, trades: data.trades, types: data.transaction_types, base, rates });
    const planned = convertToBase(num(b.amount), b.currency || base, base, rates, b.period_start);
    return { name: b.name, actual, planned, missing };
  });
  const planRows = data.plans.filter((pl) => !pl.archived).map((pl) => {
    const linked = data.plan_links.filter((l) => l.plan_id === pl.id).map((l) => l.transaction_id);
    const { actual, missing } = actualForRecord(pl, { transactions: data.transactions, trades: data.trades, types: data.transaction_types, base, rates, linkedTxIds: linked });
    const planned = convertToBase(num(pl.planned_amount), pl.currency || base, base, rates, pl.period_start);
    return { name: pl.name, actual, planned, missing };
  });
  const sumRows = (rows2) => ({
    planned: rows2.reduce((s2, r) => s2 + (r.planned ?? 0), 0),
    actual: rows2.reduce((s2, r) => s2 + r.actual, 0),
    missing: [...new Set(rows2.flatMap((r) => [...(r.missing || []), ...(r.planned === null ? ['rate'] : [])]))],
  });
  const budgetTotals = sumRows(budgetRows);
  const planTotals = sumRows(planRows);

  const summaryText = [
    `FinJournal OS report (${kind}) ${range[0]} to ${range[1]} — base currency ${base}`,
    kind !== 'trading' ? `Income ${fmtMoney(totals.income, base)} · Expenses ${fmtMoney(totals.expenses, base)} · Saving ${fmtMoney(totals.saving, base)} · Debt movement ${fmtMoney(totals.debt, base)} (paid ${fmtMoney(totals.debt_paid, base)}, received ${fmtMoney(totals.debt_received, base)}) · Net ${fmtMoney(totals.net, base)}` : '',
    kind !== 'finance' ? `Trades closed ${analytics.closedCount} · Win rate ${fmtPct(analytics.winRate)} · Net PnL ${fmtMoney(analytics.netPnl, base)} · Profit factor ${analytics.profitFactor === Infinity ? '∞' : analytics.profitFactor.toFixed(2)} · Max drawdown ${fmtMoney(analytics.maxDrawdown, base)}` : '',
  ].filter(Boolean).join('\n');

  function exportCsv() {
    const out = [['FinJournal OS report', kind, range[0], range[1], `Base ${base}`], []];
    if (kind !== 'trading') {
      out.push(['Month', 'Income', 'Expenses', 'Saving', 'Debt paid', 'Debt received', 'Debt movement', 'Net']);
      rows.forEach((r) => out.push([r.month, r.income, r.expenses, r.saving, r.debt_paid, r.debt_received, r.debt, r.net]));
      out.push(['Total', totals.income, totals.expenses, totals.saving, totals.debt_paid, totals.debt_received, totals.debt, totals.net], []);
      out.push(['Date', 'Type', 'Direction', 'Amount', 'Currency', 'Note']);
      txs.forEach((t) => out.push([t.occurred_on,
        data.transaction_types.find((x) => x.id === t.type_id)?.name || '', t.direction, t.amount, t.currency, t.note || '']));
    }
    if (kind !== 'finance') {
      out.push([], ['Budgets planned', budgetTotals.planned, 'Budgets actual', budgetTotals.actual]);
      out.push(['Planning planned', planTotals.planned, 'Planning actual', planTotals.actual]);
      out.push([], ['Instrument', 'Order type', 'Result', 'Opened', 'Closed', 'Entry', 'Exit', 'Lot', 'PnL', 'Currency', 'Strategy', 'Session']);
      tradesInRange.forEach((t) => out.push([t.instrument, orderTypeLabel(orderTypeOf(t)), closeResultLabel(t), t.opened_at, t.closed_at,
        t.entry_price, t.exit_price, t.lot_size, t.pnl, t.currency, t.strategy || '', t.session || '']));
    }
    downloadCsv(`finjournal-report-${kind}-${range[0]}-${range[1]}.csv`, out);
  }

  async function emailReport() {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await db.invokeFn('send-email', {
        kind: 'report', to: profile.email, subject: `FinJournal OS report ${range[0]} – ${range[1]}`,
        text: summaryText, report_kind: kind, period_start: range[0], period_end: range[1],
      });
      setNotice(`Report sent to ${profile.email}.`);
    } catch (err) {
      setError(`${friendlyError(err)} You can still print / save as PDF or download the CSV.`);
    } finally { setBusy(false); }
  }

  return (
    <div className="report-preview">
      <PageHead title="Reports" sub="Formal finance and trading reports. PDF is produced with Print / Save as PDF."
        action={<span className="row no-print">
          <button type="button" className="btn btn-ghost" onClick={exportCsv}><Icon name="download" size={15} /> CSV</button>
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={emailReport}><Icon name="mail" size={15} /> {busy ? 'Sending…' : 'Email report'}</button>
          <button type="button" className="btn btn-gold" onClick={() => window.print()}><Icon name="print" size={15} /> Print / Save as PDF</button>
        </span>} />
      <div className="card report-controls no-print" style={{ marginBottom: 14 }}>
        <div className="form-grid">
          <Field label="Report"><select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="combined">Combined</option><option value="finance">Finance</option><option value="trading">Trading</option></select></Field>
          <Field label="Range"><select value={rangeType} onChange={(e) => setRangeType(e.target.value)}>
            <option value="month">Month</option><option value="year">Year</option><option value="custom">Custom range</option></select></Field>
          {rangeType === 'month' && <Field label="Month"><input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} /></Field>}
          {rangeType === 'year' && <Field label="Year"><NumericInput integer value={year} onChange={(x) => setYear(x)} /></Field>}
          {rangeType === 'custom' && <>
            <Field label="From"><input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
            <Field label="To"><input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
          </>}
        </div>
      </div>
      <ErrorBox message={error} />
      {notice && <div className="alert alert-ok no-print" role="status">{notice}</div>}
      <FxWarning missing={[...new Set([...analytics.missing,
        ...budgetRows.flatMap((r) => r.missing || []), ...planRows.flatMap((r) => r.missing || [])])]} />

      <div className="card print-block" style={{ marginBottom: 14 }}>
        <h3>FinJournal OS — {kind} report</h3>
        <p className="muted small">{range[0]} to {range[1]} · Base currency {base} · {profile.name || profile.email} · Version {APP_VERSION} ({EDITION})</p>
      </div>

      {kind !== 'trading' && (
        <>
          <div className="kpi-grid report-kpis" style={{ marginBottom: 14 }}>
            <Stat label="Income" value={fmtMoney(totals.income, base)} tone="pos" />
            <Stat label="Expenses" value={fmtMoney(totals.expenses, base)} tone="neg" />
            <Stat label="Saving" value={fmtMoney(totals.saving, base)} />
            <Stat label="Debt movement" value={fmtMoney(totals.debt, base)} sub={`Paid ${fmtMoney(totals.debt_paid, base)} · Received ${fmtMoney(totals.debt_received, base)}`} />
            <Stat label="Net" value={fmtMoney(totals.net, base)} tone={toneOf(totals.net)} />
            <Stat label="Transactions" value={txs.length} />
          </div>
          <CompositionChart rows={rows} base={base} title="Monthly composition" sub="Debt is a positive movement, split in the table below." />
          <div className="card" style={{ marginTop: 14 }}>
            <SectionHead title="Finance by month" />
            {!txs.length && <Empty title="No transactions in this period" />}
            {!!txs.length && (
              <div className="table-wrap"><table>
                <thead><tr><th>Month</th><th>Income</th><th>Expenses</th><th>Saving</th><th>Debt paid</th><th>Debt received</th><th>Net</th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.month}><td>{r.month}</td><td>{fmtMoney(r.income, base)}</td><td>{fmtMoney(r.expenses, base)}</td>
                      <td>{fmtMoney(r.saving, base)}</td><td>{fmtMoney(r.debt_paid, base)}</td><td>{fmtMoney(r.debt_received, base)}</td>
                      <td className={toneOf(r.net)}>{fmtMoney(r.net, base)}</td></tr>
                  ))}
                  <tr><td><strong>Total</strong></td><td><strong>{fmtMoney(totals.income, base)}</strong></td>
                    <td><strong>{fmtMoney(totals.expenses, base)}</strong></td><td><strong>{fmtMoney(totals.saving, base)}</strong></td>
                    <td><strong>{fmtMoney(totals.debt_paid, base)}</strong></td><td><strong>{fmtMoney(totals.debt_received, base)}</strong></td>
                    <td className={toneOf(totals.net)}><strong>{fmtMoney(totals.net, base)}</strong></td></tr>
                </tbody>
              </table></div>
            )}
          </div>
        </>
      )}

      {kind !== 'trading' && (
        <div className="card" style={{ marginTop: 14 }}>
          <SectionHead title="Budgets & planning summary"
            sub="Active records. Missing-rate amounts are excluded, never converted 1:1." />
          <div className="table-wrap"><table>
            <thead><tr><th>Section</th><th>Planned</th><th>Actual</th><th>Difference</th></tr></thead>
            <tbody>
              <tr><td>Budgets</td><td>{fmtMoney(budgetTotals.planned, base)}</td><td>{fmtMoney(budgetTotals.actual, base)}</td>
                <td className={toneOf(budgetTotals.actual - budgetTotals.planned)}>{fmtMoney(budgetTotals.actual - budgetTotals.planned, base)}</td></tr>
              <tr><td>Planning</td><td>{fmtMoney(planTotals.planned, base)}</td><td>{fmtMoney(planTotals.actual, base)}</td>
                <td className={toneOf(planTotals.actual - planTotals.planned)}>{fmtMoney(planTotals.actual - planTotals.planned, base)}</td></tr>
            </tbody>
          </table></div>
        </div>
      )}

      {kind !== 'finance' && (
        <>
          <div className="kpi-grid report-kpis" style={{ margin: '14px 0' }}>
            <Stat label="Closed trades" value={analytics.closedCount} />
            <Stat label="Win rate" value={fmtPct(analytics.winRate)} />
            <Stat label="Net PnL" value={fmtMoney(analytics.netPnl, base)} tone={toneOf(analytics.netPnl)} />
            <Stat label="Profit factor" value={analytics.profitFactor === Infinity ? '∞' : analytics.profitFactor.toFixed(2)} />
            <Stat label="Max drawdown" value={fmtMoney(analytics.maxDrawdown, base)} />
            <Stat label="Average RR" value={analytics.avgRR === null ? '—' : `1 : ${analytics.avgRR.toFixed(2)}`} />
          </div>
          <div className="grid grid-2">
            <MonthlyBars rows={monthlyPnl} base={base} title="Monthly PnL" />
            <BreakdownChart title="PnL by strategy" rows={analytics.byStrategy} base={base} />
          </div>
          <div className="card" style={{ marginTop: 14 }}>
            <SectionHead title="Closed trades" />
            {!tradesInRange.length && <Empty title="No closed trades in this period" />}
            {!!tradesInRange.length && (
              <div className="table-wrap"><table>
                <thead><tr><th>Instrument</th><th>Order</th><th>Result</th><th>Closed</th><th>Entry → Exit</th><th>Lot</th><th>PnL</th><th>Strategy</th></tr></thead>
                <tbody>{tradesInRange.map((t) => (
                  <tr key={t.id}><td>{t.instrument}</td><td>{orderTypeLabel(orderTypeOf(t))}</td><td>{closeResultLabel(t) || '—'}</td>
                    <td>{String(t.closed_at || '').slice(0, 10)}</td><td>{t.entry_price ?? '—'} → {t.exit_price ?? '—'}</td>
                    <td>{t.lot_size ?? '—'}</td><td className={toneOf(t.pnl)}>{fmtMoney(t.pnl, t.currency || base)}</td>
                    <td>{t.strategy || '—'}</td></tr>
                ))}</tbody>
              </table></div>
            )}
          </div>
        </>
      )}
      <p className="muted small" style={{ marginTop: 14 }}>
        Generated by FinJournal OS {APP_VERSION} ({EDITION}). Amounts converted to {base} with your dated exchange rates.
      </p>
    </div>
  );
}
