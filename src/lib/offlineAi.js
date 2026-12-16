/* Offline AI assistant (v11.1): answers from a summary of the user's own
   data, computed locally. No network, no API key. Honours a requested
   list format. The optional Edge Function / user API key path lives in
   the AI view and is only used when configured. */
import { fmtMoney, fmtPct } from './money.js';

export function offlineAnswer(question, summary) {
  const q = String(question || '').toLowerCase();
  const base = summary.base_currency || 'EUR';
  const m = summary.latest_month || {};
  const t = summary.trading || {};
  const wantsList = /\blist\b|bullet|one by one|each on/.test(q);
  const lines = [];
  const add = (label, value) => lines.push(wantsList ? `- ${label}: ${value}` : `${label}: ${value}.`);

  if (/trad|win|pnl|profit|drawdown|strategy/.test(q)) {
    add('Closed trades', t.closed ?? 0);
    add('Win rate', fmtPct(t.win_rate || 0));
    add('Net PnL', fmtMoney(t.net_pnl || 0, base));
    add('Profit factor', t.profit_factor == null ? '—' : Number(t.profit_factor).toFixed(2));
    add('Max drawdown', fmtMoney(t.max_drawdown || 0, base));
    if (t.by_strategy?.length) {
      add('Best strategy', `${t.by_strategy[0].name} (${fmtMoney(t.by_strategy[0].net_pnl, base)})`);
    }
  } else if (/budget|goal|debt|saving|save/.test(q)) {
    add('Active budgets', summary.budgets ?? 0);
    add('Saving this month', fmtMoney(m.saving || 0, base));
    add('Debt movement this month', fmtMoney(Math.abs(m.debt || 0), base));
    for (const g of summary.goals || []) add(`Goal “${g.name}”`, fmtMoney(g.target || 0, g.currency || base));
    if (!summary.goals?.length) add('Goals', 'none yet');
  } else {
    add('Income (latest month)', fmtMoney(m.income || 0, base));
    add('Expenses (latest month)', fmtMoney(m.expenses || 0, base));
    add('Saving (latest month)', fmtMoney(m.saving || 0, base));
    add('Debt movement (latest month)', fmtMoney(Math.abs(m.debt || 0), base));
    add('Net (latest month)', fmtMoney(m.net || 0, base));
    add('Accounts', summary.accounts ?? 0);
    add('Transactions recorded', summary.transactions ?? 0);
  }
  const intro = 'Here is what your own data shows (offline summary — nothing was sent anywhere):';
  return wantsList ? `${intro}\n${lines.join('\n')}` : `${intro} ${lines.join(' ')}`;
}
