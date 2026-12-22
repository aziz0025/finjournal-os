/* FinJournal OS v13.17.2 — selected Home analytics selectors.
 *
 * Home shows a precise selection from the SAME payloads the Finance
 * Analytics tab (/finance/analytics?range=12, unfiltered) and the
 * Trading Journal analytics (/trades/analytics) already compute.
 * Nothing here invents or re-derives a figure: every value is copied
 * from those payloads, missing/null values stay null (shown as — or
 * omitted), debt stays a positive movement, and FX-missing amounts
 * stay excluded exactly as the source analytics excluded them.
 */

const asArray = (v) => (Array.isArray(v) ? v.filter((r) => r && typeof r === 'object') : []);
const numOrNull = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const firstNum = (...vals) => {
  for (const v of vals) {
    const n = numOrNull(v);
    if (n !== null) return n;
  }
  return null;
};

/**
 * Finance selection (last 12 months, unfiltered, base currency):
 * totals, top spending categories and the balance trend.
 */
export function selectFinanceHomeAnalytics(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const totals = (payload.totals && typeof payload.totals === 'object')
    ? payload.totals : {};
  const spending = asArray(payload.category_spending)
    .map((r) => ({
      name: r.name ?? r.category ?? r.category_name ?? '—',
      amount: Math.abs(firstNum(r.amount, r.value, r.total) ?? 0),
    }))
    .filter((r) => r.amount > 0)
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5);
  const balanceTrend = asArray(payload.balance_trend)
    .map((p) => ({
      date: p.date || '',
      value: firstNum(p.balance_base, p.balance, p.value),
    }))
    .filter((p) => p.value !== null);
  const debtPaid = numOrNull(totals.debt_paid);
  const debtReceived = numOrNull(totals.debt_received);
  const debtMovement = (debtPaid !== null || debtReceived !== null)
    ? Math.abs(debtPaid || 0) + Math.abs(debtReceived || 0)
    : (firstNum(totals.debt, totals.debt_movement) !== null
      ? Math.abs(firstNum(totals.debt, totals.debt_movement)) : null);
  return {
    baseCurrency: payload.base_currency || totals.base_currency || null,
    income: numOrNull(totals.income),
    expense: numOrNull(totals.expense),
    net: numOrNull(totals.net),
    saving: firstNum(totals.saving, totals.savings, totals.saving_net),
    debtMovement,
    debtPaid,
    debtReceived,
    transfersCount: numOrNull(totals.transfers_count),
    transferNet: numOrNull(totals.transfer_net),
    balance: firstNum(totals.balance_base, totals.balance, payload.total_balance_base),
    spending,
    balanceTrend,
    fxMissing: Array.isArray(payload.fx_missing_currencies)
      ? payload.fx_missing_currencies.filter(Boolean)
      : (Array.isArray(payload.fx_missing) ? payload.fx_missing.filter(Boolean) : []),
  };
}

const topGroup = (rows) => asArray(rows)
  .map((r) => ({
    name: r.name ?? r.label ?? r.strategy ?? r.instrument ?? r.session ?? '—',
    netPnl: firstNum(r.net_pnl, r.pnl, r.value, r.profit_loss),
    trades: firstNum(r.trades, r.total_trades, r.closed_trades, r.count),
    winRate: numOrNull(r.win_rate),
  }))
  .filter((r) => r.netPnl !== null)
  .sort((a, b) => Math.abs(b.netPnl) - Math.abs(a.netPnl))
  .slice(0, 3);

/**
 * Trading Journal selection (all closed trades in the journal):
 * headline quality figures plus the strongest strategy / instrument /
 * session groups exactly as tradeAnalytics grouped them.
 */
export function selectTradingHomeAnalytics(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const monthly = asArray(payload.monthly_pnl?.length
    ? payload.monthly_pnl : payload.monthly)
    .map((m) => ({
      month: m.month || '',
      netPnl: firstNum(m.net_pnl, m.pnl, m.value),
      trades: firstNum(m.trades, m.total_trades, m.closed_trades),
    }))
    .filter((m) => m.month && m.netPnl !== null);
  const best = (payload.best_trade && typeof payload.best_trade === 'object')
    ? payload.best_trade : null;
  const worst = (payload.worst_trade && typeof payload.worst_trade === 'object')
    ? payload.worst_trade : null;
  return {
    baseCurrency: payload.base_currency || null,
    closedTrades: numOrNull(payload.closed_trades),
    openTrades: numOrNull(payload.open_trades),
    pendingTrades: numOrNull(payload.pending_trades),
    wins: numOrNull(payload.wins),
    losses: numOrNull(payload.losses),
    winRate: numOrNull(payload.win_rate),
    profitFactor: numOrNull(payload.profit_factor),
    maxDrawdown: numOrNull(payload.max_drawdown),
    averageRiskReward: firstNum(payload.average_risk_reward, payload.average_rr),
    expectancy: firstNum(payload.expectancy, payload.expectancy_per_trade),
    averageWin: numOrNull(payload.average_win),
    averageLoss: numOrNull(payload.average_loss),
    grossProfit: numOrNull(payload.gross_profit),
    grossLoss: numOrNull(payload.gross_loss),
    currentStreak: numOrNull(payload.current_streak),
    longestWinStreak: numOrNull(payload.longest_win_streak),
    longestLossStreak: numOrNull(payload.longest_loss_streak),
    bestTrade: best ? {
      instrument: best.instrument || '—',
      pnlBase: firstNum(best.profit_loss_base, best.profit_loss),
      date: best.date || best.closed_at || '',
    } : null,
    worstTrade: worst ? {
      instrument: worst.instrument || '—',
      pnlBase: firstNum(worst.profit_loss_base, worst.profit_loss),
      date: worst.date || worst.closed_at || '',
    } : null,
    byStrategy: topGroup(payload.by_strategy || payload.strategy_performance),
    byInstrument: topGroup(payload.by_instrument || payload.instrument_performance),
    bySession: topGroup(payload.by_session || payload.session_performance),
    latestMonth: monthly.length ? monthly[monthly.length - 1] : null,
    fxMissing: Array.isArray(payload.fx_missing_currencies)
      ? payload.fx_missing_currencies.filter(Boolean) : [],
  };
}
