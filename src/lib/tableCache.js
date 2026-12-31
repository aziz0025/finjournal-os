/* FinJournal OS v13.21.1 — short-lived cache of whole table reads.
 *
 * One page asks for several figures (list, summary, calendar,
 * analytics …) and each is computed from the same rows. Without this
 * every figure read the whole transactions table again. Now GET
 * requests that start within a few seconds share one read.
 *
 * Same safety rules as queryCache.js: memory only, one user at a
 * time, cleared on sign-out, and every change drops the tables it can
 * touch. Changes themselves always read the database directly.
 */
import { CACHE_FRESH_MS, pathRoot } from './queryCache.js';

const FINANCE_TABLES = ['transactions', 'transfers'];
const TRADE_TABLES = ['trades', 'trade_attachments'];
/* Large tables that a change under this path can never touch. A path
 * that is not listed drops everything. */
const UNTOUCHED = {
  transactions: TRADE_TABLES, transfers: TRADE_TABLES, goals: TRADE_TABLES,
  debts: TRADE_TABLES, accounts: TRADE_TABLES, categories: TRADE_TABLES,
  finance: TRADE_TABLES,
  trades: FINANCE_TABLES, trading: FINANCE_TABLES, 
  // Deleting a trading account deletes its transfers (v14.25.0).
  'trading-accounts': ['transactions'],
  budgets: [...FINANCE_TABLES, ...TRADE_TABLES],
  planning: [...FINANCE_TABLES, ...TRADE_TABLES],
  work: [...FINANCE_TABLES, ...TRADE_TABLES],
  shopping: [...FINANCE_TABLES, ...TRADE_TABLES],
  'exchange-rates': [...FINANCE_TABLES, ...TRADE_TABLES],
};
export const tablesUntouchedBy = (path) => UNTOUCHED[pathRoot(path)] || [];

export function createTableCache({ now = () => Date.now(), freshMs = CACHE_FRESH_MS } = {}) {
  const entries = new Map(); // table -> { startedAt, promise }
  let owner = null;
  return {
    get size() { return entries.size; },
    clear(keep = []) {
      for (const table of [...entries.keys()]) {
        if (!keep.includes(table)) entries.delete(table);
      }
    },
    /** Rows of `table` for `userId`; `load` runs at most once at a time. */
    async read(userId, table, load) {
      if (owner !== userId) { entries.clear(); owner = userId; }
      const hit = entries.get(table);
      if (hit && now() - hit.startedAt <= freshMs) return [...await hit.promise];
      const entry = { startedAt: now(), promise: load() };
      entries.set(table, entry);
      try {
        return [...await entry.promise];
      } catch (error) {
        if (entries.get(table) === entry) entries.delete(table);
        throw error;
      }
    },
  };
}

export const tableCache = createTableCache();
