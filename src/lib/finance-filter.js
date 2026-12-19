/* =====================================================================
 * FinJournal OS — unified Finance top filter (v13.7.4).
 *
 * ONE filter drives every Finance tab and the KPI cards:
 *   Period (month, ''/null = All time) + Type + Subtype + Category +
 *   Account, each multi-select. Nothing selected in a dimension means
 *   NO filtering on that dimension (the long-standing default).
 *
 * Exact semantics (also documented in README "Upgrade to v13.7.4"):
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
 *   Income/Expenses/Net/Saving/Debt KPI totals (no double counting).
 *   Where a transfer total is shown (Types, Calendar, Analytics
 *   breakdowns) it is side-aware: with an account filter, only the
 *   selected side(s) contribute (To side = receive, From side =
 *   payment including fee); with no account filter both sides
 *   contribute, so net is just the fee / FX difference.
 *
 * Accounts tab / Total balance KPI
 *   With an account filter only the selected accounts are listed.
 *   Each balance stays the TRUE overall balance (opening + every
 *   transaction and transfer, all time) — period/type/subtype/category
 *   filters never change it, and the UI labels it as not filtered.
 *   Beside it, each account shows its FILTERED movement
 *   (receive / payment / net / entry count) computed from the filtered
 *   transactions on that account plus that account's side of the
 *   filtered transfers, in the account's own currency and in base.
 *   Total balance = sum of the true balances of the selected accounts
 *   (all accounts when none are selected), labelled accordingly.
 *
 * Types tab
 *   Counts and totals per type/subtype come from the filtered
 *   transactions, plus the Transfer / Internal Transfer row from the
 *   filtered transfers when transfers are included (see gate above).
 *   The type manager below the totals still lists every type, because
 *   it edits the structure itself, not the filtered view.
 *
 * Budgets tab (inside Finance)
 *   A budget is shown when its period overlaps the selected period
 *   (every budget when All time) and its scope matches the filter:
 *   a budget scoped to an account/category/type/subtype must match the
 *   selection (category scope also matches ancestor/descendant
 *   categories); an UNSCOPED budget (no account/category/...) is shown
 *   under any selection of that dimension. The budget kind also
 *   implies a type (expense/category/monthly/yearly -> Expenses,
 *   income -> Income, saving -> Saving, debt_repayment -> Debt;
 *   investment/trading imply none): a Type filter that excludes the
 *   implied type hides the budget. Actual/progress are always computed
 *   from the FILTERED transactions only (intersected with the budget's
 *   own period), never from unfiltered history. Planned stays as set.
 *
 * Goals tab
 *   Goals carry no account/category of their own in the schema; if a
 *   goal ever has account_id, an account filter must include it, and
 *   an unset account matches every account selection. A Type filter
 *   that excludes Saving, or a Subtype filter with no Saving subtype,
 *   hides goals (their implied type is Saving). Period/category/
 *   account selections do not hide a goal; they narrow its FILTERED
 *   contribution: linked Saving transactions in the filtered set
 *   (payment +, receive -). Target and true current amount/progress
 *   are unchanged and labelled as overall.
 *
 * Debts tab
 *   A debt scoped to an account is hidden when an account filter does
 *   not include that account (record-only debts with no account are
 *   shown). A Type filter that excludes Debt, or a Subtype filter that
 *   excludes the debt's subtype (Debt I Owe / Debt Owed To Me, from its
 *   direction), hides it. Period/category selections do not hide a
 *   debt; they narrow its FILTERED movement: linked Debt transactions
 *   in the filtered set (received / paid / net, opening included).
 *   Amount, paid and remaining stay the true overall figures.
 *
 * Calendar tab
 *   The calendar displays one month: the selected period month, or the
 *   current month when All time (navigation default, labelled in the
 *   UI). Within that month only filtered transactions and filtered
 *   transfers appear, in the day cells, the category totals and the
 *   cash-flow chart. The cash-flow chart follows the period exactly:
 *   the selected month alone, or every month containing filtered
 *   entries when All time.
 *
 * Analytics tab
 *   Every chart and total is computed from the filtered set. The
 *   6/12/24-month range selector applies only when no period is
 *   selected; a selected period overrides it and analytics shows that
 *   month alone. Budget-vs-actual follows the Budgets rules above
 *   (actual from filtered transactions inside the analytics window).
 *   The balance trend and Current balance are TRUE balances (selected
 *   accounts only when an account filter is set); type/subtype/
 *   category filters never rewrite balance history.
 *
 * KPI cards
 *   Income / Expenses / Net / Saving / Debt / Received / Paid come
 *   from the filtered transactions only. Total balance follows the
 *   Accounts rule above. Transfers never enter these totals.
 *
 * Master lists used by forms and pickers (all accounts for a dropdown,
 * all goals/debts for linking) are deliberately NOT filtered; only the
 * Finance tab views and totals above follow the top filter.
 *
 * FX: base amounts use the caller's FxContext (dated rate on or before
 * the entry date, through base only). Entries with no applicable rate
 * are excluded from base totals and counted as fx_excluded, never 1:1.
 * ===================================================================== */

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
  return {
    fromSelected: sideSelected(transfer?.from_account_id),
    toSelected: sideSelected(transfer?.to_account_id),
    receive: sideSelected(transfer?.to_account_id) ? {
      amount: num(transfer?.to_amount ?? transfer?.amount),
      currency: accountCurrency(accountsById, transfer?.to_account_id, transfer?.to_currency),
    } : null,
    payment: sideSelected(transfer?.from_account_id) ? {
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
  for (const transfer of transfers || []) {
    const sides = transferSideAmounts(transfer, filter, accountsById);
    for (const [side, add] of [[sides.receive, (v) => { receive += v; }],
      [sides.payment, (v) => { payment += v; }]]) {
      if (!side) continue;
      const base = fx?.toBaseOrNone(side.amount, side.currency, transfer.date);
      if (base === null || base === undefined) {
        excluded += 1;
        fx?.recordExcluded?.(side.currency, side.amount, true);
      } else add(base);
    }
  }
  return {
    count: (transfers || []).length,
    receive: r2(receive), payment: r2(payment),
    net: r2(receive - payment), gross: r2(receive + payment),
    fx_excluded_count: excluded,
  };
}

/** Received/paid over filtered transactions (transfers excluded). */
export function receivedPaidTotals(transactions, fx) {
  let received = 0;
  let paid = 0;
  let excluded = 0;
  for (const tx of transactions || []) {
    const base = fx?.toBaseOrNone(num(tx.amount), tx.currency, tx.date);
    if (base === null || base === undefined) {
      excluded += 1;
      fx?.recordExcluded?.(tx.currency, tx.amount, true);
      continue;
    }
    if (tx.direction === 'receive') received += base;
    else paid += base;
  }
  return {
    received: r2(received), paid: r2(paid), net: r2(received - paid),
    count: (transactions || []).length, fx_excluded_count: excluded,
  };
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
  for (const tx of transactions || []) {
    if (!sameFinanceId(tx.account_id, account?.id)) continue;
    count += 1;
    const own = fx?.convertBetween(num(tx.amount), tx.currency, account.currency, tx.date);
    const base = fx?.toBaseOrNone(num(tx.amount), tx.currency, tx.date);
    if (own === null || own === undefined) {
      excluded += 1;
      fx?.recordExcluded?.(tx.currency, tx.amount, true);
    } else if (tx.direction === 'receive') receive += own;
    else payment += own;
    if (base === null || base === undefined) {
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
      if (base === null || base === undefined) excluded += 1;
      else receiveBase += base;
    }
    if (sameFinanceId(transfer.from_account_id, account?.id)) {
      count += 1;
      const amount = num(transfer.amount) + num(transfer.fee);
      payment += amount;
      const base = fx?.toBaseOrNone(amount, account.currency, transfer.date);
      if (base === null || base === undefined) excluded += 1;
      else paymentBase += base;
    }
  }
  return {
    receive: r2(receive), payment: r2(payment), net: r2(receive - payment),
    receive_base: r2(receiveBase), payment_base: r2(paymentBase),
    net_base: r2(receiveBase - paymentBase),
    count, fx_excluded_count: excluded,
  };
}

/** True-balance total over the selected accounts (all when none). */
export function selectedAccountTotals(accountPayloads, filterInput) {
  const filter = normalizeFinanceFilter(filterInput);
  const selected = (accountPayloads || [])
    .filter((a) => accountMatchesFinanceFilter(a, filter));
  const byCurrency = {};
  const fxExcludedCurrencies = new Set();
  let totalBase = 0;
  for (const payload of selected) {
    byCurrency[payload.currency] = r2((byCurrency[payload.currency] || 0) + num(payload.balance));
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
        color: type?.color || '#6366f1',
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
          color: subtype?.color || type?.color || '#6366f1',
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
    contribution: r2(contribution), contribution_base: r2(contributionBase),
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
  return {
    received: r2(received), paid: r2(paid),
    net: r2(received - paid), gross: r2(received + paid),
    received_base: r2(receivedBase), paid_base: r2(paidBase),
    net_base: r2(receivedBase - paidBase),
    count, fx_excluded_count: excluded,
  };
}
