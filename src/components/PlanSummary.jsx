/* FinJournal OS v14.17.0 — summary cards of Planning and Budgets:
   one card per kind of plan, never one sum of income and spending. */
import React from 'react';
import { Progress, Stat } from './ui.jsx';
import { ProgressRing } from './progressRing.jsx';
import { fmtMoney } from '../utils.js';
import { planCounts, planGroupText } from '../lib/planSummary.js';

export function PlanSummary({ groups, items, base }) {
  const { over, targets, reached } = planCounts(items);
  return (
    <div className="kpi-grid kpi-cards plan-summary">
      {groups.map((g) => (
        <div className="card stat kpi-card kpi-ring-card" key={g.id}>
          <div className="kpi-ring-text">
            <p className="stat-label">{g.label}</p>
            <p className={`stat-value kpi-value-wrap ${g.tone}`}>{fmtMoney(g.actual, base)}</p>
            <p className="muted small stat-sub">{planGroupText(g, base)}</p>
            <Progress value={g.progress} max={100} tone={g.barTone} label={g.label} />
          </div>
          <div className="kpi-ring-side">
            <ProgressRing percent={g.progress} size={74} tone={g.ringTone}
              color={g.target && !g.ringTone ? '#00cdc6' : undefined} sub="of plan" />
          </div>
        </div>
      ))}
      <Stat label="Over the limit" value={over} tone={over ? 'neg' : 'pos'}
        sub={targets ? `${reached} of ${targets} targets reached` : over ? 'Spending above its plan' : 'Everything within its limit'} />
    </div>
  );
}

/** Compact rows for the Home cards. */
export function PlanRows({ groups, base }) {
  return (
    <div className="plan-rows">
      {groups.map((g) => (
        <div key={g.id}>
          <p className="plan-rows-head"><span>{g.label}</span>
            <strong className={g.tone}>{fmtMoney(g.actual, base)}</strong></p>
          <Progress value={g.progress} max={100} tone={g.barTone} label={g.label} />
          <p className="muted small">{planGroupText(g, base)}</p>
        </div>
      ))}
    </div>
  );
}
