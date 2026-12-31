/* =====================================================================
 * FinJournal OS — unified Finance top filter (v13.7.5).
 *
 * ONE filter drives every Finance tab and the KPI cards:
 *   Period (month, ''/null = All time) + Type + Subtype + Category +
 *   Account, each multi-select. Nothing selected in a dimension means
 *   NO filtering on that dimension (the long-standing default).
 *
 * Calculation rule (v13.7.5, also README "Upgrade to v13.7.5"):
 *   When ANY top filter is active, every amount displayed in Finance
 *   is calculated ONLY from the transactions + transfers remaining
 *   after that filter. Overall balances, opening balances, true goal
 *   progress, true debt remaining and unfiltered history are never
 *   mixed into a filtered Finance figure. When NO filter is active,
 *   Finance amounts are the overall amounts and each account's
 *   opening balance is included as an entry, labelled as included.
 *   Settings that are not calculations (a budget's planned amount, a
 *   goal's target) may still be shown beside a filtered actual /
 *   contribution, with progress/remaining explicitly labelled
 *   filtered. Master lists for forms/pickers and non-Finance views
 *   (Dashboard, Reports) keep their overall figures under explicit
 *   overall_* fields; Finance displays never read those when filtered.
 *
 * Transactions
 *   A transaction is in the filtered set only if it matches EVERY
 *   selected dimension: its month, its effective type (subtype parent
 *   wins over type_id), its subtype, its category (a selected category
 *   also matches its descendant categories), and its account.
 *
 * Transfers
 *   A transfer is included when: its month matches; its category
 *   matches (selected category or a descendant of it; an uncategorized
 *   transfer never matches a category filter); and, when accounts are
 *   selected, EITHER side (From or To) is selected. Type/Subtype gate:
 *   transfers belong to Transfer -> Internal Transfer, so they are
 *   included only when no Type filter is selected or Transfer is among
 *   the selected types, AND no Subtype filter is selected or Internal
 *   Transfer is among the selected subtypes. Selecting only other
 *   types/subtypes therefore excludes every transfer.
 *   Transfers are NEVER income or expenses and never enter the
 *   Income/Expenses/Net/Saving/Debt totals (no double counting).
 *   They DO enter account net movement, the filtered total,
 *   Received/Paid, direction totals, Types, Calendar and Analytics
 *   movement, side-aware: with an account filter, only the selected
 *   side(s) contribute (To side = receive, From side = payment
 *   including fee); with no account filter both sides contribute, so
 *   net is just the fee / FX difference.
 *
 * Accounts tab / Total balance KPI
 *   With an account filter only the selected accounts are listed.
 *   Filtered: each card's main amount is that account's filtered net
 *   movement (filtered transactions + its side of filtered transfers,
 *   opening excluded) and Total balance is the sum of the listed
 *   cards' filtered net movements. Example: Dec 2024, VR Bank + Cash,
 *   income 1062.16, expenses 20.99, one 500 transfer VR -> Cash gives
 *   VR Bank 541.17, Cash 500.00, total 1041.17 — never the overall
 *   -4.50 / 925.50 / 921.00. Unfiltered: each card is the overall
 *   balance (opening entry included and labelled) and the total is
 *   the sum of overall balances.
 *
 * Types tab
 *   Counts and totals per type/subtype/direction come from the
 *   filtered transactions, plus Transfer / Internal Transfer from the
 *   filtered transfers when transfers are included (see gate above).
 *   The type manager below the totals still lists every type, because
 *   it edits the structure itself, not the filtered view.
 *
 * Budgets tab (inside Finance)
 *   Visibility: period overlap + scope match (unscoped budgets show
 *   under any selection; kind implies its type). Filtered actual,
 *   filtered progress and filtered remaining-vs-planned are computed
 *   from the filtered transactions only (intersected with the
 *   budget's own period/scope). Trading-budget PnL is not a
 *   transaction/transfer, so while any filter is active its Finance
 *   filtered actual is 0 and labelled excluded; unfiltered it keeps
 *   its overall trade-PnL actual. Planned stays as set.
 *
 * Goals tab
 *   Visibility: Saving type/subtype gate (+ account_id if ever set).
 *   Filtered: the main amount is the filtered contribution (linked
 *   Saving transactions in the filtered set, payment +, receive -),
 *   with filtered progress/remaining against the target setting; the
 *   true saved-so-far/progress are not shown. Unfiltered: overall
 *   saved-so-far, target, progress and remaining.
 *
 * Debts tab
 *   Visibility: account + Debt type/subtype gate (record-only debts
 *   always show). Filtered: only filtered received / paid / net from
 *   linked Debt transactions in the filtered set are shown — no true
 *   amount, paid, remaining or progress. Unfiltered: overall amount,
 *   paid, remaining and progress.
 *
 * Calendar tab
 *   The calendar displays one month: the selected period month, or
 *   the current month when All time (navigation default, labelled).
 *   Within that month only filtered transactions/transfers appear;
 *   day net movement includes transfer sides. The cash-flow chart
 *   follows the top filter exactly: the selected month alone, or
 *   every month containing filtered entries when All time.
 *
 * Analytics tab (range added v13.10.0)
 *   The range selector (6/12/24 months, All time, or a Custom
 *   inclusive From/To) ALWAYS applies and intersects the top
 *   filter: every chart/total/trend comes from entries inside
 *   both. Filtered: that intersection alone, the trend is the
 *   cumulative filtered net movement starting at 0 (opening and
 *   overall balances excluded), and the balance card is the
 *   filtered total. Unfiltered: totals are inside the range,
 *   while Current balance and the balance trend are the overall
 *   balances (opening included, trend cutoff capped at the
 *   range end).
 *
 * KPI cards
 *   Income / Expenses / Net / Saving / Debt come from the filtered
 *   transactions; Received / Paid and Total balance also include the
 *   filtered transfer sides, so Received - Paid reconciles with the
 *   filtered total (opening excluded). Unfiltered, Total balance is
 *   the overall total including opening balances.
 *
 * FX: base amounts use the caller's FxContext (dated rate on or before
 * the entry date, through base only). Entries with no applicable rate
 * are excluded from base totals and counted as fx_excluded, never 1:1.
 * ===================================================================== */

import { roundMoney } from './roundMoney.js';
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const r2 = (v) => {
  const rounded = Math.round((Number(v) + Number.EPSILON * Math.sign(Number(v))) * 100) / 100;
  return rounded === 0 ? 0 : rounded;
};
export const sameFinanceId = (a, b) => a !== null && a !== undefined
  && b !== null && b !== undefined && String(a) === String(b);

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const idList = (value) => {
  const raw = Array.isArray(value) ? value
    : (value === null || value === undefined || value === '' ? [] : String(value).split(','));
  return [...new Set(raw.map((v) => String(v).trim()).filter(Boolean))];
};

/** Normalise any filter-shaped input to the canonical filter object. */
export function normalizeFinanceFilter(input = {}) {
  const month = typeof input.month === 'string' && MONTH_RE.test(input.month.trim())
    ? input.month.trim() : null;
  return {
    month,
    typeIds: idList(input.typeIds ?? input.type_ids),
    subtypeIds: idList(input.subtypeIds ?? input.subtype_ids),
    categoryIds: idList(input.categoryIds ?? input.category_ids),
    accountIds: idList(input.accountIds ?? input.account_ids),
  };
}

/** Parse the filter from a URLSearchParams-like object (`.get(name)`). */
export function financeFilterFromQuery(query, parseIds = idList) {
  const get = (name) => (query && typeof query.get === 'function' ? query.get(name) : null);
  return normalizeFinanceFilter({
    month: get('month') || null,
    typeIds: parseIds(get('type_ids')),
    subtypeIds: parseIds(get('subtype_ids')),
    categoryIds: parseIds(get('category_ids')),
    accountIds: parseIds(get('account_ids')),
  });
}

export function isFinanceFilterActive(filter) {
  const f = normalizeFinanceFilter(filter);
  return Boolean(f.month || f.typeIds.length || f.subtypeIds.length
    || f.categoryIds.length || f.accountIds.length);
}

export const financeCalculationScope = (filter) => (
  isFinanceFilterActive(filter) ? 'filtered' : 'overall');

export function financeFilterCount(filter) {
  const f = normalizeFinanceFilter(filter);
  return (f.month ? 1 : 0) + f.typeIds.length + f.subtypeIds.length
    + f.categoryIds.length + f.accountIds.length;
}

const keyOf = (row) => String(row?.key || row?.slug || row?.system_key || '')
  .trim().toLowerCase().replace(/-/g, '_');
const LEGACY_TO_KEY = {
  income: 'income', expense: 'expenses', expenses: 'expenses',
  saving: 'saving', savings: 'saving', debt: 'debt', transfer: 'transfer',
};

/**
 * Index a hierarchy ({types, subtypes, categories} arrays and/or the
 * *ById Maps the adapter already builds) for filter matching.
 */
export function financeHierarchyIndex(hierarchy = {}) {
  const types = hierarchy.types || [];
  const subtypes = hierarchy.subtypes || [];
  const categories = hierarchy.categories || [];
  const byId = (rows, provided) => (provided instanceof Map
    ? provided : new Map(rows.map((r) => [String(r.id), r])));
  const typesById = byId(types, hierarchy.typesById);
  const subtypesById = byId(subtypes, hierarchy.subtypesById);
  const categoriesById = byId(categories, hierarchy.categoriesById);
  const typeByKey = new Map();
  for (const t of typesById.values()) if (keyOf(t)) typeByKey.set(keyOf(t), t);
  const subtypeByKey = new Map();
  for (const s of subtypesById.values()) if (keyOf(s)) subtypeByKey.set(keyOf(s), s);
  const transferType = typeByKey.get('transfer') || null;
  const internalSubtypes = [...subtypesById.values()].filter((s) => (
    (transferType && sameFinanceId(s.type_id, transferType.id))
    || keyOf(s) === 'internal_transfer'));
  return {
    types: [...typesById.values()],
    subtypes: [...subtypesById.values()],
    categories: [...categoriesById.values()],
    typesById, subtypesById, categoriesById, typeByKey, subtypeByKey,
    transferType,
    internalSubtypes,
    internalSubtype: internalSubtypes.find((s) => keyOf(s) === 'internal_transfer')
      || internalSubtypes[0] || null,
  };
}

/** Effective type row of a transaction (subtype parent wins). */
export function effectiveFinanceType(tx, index) {
  const subtype = tx?.subtype_id != null
    ? index.subtypesById.get(String(tx.subtype_id)) : null;
  if (subtype && subtype.type_id != null) {
    const parent = index.typesById.get(String(subtype.type_id));
    if (parent) return parent;
  }
  if (tx?.type_id != null) {
    const type = index.typesById.get(String(tx.type_id));
    if (type) return type;
  }
  const legacyKey = LEGACY_TO_KEY[String(tx?.type || '').trim().toLowerCase()];
  return legacyKey ? index.typeByKey.get(legacyKey) || null : null;
}

export function financeTxKind(tx, index) {
  const type = effectiveFinanceType(tx, index);
  if (type && keyOf(type)) return keyOf(type);
  return LEGACY_TO_KEY[String(tx?.type || '').trim().toLowerCase()] || 'custom';
}

/** Selected category ids plus every descendant category id. */
export function categoryWithDescendants(categoryIds, index) {
  const ids = new Set(idList(categoryIds));
  let changed = true;
  while (changed) {
    changed = false;
    for (const category of index.categories) {
      if (category.parent_id != null && ids.has(String(category.parent_id))
        && !ids.has(String(category.id))) {
        ids.add(String(category.id));
        changed = true;
      }
    }
  }
  return ids;
}

const categoryMatches = (categoryId, filter, index) => {
  if (!filter.categoryIds.length) return true;
  if (categoryId === null || categoryId === undefined) return false;
  return categoryWithDescendants(filter.categoryIds, index).has(String(categoryId));
};

const monthMatches = (date, filter) => !filter.month
  || String(date || '').slice(0, 7) === filter.month;

export function transactionMatchesFinanceFilter(tx, filterInput, index) {
  const filter = normalizeFinanceFilter(filterInput);
  if (!monthMatches(tx?.date, filter)) return false;
  if (filter.typeIds.length) {
    const type = effectiveFinanceType(tx, index);
    if (!type || !filter.typeIds.some((id) => sameFinanceId(type.id, id))) return false;
  }
  if (filter.subtypeIds.length
    && !filter.subtypeIds.some((id) => sameFinanceId(tx?.subtype_id, id))) return false;
  if (!categoryMatches(tx?.category_id, filter, index)) return false;
  if (filter.accountIds.length
    && !filter.accountIds.some((id) => sameFinanceId(tx?.account_id, id))) return false;
  return true;
}

export function transferMatchesFinanceFilter(transfer, filterInput, index) {
  const filter = normalizeFinanceFilter(filterInput);
  if (!monthMatches(transfer?.date, filter)) return false;
  // Type/Subtype gate: transfers are Transfer -> Internal Transfer.
  if (filter.typeIds.length && index.transferType
    && !filter.typeIds.some((id) => sameFinanceId(index.transferType.id, id))) return false;
  if (filter.subtypeIds.length && index.internalSubtypes.length
    && !filter.subtypeIds.some((id) => index.internalSubtypes
      .some((s) => sameFinanceId(s.id, id)))) return false;
  if (!categoryMatches(transfer?.category_id, filter, index)) return false;
  if (filter.accountIds.length
    && !filter.accountIds.some((id) => sameFinanceId(transfer?.from_account_id, id)
      || sameFinanceId(transfer?.to_account_id, id))) return false;
  return true;
}

export const filterFinanceTransactions = (rows, filter, index) => (rows || [])
  .filter((tx) => transactionMatchesFinanceFilter(tx, filter, index));
export const filterFinanceTransfers = (rows, filter, index) => (rows || [])
  .filter((t) => transferMatchesFinanceFilter(t, filter, index));

export const accountMatchesFinanceFilter = (account, filterInput) => {
  const filter = normalizeFinanceFilter(filterInput);
  return !filter.accountIds.length
    || filter.accountIds.some((id) => sameFinanceId(account?.id, id));
};

/* ---------------- budgets / goals / debts visibility ---------------- */

export function financeMonthBounds(month) {
  if (!MONTH_RE.test(String(month || ''))) return null;
  const [year, mon] = month.split('-').map(Number);
  const end = new Date(Date.UTC(year, mon, 0)).toISOString().slice(0, 10);
  return { start: `${month}-01`, end };
}

/** Budget/plan period bounds (mirrors compute.js periodBounds). */
export function financePeriodBounds(item, today) {
  const periodType = item?.period_type || 'month';
  if (periodType === 'custom' && item?.start_date) {
    return { start: item.start_date, end: item.end_date || item.start_date };
  }
  if (periodType === 'year') {
    const year = num(item?.year) || Number(String(item?.month || today || '').slice(0, 4));
    return { start: `${year}-01-01`, end: `${year}-12-31` };
  }
  const month = MONTH_RE.test(String(item?.month || ''))
    ? item.month : String(today || '').slice(0, 7);
  return financeMonthBounds(month) || { start: month, end: month };
}

const BUDGET_KIND_TYPE_KEY = {
  expense: 'expenses', category: 'expenses', monthly: 'expenses', yearly: 'expenses',
  income: 'income', saving: 'saving', debt_repayment: 'debt',
};

const categoryScopeMatches = (scopedCategoryId, filter, index) => {
  if (!filter.categoryIds.length || scopedCategoryId == null) return true;
  // Related either way: the budget category is selected, sits under a
  // selected category, or contains a selected category.
  if (categoryWithDescendants(filter.categoryIds, index).has(String(scopedCategoryId))) {
    return true;
  }
  return categoryWithDescendants([scopedCategoryId], index)
    .size > 0 && filter.categoryIds.some((id) => categoryWithDescendants(
      [scopedCategoryId], index).has(String(id)));
};

export function budgetMatchesFinanceFilter(budget, filterInput, index, today) {
  const filter = normalizeFinanceFilter(filterInput);
  if (filter.month) {
    const bounds = financePeriodBounds(budget, today);
    const selected = financeMonthBounds(filter.month);
    if (!(bounds.start <= selected.end && bounds.end >= selected.start)) return false;
  }
  if (filter.accountIds.length && budget?.account_id != null
    && !filter.accountIds.some((id) => sameFinanceId(budget.account_id, id))) return false;
  if (!categoryScopeMatches(budget?.category_id, filter, index)) return false;
  if (filter.typeIds.length) {
    if (budget?.type_id != null
      && !filter.typeIds.some((id) => sameFinanceId(budget.type_id, id))) return false;
    const implied = index.typeByKey.get(BUDGET_KIND_TYPE_KEY[budget?.kind] || '');
    if (implied && !filter.typeIds.some((id) => sameFinanceId(implied.id, id))) return false;
  }
  if (filter.subtypeIds.length && budget?.subtype_id != null
    && !filter.subtypeIds.some((id) => sameFinanceId(budget.subtype_id, id))) return false;
  return true;
}

export function goalMatchesFinanceFilter(goal, filterInput, index) {
  const filter = normalizeFinanceFilter(filterInput);
  if (filter.accountIds.length && goal?.account_id != null
    && !filter.accountIds.some((id) => sameFinanceId(goal.account_id, id))) return false;
  const savingType = index.typeByKey.get('saving');
  if (filter.typeIds.length && savingType
    && !filter.typeIds.some((id) => sameFinanceId(savingType.id, id))) return false;
  if (filter.subtypeIds.length && savingType) {
    const savingSubtypeIds = index.subtypes
      .filter((s) => sameFinanceId(s.type_id, savingType.id)).map((s) => String(s.id));
    if (!filter.subtypeIds.some((id) => savingSubtypeIds.includes(String(id)))) return false;
  }
  return true;
}

export function debtMatchesFinanceFilter(debt, filterInput, index) {
  const filter = normalizeFinanceFilter(filterInput);
  if (filter.accountIds.length && debt?.account_id != null
    && !filter.accountIds.some((id) => sameFinanceId(debt.account_id, id))) return false;
  const debtType = index.typeByKey.get('debt');
  if (filter.typeIds.length && debtType
    && !filter.typeIds.some((id) => sameFinanceId(debtType.id, id))) return false;
  if (filter.subtypeIds.length) {
    const key = debt?.direction === 'owed_to_me' ? 'debt_owed_to_me' : 'debt_i_owe';
    const subtype = index.subtypeByKey.get(key);
    if (subtype && !filter.subtypeIds.some((id) => sameFinanceId(subtype.id, id))) {
      return false;
    }
  }
  return true;
}

/* ---------------- transfer side amounts / movement ---------------- */

const accountCurrency = (accountsById, id, fallback) => accountsById
  ?.get(String(id))?.currency || fallback || null;

/**
 * The two sides of a transfer. With an account filter only selected
 * sides are returned (the other side is null); with no account filter
 * both sides are returned. Receive = to_amount (or amount), payment =
 * amount + fee, each in its own account currency.
 */
export function transferSideAmounts(transfer, filterInput, accountsById) {
  const filter = normalizeFinanceFilter(filterInput);
  const sideSelected = (accountId) => !filter.accountIds.length
    || filter.accountIds.some((id) => sameFinanceId(accountId, id));
  // A trading account outside the total balance is not the user's money
  // here, so its side is left out (v14.25.0).
  const fromSelected = transfer?.from_in_total !== false && sideSelected(transfer?.from_account_id);
  const toSelected = transfer?.to_in_total !== false && sideSelected(transfer?.to_account_id);
  return {
    fromSelected,
    toSelected,
    receive: toSelected ? {
      amount: num(transfer?.to_amount ?? transfer?.amount),
      currency: accountCurrency(accountsById, transfer?.to_account_id, transfer?.to_currency),
    } : null,
    payment: fromSelected ? {
      amount: num(transfer?.amount) + num(transfer?.fee),
      currency: accountCurrency(accountsById, transfer?.from_account_id, transfer?.from_currency),
    } : null,
  };
}

/** Base-currency transfer movement over already-filtered transfers. */
export function transferBaseMovement(transfers, filter, accountsById, fx) {
  let receive = 0;
  let payment = 0;
  let excluded = 0;
  const excludedCurrencies = new Set();
  for (const transfer of transfers || []) {
    const sides = transferSideAmounts(transfer, filter, accountsById);
    for (const [side, add] of [[sides.receive, (v) => { receive += v; }],
      [sides.payment, (v) => { payment += v; }]]) {
      if (!side) continue;
      const base = fx?.toBaseOrNone(side.amount, side.currency, transfer.date);
      if (base === null || base === undefined) {
        excluded += 1;
        if (side.currency) excludedCurrencies.add(side.currency);
        fx?.recordExcluded?.(side.currency, side.amount, true);
      } else add(base);
    }
  }
  return {
    count: (transfers || []).length,
    receive: r2(receive), payment: r2(payment),
    net: r2(receive - payment), gross: r2(receive + payment),
    fx_excluded_count: excluded,
    fx_excluded_currencies: [...excludedCurrencies].sort(),
  };
}

/** Received/paid over filtered transactions (transfers excluded). */
export function receivedPaidTotals(transactions, fx) {
  let received = 0;
  let paid = 0;
  let excluded = 0;
  const excludedCurrencies = new Set();
  for (const tx of transactions || []) {
    const base = fx?.toBaseOrNone(num(tx.amount), tx.currency, tx.date);
    if (base === null || base === undefined) {
      excluded += 1;
      if (tx.currency) excludedCurrencies.add(tx.currency);
      fx?.recordExcluded?.(tx.currency, tx.amount, true);
      continue;
    }
    if (tx.direction === 'receive') received += base;
    else paid += base;
  }
  return {
    received: r2(received), paid: r2(paid), net: r2(received - paid),
    count: (transactions || []).length, fx_excluded_count: excluded,
    fx_excluded_currencies: [...excludedCurrencies].sort(),
  };
}

/**
 * Received/paid over the filtered entries: transactions (all
 * directions) plus the selected sides of the filtered transfers.
 * Received - Paid is the filtered net movement and reconciles with
 * the sum of the listed account cards / filtered total.
 */
export function entryReceivedPaidTotals(transactions, transfers, filter, accountsById, fx) {
  const txTotals = receivedPaidTotals(transactions, fx);
  const transferTotals = transferBaseMovement(transfers, filter, accountsById, fx);
  return {
    received: r2(txTotals.received + transferTotals.receive),
    paid: r2(txTotals.paid + transferTotals.payment),
    net: r2(txTotals.net + transferTotals.net),
    transactions_received: txTotals.received,
    transactions_paid: txTotals.paid,
    transactions_net: txTotals.net,
    transfer_receive: transferTotals.receive,
    transfer_payment: transferTotals.payment,
    transfer_net: transferTotals.net,
    count: txTotals.count + transferTotals.count,
    transactions_count: txTotals.count,
    transfers_count: transferTotals.count,
    fx_excluded_count: txTotals.fx_excluded_count + transferTotals.fx_excluded_count,
    fx_excluded_currencies: [...new Set([
      ...(txTotals.fx_excluded_currencies || []),
      ...(transferTotals.fx_excluded_currencies || []),
    ])].sort(),
  };
}

/** By-direction totals incl. selected transfer sides. */
export function directionTotalsWithTransfers(transactions, transfers, filter, accountsById, fx) {
  const rows = {
    receive: breakdownRow('Receive', { direction: 'receive' }),
    payment: breakdownRow('Payment', { direction: 'payment' }),
  };
  for (const tx of transactions || []) {
    const row = rows[tx.direction === 'receive' ? 'receive' : 'payment'];
    const base = fx?.toBaseOrNone(num(tx.amount), tx.currency, tx.date);
    if (base === null || base === undefined) {
      row.fx_excluded_count += 1;
      fx?.recordExcluded?.(tx.currency, tx.amount, true);
      continue;
    }
    row[row.direction] += base;
    row.net += row.direction === 'receive' ? base : -base;
    row.count += 1;
    row.transactions_count += 1;
  }
  for (const transfer of transfers || []) {
    const sides = transferSideAmounts(transfer, filter, accountsById);
    for (const [side, direction] of [[sides.receive, 'receive'], [sides.payment, 'payment']]) {
      if (!side) continue;
      const row = rows[direction];
      const base = fx?.toBaseOrNone(side.amount, side.currency, transfer.date);
      if (base === null || base === undefined) {
        row.fx_excluded_count += 1;
        fx?.recordExcluded?.(side.currency, side.amount, true);
        continue;
      }
      row[direction] += base;
      row.net += direction === 'receive' ? base : -base;
      row.count += 1;
      row.transfers_count += 1;
    }
  }
  return Object.values(rows).map((row) => ({
    ...row,
    receive: r2(row.receive), payment: r2(row.payment), net: r2(row.net),
    amount: r2(row.receive + row.payment), total: r2(row.receive + row.payment),
  }));
}

/**
 * One account's filtered movement: filtered transactions on the
 * account plus that account's side of the filtered transfers.
 * Own-currency figures mirror the balance computation (transactions
 * converted into the account currency at their date); *_base figures
 * convert each entry to base at its date.
 */
export function accountFilteredMovement(account, transactions, transfers, accountsById, fx) {
  let receive = 0;
  let payment = 0;
  let receiveBase = 0;
  let paymentBase = 0;
  let count = 0;
  let excluded = 0;
  const excludedCurrencies = new Set();
  for (const tx of transactions || []) {
    if (!sameFinanceId(tx.account_id, account?.id)) continue;
    count += 1;
    const own = fx?.convertBetween(num(tx.amount), tx.currency, account.currency, tx.date);
    const base = fx?.toBaseOrNone(num(tx.amount), tx.currency, tx.date);
    if (own === null || own === undefined) {
      excluded += 1;
      if (tx.currency) excludedCurrencies.add(tx.currency);
      fx?.recordExcluded?.(tx.currency, tx.amount, true);
    } else if (tx.direction === 'receive') receive += own;
    else payment += own;
    if (base === null || base === undefined) {
      if (tx.currency) excludedCurrencies.add(tx.currency);
      if (own !== null && own !== undefined) excluded += 1;
    } else if (tx.direction === 'receive') receiveBase += base;
    else paymentBase += base;
  }
  for (const transfer of transfers || []) {
    if (sameFinanceId(transfer.to_account_id, account?.id)) {
      count += 1;
      const amount = num(transfer.to_amount ?? transfer.amount);
      receive += amount;
      const base = fx?.toBaseOrNone(amount, account.currency, transfer.date);
      if (base === null || base === undefined) {
        excluded += 1;
        if (account.currency) excludedCurrencies.add(account.currency);
      } else receiveBase += base;
    }
    if (sameFinanceId(transfer.from_account_id, account?.id)) {
      count += 1;
      const amount = num(transfer.amount) + num(transfer.fee);
      payment += amount;
      const base = fx?.toBaseOrNone(amount, account.currency, transfer.date);
      if (base === null || base === undefined) {
        excluded += 1;
        if (account.currency) excludedCurrencies.add(account.currency);
      } else paymentBase += base;
    }
  }
  return {
    receive: roundMoney(receive, account?.currency), payment: roundMoney(payment, account?.currency),
    net: roundMoney(receive - payment, account?.currency),
    receive_base: r2(receiveBase), payment_base: r2(paymentBase),
    net_base: r2(receiveBase - paymentBase),
    count, fx_excluded_count: excluded,
    fx_excluded_currencies: [...excludedCurrencies].sort(),
  };
}

/** Overall-balance total over selected accounts (non-Finance views). */
export function selectedAccountTotals(accountPayloads, filterInput) {
  const filter = normalizeFinanceFilter(filterInput);
  const selected = (accountPayloads || [])
    .filter((a) => accountMatchesFinanceFilter(a, filter));
  const byCurrency = {};
  const fxExcludedCurrencies = new Set();
  let totalBase = 0;
  for (const payload of selected) {
    byCurrency[payload.currency] = roundMoney(
      (byCurrency[payload.currency] || 0) + num(payload.balance), payload.currency);
    if (payload.balance_base === null || payload.balance_base === undefined) {
      fxExcludedCurrencies.add(payload.currency);
    } else totalBase += num(payload.balance_base);
  }
  return {
    scope: filter.accountIds.length ? 'selected' : 'all',
    account_ids: selected.map((a) => a.id),
    count: selected.length,
    total_balance_base: r2(totalBase),
    total_balance_by_currency: byCurrency,
    fx_excluded_currencies: [...fxExcludedCurrencies].sort(),
  };
}

export const overallAccountTotals = selectedAccountTotals;

/**
 * What an account card displays in Finance (v13.7.5).
 * Filtered: main amount = filtered net movement only (opening and
 * overall balance excluded). Unfiltered: main amount = the overall
 * balance from `overallPayload` (serializeAccount), which includes
 * the opening balance as an entry; opening_included labels that.
 */
export function accountDisplayAmount(account, overallPayload, transactions, transfers, accountsById, fx, filterInput) {
  const filter = normalizeFinanceFilter(filterInput);
  const scope = financeCalculationScope(filter);
  const movement = accountFilteredMovement(account, transactions, transfers, accountsById, fx);
  const opening = num(account?.opening_balance);
  if (scope === 'filtered') {
    return {
      scope,
      selected: accountMatchesFinanceFilter(account, filter),
      movement,
      filtered_movement: movement,
      opening_included: false,
      opening_balance_included: null,
      display_amount: movement.net,
      display_amount_base: movement.net_base,
      display_receive: movement.receive,
      display_payment: movement.payment,
      display_receive_base: movement.receive_base,
      display_payment_base: movement.payment_base,
      fx_excluded_count: movement.fx_excluded_count,
      fx_excluded_currencies: movement.fx_excluded_currencies || [],
    };
  }
  const overallBalance = overallPayload?.balance ?? (opening + movement.net);
  const overallBase = overallPayload?.balance_base ?? null;
  return {
    scope,
    selected: accountMatchesFinanceFilter(account, filter),
    movement,
    filtered_movement: movement,
    opening_included: true,
    opening_balance_included: roundMoney(opening, account?.currency),
    display_amount: roundMoney(overallBalance, account?.currency),
    display_amount_base: overallBase === null || overallBase === undefined
      ? null : r2(overallBase),
    display_receive: movement.receive,
    display_payment: movement.payment,
    display_receive_base: movement.receive_base,
    display_payment_base: movement.payment_base,
    fx_excluded_count: movement.fx_excluded_count,
    fx_excluded_currencies: overallPayload?.fx_missing_currencies
      || movement.fx_excluded_currencies || [],
  };
}

/**
 * Finance total over the listed account cards: sum of their display
 * amounts (filtered net movements when filtered; overall balances,
 * opening included, when unfiltered).
 */
export function accountDisplayTotals(displayPayloads, filterInput) {
  const filter = normalizeFinanceFilter(filterInput);
  const scope = financeCalculationScope(filter);
  const listed = (displayPayloads || [])
    .filter((a) => accountMatchesFinanceFilter(a, filter));
  const byCurrency = {};
  const fxExcludedCurrencies = new Set();
  let totalBase = 0;
  for (const payload of listed) {
    byCurrency[payload.currency] = roundMoney(
      (byCurrency[payload.currency] || 0) + num(payload.display_amount), payload.currency);
    if (payload.display_amount_base === null || payload.display_amount_base === undefined) {
      fxExcludedCurrencies.add(payload.currency);
    } else totalBase += num(payload.display_amount_base);
    for (const currency of payload.fx_excluded_currencies || []) {
      fxExcludedCurrencies.add(currency);
    }
  }
  return {
    scope,
    calculation_scope: scope,
    account_scope: filter.accountIds.length ? 'selected' : 'all',
    account_ids: listed.map((a) => a.id),
    count: listed.length,
    opening_included: scope === 'overall',
    total_balance_base: r2(totalBase),
    total_balance_by_currency: byCurrency,
    fx_excluded_currencies: [...fxExcludedCurrencies].sort(),
  };
}

/* ---------------- type / category totals incl. transfers ---------------- */

function breakdownRow(name, extra = {}) {
  return {
    name, label: name, receive: 0, payment: 0, net: 0, amount: 0, total: 0,
    count: 0, transactions_count: 0, transfers_count: 0, fx_excluded_count: 0,
    ...extra,
  };
}
function finishRows(rows) {
  return rows.map((row) => ({
    ...row,
    receive: r2(row.receive), payment: r2(row.payment), net: r2(row.net),
    amount: r2(row.net), total: r2(row.receive + row.payment),
  })).sort((a, b) => b.total - a.total);
}

/**
 * Per-type and per-subtype totals from filtered transactions plus the
 * Transfer / Internal Transfer row from filtered transfers (side-aware
 * under an account filter). Shape matches compute.js breakdowns.
 */
export function typeTotalsWithTransfers(transactions, transfers, filter, index, accountsById, fx) {
  const byType = new Map();
  const bySubtype = new Map();
  const typeRow = (type, fallbackName) => {
    const key = type ? String(type.id) : `legacy:${fallbackName || 'custom'}`;
    if (!byType.has(key)) {
      byType.set(key, breakdownRow(type?.name || fallbackName || 'Other', {
        type_id: type?.id ?? null, key: type ? keyOf(type) || null : null,
        color: type?.color || '#63f1e3',
      }));
    }
    return byType.get(key);
  };
  const subtypeRow = (subtype, type, fallbackName) => {
    const key = subtype ? String(subtype.id) : `${type ? String(type.id) : 'legacy'}:none`;
    if (!bySubtype.has(key)) {
      bySubtype.set(key, breakdownRow(
        subtype?.name || `${type?.name || fallbackName || 'Other'} (no subtype)`, {
          subtype_id: subtype?.id ?? null, type_id: type?.id ?? null,
          key: subtype ? keyOf(subtype) || null : null,
          color: subtype?.color || type?.color || '#63f1e3',
        }));
    }
    return bySubtype.get(key);
  };
  for (const tx of transactions || []) {
    const type = effectiveFinanceType(tx, index);
    const subtype = tx.subtype_id != null
      ? index.subtypesById.get(String(tx.subtype_id)) : null;
    const rows = [typeRow(type, tx.type), subtypeRow(subtype, type, tx.type)];
    const base = fx?.toBaseOrNone(num(tx.amount), tx.currency, tx.date);
    for (const row of rows) {
      if (base === null || base === undefined) {
        row.fx_excluded_count += 1;
        continue;
      }
      if (tx.direction === 'receive') row.receive += base;
      else row.payment += base;
      row.net += tx.direction === 'receive' ? base : -base;
      row.count += 1;
      row.transactions_count += 1;
    }
    if (base === null || base === undefined) {
      fx?.recordExcluded?.(tx.currency, tx.amount, true);
    }
  }
  if ((transfers || []).length) {
    const rows = [
      typeRow(index.transferType, 'Transfer'),
      subtypeRow(index.internalSubtype, index.transferType, 'Transfer'),
    ];
    for (const transfer of transfers) {
      const sides = transferSideAmounts(transfer, filter, accountsById);
      let counted = false;
      for (const row of rows) {
        row.transfers_count += 1;
        row.count += 1;
      }
      for (const [side, field] of [[sides.receive, 'receive'], [sides.payment, 'payment']]) {
        if (!side) continue;
        const base = fx?.toBaseOrNone(side.amount, side.currency, transfer.date);
        if (base === null || base === undefined) {
          for (const row of rows) row.fx_excluded_count += 1;
          fx?.recordExcluded?.(side.currency, side.amount, true);
          continue;
        }
        counted = true;
        for (const row of rows) {
          row[field] += base;
          row.net += field === 'receive' ? base : -base;
        }
      }
      void counted;
    }
  }
  return { by_type: finishRows([...byType.values()]), by_subtype: finishRows([...bySubtype.values()]) };
}

/** Transfer rows for a by-category breakdown (side-aware). */
export function transferCategoryRows(transfers, filter, index, accountsById, fx) {
  const groups = new Map();
  for (const transfer of transfers || []) {
    const category = transfer.category_id != null
      ? index.categoriesById.get(String(transfer.category_id)) : null;
    const key = String(category?.id ?? '');
    if (!groups.has(key)) {
      groups.set(key, {
        category_id: category?.id ?? null,
        category_name: category?.name || 'Uncategorized',
        name: category?.name || 'Uncategorized',
        subtype_id: index.internalSubtype?.id ?? null,
        subtype_name: index.internalSubtype?.name || 'Internal Transfer',
        type_id: index.transferType?.id ?? null,
        type_name: index.transferType?.name || 'Transfer',
        type_key: 'transfer', kind: 'transfer',
        color: category?.color || index.transferType?.color || '#94a3b8',
        receive: 0, payment: 0, net: 0, count: 0, transfers_count: 0,
        fx_excluded_count: 0,
      });
    }
    const group = groups.get(key);
    group.count += 1;
    group.transfers_count += 1;
    const sides = transferSideAmounts(transfer, filter, accountsById);
    for (const [side, field] of [[sides.receive, 'receive'], [sides.payment, 'payment']]) {
      if (!side) continue;
      const base = fx?.toBaseOrNone(side.amount, side.currency, transfer.date);
      if (base === null || base === undefined) {
        group.fx_excluded_count += 1;
        fx?.recordExcluded?.(side.currency, side.amount, true);
        continue;
      }
      group[field] += base;
      group.net += field === 'receive' ? base : -base;
    }
  }
  return [...groups.values()].map((group) => {
    const amount = group.payment > 0 ? group.payment : group.receive;
    return {
      ...group,
      receive: r2(group.receive), payment: r2(group.payment), net: r2(group.net),
      amount: r2(amount), total: r2(amount),
    };
  });
}

/* ---------------- goal contribution / debt movement ---------------- */

/** Filtered contribution to a goal: linked Saving tx, payment +, receive -. */
export function goalFilteredContribution(goal, transactions, index, fx) {
  let contribution = 0;
  let contributionBase = 0;
  let count = 0;
  let excluded = 0;
  for (const tx of transactions || []) {
    if (!sameFinanceId(tx.goal_id, goal?.id)) continue;
    if (financeTxKind(tx, index) !== 'saving') continue;
    count += 1;
    const sign = tx.direction === 'payment' ? 1 : -1;
    const own = fx?.convertBetween(num(tx.amount), tx.currency, goal.currency, tx.date);
    const base = fx?.toBaseOrNone(num(tx.amount), tx.currency, tx.date);
    if (own === null || own === undefined) {
      excluded += 1;
      fx?.recordExcluded?.(tx.currency, tx.amount, true);
    } else contribution += sign * own;
    if (base === null || base === undefined) {
      if (own !== null && own !== undefined) excluded += 1;
    } else contributionBase += sign * base;
  }
  return {
    contribution: roundMoney(contribution, goal?.currency), contribution_base: r2(contributionBase),
    count, fx_excluded_count: excluded,
  };
}

/** Filtered movement of a debt: linked Debt tx, received/paid/net. */
export function debtFilteredMovement(debt, transactions, index, fx) {
  let received = 0;
  let paid = 0;
  let receivedBase = 0;
  let paidBase = 0;
  let count = 0;
  let excluded = 0;
  for (const tx of transactions || []) {
    if (!sameFinanceId(tx.debt_id, debt?.id)) continue;
    if (financeTxKind(tx, index) !== 'debt') continue;
    count += 1;
    const own = fx?.convertBetween(num(tx.amount), tx.currency, debt.currency, tx.date);
    const base = fx?.toBaseOrNone(num(tx.amount), tx.currency, tx.date);
    if (own === null || own === undefined) {
      excluded += 1;
      fx?.recordExcluded?.(tx.currency, tx.amount, true);
    } else if (tx.direction === 'receive') received += own;
    else paid += own;
    if (base === null || base === undefined) {
      if (own !== null && own !== undefined) excluded += 1;
    } else if (tx.direction === 'receive') receivedBase += base;
    else paidBase += base;
  }
  const own = (v) => roundMoney(v, debt?.currency);
  return {
    received: own(received), paid: own(paid),
    net: own(received - paid), gross: own(received + paid),
    received_base: r2(receivedBase), paid_base: r2(paidBase),
    net_base: r2(receivedBase - paidBase),
    count, fx_excluded_count: excluded,
  };
}

/* ---------------- filtered display amounts (v13.7.5) ---------------- */

/**
 * Goal card amounts. Filtered: main amount/progress/remaining derive
 * from the filtered contribution only (target is the goal setting).
 * Unfiltered: overall saved-so-far/progress/remaining.
 */
export function goalDisplayAmounts(goal, transactions, index, fx, filterInput, overallPayload = null) {
  const scope = financeCalculationScope(filterInput);
  const contribution = goalFilteredContribution(goal, transactions, index, fx);
  const target = num(goal?.target_amount);
  if (scope === 'filtered') {
    return {
      scope,
      contribution,
      filtered_contribution: contribution.contribution,
      filtered_contribution_base: contribution.contribution_base,
      filtered_contribution_count: contribution.count,
      display_amount: contribution.contribution,
      display_amount_base: contribution.contribution_base,
      display_progress_percent: target > 0
        ? r2((contribution.contribution / target) * 100) : null,
      display_remaining: roundMoney(target - contribution.contribution, goal?.currency),
      fx_excluded_count: contribution.fx_excluded_count,
    };
  }
  const current = num(goal?.current_amount);
  return {
    scope,
    contribution,
    filtered_contribution: contribution.contribution,
    filtered_contribution_base: contribution.contribution_base,
    filtered_contribution_count: contribution.count,
    display_amount: roundMoney(current, goal?.currency),
    display_amount_base: overallPayload?.current_amount_base ?? null,
    display_progress_percent: target > 0 ? r2((current / target) * 100) : null,
    display_remaining: roundMoney(target - current, goal?.currency),
    fx_excluded_count: contribution.fx_excluded_count,
  };
}

/**
 * Debt card amounts. Filtered: only filtered received/paid/net (no
 * true amount/paid/remaining/progress). Unfiltered: overall
 * amount/paid/remaining/progress.
 */
export function debtDisplayAmounts(debt, transactions, index, fx, filterInput, overallPayload = null) {
  const scope = financeCalculationScope(filterInput);
  const movement = debtFilteredMovement(debt, transactions, index, fx);
  if (scope === 'filtered') {
    return {
      scope,
      movement,
      filtered_movement: movement,
      display_received: movement.received,
      display_paid: movement.paid,
      display_net: movement.net,
      display_amount: null,
      display_remaining: null,
      display_progress_percent: null,
      fx_excluded_count: movement.fx_excluded_count,
    };
  }
  const amount = num(debt?.amount);
  const paid = num(debt?.paid_amount);
  const remaining = overallPayload?.remaining_amount ?? (amount - paid);
  return {
    scope,
    movement,
    filtered_movement: movement,
    display_received: movement.received,
    display_paid: movement.paid,
    display_net: movement.net,
    display_amount: roundMoney(amount, debt?.currency),
    display_paid_amount: roundMoney(paid, debt?.currency),
    display_remaining: roundMoney(remaining, debt?.currency),
    display_progress_percent: amount > 0 ? r2((paid / amount) * 100) : null,
    fx_excluded_count: movement.fx_excluded_count,
  };
}

/**
 * Budget card amounts from a serializeBudget payload whose actual was
 * computed from the filtered transactions. Filtered progress/
 * remaining/status are against the planned setting and labelled
 * filtered by the UI; a trading budget's trade PnL is excluded while
 * filtered (actual forced to 0 here as a second guard).
 */
export function budgetDisplayAmounts(budgetPayload, filterInput) {
  const scope = financeCalculationScope(filterInput);
  const plannedBase = budgetPayload?.planned_base ?? null;
  const tradingExcluded = scope === 'filtered' && budgetPayload?.kind === 'trading';
  const actual = tradingExcluded ? 0 : num(budgetPayload?.actual_amount);
  const progress = plannedBase === null || plannedBase === undefined
    ? null
    : (num(plannedBase) === 0 ? (actual > 0 ? 100 : 0)
      : r2((actual / num(plannedBase)) * 100));
  return {
    scope,
    trading_excluded: tradingExcluded,
    display_actual: r2(actual),
    display_planned_base: plannedBase === null || plannedBase === undefined
      ? null : r2(plannedBase),
    display_progress_percent: progress,
    display_remaining: plannedBase === null || plannedBase === undefined
      ? null : r2(num(plannedBase) - actual),
    display_difference: plannedBase === null || plannedBase === undefined
      ? null : r2(actual - num(plannedBase)),
    display_status: tradingExcluded ? 'on_track' : (budgetPayload?.status || null),
    display_alerts: tradingExcluded ? [] : (budgetPayload?.alerts || []),
  };
}

/** Inclusive YYYY-MM month list from start to end (both YYYY-MM). */
export function financeMonthRange(start, end) {
  if (!MONTH_RE.test(String(start || '')) || !MONTH_RE.test(String(end || ''))
    || start > end) return [];
  const months = [];
  let [year, month] = start.split('-').map(Number);
  const [endYear, endMonth] = end.split('-').map(Number);
  while (year < endYear || (year === endYear && month <= endMonth)) {
    months.push(`${year}-${String(month).padStart(2, '0')}`);
    month += 1;
    if (month > 12) { month = 1; year += 1; }
    if (months.length > 12000) break;
  }
  return months;
}

/** Months containing filtered entries, as a continuous range. */
export function filteredEntryMonths(transactions, transfers, filterInput) {
  const filter = normalizeFinanceFilter(filterInput);
  if (filter.month) return [filter.month];
  const months = [...new Set([
    ...(transactions || []).map((tx) => String(tx.date || '').slice(0, 7)),
    ...(transfers || []).map((t) => String(t.date || '').slice(0, 7)),
  ].filter((m) => MONTH_RE.test(m)))].sort();
  if (!months.length) return [];
  return financeMonthRange(months[0], months[months.length - 1]);
}

/**
 * Cumulative filtered net movement by month, starting at 0: opening
 * balances and unfiltered history are never included. The final
 * point equals the filtered total (Received - Paid).
 */
export function filteredCumulativeTrend(transactions, transfers, filter, accountsById, fx, monthKeys = null) {
  // An explicit month list (even empty, e.g. an empty range/filter
  // intersection) is honoured exactly; only null derives months.
  const months = Array.isArray(monthKeys)
    ? monthKeys : filteredEntryMonths(transactions, transfers, filter);
  const events = [];
  for (const tx of transactions || []) {
    const base = fx?.toBaseOrNone(num(tx.amount), tx.currency, tx.date);
    if (base === null || base === undefined) {
      fx?.recordExcluded?.(tx.currency, tx.amount, true);
      continue;
    }
    events.push({
      month: String(tx.date || '').slice(0, 7),
      delta: tx.direction === 'receive' ? base : -base,
    });
  }
  for (const transfer of transfers || []) {
    const sides = transferSideAmounts(transfer, filter, accountsById);
    for (const [side, sign] of [[sides.receive, 1], [sides.payment, -1]]) {
      if (!side) continue;
      const base = fx?.toBaseOrNone(side.amount, side.currency, transfer.date);
      if (base === null || base === undefined) {
        fx?.recordExcluded?.(side.currency, side.amount, true);
        continue;
      }
      events.push({ month: String(transfer.date || '').slice(0, 7), delta: sign * base });
    }
  }
  let cumulative = 0;
  return months.map((month) => {
    const monthNet = events
      .filter((event) => event.month === month)
      .reduce((sum, event) => sum + event.delta, 0);
    cumulative += monthNet;
    return {
      month,
      net_movement: r2(monthNet),
      cumulative_net_movement: r2(cumulative),
      balance: r2(cumulative),
      balance_base: r2(cumulative),
    };
  });
}

/* ---------------- analytics range (v13.10.0) ---------------- */

/**
 * Finance Analytics range: 6/12/24 months, All time, or Custom
 * inclusive From/To dates. `months=` stays as the back-compat
 * spelling of a numeric range (1-60, as before); an explicit
 * `range=` wins when both are sent. All time runs from the
 * earliest entry month through the current month. Custom keeps
 * its exact dates, so partial first/last months are honoured.
 * The resolved window is then intersected with the Finance top
 * filter (a selected filter month narrows the window further;
 * type/subtype/category/account narrow the entry set itself).
 */
export const ANALYTICS_RANGES = ['6', '12', '24', 'all', 'custom'];
const ANALYTICS_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isAnalyticsDateStr(value) {
  if (typeof value !== 'string' || !ANALYTICS_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1
    && dt.getUTCDate() === d;
}
const analyticsShiftMonth = (month, delta) => {
  const [year, mon] = month.split('-').map(Number);
  const total = year * 12 + (mon - 1) + delta;
  return `${String(Math.floor(total / 12)).padStart(4, '0')}-${
    String((total % 12) + 1).padStart(2, '0')}`;
};

/** Validate raw range params; throws Error with a user message. */
export function parseAnalyticsRangeParams(input = {}) {
  const blank = (v) => v === null || v === undefined || String(v).trim() === '';
  let months = null;
  if (!blank(input.months)) {
    months = Number(input.months);
    if (!Number.isInteger(months) || months < 1 || months > 60) {
      throw new Error('Months must be between 1 and 60.');
    }
  }
  let range = blank(input.range) ? null : String(input.range).trim().toLowerCase();
  if (range !== null && !ANALYTICS_RANGES.includes(range)) {
    throw new Error('Range must be one of: 6, 12, 24, all, custom.');
  }
  if (range === null) range = months === null ? '12' : String(months);
  const from = blank(input.from) ? null : String(input.from).trim();
  const to = blank(input.to) ? null : String(input.to).trim();
  if (from !== null && !isAnalyticsDateStr(from)) {
    throw new Error('From date must be a valid date (YYYY-MM-DD).');
  }
  if (to !== null && !isAnalyticsDateStr(to)) {
    throw new Error('To date must be a valid date (YYYY-MM-DD).');
  }
  if (from !== null && to !== null && from > to) {
    throw new Error('From date must be on or before To date.');
  }
  if (range === 'custom' && (from === null || to === null)) {
    throw new Error('Custom range requires both From and To dates.');
  }
  const numeric = /^\d+$/.test(range);
  return {
    range,
    months: numeric ? Number(range) : null,
    from: range === 'custom' ? from : null,
    to: range === 'custom' ? to : null,
  };
}

/** Earliest YYYY-MM among transactions + transfers, or null. */
export function earliestEntryMonth(transactions, transfers) {
  const months = [...(transactions || []), ...(transfers || [])]
    .map((row) => String(row?.date || '').slice(0, 7))
    .filter((m) => MONTH_RE.test(m)).sort();
  return months.length ? months[0] : null;
}

/** Resolve a parsed range to its exact inclusive window. */
export function resolveAnalyticsRange(parsed, { currentMonth, earliestMonth = null } = {}) {
  if (!MONTH_RE.test(String(currentMonth || ''))) {
    throw new Error('Current month must be in YYYY-MM format.');
  }
  let from; let to;
  if (parsed.range === 'custom') {
    from = parsed.from; to = parsed.to;
  } else if (parsed.range === 'all') {
    const startMonth = MONTH_RE.test(String(earliestMonth || ''))
      && earliestMonth < currentMonth ? earliestMonth : currentMonth;
    from = financeMonthBounds(startMonth).start;
    to = financeMonthBounds(currentMonth).end;
  } else {
    const startMonth = analyticsShiftMonth(currentMonth, -(Number(parsed.range) - 1));
    from = financeMonthBounds(startMonth).start;
    to = financeMonthBounds(currentMonth).end;
  }
  return {
    range: parsed.range,
    range_months: /^\d+$/.test(parsed.range) ? Number(parsed.range) : null,
    range_from: from,
    range_to: to,
    from,
    to,
    monthKeys: financeMonthRange(from.slice(0, 7), to.slice(0, 7)),
  };
}

/**
 * Intersect a resolved range window with the top filter. Only a
 * selected filter month narrows the window itself; the other
 * dimensions narrow the entries inside it. An empty intersection
 * (filter month outside the range) yields no months/entries.
 */
export function intersectAnalyticsRange(window, filterInput) {
  const filter = normalizeFinanceFilter(filterInput);
  let from = window.range_from || window.from;
  let to = window.range_to || window.to;
  if (filter.month) {
    const bounds = financeMonthBounds(filter.month);
    if (bounds.start > from) from = bounds.start;
    if (bounds.end < to) to = bounds.end;
  }
  const empty = from > to;
  return {
    from: empty ? null : from,
    to: empty ? null : to,
    empty,
    monthKeys: empty ? [] : financeMonthRange(from.slice(0, 7), to.slice(0, 7)),
  };
}

export const dateInAnalyticsWindow = (date, window) => Boolean(
  window && !window.empty && date && date >= window.from && date <= window.to);
