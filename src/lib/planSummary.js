/* FinJournal OS v14.17.0 — what the plan and budget cards show.
   Income, spending, saving, debt and trading are different questions:
   each gets its own planned and actual, and they are never added up. */
import { fmtMoney } from './money.js';
import { isTargetKind, planTone } from './planTone.js';

const GROUPS = [
  { id: 'spending', kind: 'expense', label: 'Spending', kinds: ['expense', 'category'] },
  { id: 'income', kind: 'income', label: 'Income', kinds: ['income'] },
  { id: 'saving', kind: 'saving', label: 'Saving and investment', kinds: ['saving', 'investment'] },
  { id: 'debt', kind: 'debt', label: 'Debt', kinds: ['debt', 'debt_repayment'] },
  { id: 'trading', kind: 'trading', label: 'Trading', kinds: ['trading'] },
  // A monthly or yearly limit already covers the single ones.
  { id: 'overall', kind: 'expense', label: 'Overall limit', kinds: ['monthly', 'yearly'] },
];
const first = (...vals) => Number(vals.find((v) => v !== undefined && v !== null) ?? 0) || 0;
const KNOWN = GROUPS.flatMap((g) => g.kinds);

/** One entry per kind of plan that exists, in a fixed order.
    rows: by_kind totals, or single plans/budgets in base currency. */
export function planGroups(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter(Boolean);
  return GROUPS.map((g) => {
    // An unknown kind is counted as spending, never lost.
    const own = list.filter((r) => g.kinds.includes(r.kind)
      || (g.id === 'spending' && !KNOWN.includes(r.kind)));
    if (!own.length) return null;
    const planned = own.reduce((s, r) => s + first(r.planned_base, r.planned,
      'planned_base' in r ? 0 : r.planned_amount), 0);
    const actual = own.reduce((s, r) => s + first(r.actual, r.actual_amount), 0);
    const tone = planTone({ kind: g.kind, planned, actual });
    const reached = isTargetKind(g.kind) && planned > 0 && actual >= planned;
    return {
      ...g, planned, actual, difference: actual - planned,
      progress: planned > 0 ? (actual / planned) * 100 : 0,
      target: isTargetKind(g.kind),
      tone: tone === 'over' ? 'neg' : reached ? 'pos' : '',
      barTone: isTargetKind(g.kind) ? (reached ? 'complete' : 'target') : undefined,
      ringTone: reached ? 'done' : undefined,
    };
  }).filter(Boolean);
}

/** One sentence under the amount. */
export function planGroupText(g, base) {
  const planned = fmtMoney(g.planned, base);
  const gap = fmtMoney(Math.abs(g.difference), base);
  if (!(g.planned > 0)) return 'No planned amount';
  if (Math.abs(g.difference) < 0.005) return `of ${planned} planned · exactly on plan`;
  if (g.kind === 'trading') {
    return g.difference > 0 ? `of ${planned} planned · ${gap} above` : `of ${planned} planned · ${gap} below`;
  }
  if (g.target) {
    return g.difference > 0 ? `of ${planned} planned · ${gap} more than the target`
      : `of ${planned} planned · ${gap} to go`;
  }
  return g.difference > 0 ? `of ${planned} planned · ${gap} over the limit`
    : `of ${planned} planned · ${gap} left`;
}

/** Single plans: how many limits are passed, how many targets reached. */
export function planCounts(items) {
  const rows = (items || []).filter((p) => p && !p.archived).map((p) => ({
    kind: p.kind, planned: first(p.planned_base), actual: first(p.actual_amount, p.actual),
  })).filter((p) => p.planned > 0);
  const targets = rows.filter((p) => isTargetKind(p.kind));
  return {
    over: rows.filter((p) => planTone(p) === 'over').length,
    targets: targets.length,
    reached: targets.filter((p) => p.actual >= p.planned).length,
  };
}
