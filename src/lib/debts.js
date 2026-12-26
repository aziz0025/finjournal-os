/**
 * Debts view helpers (v13.11.0; Add more / merge helpers v13.11.1).
 *
 * Pure, framework-free logic behind Finance -> Debts: direction
 * normalisation, exact remaining, status (open / partially paid /
 * overdue / settled), per-direction totals in base currency with
 * per-currency detail, filtered-movement totals for the Finance
 * top-filter scope, local search/filter and grouping.
 *
 * Calculation rules are unchanged from the model: remaining is
 * amount - paid_amount (paid_amount is maintained by the API from
 * linked settlement transactions, see debtContribution in
 * compute.js). Nothing here invents an exchange rate: a debt whose
 * currency has no dated rate (remaining_amount_base is null) is
 * excluded from the base total and reported in fxMissingCurrencies,
 * never converted 1:1.
 */

import { moneyTolerance, roundMoney } from './roundMoney.js';

export const DEBT_DIRECTIONS = ['owed_by_me', 'owed_to_me'];

export const normalizeDebtDirection = (direction) => (
  direction === 'owed_to_me' || direction === 'receivable'
    ? 'owed_to_me' : 'owed_by_me'
);

export const debtDirectionLabel = (direction) => (
  normalizeDebtDirection(direction) === 'owed_to_me'
    ? 'Debt Owed To Me' : 'Debt I Owe'
);

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const r2 = (v) => roundMoney(v, null); // base-currency totals
// History lines in notes name no currency, so they keep 8 decimals.
const r8 = (v) => roundMoney(v, 'BTC');

/** Exact signed remaining: amount - paid (negative means overpaid). */
export function debtRemaining(debt) {
  if (debt?.remaining_amount != null && Number.isFinite(Number(debt.remaining_amount))) {
    return roundMoney(debt.remaining_amount, debt.currency);
  }
  if (debt?.remaining != null && Number.isFinite(Number(debt.remaining))) {
    return roundMoney(debt.remaining, debt.currency);
  }
  return roundMoney(num(debt?.amount) - num(debt?.paid_amount), debt?.currency);
}

/** Remaining still to settle, never negative (for totals/progress). */
export const debtRemainingOpen = (debt) => Math.max(0, debtRemaining(debt));

/**
 * Status for badges and the status filter. Settled wins first, then
 * overdue (due date before today with money still open), then
 * partially paid, then open. `today` is an ISO yyyy-mm-dd string.
 */
export function debtStatus(debt, today) {
  const remaining = debtRemaining(debt);
  if (remaining <= moneyTolerance(debt?.currency)) return { key: 'settled', label: 'Settled' };
  const due = String(debt?.due_date || '').slice(0, 10);
  if (due && today && due < String(today).slice(0, 10)) {
    return { key: 'overdue', label: 'Overdue' };
  }
  if (num(debt?.paid_amount) > moneyTolerance(debt?.currency)) {
    return { key: 'partially_paid', label: 'Partially paid' };
  }
  return { key: 'open', label: 'Open' };
}

const emptyDirectionTotals = () => ({
  count: 0, openCount: 0, settledCount: 0, overdueCount: 0,
  amountBase: 0, paidBase: 0, remainingBase: 0,
  byCurrency: {}, fxMissingCurrencies: [],
});

/**
 * Overall per-direction totals (unfiltered scope). Base amounts use
 * the API-provided *_base fields; a debt in the base currency counts
 * at face value; any other debt without a converted base amount is
 * excluded from base totals and listed in fxMissingCurrencies while
 * its exact per-currency remaining still shows in byCurrency.
 */
export function summarizeDebts(debts, baseCurrency = 'EUR', today = null) {
  const out = {
    owed_by_me: emptyDirectionTotals(),
    owed_to_me: emptyDirectionTotals(),
    netRemainingBase: 0,
    fxMissingCurrencies: [],
  };
  for (const debt of debts || []) {
    const bucket = out[normalizeDebtDirection(debt?.direction)];
    const currency = debt?.currency || baseCurrency;
    const remaining = debtRemainingOpen(debt);
    const status = debtStatus(debt, today).key;
    bucket.count += 1;
    if (status === 'settled') bucket.settledCount += 1;
    else bucket.openCount += 1;
    if (status === 'overdue') bucket.overdueCount += 1;
    const cur = bucket.byCurrency[currency]
      || (bucket.byCurrency[currency] = { amount: 0, paid: 0, remaining: 0, count: 0 });
    cur.amount = roundMoney(cur.amount + num(debt?.amount), currency);
    cur.paid = roundMoney(cur.paid + num(debt?.paid_amount), currency);
    cur.remaining = roundMoney(cur.remaining + remaining, currency);
    cur.count += 1;
    const baseOf = (provided, face) => {
      if (provided != null && Number.isFinite(Number(provided))) return num(provided);
      return currency === baseCurrency ? face : null;
    };
    const amountBase = baseOf(debt?.amount_base, num(debt?.amount));
    const paidBase = baseOf(debt?.paid_amount_base, num(debt?.paid_amount));
    const remainingBase = baseOf(debt?.remaining_amount_base, remaining);
    if (amountBase !== null) bucket.amountBase = r2(bucket.amountBase + amountBase);
    if (paidBase !== null) bucket.paidBase = r2(bucket.paidBase + paidBase);
    if (remainingBase !== null) {
      bucket.remainingBase = r2(bucket.remainingBase + Math.max(0, remainingBase));
    } else if (remaining > 0) {
      if (!bucket.fxMissingCurrencies.includes(currency)) {
        bucket.fxMissingCurrencies.push(currency);
      }
      if (!out.fxMissingCurrencies.includes(currency)) {
        out.fxMissingCurrencies.push(currency);
      }
    }
  }
  out.netRemainingBase = r2(
    out.owed_to_me.remainingBase - out.owed_by_me.remainingBase,
  );
  return out;
}

/**
 * Filtered-scope totals: only the filtered received/paid/net from
 * linked Debt transactions (display_* / filtered_movement), per
 * direction. Overall amount/remaining never leak into this scope.
 */
export function summarizeDebtMovements(rows) {
  const out = {
    owed_by_me: { count: 0, received: 0, paid: 0, net: 0, transactions: 0 },
    owed_to_me: { count: 0, received: 0, paid: 0, net: 0, transactions: 0 },
    received: 0, paid: 0, net: 0,
  };
  for (const row of rows || []) {
    const bucket = out[normalizeDebtDirection(row?.direction)];
    const movement = row?.filtered_movement || {};
    const received = num(row?.display_received ?? movement.received);
    const paid = num(row?.display_paid ?? movement.paid);
    const net = num(row?.display_net ?? movement.net ?? (received - paid));
    bucket.count += 1;
    bucket.received = r2(bucket.received + received);
    bucket.paid = r2(bucket.paid + paid);
    bucket.net = r2(bucket.net + net);
    bucket.transactions += num(movement.count);
    out.received = r2(out.received + received);
    out.paid = r2(out.paid + paid);
    out.net = r2(out.net + net);
  }
  return out;
}

/**
 * Local Debts search/filter (on top of the Finance top filter).
 * Query matches name, counterparty, notes, account and currency.
 * Status 'open' means money still open (open + partially paid +
 * overdue); the other statuses match debtStatus exactly.
 */
export function filterDebts(rows, {
  query = '', direction = 'all', status = 'all', today = null,
} = {}) {
  const needle = String(query || '').trim().toLowerCase();
  return (rows || []).filter((debt) => {
    if (direction !== 'all'
      && normalizeDebtDirection(debt?.direction) !== direction) return false;
    if (status !== 'all') {
      const key = debtStatus(debt, today).key;
      if (status === 'open' ? key === 'settled' : key !== status) return false;
    }
    if (!needle) return true;
    const haystack = [
      debt?.name, debt?.counterparty, debt?.notes,
      debt?.account_name, debt?.currency,
      debtDirectionLabel(debt?.direction),
    ].filter(Boolean).join(' ').toLowerCase();
    return haystack.includes(needle);
  });
}

/**
 * Group rows for the two direction panels. Inside a group: open
 * debts first (earliest due date first, no due date last), settled
 * last; name breaks ties so the order is stable.
 */
export function groupDebts(rows, today = null) {
  return DEBT_DIRECTIONS.map((direction) => ({
    direction,
    label: debtDirectionLabel(direction),
    rows: (rows || [])
      .filter((d) => normalizeDebtDirection(d?.direction) === direction)
      .slice()
      .sort((a, b) => {
        const settledA = debtStatus(a, today).key === 'settled' ? 1 : 0;
        const settledB = debtStatus(b, today).key === 'settled' ? 1 : 0;
        if (settledA !== settledB) return settledA - settledB;
        const dueA = String(a?.due_date || '9999-12-31').slice(0, 10);
        const dueB = String(b?.due_date || '9999-12-31').slice(0, 10);
        if (dueA !== dueB) return dueA.localeCompare(dueB);
        return String(a?.name || '').localeCompare(String(b?.name || ''));
      }),
  }));
}

/* ---------------- Add more / increase debt (v13.11.1) ----------------
 *
 * Increasing a debt ("borrowed more" / "lent more") raises the total
 * amount by exactly the increase and leaves paid_amount untouched, so
 * remaining rises by exactly the increase too (100 + 200 = 300, paid
 * preserved). No new SQL: an increase applied to an account is a
 * linked Debt transaction with debt_event='opening' (the existing
 * movement kind — it moves the account balance in the borrowing /
 * lending direction and never settles, see debtContribution), marked
 * by its description. A record-only increase must move no balance, so
 * it cannot be a transaction; it is stored as one structured history
 * line inside the debt's existing notes column (backup/restore carry
 * notes verbatim). History entries are editable/deletable: editing
 * adjusts the total by the exact delta, deleting removes exactly the
 * entry amount, paid/received always preserved.
 */

export const debtIncreaseLabel = (direction) => (
  normalizeDebtDirection(direction) === 'owed_to_me'
    ? 'Lent more' : 'Borrowed more'
);

/** Description marker for an applied increase transaction. */
export const debtIncreaseDescription = (debt) => (
  normalizeDebtDirection(debt?.direction) === 'owed_to_me'
    ? `Lent more to ${debt?.name || ''}`.trim()
    : `Borrowed more from ${debt?.name || ''}`.trim()
);

export const isDebtIncreaseTx = (tx) => (
  tx?.debt_event === 'opening'
  && (/^Borrowed more from /.test(String(tx?.description || ''))
    || /^Lent more to /.test(String(tx?.description || '')))
);

/**
 * Exact increase arithmetic. `applyToAccount` decides the signed
 * account-balance effect: borrowed more adds money (+), lent more
 * takes money out (−), record-only moves nothing (0). Paid/received
 * is carried through unchanged.
 */
export function planDebtIncrease(debt, increaseAmount, { applyToAccount = false } = {}) {
  const r = (v) => roundMoney(v, debt?.currency);
  const increase = r(increaseAmount);
  const amountBefore = r(debt?.amount);
  const paid = r(debt?.paid_amount);
  const amountAfter = r(amountBefore + increase);
  const owedToMe = normalizeDebtDirection(debt?.direction) === 'owed_to_me';
  return {
    increase,
    amountBefore,
    amountAfter,
    paidAmount: paid,
    remainingBefore: r(amountBefore - paid),
    remainingAfter: r(amountAfter - paid),
    accountDelta: applyToAccount ? (owedToMe ? -increase : increase) : 0,
  };
}

/** Exact edit/delete arithmetic for one history entry. */
export function planDebtIncreaseEdit(debt, entryAmount, nextAmount) {
  const r = (v) => roundMoney(v, debt?.currency);
  const before = r(entryAmount);
  const after = r(nextAmount);
  const totalBefore = r(debt?.amount);
  const paid = r(debt?.paid_amount);
  const totalAfter = r(totalBefore - before + after);
  return {
    entryBefore: before,
    entryAfter: after,
    delta: r(after - before),
    amountBefore: totalBefore,
    amountAfter: totalAfter,
    paidAmount: paid,
    remainingBefore: r(totalBefore - paid),
    remainingAfter: r(totalAfter - paid),
  };
}

/* Record-only history lines inside debts.notes. The JSON payload is
 * on its own line; user notes around it are preserved verbatim and
 * the marker lines are stripped wherever notes are displayed/edited. */
const INCREASE_MARKER_RE = /^\[\[FJ-DEBT-INCREASE (\{.*\})\]\]$/;

export function encodeRecordOnlyIncrease(entry) {
  const payload = {
    id: String(entry.id),
    date: String(entry.date || '').slice(0, 10),
    amount: r8(entry.amount),
    notes: String(entry.notes || ''),
  };
  return `[[FJ-DEBT-INCREASE ${JSON.stringify(payload)}]]`;
}

export function parseRecordOnlyIncreases(notes) {
  const entries = [];
  for (const line of String(notes || '').split('\n')) {
    const match = line.trim().match(INCREASE_MARKER_RE);
    if (!match) continue;
    try {
      const parsed = JSON.parse(match[1]);
      if (parsed?.id && Number.isFinite(Number(parsed.amount))) {
        entries.push({
          id: String(parsed.id),
          date: String(parsed.date || '').slice(0, 10),
          amount: r8(parsed.amount),
          notes: String(parsed.notes || ''),
        });
      }
    } catch { /* malformed marker line: ignored, never guessed */ }
  }
  return entries;
}

/** Notes with the structured history lines removed (for display/edit). */
export function stripRecordOnlyIncreases(notes) {
  return String(notes || '')
    .split('\n')
    .filter((line) => !INCREASE_MARKER_RE.test(line.trim()))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** User notes + history lines, rebuilt exactly (markers kept last). */
export function notesWithRecordOnlyIncreases(userNotes, entries) {
  const base = stripRecordOnlyIncreases(userNotes);
  const markers = (entries || []).map(encodeRecordOnlyIncrease);
  return [base, ...markers].filter(Boolean).join('\n');
}

/**
 * Full increase history for one debt from its linked transactions and
 * its notes, plus the applied / record-only / not-yet-applied split
 * of the total. The initial portion is the total minus all increases;
 * it counts as applied only when the initial opening transaction
 * exists. Amounts are in the debt currency (increase transactions are
 * always created in the debt currency).
 */
export function debtIncreaseHistory(debt, transactions = [], accountNames = null) {
  const r = (v) => roundMoney(v, debt?.currency);
  const linked = (transactions || []).filter(
    (tx) => tx?.debt_id != null && String(tx.debt_id) === String(debt?.id),
  );
  const accountNameOf = (id) => (
    accountNames?.get?.(String(id)) ?? accountNames?.[String(id)] ?? null
  );
  const applied = linked.filter(isDebtIncreaseTx).map((tx) => ({
    id: `tx:${tx.id}`,
    transaction_id: tx.id,
    kind: 'increase',
    applied: true,
    amount: r(tx.amount),
    currency: tx.currency || debt?.currency,
    date: String(tx.date || tx.occurred_on || '').slice(0, 10),
    account_id: tx.account_id ?? null,
    account_name: accountNameOf(tx.account_id),
    notes: tx.notes || '',
    description: tx.description || '',
  }));
  const recordOnly = parseRecordOnlyIncreases(debt?.notes).map((entry) => ({
    id: `note:${entry.id}`,
    transaction_id: null,
    kind: 'increase',
    applied: false,
    amount: entry.amount,
    currency: debt?.currency,
    date: entry.date,
    account_id: null,
    account_name: null,
    notes: entry.notes,
    description: '',
  }));
  const entries = [...applied, ...recordOnly]
    .sort((a, b) => String(a.date).localeCompare(String(b.date))
      || String(a.id).localeCompare(String(b.id)));
  const increaseTotal = r(entries.reduce((sum, e) => sum + e.amount, 0));
  const appliedIncreaseTotal = r(applied.reduce((sum, e) => sum + e.amount, 0));
  const recordOnlyIncreaseTotal = r(recordOnly.reduce((sum, e) => sum + e.amount, 0));
  const initialTx = debt?.opening_transaction_id
    ? linked.find((tx) => String(tx.id) === String(debt.opening_transaction_id)
      && tx.debt_event === 'opening' && !isDebtIncreaseTx(tx)) || null
    : null;
  const total = r(debt?.amount);
  const initialAmount = r(total - increaseTotal);
  const initialApplied = Boolean(initialTx);
  return {
    entries,
    increaseTotal,
    appliedIncreaseTotal,
    recordOnlyIncreaseTotal,
    initialAmount,
    initialApplied,
    initialTransactionId: initialTx?.id ?? null,
    // Portion of the total that has moved an account balance, the
    // record-only increase portion, and the initial portion that has
    // not been applied to any account yet (Apply to account applies
    // exactly this remainder, never the whole total twice).
    appliedAmount: r((initialApplied ? initialAmount : 0) + appliedIncreaseTotal),
    recordOnlyAmount: recordOnlyIncreaseTotal,
    unappliedAmount: initialApplied ? 0 : Math.max(0, initialAmount),
  };
}

/* Merge-on-create matching: same person (name or counterparty, exact
 * after trimming/case-folding), same direction, same currency. */
export const normalizePersonKey = (value) => String(value || '')
  .trim().replace(/\s+/g, ' ').toLowerCase();

export function debtPersonKeys(debt) {
  return [normalizePersonKey(debt?.name), normalizePersonKey(debt?.counterparty)]
    .filter(Boolean);
}

export function findDebtMergeCandidates(debts, candidate) {
  const direction = normalizeDebtDirection(candidate?.direction);
  const currency = String(candidate?.currency || '').toUpperCase();
  const keys = new Set(debtPersonKeys(candidate));
  if (!keys.size || !currency) return [];
  return (debts || []).filter((debt) => (
    normalizeDebtDirection(debt?.direction) === direction
    && String(debt?.currency || '').toUpperCase() === currency
    && debtPersonKeys(debt).some((key) => keys.has(key))
  ));
}
