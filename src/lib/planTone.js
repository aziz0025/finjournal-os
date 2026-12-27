/* What "more than planned" means (v14.16.0): good for income, saving
   and the like, bad for spending. Shared by the charts, the plan and
   budget cards and their tables, so no two of them disagree. */
const TARGET_KINDS = ['income', 'saving', 'investment', 'debt', 'debt_repayment'];
const SPENDING_KINDS = ['expense', 'category', 'monthly', 'yearly'];
export const isTargetKind = (kind) => TARGET_KINDS.includes(kind);

/** Chart colour key of the actual bar. Trading is neither. */
export function planTone(row) {
  if (!row || !(row.planned > 0) || !(row.actual > row.planned)) return 'actual';
  if (isTargetKind(row.kind)) return 'pos';
  return row.kind === 'trading' ? 'actual' : 'over';
}
/** Text tone of actual − planned. */
export function gapTone(kind, difference) {
  const d = Number(difference) || 0;
  if (!d) return '';
  return (d > 0) === !SPENDING_KINDS.includes(kind) ? 'pos' : 'neg';
}
/** Progress bar tone: a target fills up, it is never "nearly too much". */
export const targetBarTone = (kind, percent) => (isTargetKind(kind)
  ? (percent >= 100 ? 'complete' : 'target') : undefined);
