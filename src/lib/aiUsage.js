/**
 * What is left of the AI credit (v13.21.0). Claude has no API for the
 * balance, so this is the balance the Owner entered minus the cost
 * measured since then. Tokens left = that money divided by the average
 * price per token of the answers so far; null when not known yet.
 */
export function aiCreditStatus(report) {
  const credit = report?.credit;
  if (!credit) return { remainingUsd: null, remainingTokens: null, usedPercent: null };
  const amount = Number(credit.amount_usd);
  const remainingUsd = Math.max(0, amount - Number(credit.spent_usd));
  const { cost_usd: cost, priced_tokens: tokens } = report.totals;
  return {
    remainingUsd,
    // Rounded to thousands: an estimate must not look exact.
    remainingTokens: cost > 0 && tokens > 0
      ? Math.floor(remainingUsd / (cost / tokens) / 1000) * 1000 : null,
    usedPercent: amount > 0
      ? Math.min(100, (Number(credit.spent_usd) / amount) * 100) : null,
  };
}
