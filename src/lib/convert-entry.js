/* =====================================================================
 * Converting an edited entry between Transaction and Transfer (v13.7.3)
 *
 * Transactions and transfers are different tables. Editing a
 * transaction and changing its Type to Transfer (or editing a transfer
 * and changing its Type to Income/Expenses/…) therefore cannot be an
 * UPDATE of the other table with the original row's id — that was the
 * v13.7.2 bug: the form sent PUT /transfers/<transaction-id> and the
 * adapter answered "Not found. (not_found)" because no transfer with
 * that id exists (and the reverse edit failed the same way).
 *
 * A type change across the transaction/transfer boundary is a
 * conversion instead:
 *   1. validate + create the new record (transfer or transaction),
 *   2. delete the original record (reversing its goal/debt/planning
 *      side effects exactly like a normal delete),
 *   3. if step 2 fails, compensate: restore the original's side
 *      effects and delete the new record again, so no duplicate is
 *      left behind; if the compensation itself fails, say so clearly
 *      and name both records so the user can remove the duplicate.
 *
 * There is no multi-table transaction available from the browser
 * (PostgREST runs one statement at a time and no SQL/RPC is added by
 * this version), so this is atomic-ish with rollback/compensation —
 * the same pattern the adapter already uses for transaction
 * create/update goal/debt adjustments.
 *
 * This module is pure (no Supabase import) so the merge rules and the
 * compensation orchestration are unit-testable; src/api.js supplies
 * the real create/delete/restore callbacks.
 * ===================================================================== */

const has = (body, key) => Boolean(body)
  && Object.prototype.hasOwnProperty.call(body, key);
const isBlank = (v) => v === null || v === undefined
  || (typeof v === 'string' && v.trim() === '');

/** True when an update body is shaped like a transfer (from/to accounts). */
export function isTransferPayload(body) {
  return has(body, 'from_account_id') || has(body, 'to_account_id');
}

/** True when an update body is shaped like a transaction (one account + type). */
export function isTransactionPayload(body) {
  return !isTransferPayload(body)
    && (has(body, 'account_id') || has(body, 'type_id') || has(body, 'subtype_id'));
}

/**
 * Transfer values for converting `existing` (a mapped transaction)
 * with the edited form `body`. Fields the form sent win; anything it
 * did not send is preserved from the original transaction (amount,
 * date, description, notes). `category_id` is taken from the body
 * when the key is present at all — including an explicit null, which
 * is how the form says "no transfer category chosen" after the old
 * (incompatible) category was cleared — and only falls back to the
 * original category when the caller sent no category at all (the
 * adapter then drops it if it is not a transfer category).
 * The original account becomes the From account when the form did
 * not choose one.
 */
export function transferBodyFromTransaction(existing, body = {}) {
  return {
    from_account_id: has(body, 'from_account_id') && !isBlank(body.from_account_id)
      ? body.from_account_id : existing.account_id,
    to_account_id: has(body, 'to_account_id') ? body.to_account_id : null,
    category_id: has(body, 'category_id')
      ? body.category_id : (existing.category_id ?? null),
    amount: has(body, 'amount') && !isBlank(body.amount)
      ? body.amount : existing.amount,
    ...(has(body, 'to_amount') ? { to_amount: body.to_amount } : {}),
    ...(has(body, 'exchange_rate') ? { exchange_rate: body.exchange_rate } : {}),
    fee: has(body, 'fee') && !isBlank(body.fee) ? body.fee : 0,
    date: has(body, 'date') && !isBlank(body.date)
      ? body.date
      : (has(body, 'occurred_on') && !isBlank(body.occurred_on)
        ? body.occurred_on : existing.date),
    description: has(body, 'description')
      ? body.description : (existing.description || ''),
    notes: has(body, 'notes') || has(body, 'note')
      ? (body.notes ?? body.note) : (existing.notes || ''),
  };
}

/**
 * Transaction values for converting `existing` (a mapped transfer)
 * with the edited form `body`. The From account and the sent amount
 * are the defaults (that is the money that left), date/description/
 * notes are preserved unless edited, and `currency` is only passed
 * through when the caller sent one — otherwise the adapter falls
 * back to the chosen account's currency instead of guessing.
 * Category follows the same explicit-null rule as above; a transfer
 * category is never silently carried onto an income/expense
 * transaction (the adapter drops it when no category was sent).
 */
export function transactionBodyFromTransfer(existing, body = {}) {
  return {
    account_id: has(body, 'account_id') && !isBlank(body.account_id)
      ? body.account_id : existing.from_account_id,
    type_id: has(body, 'type_id') ? body.type_id : null,
    subtype_id: has(body, 'subtype_id') ? body.subtype_id : null,
    category_id: has(body, 'category_id')
      ? body.category_id : (existing.category_id ?? null),
    ...(has(body, 'type') ? { type: body.type } : {}),
    ...(has(body, 'direction') && !isBlank(body.direction)
      ? { direction: body.direction } : {}),
    goal_id: has(body, 'goal_id') ? body.goal_id : null,
    debt_id: has(body, 'debt_id') ? body.debt_id : null,
    amount: has(body, 'amount') && !isBlank(body.amount)
      ? body.amount : existing.amount,
    ...(has(body, 'currency') && !isBlank(body.currency)
      ? { currency: body.currency } : {}),
    date: has(body, 'date') && !isBlank(body.date)
      ? body.date
      : (has(body, 'occurred_on') && !isBlank(body.occurred_on)
        ? body.occurred_on : existing.date),
    description: has(body, 'description')
      ? body.description : (existing.description || ''),
    notes: has(body, 'notes') || has(body, 'note')
      ? (body.notes ?? body.note) : (existing.notes || ''),
  };
}

export class EntryConversionError extends Error {
  constructor(message, { status = 500, code = 'conversion_failed', cause = null,
    duplicateRisk = false, createdId = null, originalId = null } = {}) {
    super(message);
    this.name = 'EntryConversionError';
    this.status = status;
    this.code = code;
    this.error_code = code;
    this.cause = cause;
    this.duplicateRisk = duplicateRisk;
    this.createdId = createdId;
    this.originalId = originalId;
  }
}

const reasonOf = (error) => {
  const message = error?.message || String(error || '');
  return message.replace(/\s*\((?:not_found|validation|conversion_failed)\)\s*$/, '')
    .replace(/\.*$/, '');
};

/**
 * Run one conversion with compensation.
 *
 *   createNew()        validate + insert the new record; must leave
 *                      nothing behind when it throws (the adapter's
 *                      create helpers already compensate their own
 *                      goal/debt adjustment).
 *   deleteOriginal()   delete the original record and reverse its
 *                      side effects; may throw part-way.
 *   restoreOriginal()  undo whatever deleteOriginal already did
 *                      (goal/debt amounts, planning links, …) while
 *                      the original still exists.
 *   deleteNew(created) remove the new record again (compensation).
 *
 * Returns the created record. Throws EntryConversionError with a
 * clear message in every failure mode: nothing changed, rolled back
 * with no duplicate, or — only when compensation itself fails —
 * both records may exist and are named.
 */
export async function runEntryConversion({
  fromLabel, toLabel, originalId = null,
  createNew, deleteOriginal, restoreOriginal = async () => {}, deleteNew,
}) {
  let created;
  try {
    created = await createNew();
  } catch (error) {
    throw new EntryConversionError(
      `Could not convert this ${fromLabel} to a ${toLabel}: ${reasonOf(error)}. `
      + 'Nothing was changed.',
      {
        status: error?.status || 500,
        code: error?.status === 422 ? 'validation' : 'conversion_failed',
        cause: error, originalId,
      },
    );
  }
  try {
    await deleteOriginal(created);
  } catch (error) {
    const rollbackErrors = [];
    try { await restoreOriginal(created); } catch (e) { rollbackErrors.push(e); }
    try { await deleteNew(created); } catch (e) { rollbackErrors.push(e); }
    if (rollbackErrors.length) {
      throw new EntryConversionError(
        `The new ${toLabel} was created, but the original ${fromLabel} could `
        + `not be removed (${reasonOf(error)}), and rolling back also failed `
        + `(${rollbackErrors.map(reasonOf).join('; ')}). Both records may now `
        + `exist — check the Transactions and Transfers lists and delete the `
        + `duplicate ${fromLabel} (id ${originalId}) or ${toLabel} `
        + `(id ${created?.id}) so the money is not counted twice, and check `
        + 'any linked goal/debt totals.',
        {
          status: 500, code: 'conversion_rollback_failed', cause: error,
          duplicateRisk: true, createdId: created?.id ?? null, originalId,
        },
      );
    }
    throw new EntryConversionError(
      `Could not convert this ${fromLabel} to a ${toLabel}: ${reasonOf(error)}. `
      + `The new ${toLabel} was removed again, so no duplicate was created `
      + `and the original ${fromLabel} is unchanged.`,
      {
        status: error?.status || 500, code: 'conversion_failed',
        cause: error, originalId, createdId: created?.id ?? null,
      },
    );
  }
  return created;
}
