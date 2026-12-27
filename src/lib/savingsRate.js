/* FinJournal OS v14.18.0 — share of a month's income that is left after
   expenses, the same figure as "Savings rate" in the monthly table. */
const num = (v) => { const n = Number(v ?? 0); return Number.isFinite(n) ? n : 0; };

/** rows: [{month, income, expense}] → rate in percent, null without income. */
export function savingsRates(rows) {
  const months = (rows || []).filter(Boolean).map((r) => {
    const income = Math.abs(num(r.income)); const expense = Math.abs(num(r.expense));
    return {
      month: r.month, income, expense, left: income - expense,
      rate: income > 0 ? ((income - expense) / income) * 100 : null,
    };
  });
  // Over the whole time: a small month must not weigh like a big one.
  const income = months.reduce((s, r) => s + r.income, 0);
  const left = months.reduce((s, r) => s + r.left, 0);
  return { months, average: income > 0 ? (left / income) * 100 : null };
}
