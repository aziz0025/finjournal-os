import React, { useMemo } from 'react';
import { Stat, Empty, Progress, SectionHead, toneOf } from '../components/ui.jsx';
import { PageHead, FxWarning } from '../components/common.jsx';
import { CashFlowChart, TrendArea, BudgetBars } from '../components/charts.jsx';
import {
  fmtMoney, fmtSignedMoney, currentMonth, monthLabel, addMonths, monthStart, monthEnd,
  monthlyFinance, totalBalanceBase, actualForRecord, convertToBase, num,
} from '../lib/money.js';

export default function Dashboard({ ctx, go }) {
  const { data, base, rates } = ctx;
  const month = currentMonth();
  const months = useMemo(() => Array.from({ length: 6 }, (_, i) => addMonths(month, i - 5)), [month]);
  const rows = useMemo(() => monthlyFinance(data.transactions, data.transaction_types, base, rates, months),
    [data, base, rates, months]);
  const thisMonth = rows.find((r) => r.month === month) || { income: 0, expenses: 0, saving: 0, debt: 0, net: 0 };
  const balance = totalBalanceBase(data.accounts, data.transactions, data.transfers, base, rates);

  // Balance trend: cumulative net cash flow ending at today's balance.
  const trend = useMemo(() => {
    let running = balance.total - rows.reduce((s, r) => s + r.net, 0);
    return rows.map((r) => { running += r.net; return { month: r.month, value: Math.round(running * 100) / 100 }; });
  }, [rows, balance.total]);

  const budgetRows = data.budgets.filter((b) => !b.archived).slice(0, 6).map((b) => {
    const { actual } = actualForRecord(b, { transactions: data.transactions, trades: data.trades, types: data.transaction_types, base, rates });
    const planned = convertToBase(num(b.amount), b.currency || base, base, rates, b.period_start) ?? 0; // missing rate: excluded, never 1:1
    return { name: b.name, actual, planned };
  });
  const typeName = (id) => data.transaction_types.find((t) => t.id === id)?.name || '';
  const accountName = (id) => data.accounts.find((a) => a.id === id)?.name || '';

  return (
    <div>
      <PageHead title="Dashboard" sub={`${monthLabel(month)} · all totals in ${base}`} />
      <FxWarning missing={balance.missing} />
      <div className="kpi-grid">
        <Stat label={`Total balance (${base})`} value={fmtMoney(balance.total, base)} sub={`${data.accounts.filter((a) => !a.archived).length} active accounts`} tone={toneOf(balance.total)} />
        <Stat label="Income this month" value={fmtMoney(thisMonth.income, base)} tone="pos" />
        <Stat label="Expenses this month" value={fmtMoney(thisMonth.expenses, base)} tone="neg" />
        <Stat label="Saving this month" value={fmtMoney(thisMonth.saving, base)} />
        <Stat label="Debt movement" value={fmtMoney(thisMonth.debt, base)} sub={`Paid ${fmtMoney(thisMonth.debt_paid || 0, base)} · Received ${fmtMoney(thisMonth.debt_received || 0, base)}`} />
        <Stat label="Net this month" value={fmtSignedMoney(thisMonth.net, base)} tone={toneOf(thisMonth.net)} />
      </div>

      <div className="grid grid-2" style={{ marginTop: 14 }}>
        <TrendArea rows={trend} base={base} title="Balance trend" sub="Estimated balance at each month end." plannedKey="value" actualKey="value" plannedName="Balance" actualName="Balance" />
        <CashFlowChart rows={rows} base={base} title="Income vs expenses" sub="Last six months. Debt is shown as a positive movement." />
      </div>

      <div className="grid grid-2" style={{ marginTop: 14 }}>
        <div className="card">
          <SectionHead title="Recent transactions" action={<button type="button" className="btn btn-ghost btn-sm" onClick={() => go('finance')}>Open Finance</button>} />
          {!data.transactions.length && <Empty title="No transactions yet" hint="Add your first transaction in Finance." />}
          {data.transactions.slice(0, 8).map((t) => (
            <div className="list-item row" key={t.id}>
              <div style={{ flex: 1 }}>
                <strong>{typeName(t.type_id) || 'Transaction'}</strong>
                <p className="muted small">{t.occurred_on} · {accountName(t.account_id)}{t.note ? ` · ${t.note}` : ''}</p>
              </div>
              <strong className={t.direction === 'receive' ? 'pos' : 'neg'}>{fmtSignedMoney(t.amount, t.currency || base, t.direction)}</strong>
            </div>
          ))}
        </div>
        <div>
          <BudgetBars rows={budgetRows} base={base} title="Budget snapshot" />
          {!!data.budgets.length && (
            <div className="card" style={{ marginTop: 12 }}>
              {data.budgets.filter((b) => !b.archived).slice(0, 4).map((b) => {
                const { actual } = actualForRecord(b, { transactions: data.transactions, trades: data.trades, types: data.transaction_types, base, rates });
                const planned = convertToBase(num(b.amount), b.currency || base, base, rates, b.period_start) ?? 0; // missing rate: excluded, never 1:1
                return (
                  <div key={b.id} style={{ marginBottom: 12 }}>
                    <div className="row"><span style={{ flex: 1 }}>{b.name}</span>
                      <span className="muted small">{fmtMoney(actual, base)} / {fmtMoney(planned, base)}</span></div>
                    <Progress value={actual} max={planned} />
                  </div>
                );
              })}
              <p className="muted small">Period {monthStart(month)} – {monthEnd(month)} shown in Budgets.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
