/**
 * Delete-all-transactions preview (v13.6.1) — pure helpers shared by
 * the Supabase adapter (src/api.js), the dialog component and tests.
 *
 * Scope is either every account (accountId null / '' / 'all') or one
 * account. Transactions in scope are those recorded on that account.
 * Transfers are a separate table and are only deleted when the user
 * explicitly includes them (default off); with an account scope a
 * transfer is in scope when the account is either side of it, so
 * deleting it also changes the other account's balance.
 *
 * Totals are exact per currency — never converted, never mixed:
 * receive/payment sums use the stored amount magnitude with the
 * direction deciding the sign, net = receive - payment. Income and
 * Expenses totals use the stored legacy type (saving/debt movements
 * are in receive/payment but never in income/expenses).
 */

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const r8 = (v) => Math.round(num(v) * 1e8) / 1e8;
const sameId = (a, b) => a !== null && a !== undefined
  && b !== null && b !== undefined && String(a) === String(b);
const dateOf = (row) => {
  const d = String(row?.date || row?.occurred_on || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
};
const currencyOf = (row, fallback = null) => {
  const c = String(row?.currency || fallback || '').trim().toUpperCase();
  return c || '—';
};

/** null = all accounts; otherwise the account id as a string. */
export function normalizeBulkDeleteScope(accountId) {
  if (accountId === null || accountId === undefined) return null;
  const text = String(accountId).trim();
  if (!text || text.toLowerCase() === 'all') return null;
  return text;
}

export function transactionInBulkScope(tx, accountId) {
  const scope = normalizeBulkDeleteScope(accountId);
  return scope === null || sameId(tx?.account_id, scope);
}

export function transferInBulkScope(transfer, accountId) {
  const scope = normalizeBulkDeleteScope(accountId);
  return scope === null
    || sameId(transfer?.from_account_id, scope)
    || sameId(transfer?.to_account_id, scope);
}

function dateRange(rows) {
  let min = null;
  let max = null;
  for (const row of rows) {
    const d = dateOf(row);
    if (!d) continue;
    if (min === null || d < min) min = d;
    if (max === null || d > max) max = d;
  }
  return { date_min: min, date_max: max };
}

const TYPE_BUCKETS = {
  income: 'income', expense: 'expense', expenses: 'expense',
  saving: 'saving', debt: 'debt',
};

function transactionTotals(rows) {
  const byCurrency = new Map();
  for (const tx of rows) {
    const currency = currencyOf(tx);
    if (!byCurrency.has(currency)) {
      byCurrency.set(currency, {
        currency, count: 0, receive: 0, payment: 0, net: 0,
        income: 0, expense: 0, saving: 0, debt: 0, other: 0,
      });
    }
    const bucket = byCurrency.get(currency);
    const amount = Math.abs(num(tx.amount));
    bucket.count += 1;
    if (tx.direction === 'receive') bucket.receive += amount;
    else bucket.payment += amount;
    const typeBucket = TYPE_BUCKETS[String(tx.type || tx.type_key || '').trim().toLowerCase()]
      || 'other';
    bucket[typeBucket] += amount;
  }
  return [...byCurrency.values()]
    .sort((a, b) => a.currency.localeCompare(b.currency))
    .map((b) => ({
      ...b,
      receive: r8(b.receive), payment: r8(b.payment),
      net: r8(b.receive - b.payment),
      income: r8(b.income), expense: r8(b.expense),
      saving: r8(b.saving), debt: r8(b.debt), other: r8(b.other),
    }));
}

function transferTotals(rows, accountsById) {
  const sent = new Map();
  const received = new Map();
  const fees = new Map();
  const add = (map, currency, amount) => {
    map.set(currency, (map.get(currency) || 0) + amount);
  };
  for (const t of rows) {
    const fromCurrency = currencyOf(
      { currency: t.from_currency },
      accountsById.get(String(t.from_account_id))?.currency,
    );
    const toCurrency = currencyOf(
      { currency: t.to_currency },
      accountsById.get(String(t.to_account_id))?.currency,
    );
    add(sent, fromCurrency, Math.abs(num(t.amount)));
    add(fees, fromCurrency, Math.abs(num(t.fee)));
    // to_amount is null for same-currency transfers: received = sent.
    add(received, toCurrency, Math.abs(num(t.to_amount ?? t.amount)));
  }
  const list = (map) => [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, amount]) => ({ currency, amount: r8(amount) }));
  return {
    sent_by_currency: list(sent),
    received_by_currency: list(received),
    fees_by_currency: list(fees).filter((f) => f.amount !== 0),
  };
}

/**
 * Exact preview of a bulk delete. `transactions` / `transfers` must
 * already be only the signed-in user's rows (the adapter loads them
 * with user_id + RLS); this function only applies the scope.
 * `planLinks` (optional) counts Planning links that point at scoped
 * transactions — the plans stay, the links go with the transactions.
 */
export function bulkDeletePreview({
  transactions = [], transfers = [], accounts = [], planLinks = [],
  accountId = null, includeTransfers = false,
} = {}) {
  const scope = normalizeBulkDeleteScope(accountId);
  const scopedTx = (transactions || []).filter((tx) => transactionInBulkScope(tx, scope));
  const scopedTransfers = (transfers || []).filter((t) => transferInBulkScope(t, scope));
  const accountsById = new Map((accounts || []).map((a) => [String(a.id), a]));
  const scopedTxIds = new Set(scopedTx.map((tx) => String(tx.id)));
  const goalIds = new Set(scopedTx.filter((tx) => tx.goal_id).map((tx) => String(tx.goal_id)));
  const debtIds = new Set(scopedTx.filter((tx) => tx.debt_id).map((tx) => String(tx.debt_id)));
  const otherAccountIds = scope === null ? [] : [...new Set(scopedTransfers
    .flatMap((t) => [t.from_account_id, t.to_account_id])
    .filter((id) => id !== null && id !== undefined && !sameId(id, scope))
    .map(String))];
  const include = includeTransfers === true;
  return {
    account_id: scope,
    include_transfers: include,
    transactions: {
      count: scopedTx.length,
      ...dateRange(scopedTx),
      by_currency: transactionTotals(scopedTx),
      goal_linked_count: scopedTx.filter((tx) => tx.goal_id).length,
      goal_count: goalIds.size,
      debt_linked_count: scopedTx.filter((tx) => tx.debt_id).length,
      debt_count: debtIds.size,
      debt_opening_count: scopedTx
        .filter((tx) => tx.debt_id && tx.debt_event === 'opening').length,
      planning_link_count: (planLinks || [])
        .filter((link) => scopedTxIds.has(String(link.transaction_id))).length,
    },
    transfers: {
      // Count in scope is always shown separately, included or not.
      count: scopedTransfers.length,
      included: include,
      ...dateRange(scopedTransfers),
      ...transferTotals(scopedTransfers, accountsById),
      other_account_ids: otherAccountIds,
    },
    total_to_delete: scopedTx.length + (include ? scopedTransfers.length : 0),
  };
}

/**
 * The delete request carries the counts the user saw in the preview;
 * the adapter recomputes and refuses when they no longer match, so
 * nothing is deleted that was not in the preview the user confirmed.
 */
export function bulkDeleteCountsMatch(preview, expected) {
  if (!preview || !expected) return false;
  const tx = Number(expected.transaction_count);
  const tr = Number(expected.transfer_count);
  if (!Number.isInteger(tx) || tx < 0 || !Number.isInteger(tr) || tr < 0) return false;
  return preview.transactions.count === tx
    && (preview.include_transfers ? preview.transfers.count : 0) === tr;
}
