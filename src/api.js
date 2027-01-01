/* =====================================================================
 * FinJournal OS — Supabase data adapter.
 *
 * The server frontend (ported verbatim) calls api(path, {method,
 * body}), apiBlob, apiUpload, getToken/setToken, asList,
 * describeError and sendHeartbeat with the FastAPI REST paths. This
 * module routes those paths to Supabase: Auth (email OTP), Postgres
 * tables behind owner-only RLS, Storage buckets `trade-attachments`
 * and `personal-backups`, and the Edge Functions `admin-actions`,
 * `delete-account`, `send-email`, `ai-assistant` and `market-prices`
 * (read-only IG market data; secrets stay in the Edge Function).
 *
 * Computed numbers come from src/lib/compute.js, ported from the
 * backend so both editions agree. FX: rate on or before the date
 * only, conversion through the base currency only, missing-rate
 * amounts excluded from base totals and flagged — never 1:1.
 *
 * Honest platform gaps (no fake success): whole-server backup /
 * restore, host CPU/RAM/disk metrics, local Ollama and reading Edge
 * Function email secrets from the browser are not available on
 * Supabase; those routes return explanatory errors/status instead.
 * ===================================================================== */

import { moneyDigits, moneyTolerance, plainNumber, roundMoney } from './lib/roundMoney.js';
import { supabase, isConfigured, SUPABASE_ANON_KEY, SUPABASE_URL } from './lib/supabase.js';
import { LOGO_REPORT_DATA_URI } from './lib/logo-data.js';
import {
  APP_VERSION, SUPPORTED_CURRENCIES, TYPE_STRUCTURE, LEGACY_TO_TYPE_KEY,
  TYPE_KEY_TO_LEGACY, DEFAULT_CATEGORIES, DEFAULT_SYMBOLS, BUDGET_KINDS,
  PLAN_KINDS, WORK_ENTRY_TYPES, SESSION_LABELS,
  num, numOrNull, r2, r8, sameId, isValidDateStr, parseMonth, monthBounds,
  monthKeyOf, monthLabel, monthRange, shiftMonth, addDays, daysBetween,
  isValidTimeZone, todayInTz, currentMonthInTz, parseDateTimeInput,
  isoInTz, tzAbbreviation, zonedParts, normalizeLegacyType,
  defaultSubtypeKey, FxContext, financeTotals, financeBreakdowns,
  categoryBreakdown, spendingByCategory, monthlyFinanceEntries,
  serializeAccount, serializeGoal, serializeDebt, goalContribution,
  debtContribution, periodBounds, overlapsPeriod, categoryDescendantIds,
  serializeBudget, serializePlan, itemKindTotals, totalsByKind,
  adherenceSummary, normalizeWorkEntryType, effectivePaid,
  workDurationMinutes, serializeWorkEntry, serializeWorkSettings,
  workSummary, workReport, normalizeSymbolName, displaySymbolName,
  netProfitLoss, riskAmountFromSymbol, tradeStatus, tradeResult, tradeEffectiveDate,
  tradeRiskReward, sessionLabelAt, marketClock, tradingAccountPayload,
  tradeAnalytics, resolveReportPeriod, recordedPeriod, reportDays, dailyFinanceEntries, buildAiSummary,
  formatMoney,
} from './lib/compute.js';
import { convertAmount, recordedRate, symbolCurrencyRate } from './lib/tradeFx.js';
import {
  buildTarGz, parseTarGz, parseBackupArchiveBytes, BackupArchiveError,
  normalizeArchiveEntryName, looksLikeTar, gzipBytes,
  sha256Hex, bytesToBase64, textToBytes, bytesToText,
  backupCountsNeedEnrichment, mergeBackupCounts, dataJsonCounts, findArchiveEntry,
} from './lib/adapter-backup.js';
import {
  buildReportPdfBlob, buildReportEmail, formatReportDate as fmtReportDate, loadPdfFont,
} from './lib/adapter-pdf.js';
import {
  applyRestoreDefaults, dropRestorePayloadColumn, pruneRestoreValues,
  restoreNaturalKey, runWithPgrst204Retry, sanitizeRestoreRow,
  sanitizedDbDetail,
} from './lib/restore-sanitize.js';
import {
  SHOPPING_PRESET_TYPES, duplicateListName, groupShoppingItemsBy,
  isTemplateList, listNameFromTemplate, mapLegacyShoppingClassification,
  isCustomShoppingItemName, nestShoppingHierarchy,
  shoppingItemNameForSave, shoppingTotals, sortShoppingHierarchyRows,
  sortShoppingItems, templateListName,
} from './lib/shopping.js';
import {
  bulkDeleteCountsMatch, bulkDeletePreview, normalizeBulkDeleteScope,
  transactionInBulkScope, transferInBulkScope,
} from './lib/bulk-delete.js';
import {
  isTransactionPayload, isTransferPayload, runEntryConversion,
  transactionBodyFromTransfer, transferBodyFromTransaction,
} from './lib/convert-entry.js';
import {
  ROLES, ROLE_LABELS, isStaff, isAdminLevel, canViewAudit,
  canManageTarget, canDeleteTarget, canSetModules, canSetRole,
} from './roles.js';
import {
  accountDisplayAmount, accountDisplayTotals, accountMatchesFinanceFilter,
  budgetDisplayAmounts, budgetMatchesFinanceFilter, dateInAnalyticsWindow,
  debtDisplayAmounts, earliestEntryMonth, intersectAnalyticsRange,
  debtMatchesFinanceFilter, directionTotalsWithTransfers,
  entryReceivedPaidTotals, filterFinanceTransactions,
  filterFinanceTransfers, filteredCumulativeTrend, filteredEntryMonths,
  financeCalculationScope, financeHierarchyIndex, goalDisplayAmounts,
  goalMatchesFinanceFilter, isFinanceFilterActive, normalizeFinanceFilter,
  overallAccountTotals, parseAnalyticsRangeParams, resolveAnalyticsRange,
  transferBaseMovement,
  transferCategoryRows, typeTotalsWithTransfers,
} from './lib/finance-filter.js';
import {
  debtIncreaseDescription, debtIncreaseHistory, findDebtMergeCandidates,
  isDebtIncreaseTx, notesWithRecordOnlyIncreases, parseRecordOnlyIncreases,
  planDebtIncrease, planDebtIncreaseEdit, stripRecordOnlyIncreases,
} from './lib/debts.js';
import {
  isCacheableGet, mutationInvalidatesCache, queryCache, userIdFromToken,
} from './lib/queryCache.js';
import { tableCache, tablesUntouchedBy } from './lib/tableCache.js';
import { liveRateRows } from './lib/marketRates.js';
import { normalizeLanguage } from './lib/i18n.js';
import {
  sideKey, tradingBalanceEvents, tradingIdOf, transferMovements, withTradingSides,
} from './lib/trading-money.js';
import { findDuplicates } from './lib/trade-import.js';

/* v13.17.9 shared query cache: instant page navigation from one
 * user-isolated, memory-only cache. See lib/queryCache.js for the
 * safety rules (sign-out clears, mutations invalidate, exactness-
 * critical reads are never cached). */
export function setCacheUser(userId) { queryCache.setUser(userId); }
export function clearApiCache() { queryCache.clear(); tableCache.clear(); }
function forgetCacheUser() { queryCache.setUser(null); tableCache.clear(); }
export function peekCached(path) {
  ensureCacheUser();
  return isCacheableGet(path) ? queryCache.peek(path) : undefined;
}
function ensureCacheUser() {
  if (!queryCache.userId) {
    const fromToken = userIdFromToken(getToken());
    if (fromToken) queryCache.setUser(fromToken);
  }
}
function emitCacheEvent(name, detail) {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(name, { detail }));
    }
  } catch { /* non-browser */ }
}

/* ---------------- token / session presence ---------------- */

const TOKEN_KEY = 'finjournal_os_token';
const storage = () => {
  try { return globalThis.localStorage || null; } catch { return null; }
};

export function getToken() {
  const store = storage();
  const token = store?.getItem(TOKEN_KEY);
  if (token) return token;
  // A persisted Supabase session also counts as signed in (the app
  // checks getToken() synchronously at startup, then /auth/me).
  if (store) {
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key && /^sb-.*-auth-token$/.test(key)) {
        try {
          const parsed = JSON.parse(store.getItem(key));
          const accessToken = parsed?.access_token || parsed?.currentSession?.access_token;
          if (accessToken) return accessToken;
        } catch { /* ignore malformed entry */ }
      }
    }
  }
  return null;
}

let suppressSignOut = false;
export function setToken(token) {
  const store = storage();
  if (token) {
    store?.setItem(TOKEN_KEY, token);
    const fromToken = userIdFromToken(token);
    if (fromToken) queryCache.setUser(fromToken);
  } else {
    // Sign-out: the shared page cache is cleared with the session,
    // so the next person on this device never sees these figures.
    forgetCacheUser();
    store?.removeItem(TOKEN_KEY);
    if (supabase && !suppressSignOut) {
      supabase.auth.signOut().catch(() => {});
    }
  }
}
function storeSessionToken(session) {
  if (session?.access_token) storage()?.setItem(TOKEN_KEY, session.access_token);
}
async function clearSession() {
  forgetCacheUser();
  storage()?.removeItem(TOKEN_KEY);
  if (supabase) {
    suppressSignOut = true;
    try { await supabase.auth.signOut(); } catch { /* already gone */ }
    suppressSignOut = false;
  }
}

/* ---------------- errors ---------------- */

export class ApiError extends Error {
  constructor(status, message, code = null, data = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.error_code = code;
    this.data = data;
  }
}
const fail = (status, message, code = null, data = null) => {
  throw new ApiError(status, message, code, data);
};
const validationError = (message) => fail(422, message, 'validation');
const notFound = (message = 'Not found.') => fail(404, message, 'not_found');

export function stripHtml(text) {
  return String(text || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}
export function friendlyValidationItem(item) {
  if (!item || typeof item !== 'object') return String(item || 'Invalid value.');
  const field = Array.isArray(item.loc) ? item.loc.filter((p) => p !== 'body').join('.') : '';
  const message = item.msg || item.message || 'Invalid value.';
  return field ? `${field}: ${message}` : message;
}
const STATUS_MESSAGES = {
  400: 'The request could not be completed.',
  401: 'Your session has expired. Please sign in again.',
  403: 'You do not have permission to do that.',
  404: 'Not found.',
  409: 'That conflicts with existing data.',
  413: 'That file is too large.',
  415: 'That file type is not supported.',
  422: 'Please check the values you entered.',
  429: 'Too many requests. Please wait a moment and try again.',
  500: 'Something went wrong. Please try again, or contact the administrator if it keeps happening.',
  502: 'The email service could not be reached. Please try again later.',
  503: 'The service is temporarily unavailable. Please try again later.',
  504: 'The request timed out. Please try again.',
};
export function parseApiError(status, payload) {
  let message = null;
  let code = null;
  if (payload && typeof payload === 'object') {
    const detail = payload.detail;
    if (typeof detail === 'string') message = detail;
    else if (Array.isArray(detail)) message = detail.map(friendlyValidationItem).join(' ');
    else if (detail && typeof detail === 'object') {
      message = detail.message || detail.detail || null;
      code = detail.error_code || detail.code || null;
    }
    if (!message) message = payload.message || payload.error_description || null;
    if (!code) code = payload.error_code || payload.code || null;
    if (typeof payload.error === 'string' && !message) message = payload.error;
  } else if (typeof payload === 'string' && payload.trim()) {
    message = stripHtml(payload);
  }
  if (status === 413) {
    return new ApiError(413, 'That file is too large.', 'file_too_large', payload);
  }
  return new ApiError(
    status,
    message || STATUS_MESSAGES[status] || 'Something went wrong. Please try again.',
    code,
    payload,
  );
}

export const EMAIL_ERROR_HINTS = {
  not_configured: 'Email is not configured yet. The administrator needs to set the '
    + 'send-email Edge Function secrets in the Supabase Dashboard (Edge Functions → '
    + 'Secrets): either SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and SMTP_FROM, '
    + 'or RESEND_API_KEY together with EMAIL_FROM. Sign-in codes also need the '
    + 'Supabase Auth email templates/SMTP configured under Authentication → Emails.',
  connection_failed: 'The email service could not be reached. Check the SMTP_HOST '
    + 'and SMTP_PORT Edge Function secrets in the Supabase Dashboard, then try again.',
  auth_failed: 'The email service rejected the sign-in. Check SMTP_USER and '
    + 'SMTP_PASS (or RESEND_API_KEY) in the Supabase Edge Function secrets.',
  recipient_rejected: 'The email service rejected the recipient address. '
    + 'Check that the account email address is correct.',
  send_failed: 'The email could not be sent. Check the send-email Edge Function '
    + 'secrets and logs in the Supabase Dashboard, then try again.',
};
EMAIL_ERROR_HINTS.email_not_configured = EMAIL_ERROR_HINTS.not_configured;

export function describeError(err) {
  if (!err) return 'Something went wrong. Please try again.';
  let text = err.message || String(err);
  const code = err.error_code || err.code;
  const hiddenCodes = ['network', 'offline', 'timeout'];
  if (code && !hiddenCodes.includes(code) && !String(code).startsWith('validation')
    && err.status !== 422 && !text.includes(code)) {
    text += ` (${code})`;
  }
  const hint = code ? EMAIL_ERROR_HINTS[code] : null;
  if (hint && !text.includes(hint)) text += ` ${hint}`;
  return text;
}

export const DEFAULT_TIMEOUT_MS = 30000;

export function asList(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return [];
  for (const key of ['items', 'results', 'data', 'types', 'subtypes', 'categories',
    'users', 'backups', 'attachments', 'accounts', 'trading_accounts',
    'movements', 'trades', 'symbols', 'rates', 'plans', 'budgets', 'entries',
    'goals', 'debts', 'transactions', 'transfers', 'shopping_lists',
    'shopping_items', 'lists']) {
    if (Array.isArray(data[key])) return data[key];
  }
  return [];
}

export function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename || 'download';
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Do not revoke quickly: on iOS the download may only start (or
  // be confirmed by the user) seconds later, and revoking the
  // object URL first saves a truncated backup file.
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/* ---------------- Supabase helpers ---------------- */

function requireConfigured() {
  if (!isConfigured || !supabase) {
    fail(503, 'FinJournal OS is not connected to Supabase yet. '
      + 'The administrator needs to set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.', 'not_configured');
  }
}
function mapDbError(error, fallbackStatus = 500) {
  if (!error) return new ApiError(fallbackStatus, STATUS_MESSAGES[fallbackStatus]);
  if (error instanceof ApiError) return error;
  const message = error.message || '';
  const code = error.code || '';
  const detail = sanitizedDbDetail(error);
  const suffix = detail ? ` (${detail})` : '';
  if (/debt_overpaid/.test(message)) {
    return new ApiError(409, 'This payment is more than the remaining amount. '
      + 'Another payment may have just been saved — refresh and check the debt.', 'debt_overpaid', error);
  }
  if (code === '23505' || /duplicate key|already exists/i.test(message)) {
    return new ApiError(409, `That already exists.${suffix}`, 'conflict', error);
  }
  if (code === '23503' || /foreign key/i.test(message)) {
    return new ApiError(422, `A linked record could not be found.${suffix}`, 'invalid_reference', error);
  }
  if (code === '23514' || /check constraint/i.test(message)) {
    return new ApiError(422, `Please check the values you entered.${suffix}`, 'validation', error);
  }
  if (code === '23502' || /not-null/i.test(message)) {
    return new ApiError(422, `A required value is missing.${suffix}`, 'validation', error);
  }
  if (code === '42501' || /row-level security|permission denied/i.test(message)) {
    return new ApiError(403, 'You do not have permission to do that.', 'forbidden', error);
  }
  if (code === 'PGRST204' || /could not find the '[a-z0-9_]+' column/i.test(message)) {
    // suffix carries the specific table.column (sanitizedDbDetail),
    // e.g. "(PGRST204, transfers.notes)" -- never a generic failure.
    return new ApiError(422, `The backup contains a field the database does not have.${suffix}`, 'schema_mismatch', error);
  }
  if (code === 'PGRST116') return new ApiError(404, 'Not found.', 'not_found', error);
  if (code === 'PGRST205' || /could not find the table|relation .* does not exist/i.test(message)) {
    return new ApiError(503, 'This part of FinJournal OS needs the latest '
      + 'database upgrade. The administrator needs to run upgrade-v13.20.3.sql '
      + 'in the Supabase SQL Editor, then reload the app.', 'schema_upgrade_required', error);
  }
  if (/jwt|session|token.*expired|not authenticated/i.test(message)) {
    return new ApiError(401, STATUS_MESSAGES[401], 'unauthorized', error);
  }
  if (/fetch|network|failed to fetch/i.test(message)) {
    return new ApiError(0, 'Could not reach the server. Check your connection and try again.', 'network', error);
  }
  return new ApiError(fallbackStatus, STATUS_MESSAGES[fallbackStatus] || message, code || null, error);
}
async function unwrap(promise, fallbackStatus = 500) {
  const { data, error } = await promise;
  if (error) throw mapDbError(error, fallbackStatus);
  return data;
}
/**
 * Every matching row. Each page continues after the last id of the
 * page before, so a row can never be skipped or read twice, even when
 * something is added or deleted meanwhile (v13.21.1). Rows come back
 * oldest first.
 */
async function selectAll(table, build) {
  const rows = [];
  const pageSize = 1000;
  // One row per user, keyed by user_id: it has no id column, and
  // sorting by one failed every personal backup (fixed v14.25.0).
  if (table === 'work_settings') {
    const query = supabase.from(table).select('*');
    return (await unwrap(build ? build(query) : query)) || [];
  }
  for (let lastId = null; ;) {
    let query = supabase.from(table).select('*');
    if (build) query = build(query);
    if (lastId !== null) query = query.gt('id', lastId);
    const data = await unwrap(query.order('id', { ascending: true }).limit(pageSize));
    for (const row of data || []) rows.push(row);
    if (!data || data.length < pageSize) break;
    lastId = data[data.length - 1].id;
  }
  return rows.sort((a, b) => {
    const [x, y] = [String(a.created_at || ''), String(b.created_at || '')];
    return x < y ? -1 : x > y ? 1 : 0;
  });
}
const ownRows = (ctx, table, build) => {
  const load = () => selectAll(table, (query) => {
    const q = query.eq('user_id', ctx.user.id);
    return build ? build(q) : q;
  });
  // Page reads share one read per table; changes read fresh.
  return ctx.sharedReads && !build
    ? tableCache.read(ctx.user.id, table, load) : load();
};
async function getOwned(ctx, table, id, message = 'Not found.') {
  if (id === null || id === undefined || id === '') notFound(message);
  const { data, error } = await supabase.from(table).select('*')
    .eq('id', id).eq('user_id', ctx.user.id).maybeSingle();
  if (error) throw mapDbError(error);
  if (!data) notFound(message);
  return data;
}
/** Owned row or null (no 404) — for cross-table conversion lookups. */
async function getOwnedOrNull(ctx, table, id) {
  if (id === null || id === undefined || id === '') return null;
  const { data, error } = await supabase.from(table).select('*')
    .eq('id', id).eq('user_id', ctx.user.id).maybeSingle();
  if (error) throw mapDbError(error);
  return data || null;
}
async function insertRow(table, values) {
  return unwrap(supabase.from(table).insert(values).select('*').single());
}
async function insertRows(table, valuesList) {
  if (!valuesList.length) return [];
  const inserted = [];
  for (let i = 0; i < valuesList.length; i += 500) {
    inserted.push(...await unwrap(supabase.from(table).insert(valuesList.slice(i, i + 500)).select('*')));
  }
  return inserted;
}
async function updateRow(table, id, values) {
  return unwrap(supabase.from(table).update(values).eq('id', id).select('*').single());
}
/**
 * One restore write (insert / upsert / update, single payload) with
 * PGRST204 self-healing (v13.3.3): if the live schema rejects a
 * column, drop exactly that column and retry, bounded, preserving
 * every other value (see runWithPgrst204Retry). `run(payload)` must
 * build a fresh Supabase query per call. A final failure is thrown
 * through mapDbError, naming the specific table.column.
 */
async function restoreWrite(table, payload, run) {
  const { data, error } = await runWithPgrst204Retry(table, payload, run);
  if (error) throw mapDbError(error);
  return data;
}
/**
 * Bulk restore insert (a backup collection, including legacy
 * screenshot attachments riding in the trade_attachments batch) with
 * the same PGRST204 self-healing per 500-row batch. Columns learned
 * to be absent live are dropped from later batches up front, so each
 * missing column costs one rejected attempt per collection, not one
 * per batch.
 */
async function insertRestoreRows(table, valuesList) {
  if (!valuesList.length) return [];
  const inserted = [];
  const learnedDrops = [];
  for (let i = 0; i < valuesList.length; i += 500) {
    let batch = valuesList.slice(i, i + 500);
    for (const column of learnedDrops) {
      batch = dropRestorePayloadColumn(batch, column).payload;
    }
    const { data, error, droppedColumns } = await runWithPgrst204Retry(
      table, batch,
      (current) => supabase.from(table).insert(current).select('*'));
    if (error) throw mapDbError(error);
    for (const column of droppedColumns) {
      if (!learnedDrops.includes(column)) learnedDrops.push(column);
    }
    inserted.push(...(data || []));
  }
  return inserted;
}
/**
 * Delete rows and verify something was actually deleted. RLS silently
 * filters out rows the caller may not touch, so a delete that matched
 * nothing must not report success: single-record deletes expect >= 1
 * row (the default) and throw 404 when 0 came back. Bulk deletes that
 * may legitimately match nothing (plan links, restore wipe, ...) pass
 * { expect: 0 }. Returns the number of rows deleted.
 */
async function deleteRows(table, build, { expect = 1 } = {}) {
  let query = supabase.from(table).delete();
  if (build) query = build(query);
  const deleted = await unwrap(query.select('id'));
  const count = Array.isArray(deleted) ? deleted.length : 0;
  if (expect >= 1 && count === 0) notFound();
  return count;
}
async function invokeEdge(name, body, { timeoutMs = 30_000, headers } = {}) {
  requireConfigured();
  // Bounded wait: a hung Edge Function must surface as an error the
  // page can retry, not spin forever (v13.14.5 Market timeouts).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let data; let error;
  try {
    ({ data, error } = await supabase.functions.invoke(name, {
      body, signal: controller.signal, ...(headers ? { headers } : {}),
    }));
  } catch (err) {
    if (controller.signal.aborted) {
      throw new ApiError(504, 'The server took too long to respond. Please try again.', 'edge_function_timeout');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
  if (error) {
    let payload = null;
    const status = error.context?.status || 502;
    try { payload = await error.context?.json(); } catch { /* non-JSON body */ }
    if (payload) throw parseApiError(status, payload);
    throw new ApiError(status, error.message || STATUS_MESSAGES[502], 'edge_function_error');
  }
  return data;
}
/** Market details via the market-prices Edge Function (v13.18.1,
 *  read-only IG snapshot for exactly 10 symbols; the chart, SMC
 *  robot, signals, candle collection/import, background
 *  evaluator and Telegram alerts were removed because the chart
 *  slowed the app). Body: {action:'snapshot'} only.
 *  Resolves {configured:false,...} (HTTP 200) when IG secrets are
 *  not set yet, so the Market page can show setup instructions. */
/* A signed-in user must never see Market's "Please sign in
 * again." while the rest of the app works: functions.invoke
 * would otherwise send whatever access token the client has
 * cached, which can be stale/expired (auto-refresh timer paused
 * in a hidden tab, another tab rotated the refresh token, …)
 * even though the session itself is still valid. So Market
 * always sends an explicit fresh token: refresh first when the
 * stored one is expired or about to expire, and on a 401
 * refresh once and retry once. Only when there is truly no
 * refreshable session does it report the same session-expired
 * message as the rest of the app. */
async function freshSessionToken({ forceRefresh = false } = {}) {
  requireConfigured();
  let session = await currentSession().catch(() => null);
  const expiresAtMs = Number(session?.expires_at || 0) * 1000;
  const stale = !session?.access_token
    || (expiresAtMs > 0 && expiresAtMs - Date.now() < 60_000);
  if (forceRefresh || stale) {
    const { data, error } = await supabase.auth.refreshSession();
    if (!error && data?.session?.access_token) session = data.session;
    else if (forceRefresh || !session?.access_token
      || (expiresAtMs > 0 && expiresAtMs <= Date.now())) {
      session = null;
    }
  }
  if (!session?.access_token) fail(401, STATUS_MESSAGES[401], 'unauthorized');
  storeSessionToken(session);
  return session.access_token;
}
export async function fetchMarketPrices(body = { action: 'snapshot' }) {
  const call = async (forceRefresh) => invokeEdge('market-prices', body, {
    timeoutMs: 25_000,
    headers: { Authorization: `Bearer ${await freshSessionToken({ forceRefresh })}` },
  });
  try {
    return await call(false);
  } catch (err) {
    if (err?.status !== 401) throw err;
    // Stale cached token: one forced refresh + one retry. If the
    // session is truly gone, freshSessionToken throws the app's
    // consistent session-expired message instead.
    return call(true);
  }
}
async function audit(action, details = {}) {
  try { await supabase.rpc('log_audit', { p_action: action, p_details: details }); } catch { /* best-effort */ }
}

/* ---------------- validation helpers ---------------- */

const isBlank = (v) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
function cleanText(value, { max = 10000, label = 'Value', required = false } = {}) {
  if (isBlank(value)) {
    if (required) validationError(`${label} is required.`);
    return '';
  }
  const text = String(value).trim();
  if (text.length > max) validationError(`${label} is too long (maximum ${max} characters).`);
  return text;
}
function cleanNullableText(value, options = {}) {
  if (isBlank(value)) return null;
  return cleanText(value, options);
}
function cleanNumber(value, {
  label = 'Amount', min = null, max = 1e15, required = false, allowZero = true,
} = {}) {
  if (isBlank(value)) {
    if (required) validationError(`${label} is required.`);
    return null;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) validationError(`${label} must be a number.`);
  if (Math.abs(n) > max) validationError(`${label} is too large.`);
  if (min !== null && n < min) validationError(`${label} must be at least ${min}.`);
  if (!allowZero && n === 0) validationError(`${label} must not be zero.`);
  return n;
}
const positiveAmount = (value, label = 'Amount') => {
  const n = cleanNumber(value, { label, required: true });
  if (n <= 0) validationError(`${label} must be greater than zero.`);
  return n;
};
function cleanCurrency(value, { label = 'Currency', fallback = null } = {}) {
  if (isBlank(value)) return fallback;
  const currency = String(value).trim().toUpperCase();
  if (!SUPPORTED_CURRENCIES.includes(currency)) {
    validationError(`${label} must be one of ${SUPPORTED_CURRENCIES.join(', ')}.`);
  }
  return currency;
}
function cleanDate(value, { label = 'Date', fallback = null } = {}) {
  if (isBlank(value)) return fallback;
  const date = String(value).slice(0, 10);
  if (!isValidDateStr(date)) validationError(`${label} must be a valid date (YYYY-MM-DD).`);
  return date;
}
function cleanMonth(value, { required = false } = {}) {
  if (isBlank(value)) {
    if (required) validationError('Month must be in YYYY-MM format (year 1900-2200).');
    return null;
  }
  const parsed = parseMonth(String(value));
  if (!parsed) validationError('Month must be in YYYY-MM format (year 1900-2200).');
  return parsed.key;
}
function cleanEnum(value, allowed, { label = 'Value', fallback = null } = {}) {
  if (isBlank(value)) return fallback;
  const text = String(value).trim();
  if (!allowed.includes(text)) validationError(`${label} must be one of: ${allowed.join(', ')}.`);
  return text;
}
const cleanId = (value) => (isBlank(value) ? null : String(value));
function parseIdList(value) {
  if (isBlank(value)) return [];
  const ids = [...new Set(String(value).split(',').map((s) => s.trim()).filter(Boolean))];
  if (ids.length > 200) validationError('Too many ids in the filter (maximum 200).');
  return ids;
}
/**
 * Unified Finance top filter (v13.7.5) from query params:
 * month (YYYY-MM, absent = All time), type_ids, subtype_ids,
 * category_ids, account_ids (comma lists; legacy singular type_id /
 * subtype_id / category_id / account_id merge in). Nothing selected
 * in a dimension means no filtering on that dimension. Exact
 * semantics for every Finance tab: src/lib/finance-filter.js.
 */
function parseFinanceFilter(query) {
  const ids = (plural, singular) => {
    const list = parseIdList(query.get(plural));
    if (query.get(singular)) list.push(query.get(singular));
    return [...new Set(list)];
  };
  return normalizeFinanceFilter({
    month: query.get('month') ? cleanMonth(query.get('month')) : null,
    typeIds: ids('type_ids', 'type_id'),
    subtypeIds: ids('subtype_ids', 'subtype_id'),
    categoryIds: ids('category_ids', 'category_id'),
    accountIds: ids('account_ids', 'account_id'),
  });
}
const financeFilterEcho = (filter) => ({
  month: filter.month,
  type_ids: filter.typeIds,
  subtype_ids: filter.subtypeIds,
  category_ids: filter.categoryIds,
  account_ids: filter.accountIds,
});
/**
 * FX view for the finance-filter aggregations: conversions still flag
 * missing currencies on the real context, but excluded-entry counts
 * are not recorded a second time (financeTotals/categoryBreakdown
 * already recorded the same entries).
 */
const fxQuiet = (fx) => ({
  base_currency: fx.base_currency,
  toBaseOrNone: (amount, currency, date) => fx.toBaseOrNone(amount, currency, date),
  convertBetween: (amount, from, to, date) => fx.convertBetween(amount, from, to, date),
});
function parseLimitOffset(query, defaultLimit = 500, maxLimit = 2000) {
  // The app's own lists ask for everything; they show 100 rows at a
  // time with "Show more" (v13.21.1).
  if (query.get('limit') === 'all') return { limit: Infinity, offset: 0 };
  const limit = query.get('limit') === null ? defaultLimit : Number(query.get('limit'));
  const offset = query.get('offset') === null ? 0 : Number(query.get('offset'));
  if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) {
    validationError(`Limit must be between 1 and ${maxLimit}.`);
  }
  if (!Number.isInteger(offset) || offset < 0 || offset > 1000000) {
    validationError('Offset must be a non-negative number.');
  }
  return { limit, offset };
}
const truthy = (value) => value === true || value === 'true' || value === '1' || value === 1;
// Types/subtypes default to include_archived=true (Ubuntu
// Query(default=True)); only an explicit false/0 hides archived rows.
const includeArchivedDefaultTrue = (query) => query.get('include_archived') === null
  || truthy(query.get('include_archived'));
const has = (body, key) => Boolean(body) && Object.prototype.hasOwnProperty.call(body, key);
const byCreated = (a, b) => String(a.created_at || '').localeCompare(String(b.created_at || ''))
  || String(a.id).localeCompare(String(b.id));

/* ---------------- profile / request context ---------------- */

const MODULE_KEYS = ['finance', 'trading', 'ai', 'reports', 'budget', 'planning', 'work', 'shopping'];
function normalizeModules(modules) {
  const source = modules && typeof modules === 'object' ? modules : {};
  const normalized = {};
  for (const key of MODULE_KEYS) {
    // Supabase default uses `budgets`; server key is `budget`. Sync both.
    const value = key === 'budget' ? (source.budget ?? source.budgets) : source[key];
    normalized[key] = value !== false;
  }
  normalized.budgets = normalized.budget;
  return normalized;
}
function serializeUser(profile, authUser = null) {
  const lastSeen = profile.last_seen_at || null;
  const online = lastSeen ? (Date.now() - Date.parse(lastSeen)) < 5 * 60 * 1000 : false;
  let emailVerified;
  if (authUser) emailVerified = Boolean(authUser.email_confirmed_at);
  else if (profile.status === 'unverified') emailVerified = false;
  else emailVerified = true; // pending/approved imply verified; blocked/rejected unknown
  return {
    id: profile.id,
    email: profile.email,
    full_name: profile.name || '',
    name: profile.name || '',
    role: ROLES.includes(profile.role) ? profile.role : 'user',
    status: profile.status || 'pending',
    email_verified: emailVerified,
    base_currency: profile.base_currency || 'EUR',
    timezone: profile.timezone || 'Europe/Berlin',
    // v13.17.9 per-user UI language; null before the SQL upgrade
    // (device language then applies, English by default).
    language: normalizeLanguage(profile.language),
    modules: normalizeModules(profile.modules),
    created_at: profile.created_at || null,
    last_seen_at: lastSeen,
    last_page: profile.current_page || null,
    online,
  };
}
const STATUS_MESSAGES_AUTH = {
  unverified: 'Please verify your email address first. Enter the 6-digit verification '
    + 'code that was emailed to you, then wait for administrator approval.',
  pending: 'Your account is pending administrator approval. You will be able to log in '
    + 'once it has been approved.',
  blocked: 'Your account has been blocked. Please contact the administrator.',
  rejected: 'Your account has been blocked. Please contact the administrator.',
};
async function fetchProfile(userId) {
  const { data, error } = await supabase.from('profiles').select('*')
    .eq('id', userId).maybeSingle();
  if (error) throw mapDbError(error);
  return data;
}
async function currentSession() {
  requireConfigured();
  const { data, error } = await supabase.auth.getSession();
  if (error) throw mapDbError(error, 401);
  return data?.session || null;
}
/**
 * Authenticated context; enforces approved status like the server.
 * Permission levels (v12.4.0 roles): admin = owner/admin, staff =
 * owner/admin/manager/support, audit = owner/admin/manager. Module
 * bypass is owner/admin only (ctx.isAdmin).
 */
/* True only while a cacheable page read builds its context (set and
 * read in the same tick, see route()). */
let nextContextShares = false;
async function requireContext({ module = null, admin = false, staff = false, audit = false } = {}) {
  const sharedReads = nextContextShares;
  nextContextShares = false;
  const session = await currentSession();
  if (!session?.user) fail(401, STATUS_MESSAGES[401], 'unauthorized');
  storeSessionToken(session);
  const readProfile = async () => [await fetchProfile(session.user.id)];
  const [profile] = await (sharedReads
    ? tableCache.read(session.user.id, 'own profile', readProfile) : readProfile());
  if (!profile) fail(401, STATUS_MESSAGES[401], 'unauthorized');
  if (profile.status !== 'approved') {
    const message = profile.status === 'pending'
      ? 'Your account is pending administrator approval.'
      : STATUS_MESSAGES_AUTH[profile.status] || STATUS_MESSAGES[403];
    fail(403, message, profile.status, { status: profile.status });
  }
  const role = ROLES.includes(profile.role) ? profile.role : 'user';
  const ctx = {
    user: session.user,
    profile,
    role,
    baseCurrency: profile.base_currency || 'EUR',
    timezone: isValidTimeZone(profile.timezone) ? profile.timezone : 'Europe/Berlin',
    modules: normalizeModules(profile.modules),
    isOwner: role === 'owner',
    isAdmin: isAdminLevel(role),
    isStaff: isStaff(role),
    canViewAudit: canViewAudit(role),
    sharedReads,
  };
  ctx.today = todayInTz(ctx.timezone);
  ctx.currentMonth = ctx.today.slice(0, 7);
  if (admin && !ctx.isAdmin) {
    fail(403, 'Owner or administrator access is required.', 'admin_required');
  }
  if (staff && !ctx.isStaff) fail(403, 'Staff access is required.', 'staff_required');
  if (audit && !ctx.canViewAudit) {
    fail(403, 'Owner, administrator or manager access is required.', 'audit_required');
  }
  if (module && !ctx.isAdmin && ctx.modules[module] === false) {
    fail(403, `The ${module} module is not enabled for your account. `
      + 'Please contact the administrator.', 'module_disabled');
  }
  return ctx;
}
const moduleEnabled = (ctx, module) => ctx.isAdmin || ctx.modules[module] !== false;

/* ---------------- row mappers (Supabase -> normalized) ---------------- */

const mapAccount = (row) => ({
  id: row.id, name: row.name, type: row.kind || 'bank', currency: row.currency,
  opening_balance: num(row.opening_balance), archived: row.archived,
  color: row.color, icon: row.icon, notes: row.notes, sort_order: row.sort_order,
  is_default: row.is_default, created_at: row.created_at,
});
const mapType = (row) => ({
  id: row.id, name: row.name, key: row.system_key || null, color: row.color,
  icon: row.icon, archived: row.archived, sort_order: row.sort_order,
  is_system: row.is_system, created_at: row.created_at,
});
const mapSubtype = (row) => ({
  id: row.id, type_id: row.type_id, name: row.name, key: row.system_key || null,
  color: row.color, icon: row.icon, archived: row.archived,
  sort_order: row.sort_order, is_system: row.is_system,
  default_direction: row.default_direction || 'payment', created_at: row.created_at,
});
const mapCategory = (row) => ({
  id: row.id, name: row.name, type: normalizeLegacyType(row.type_key) || 'expense',
  subtype_id: row.subtype_id, parent_id: row.parent_id, color: row.color,
  icon: row.icon, archived: row.archived, sort_order: row.sort_order,
  created_at: row.created_at,
});
const mapTransaction = (row) => ({
  id: row.id, account_id: row.account_id, category_id: row.category_id,
  type_id: row.type_id, subtype_id: row.subtype_id,
  type: normalizeLegacyType(row.type_key) || 'expense',
  direction: row.direction || 'payment', goal_id: row.goal_id, debt_id: row.debt_id,
  debt_event: row.debt_event || '', amount: num(row.amount), currency: row.currency,
  date: row.occurred_on, description: row.description || '',
  notes: row.notes ?? row.note ?? '', created_at: row.created_at,
  // What this row already added to its goal/debt total; null = not
  // recorded yet (schema 0034, see "atomic goal/debt totals").
  goal_effect: row.goal_effect ?? null, debt_effect: row.debt_effect ?? null,
});
const mapTransfer = (row) => ({
  id: row.id, from_account_id: row.from_account_id ?? null, to_account_id: row.to_account_id ?? null,
  from_trading_account_id: row.from_trading_account_id ?? null,
  to_trading_account_id: row.to_trading_account_id ?? null,
  category_id: row.category_id, amount: num(row.from_amount),
  to_amount: numOrNull(row.to_amount), exchange_rate: numOrNull(row.rate),
  fee: num(row.fee), date: row.occurred_on, description: row.description || '',
  notes: row.notes ?? row.note ?? '',
  created_at: row.created_at,
});
const mapGoal = (row) => ({
  id: row.id, name: row.name, target_amount: num(row.target_amount),
  current_amount: num(row.current_amount), currency: row.currency,
  target_date: row.deadline || null, status: row.status, notes: row.notes,
  color: row.color, icon: row.icon, archived: row.archived, created_at: row.created_at,
});
const mapDebt = (row) => ({
  id: row.id, name: row.name, counterparty: row.counterparty || '',
  direction: row.direction || (row.kind === 'owed' ? 'owed_to_me' : 'owed_by_me'),
  amount: num(row.amount), paid_amount: num(row.paid_amount), currency: row.currency,
  due_date: row.due_date, notes: row.notes || '', account_id: row.account_id,
  start_date: row.start_date, record_only: row.record_only,
  opening_transaction_id: row.opening_transaction_id, status: row.status,
  created_at: row.created_at,
});
const mapBudget = (row) => ({
  id: row.id, kind: row.kind, name: row.name || '', period_type: row.period_type,
  month: row.month, year: row.year, start_date: row.period_start, end_date: row.period_end,
  planned_amount: num(row.amount), currency: row.currency, type_id: row.type_id,
  subtype_id: row.subtype_id, category_id: row.category_id, account_id: row.account_id,
  goal_id: row.goal_id, debt_id: row.debt_id, alert_threshold: row.alert_threshold,
  capital_amount: numOrNull(row.capital_amount),
  max_risk_percent: numOrNull(row.max_risk_percent),
  daily_loss_limit: numOrNull(row.daily_loss_limit),
  weekly_loss_limit: numOrNull(row.weekly_loss_limit),
  notes: row.notes || '', archived: row.archived, created_at: row.created_at,
});
const mapPlan = (row) => ({
  id: row.id, kind: row.kind, title: row.name || '', name: row.name || '',
  period_type: row.period_type, month: row.month, year: row.year,
  start_date: row.period_start, end_date: row.period_end,
  planned_amount: num(row.planned_amount), currency: row.currency,
  type_id: row.type_id, subtype_id: row.subtype_id, category_id: row.category_id,
  account_id: row.account_id, notes: row.notes || '', archived: row.archived,
  created_at: row.created_at,
});
const mapRate = (row) => ({
  id: row.id, currency: row.quote_currency, base_currency: row.base_currency,
  rate: num(row.rate), date: row.rate_date, note: row.note || '',
  created_at: row.created_at,
});
const mapWorkSettings = (row, baseCurrency) => ({
  contract_hours_per_week: num(row?.contract_hours_week, 40),
  contract_hours_per_month: num(row?.contract_hours_month, 173.33),
  daily_overtime_threshold_hours: num(row?.daily_overtime_threshold_hours, 8),
  hourly_wage: numOrNull(row?.hourly_wage),
  wage_currency: row?.currency || baseCurrency,
});
const mapWorkEntry = (row) => ({
  id: row.id, date: row.work_date,
  start_time: row.start_time ? String(row.start_time).slice(0, 5) : null,
  end_time: row.end_time ? String(row.end_time).slice(0, 5) : null,
  break_minutes: num(row.break_minutes),
  entry_type: normalizeWorkEntryType(row.kind),
  shift_name: row.shift_name || '', workplace: row.workplace || '',
  notes: row.note || '', paid: row.paid !== false, created_at: row.created_at,
});
const mapShoppingList = (row) => ({
  id: row.id, name: row.name || '', date: row.list_date || null,
  list_date: row.list_date || null, store: row.store || '',
  notes: row.notes || '', is_template: row.is_template === true,
  template: row.is_template === true, created_at: row.created_at,
  updated_at: row.updated_at || null,
});
const mapShoppingItem = (row) => ({
  id: row.id, list_id: row.list_id, name: row.name || '',
  quantity: num(row.quantity, 1), qty: num(row.quantity, 1),
  unit: row.unit || '', type: row.type || '', item_type: row.type || '',
  subtype: row.subtype || '', category: row.category || '',
  shopping_type_id: row.shopping_type_id || null,
  shopping_category_id: row.shopping_category_id || null,
  note: row.note || '', checked: row.checked === true,
  checked_at: row.checked_at || null,
  sort_order: num(row.sort_order), created_at: row.created_at,
  updated_at: row.updated_at || null,
});
const mapShoppingType = (row) => ({
  id: row.id, name: row.name || '', preset_key: row.preset_key || null,
  sort_order: num(row.sort_order), created_at: row.created_at,
  updated_at: row.updated_at || null,
});
const mapShoppingCategory = (row) => ({
  id: row.id, shopping_type_id: row.shopping_type_id,
  name: row.name || '', preset_key: row.preset_key || null,
  sort_order: num(row.sort_order), created_at: row.created_at,
  updated_at: row.updated_at || null,
});
const mapTradingAccount = (row) => ({
  id: row.id, broker_name: row.broker_name || '',
  account_number: row.account_number ?? '', account_type: row.account_type || 'real',
  platform: row.platform || '', server_name: row.server_name || '',
  currency: row.currency || 'USD', leverage: num(row.leverage, 100),
  initial_balance: num(row.initial_balance), notes: row.notes || '',
  is_default: row.is_default, archived: row.archived, created_at: row.created_at,
  in_total_balance: row.in_total_balance ?? null,
});
const mapMovement = (row) => ({
  id: row.id, trading_account_id: row.trading_account_id, kind: row.kind,
  amount: num(row.amount), date: row.occurred_on, note: row.note || '',
  created_at: row.created_at,
});
const mapSymbol = (row) => ({
  id: row.id, name: row.name, contract_size: num(row.contract_size),
  pip_size: num(row.pip_size), pip_value_per_lot: numOrNull(row.pip_value_per_lot),
  digits: num(row.digits), currency: row.currency, archived: row.archived,
  sort_order: num(row.sort_order), created_at: row.created_at,
});
const mapTrade = (row) => ({
  id: row.id, trading_account_id: row.trading_account_id, symbol_id: row.symbol_id,
  instrument: row.instrument, direction: row.direction, order_type: row.order_type,
  status: row.status, result: row.result, close_reason: row.close_reason,
  entry_price: numOrNull(row.entry_price), exit_price: numOrNull(row.exit_price),
  stop_loss: numOrNull(row.stop_loss), take_profit: numOrNull(row.take_profit),
  lot_size: numOrNull(row.lot_size), risk_amount: numOrNull(row.risk_amount),
  risk_percent: numOrNull(row.risk_percent),
  // Net everywhere; the row keeps the gross result and the costs.
  profit_loss: netProfitLoss(row.pnl, row.commission, row.swap),
  gross_profit_loss: numOrNull(row.pnl), open_profit_loss: numOrNull(row.open_pnl),
  mae: numOrNull(row.mae), mfe: numOrNull(row.mfe),
  commission: numOrNull(row.commission), swap: numOrNull(row.swap),
  currency: row.currency || 'USD', strategy: row.strategy || '',
  // Robot trades arrive without a session: worked out here (v14.21.0).
  ...(row.source === 'ctrader' && row.session_auto !== false && row.opened_at ? {
    session: sessionLabelAt(new Date(row.opened_at)),
    close_session: row.closed_at ? sessionLabelAt(new Date(row.closed_at)) : null,
  } : { session: row.session || 'Other', close_session: row.close_session }),
  risk_auto: row.risk_auto !== false, session_auto: row.session_auto !== false,
  opened_at: row.opened_at, closed_at: row.closed_at, notes: row.notes || '',
  emotions: row.emotions || '', source: row.source || 'manual',
  created_at: row.created_at,
});
const mapAttachment = (row) => ({
  id: row.id, trade_id: row.trade_id, storage_path: row.storage_path,
  filename: row.file_name, content_type: row.content_type,
  size_bytes: num(row.size_bytes), caption: row.caption, label: row.label,
  created_at: row.created_at,
});

/* ---------------- context data loaders ---------------- */

async function loadRates(ctx) {
  if (!ctx._rates) ctx._rates = (await ownRows(ctx, 'exchange_rates')).map(mapRate);
  return ctx._rates;
}
/* v14.12.0: where Settings has no rate, amounts of the last days use the
   live Market rate. The snapshot is shared for a few minutes; a slow or
   failed Market never holds a page back, it only means "no rate". */
const FX_MARKET_MS = 5 * 60_000;
const FX_MARKET_WAIT_MS = 2500;
const fxMarket = { at: 0, snapshot: null, pending: null };
function fxMarketSnapshot() {
  if (fxMarket.at && Date.now() - fxMarket.at < FX_MARKET_MS) return fxMarket.snapshot;
  if (!fxMarket.pending) {
    fxMarket.pending = fetchMarketPrices({ action: 'snapshot' })
      .then((snapshot) => { fxMarket.snapshot = snapshot; }, () => { /* keep the last one */ })
      .finally(() => { fxMarket.at = Date.now(); fxMarket.pending = null; });
  }
  if (fxMarket.snapshot) return fxMarket.snapshot; // renewed in the background
  return Promise.race([
    fxMarket.pending.then(() => fxMarket.snapshot),
    new Promise((resolve) => { setTimeout(() => resolve(fxMarket.snapshot), FX_MARKET_WAIT_MS); }),
  ]);
}
async function loadRatesWithLive(ctx) {
  const rates = await loadRates(ctx);
  if (!ctx._liveRates) {
    const live = (snapshot) => liveRateRows({
      snapshot, base: ctx.baseCurrency, rates, currencies: SUPPORTED_CURRENCIES, today: ctx.today,
    });
    ctx._liveRates = live(await fxMarketSnapshot());
  }
  return [...rates, ...ctx._liveRates];
}
async function fxFor(ctx) {
  if (!ctx._fx) ctx._fx = await freshFx(ctx);
  return ctx._fx;
}
const freshFx = async (ctx) => new FxContext(ctx.baseCurrency, await loadRatesWithLive(ctx));
/** The user's own rates only: for amounts that are already recorded. */
const ownFx = async (ctx) => new FxContext(ctx.baseCurrency, await loadRates(ctx));

async function loadHierarchy(ctx) {
  if (ctx._hierarchy) return ctx._hierarchy;
  let [typeRows, subtypeRows] = await Promise.all([
    ownRows(ctx, 'transaction_types'), ownRows(ctx, 'subtypes'),
  ]);
  const presentKeys = new Set(typeRows.map((r) => r.system_key).filter(Boolean));
  if (TYPE_STRUCTURE.some((t) => !presentKeys.has(t.key))) {
    try { await supabase.rpc('seed_user_types', { p_user_id: ctx.user.id }); } catch { /* RLS/old schema */ }
    tableCache.clear();
    [typeRows, subtypeRows] = await Promise.all([
      ownRows(ctx, 'transaction_types'), ownRows(ctx, 'subtypes'),
    ]);
  }
  const types = typeRows.map(mapType).sort((a, b) => (a.archived - b.archived)
    || num(a.sort_order) - num(b.sort_order) || byCreated(a, b));
  const subtypes = subtypeRows.map(mapSubtype).sort((a, b) => (a.archived - b.archived)
    || num(a.sort_order) - num(b.sort_order) || byCreated(a, b));
  ctx._hierarchy = {
    types, subtypes,
    typesById: new Map(types.map((t) => [String(t.id), t])),
    subtypesById: new Map(subtypes.map((s) => [String(s.id), s])),
    typeByKey: new Map(types.filter((t) => t.key).map((t) => [t.key, t])),
  };
  return ctx._hierarchy;
}
async function loadCategories(ctx, { seedDefaults = false } = {}) {
  if (ctx._categories && !seedDefaults) return ctx._categories;
  let rows = await ownRows(ctx, 'categories');
  const hierarchy = await loadHierarchy(ctx);
  const subtypeFor = (legacy, name) => {
    const type = hierarchy.typeByKey.get(LEGACY_TO_TYPE_KEY[legacy]);
    if (!type) return null;
    const key = defaultSubtypeKey(legacy, name);
    return hierarchy.subtypes.find((s) => sameId(s.type_id, type.id) && s.key === key)
      || hierarchy.subtypes.find((s) => sameId(s.type_id, type.id)) || null;
  };
  if (rows.length === 0 && seedDefaults) {
    const inserts = DEFAULT_CATEGORIES.map((category, index) => ({
      user_id: ctx.user.id,
      name: category.name,
      type_key: category.type,
      subtype_id: subtypeFor(category.type, category.name)?.id || null,
      color: category.color, icon: category.icon, sort_order: index,
    }));
    rows = await insertRows('categories', inserts);
  } else {
    // Backfill subtype links for legacy categories, like the backend.
    const missing = rows.filter((row) => !row.subtype_id);
    for (const row of missing) {
      const legacy = normalizeLegacyType(row.type_key) || 'expense';
      const subtype = subtypeFor(legacy, row.name);
      if (subtype) {
        await unwrap(supabase.from('categories').update({ subtype_id: subtype.id })
          .eq('id', row.id).eq('user_id', ctx.user.id));
        row.subtype_id = subtype.id;
      }
    }
  }
  const categories = rows.map(mapCategory)
    .sort((a, b) => (a.archived - b.archived) || num(a.sort_order) - num(b.sort_order) || byCreated(a, b));
  ctx._categories = {
    categories,
    categoriesById: new Map(categories.map((c) => [String(c.id), c])),
  };
  return ctx._categories;
}
async function financeContext(ctx) {
  const [hierarchy, categoryData, fx] = await Promise.all([
    loadHierarchy(ctx), loadCategories(ctx), fxFor(ctx),
  ]);
  return { ...hierarchy, ...categoryData, fx };
}
const loadTransactions = async (ctx) => (await ownRows(ctx, 'transactions')).map(mapTransaction);
const loadTransfers = async (ctx) => nameTradingSides(ctx,
  (await ownRows(ctx, 'transfers')).map(mapTransfer));
/** Trading accounts are only read when a transfer uses one (v14.25.0). */
async function nameTradingSides(ctx, transfers) {
  if (!transfers.some((t) => t.from_trading_account_id || t.to_trading_account_id)) return transfers;
  return withTradingSides(transfers,
    (await ownRows(ctx, 'trading_accounts')).map(mapTradingAccount), moduleEnabled(ctx, 'trading'));
}
/** Deposits, withdrawals … recorded by hand plus those from transfers. */
async function loadMovements(ctx, transfers = null) {
  const [rows, moved] = await Promise.all([
    ownRows(ctx, 'trading_cash_movements'), transfers || loadTransfers(ctx),
  ]);
  return [...rows.map(mapMovement), ...transferMovements(moved)];
}
/**
 * Trading accounts as part of the user's money (v14.25.0): every
 * account with its balance in the base currency; `counted` are the
 * ones in the total balance. Open (floating) PnL is not money yet.
 */
async function tradingMoney(ctx, transfers, fx) {
  if (!moduleEnabled(ctx, 'trading')) return { accounts: [], counted: [], movements: [], trades: [] };
  const own = (await ownRows(ctx, 'trading_accounts')).map(mapTradingAccount);
  if (!own.length) return { accounts: [], counted: [], movements: [], trades: [] };
  const [movements, trades] = await Promise.all([loadMovements(ctx, transfers), loadTrades(ctx)]);
  const accounts = own.map((account) => {
    const payload = tradingAccountPayload(account,
      movements.filter((m) => sameId(m.trading_account_id, account.id)), trades);
    const counted = payload.counts_in_total;
    const balanceBase = fx.toBaseOrNone(payload.balance, payload.currency, ctx.today);
    if (counted && balanceBase === null) fx.recordExcluded(payload.currency, payload.balance);
    return {
      id: account.id, name: [payload.broker_name, payload.account_number].filter(Boolean).join(' · ') || 'Trading account',
      type: 'trading', account_type: payload.account_type, currency: payload.currency,
      archived: payload.archived, counts_in_total: counted,
      initial_balance: payload.initial_balance, balance: payload.balance,
      balance_base: balanceBase === null ? null : r2(balanceBase),
      display_amount: payload.balance,
      display_amount_base: balanceBase === null ? null : r2(balanceBase),
    };
  });
  return { accounts, counted: accounts.filter((a) => a.counts_in_total), movements, trades };
}
const loadAccounts = async (ctx) => (await ownRows(ctx, 'accounts')).map(mapAccount)
  .sort((a, b) => (a.archived - b.archived) || num(a.sort_order) - num(b.sort_order) || byCreated(a, b));
const loadTrades = async (ctx) => (await ownRows(ctx, 'trades')).map(mapTrade);

/* ---------------- finance serializers ---------------- */

function systemDisplay(key, color, icon, structure) {
  // Schema seeding may leave default color/icon; server parity expects
  // the structure colours/icons until the user customises them.
  const spec = structure?.find((entry) => entry.key === key);
  if (!spec) return { color: color || '#63f1e3', icon: icon || '' };
  return {
    color: !color || color === '#63f1e3' ? spec.color : color,
    icon: icon || spec.icon,
  };
}
function serializeSubtype(subtype) {
  const parentSpec = TYPE_STRUCTURE.find((t) => t.subtypes.some((s) => s.key === subtype.key
    && (subtype.key !== 'fixed' && subtype.key !== 'variable' || true)));
  const spec = TYPE_STRUCTURE.flatMap((t) => t.subtypes).find((s) => s.key === subtype.key);
  const display = systemDisplay(subtype.key, subtype.color, subtype.icon, spec ? [spec] : []);
  void parentSpec;
  return {
    id: subtype.id, type_id: subtype.type_id, name: subtype.name, key: subtype.key,
    color: display.color, colour: display.color, icon: display.icon,
    archived: Boolean(subtype.archived), sort_order: num(subtype.sort_order),
    is_system: Boolean(subtype.is_system),
    default_direction: subtype.default_direction,
    direction: subtype.default_direction,
  };
}
function serializeType(type, subtypes = null) {
  const display = systemDisplay(type.key, type.color, type.icon, TYPE_STRUCTURE);
  const payload = {
    id: type.id, name: type.name, key: type.key,
    color: display.color, colour: display.color, icon: display.icon,
    archived: Boolean(type.archived), sort_order: num(type.sort_order),
    is_system: Boolean(type.is_system),
  };
  if (subtypes) {
    payload.subtypes = subtypes.filter((s) => sameId(s.type_id, type.id)).map(serializeSubtype);
  }
  return payload;
}
function serializeCategory(category, hierarchy) {
  const subtype = category.subtype_id != null
    ? hierarchy.subtypesById.get(String(category.subtype_id)) : null;
  const type = subtype ? hierarchy.typesById.get(String(subtype.type_id)) : null;
  const legacy = type?.key ? (TYPE_KEY_TO_LEGACY[type.key] || category.type) : category.type;
  const labelParts = [type?.name, subtype?.name, category.name].filter(Boolean);
  return {
    id: category.id, name: category.name, type: legacy,
    subtype_id: category.subtype_id ?? null,
    type_id: type?.id ?? null, type_name: type?.name || null,
    type_key: type?.key || LEGACY_TO_TYPE_KEY[legacy] || null,
    subtype_name: subtype?.name || null, subtype_key: subtype?.key || null,
    label: labelParts.join(' · '),
    parent_id: category.parent_id ?? null,
    color: category.color || '#63f1e3', colour: category.color || '#63f1e3',
    icon: category.icon || '', archived: Boolean(category.archived),
    sort_order: num(category.sort_order),
  };
}
function serializeTransaction(tx, hierarchy) {
  const subtype = tx.subtype_id != null ? hierarchy.subtypesById.get(String(tx.subtype_id)) : null;
  const type = subtype ? hierarchy.typesById.get(String(subtype.type_id))
    : tx.type_id != null ? hierarchy.typesById.get(String(tx.type_id)) : null;
  return {
    id: tx.id, account_id: tx.account_id, category_id: tx.category_id ?? null,
    type_id: tx.type_id ?? null, subtype_id: tx.subtype_id ?? null,
    type_name: type?.name || null, subtype_name: subtype?.name || null,
    type: tx.type, direction: tx.direction,
    goal_id: tx.goal_id ?? null, debt_id: tx.debt_id ?? null,
    debt_event: tx.debt_event || '',
    amount: r8(tx.amount),
    signed_amount: r8(tx.direction === 'receive' ? tx.amount : -tx.amount),
    currency: tx.currency, date: tx.date,
    description: tx.description || '', notes: tx.notes || '',
    created_at: tx.created_at || null,
  };
}
function serializeTransfer(transfer, accountsById) {
  return {
    id: transfer.id,
    from_account_id: transfer.from_account_id,
    to_account_id: transfer.to_account_id,
    from_trading_account_id: transfer.from_trading_account_id ?? null,
    to_trading_account_id: transfer.to_trading_account_id ?? null,
    from_account_name: transfer.from_account_name || null,
    to_account_name: transfer.to_account_name || null,
    category_id: transfer.category_id ?? null,
    amount: r8(transfer.amount),
    to_amount: transfer.to_amount === null ? null : r8(transfer.to_amount),
    exchange_rate: transfer.exchange_rate,
    from_currency: accountsById.get(String(transfer.from_account_id))?.currency || transfer.from_currency || null,
    to_currency: accountsById.get(String(transfer.to_account_id))?.currency || transfer.to_currency || null,
    fee: r8(transfer.fee), date: transfer.date,
    description: transfer.description || '', notes: transfer.notes || '',
    created_at: transfer.created_at || null,
  };
}

/* ---------------- auth routes ---------------- */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function cleanEmail(value) {
  const email = cleanText(value, { label: 'Email', max: 320, required: true }).toLowerCase();
  if (!EMAIL_RE.test(email)) validationError('Please enter a valid email address.');
  return email;
}
function cleanPassword(value, { label = 'Password', min = 0 } = {}) {
  if (typeof value !== 'string' || value.length === 0) validationError(`${label} is required.`);
  if (value.length < min) validationError(`${label} must be at least ${min} characters.`);
  if (value.length > 1024) validationError(`${label} is too long.`);
  return value;
}
function mapAuthError(error, fallbackMessage) {
  const message = error?.message || '';
  if (/invalid login credentials/i.test(message)) {
    return new ApiError(401, 'Invalid email or password.', 'invalid_credentials');
  }
  if (/email not confirmed/i.test(message)) {
    return new ApiError(403, STATUS_MESSAGES_AUTH.unverified, 'unverified',
      { status: 'unverified', verification_required: true });
  }
  if (/already registered|already exists|user already/i.test(message)) {
    return new ApiError(409, 'An account with this email address already exists.', 'email_exists');
  }
  if (/rate limit|too many requests|over_email_send_rate_limit/i.test(message)) {
    return new ApiError(429, 'Too many requests. Please wait a moment and try again.', 'rate_limited');
  }
  if (/password.*(weak|short|at least)/i.test(message)) {
    return new ApiError(422, 'Password must be at least 8 characters.', 'validation');
  }
  if (/smtp|email.*(send|delivery)|error sending/i.test(message)) {
    return new ApiError(503, 'The verification email could not be sent. '
      + 'Please contact the administrator.', 'not_configured');
  }
  if (/fetch|network/i.test(message)) {
    return new ApiError(0, 'Could not reach the server. Check your connection and try again.', 'network');
  }
  return new ApiError(400, fallbackMessage || message || STATUS_MESSAGES[400], 'auth_error');
}
async function reauthenticate(ctx, password) {
  const { error } = await supabase.auth.signInWithPassword({
    email: ctx.profile.email, password,
  });
  if (error) return false;
  const session = await currentSession();
  storeSessionToken(session);
  return true;
}

async function authLogin(body) {
  requireConfigured();
  const email = cleanEmail(body?.email);
  const password = cleanPassword(body?.password);
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw mapAuthError(error);
  const profile = await fetchProfile(data.user.id);
  if (!profile || profile.status !== 'approved') {
    const status = profile?.status || 'pending';
    await clearSession();
    fail(403, STATUS_MESSAGES_AUTH[status] || STATUS_MESSAGES_AUTH.pending, status,
      { status, verification_required: status === 'unverified' });
  }
  storeSessionToken(data.session);
  return {
    access_token: data.session.access_token,
    token_type: 'bearer',
    user: serializeUser(profile, data.user),
  };
}

async function authRegister(body) {
  requireConfigured();
  const email = cleanEmail(body?.email);
  const password = cleanPassword(body?.password, { min: 8 });
  const fullName = cleanText(body?.full_name ?? body?.name, { label: 'Full name', max: 255, required: true });
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    // handle_new_user() reads `name`; send both spellings.
    options: { data: { name: fullName, full_name: fullName, language: normalizeLanguage(body?.language) || 'en' } },
  });
  if (error) throw mapAuthError(error);
  if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    fail(409, 'An account with this email address already exists.', 'email_exists');
  }
  if (data.session) await clearSession(); // never enter the app before approval
  return {
    message: 'Account created. Please enter the 6-digit verification code '
      + 'that was emailed to you, then wait for administrator approval.',
    email,
    email_sent: true,
    email_configured: true,
    verification_required: true,
    status: 'unverified',
  };
}

async function authVerifyEmail(body) {
  requireConfigured();
  const email = cleanEmail(body?.email);
  const code = cleanText(body?.code, { label: 'Verification code', max: 12, required: true });
  const { data, error } = await supabase.auth.verifyOtp({ email, token: code, type: 'signup' });
  if (error) {
    fail(400, 'The verification code is invalid or has expired. Please request a new code.',
      'invalid_code');
  }
  let adminsNotified = 0;
  try {
    const result = await invokeEdge('send-email', { kind: 'admin_new_request' });
    adminsNotified = num(result?.recipients ?? result?.sent ?? (result?.ok ? 1 : 0));
  } catch { /* notification is best-effort; approval still works in Admin */ }
  const profile = data.user ? await fetchProfile(data.user.id).catch(() => null) : null;
  await clearSession();
  return {
    message: 'Email verified. Your account is now pending administrator approval. '
      + 'You will be able to log in once it has been approved.',
    email,
    status: profile?.status || 'pending',
    admins_notified: adminsNotified,
    user: profile ? serializeUser(profile, data.user) : null,
  };
}

async function authResendVerification(body) {
  requireConfigured();
  const email = cleanEmail(body?.email);
  const generic = {
    message: 'If an unverified account exists for this email address, '
      + 'a new verification code has been sent.',
    email_sent: true,
  };
  const { error } = await supabase.auth.resend({ type: 'signup', email });
  if (error && /rate limit|too many/i.test(error.message || '')) {
    return { ...generic, email_sent: false, retry_after: 60 };
  }
  return generic;
}

async function authForgotPassword(body) {
  requireConfigured();
  const email = cleanEmail(body?.email);
  const { error } = await supabase.auth.resetPasswordForEmail(email);
  if (error && /smtp|email.*(send|delivery)|error sending/i.test(error.message || '')) {
    fail(503, 'Password reset email is not configured. Please contact the administrator.',
      'not_configured');
  }
  return {
    message: 'If an approved account exists for this email address, '
      + 'a 6-digit password reset code has been sent.',
  };
}

async function authResetPassword(body) {
  requireConfigured();
  const email = cleanEmail(body?.email);
  const code = cleanText(body?.code, { label: 'Reset code', max: 12, required: true });
  const newPassword = cleanPassword(body?.new_password ?? body?.password,
    { label: 'New password', min: 8 });
  const { data, error } = await supabase.auth.verifyOtp({ email, token: code, type: 'recovery' });
  if (error || !data.user) {
    fail(400, 'The password reset code is invalid or has expired. Please request a new code.',
      'invalid_code');
  }
  const profile = await fetchProfile(data.user.id).catch(() => null);
  if (!profile || profile.status !== 'approved') {
    await clearSession();
    fail(400, 'The password reset code is invalid or has expired. Please request a new code.',
      'invalid_code');
  }
  const { error: updateError } = await supabase.auth.updateUser({ password: newPassword });
  await clearSession();
  if (updateError) throw mapAuthError(updateError);
  return { message: 'Your password has been reset. Please sign in with your new password.' };
}

async function authMe() {
  const ctx = await requireContext();
  return serializeUser(ctx.profile, ctx.user);
}
async function authSettings(body) {
  const ctx = await requireContext();
  const updates = {};
  if (has(body, 'full_name') || has(body, 'name')) {
    updates.name = cleanText(body.full_name ?? body.name, { label: 'Full name', max: 255 });
  }
  if (has(body, 'base_currency') && !isBlank(body.base_currency)) {
    updates.base_currency = cleanCurrency(body.base_currency, { label: 'Base currency' });
  }
  if (has(body, 'timezone') && !isBlank(body.timezone)) {
    const timezone = cleanText(body.timezone, { label: 'Timezone', max: 64 });
    if (!isValidTimeZone(timezone)) validationError('Please choose a valid timezone.');
    updates.timezone = timezone;
  }
  let requestedLanguage = null;
  if (has(body, 'language') && !isBlank(body.language)) {
    requestedLanguage = normalizeLanguage(body.language);
    if (!requestedLanguage) {
      validationError('Please choose English, Deutsch or فارسی.');
    }
    updates.language = requestedLanguage;
  }
  if (Object.keys(updates).length) {
    try {
      ctx.profile = await updateRow('profiles', ctx.user.id, updates);
    } catch (error) {
      // Before upgrade-v13.17.0.sql the profiles.language column
      // does not exist: save everything else and keep the chosen
      // language on this device instead of failing Settings.
      const missingLanguage = requestedLanguage
        && (error?.code === 'schema_mismatch'
          || /language/i.test(error?.message || ''));
      if (!missingLanguage) throw error;
      const { language, ...rest } = updates;
      if (Object.keys(rest).length) {
        ctx.profile = await updateRow('profiles', ctx.user.id, rest);
      }
      ctx.profile = { ...ctx.profile, language: requestedLanguage };
    }
  }
  return serializeUser(ctx.profile, ctx.user);
}
async function authChangePassword(body) {
  const ctx = await requireContext();
  const current = cleanPassword(body?.current_password, { label: 'Current password' });
  const next = cleanPassword(body?.new_password, { label: 'New password', min: 8 });
  if (!(await reauthenticate(ctx, current))) {
    fail(401, 'Your current password is incorrect.', 'invalid_credentials');
  }
  const { error } = await supabase.auth.updateUser({ password: next });
  if (error) throw mapAuthError(error);
  const session = await currentSession();
  storeSessionToken(session);
  return {
    message: 'Your password has been changed.',
    access_token: session?.access_token || getToken(),
    token_type: 'bearer',
  };
}
async function authDeleteMe(body) {
  const ctx = await requireContext();
  if (ctx.isOwner) {
    validationError('You are the owner of this FinJournal OS. Transfer '
      + 'ownership to another approved user first, then you can delete '
      + 'your account.');
  }
  if (body?.confirmation !== 'DELETE') {
    validationError('Please type DELETE exactly to confirm deleting your account.');
  }
  const password = cleanPassword(body?.password);
  if (!(await reauthenticate(ctx, password))) {
    fail(401, 'Your password is incorrect.', 'invalid_credentials');
  }
  await invokeEdge('delete-account', { confirm: 'DELETE', password });
  await clearSession();
  return { message: 'Your account and all of your data have been permanently deleted.' };
}
async function authHeartbeat(body) {
  const ctx = await requireContext();
  const page = cleanNullableText(body?.page ?? body?.current_page, { label: 'Page', max: 255 });
  const now = new Date().toISOString();
  await unwrap(supabase.from('profiles')
    .update({ last_seen_at: now, current_page: page }).eq('id', ctx.user.id));
  return { ok: true, online: true, last_seen_at: now, last_page: page };
}

/* ---------------- finance: accounts / types / categories ---------------- */

const ACCOUNT_TYPES = ['bank', 'wallet', 'cash', 'crypto', 'other'];
async function accountsList(ctx) {
  const [accounts, transactions, transfers, fx] = await Promise.all([
    loadAccounts(ctx), loadTransactions(ctx), loadTransfers(ctx), freshFx(ctx),
  ]);
  return accounts.map((a) => serializeAccount(a, transactions, transfers, fx, ctx.today));
}
async function accountCreate(ctx, body) {
  const values = {
    user_id: ctx.user.id,
    name: cleanText(body?.name, { label: 'Account name', max: 255, required: true }),
    kind: cleanEnum(body?.type ?? body?.kind, ACCOUNT_TYPES, { label: 'Account type', fallback: 'bank' }),
    currency: cleanCurrency(body?.currency, { fallback: ctx.baseCurrency }),
    opening_balance: cleanNumber(body?.opening_balance, { label: 'Opening balance' }) ?? 0,
    archived: truthy(body?.archived),
    color: cleanText(body?.color, { max: 32 }) || '#63f1e3',
    icon: cleanText(body?.icon, { max: 64 }),
    notes: cleanText(body?.notes, { max: 10000 }),
    is_default: truthy(body?.is_default),
  };
  const row = await insertRow('accounts', values);
  if (values.is_default) {
    await unwrap(supabase.from('accounts').update({ is_default: false })
      .eq('user_id', ctx.user.id).neq('id', row.id));
  }
  const fx = await freshFx(ctx);
  return serializeAccount(mapAccount(row), [], [], fx, ctx.today);
}
async function accountUpdate(ctx, id, body) {
  const existing = await getOwned(ctx, 'accounts', id);
  const updates = {};
  if (has(body, 'name')) updates.name = cleanText(body.name, { label: 'Account name', max: 255, required: true });
  if (has(body, 'type') || has(body, 'kind')) {
    updates.kind = cleanEnum(body.type ?? body.kind, ACCOUNT_TYPES, { label: 'Account type', fallback: existing.kind });
  }
  if (has(body, 'currency') && !isBlank(body.currency)) updates.currency = cleanCurrency(body.currency);
  if (has(body, 'opening_balance')) {
    updates.opening_balance = cleanNumber(body.opening_balance, { label: 'Opening balance' }) ?? 0;
  }
  if (has(body, 'archived')) updates.archived = truthy(body.archived);
  if (has(body, 'color')) updates.color = cleanText(body.color, { max: 32 }) || '#63f1e3';
  if (has(body, 'icon')) updates.icon = cleanText(body.icon, { max: 64 });
  if (has(body, 'notes')) updates.notes = cleanText(body.notes, { max: 10000 });
  if (has(body, 'is_default')) updates.is_default = truthy(body.is_default);
  if (has(body, 'sort_order')) updates.sort_order = num(body.sort_order);
  const row = Object.keys(updates).length ? await updateRow('accounts', id, updates) : existing;
  if (updates.is_default) {
    await unwrap(supabase.from('accounts').update({ is_default: false })
      .eq('user_id', ctx.user.id).neq('id', id));
  }
  const [transactions, transfers, fx] = await Promise.all([
    loadTransactions(ctx), loadTransfers(ctx), freshFx(ctx),
  ]);
  return serializeAccount(mapAccount(row), transactions, transfers, fx, ctx.today);
}
/* ---- atomic goal/debt totals (v13.20.3, schema 0034) ----
 * A linked transaction stores its own goal_effect / debt_effect and
 * a database trigger moves the goal/debt total in the same
 * statement, so a failed or simultaneous save can never leave a
 * wrong total and a later rate edit never changes what is reversed.
 * Before upgrade-v13.20.3.sql runs, the old two-step path
 * (adjustGoalDebtForTx) is used instead. */
const EFFECTS_RECHECK_MS = 60_000;
let effectsReady = false;
let effectsCheckedAt = 0;
async function effectsSupported() {
  if (effectsReady) return true;
  if (effectsCheckedAt && Date.now() - effectsCheckedAt < EFFECTS_RECHECK_MS) return false;
  const { error } = await supabase.from('transactions')
    .select('goal_effect,debt_effect').limit(1);
  if (!error) {
    effectsReady = true;
    return true;
  }
  // Only a genuinely missing column means "old schema"; any other
  // failure must surface, never silently pick the wrong path.
  if (!/^(42703|PGRST204)$/.test(error.code || '')) throw mapDbError(error);
  effectsCheckedAt = Date.now();
  return false;
}
const hasLinks = (tx) => Boolean(tx?.goal_id || tx?.debt_id);
function missingRateError(from, to) {
  validationError(`There is no exchange rate between ${from} and ${to} for this date. `
    + 'Add it in Settings under Exchange rates, then save again.');
}
/**
 * The exact amounts `tx` adds to its goal / debt (null = no link).
 * Without an exchange rate nothing may be saved as "0": the payment
 * would exist but the goal/debt would not move (v13.21.1). Editing
 * only the text of a saved row keeps the amount it recorded.
 */
async function linkedEffects(ctx, tx, previous = null) {
  if (!hasLinks(tx)) return { goal_effect: null, debt_effect: null };
  const [rates, ownRates] = await Promise.all([fxFor(ctx), ownFx(ctx)]);
  const sameMoney = previous && previous.amount === tx.amount
    && previous.currency === tx.currency && previous.date === tx.date
    && previous.direction === tx.direction;
  const effect = (row, linkKey, effectKey, contribution) => {
    if (!row) return null;
    const opening = linkKey === 'debt_id' && tx.debt_event === 'opening';
    const unknown = (fx) => !opening
      && fx.convertBetween(num(tx.amount), tx.currency, row.currency, tx.date) === null;
    // Recorded with a live rate, or before a rate existed: keep it.
    if (unknown(ownRates) && sameMoney && sameId(previous[linkKey], tx[linkKey])) {
      return previous[effectKey] ?? 0;
    }
    if (unknown(rates)) missingRateError(tx.currency, row.currency);
    return r8(contribution(tx, row, rates));
  };
  const [goal, debt] = await Promise.all([
    tx.goal_id ? getOwnedOrNull(ctx, 'goals', tx.goal_id) : null,
    tx.debt_id ? getOwnedOrNull(ctx, 'debts', tx.debt_id) : null,
  ]);
  return {
    goal_effect: effect(goal && mapGoal(goal), 'goal_id', 'goal_effect', goalContribution),
    debt_effect: effect(debt && mapDebt(debt), 'debt_id', 'debt_effect', debtContribution),
  };
}
/**
 * Make sure existing linked rows carry their recorded effect before
 * they are edited or deleted (rows saved before 0034 do not).
 * Returns false when the schema is older: use the legacy path.
 */
async function ensureEffectsRecorded(ctx, txs) {
  const linked = txs.filter(hasLinks);
  if (!linked.length) return true;
  if (!(await effectsSupported())) return false;
  const pending = linked.filter((tx) => (tx.goal_id && tx.goal_effect === null)
    || (tx.debt_id && tx.debt_effect === null));
  if (pending.length) {
    const [fx, goals, debts] = await Promise.all([
      ownFx(ctx), ownRows(ctx, 'goals'), ownRows(ctx, 'debts'),
    ]);
    const goalsById = new Map(goals.map((row) => [String(row.id), mapGoal(row)]));
    const debtsById = new Map(debts.map((row) => [String(row.id), mapDebt(row)]));
    const rows = pending.map((tx) => {
      const goal = tx.goal_id ? goalsById.get(String(tx.goal_id)) : null;
      const debt = tx.debt_id ? debtsById.get(String(tx.debt_id)) : null;
      return {
        id: tx.id,
        goal_effect: goal ? r8(goalContribution(tx, goal, fx)) : null,
        debt_effect: debt ? r8(debtContribution(tx, debt, fx)) : null,
      };
    });
    await unwrap(supabase.rpc('record_transaction_effects', { p_rows: rows }));
  }
  return true;
}
async function adjustGoalDebtForTx(ctx, tx, sign) {
  // Reverse (sign=-1) or apply (sign=+1) a transaction's effect on
  // the stored goal current_amount / debt paid_amount.
  const fx = await ownFx(ctx);
  if (tx.goal_id) {
    const goalRow = await supabase.from('goals').select('*')
      .eq('id', tx.goal_id).eq('user_id', ctx.user.id).maybeSingle();
    if (goalRow.data) {
      const goal = mapGoal(goalRow.data);
      const delta = goalContribution(tx, goal, fx) * sign;
      if (delta !== 0) {
        await updateRow('goals', goal.id, { current_amount: r8(goal.current_amount + delta) });
      }
    }
  }
  if (tx.debt_id && tx.debt_event !== 'opening') {
    const debtRow = await supabase.from('debts').select('*')
      .eq('id', tx.debt_id).eq('user_id', ctx.user.id).maybeSingle();
    if (debtRow.data) {
      const debt = mapDebt(debtRow.data);
      const delta = debtContribution(tx, debt, fx) * sign;
      if (delta !== 0) {
        await updateRow('debts', debt.id, { paid_amount: r8(debt.paid_amount + delta) });
      }
    }
  }
}
async function deleteTransactionRow(ctx, tx) {
  if (await ensureEffectsRecorded(ctx, [tx])) {
    // One statement: the trigger reverses the goal/debt total and
    // planning links go with the row (ON DELETE CASCADE).
    await deleteRows('transactions', (q) => q.eq('id', tx.id).eq('user_id', ctx.user.id));
    return;
  }
  await adjustGoalDebtForTx(ctx, tx, -1);
  await deleteRows('plan_links', (q) => q.eq('user_id', ctx.user.id).eq('transaction_id', tx.id), { expect: 0 });
  await deleteRows('transactions', (q) => q.eq('id', tx.id).eq('user_id', ctx.user.id));
}
async function accountDelete(ctx, id) {
  await getOwned(ctx, 'accounts', id);
  const transactions = (await loadTransactions(ctx)).filter((tx) => sameId(tx.account_id, id));
  // Applied "Add more" movements on this account become record-only
  // history entries: the debt total/history survive, the balance
  // movement goes with the account (v13.11.1).
  for (const tx of transactions) await convertDebtIncreaseTxToRecordOnly(ctx, tx);
  const deletedInitialOpeningIds = transactions
    .filter((tx) => tx.debt_event === 'opening' && !isDebtIncreaseTx(tx))
    .map((tx) => tx.id);
  for (const tx of transactions) await deleteTransactionRow(ctx, tx);
  await deleteRows('transfers', (q) => q.eq('user_id', ctx.user.id)
    .or(`from_account_id.eq.${id},to_account_id.eq.${id}`), { expect: 0 });
  await unwrap(supabase.from('debts').update({ account_id: null })
    .eq('user_id', ctx.user.id).eq('account_id', id));
  if (deletedInitialOpeningIds.length) {
    await unwrap(supabase.from('debts')
      .update({ opening_transaction_id: null, record_only: true })
      .eq('user_id', ctx.user.id)
      .in('opening_transaction_id', deletedInitialOpeningIds));
  }
  await unwrap(supabase.from('budgets').update({ account_id: null })
    .eq('user_id', ctx.user.id).eq('account_id', id));
  await unwrap(supabase.from('plans').update({ account_id: null })
    .eq('user_id', ctx.user.id).eq('account_id', id));
  await deleteRows('accounts', (q) => q.eq('id', id).eq('user_id', ctx.user.id));
  return { message: 'Account deleted.', id };
}

async function typesList(ctx, query) {
  const hierarchy = await loadHierarchy(ctx);
  const includeArchived = includeArchivedDefaultTrue(query);
  return hierarchy.types
    .filter((t) => includeArchived || !t.archived)
    .map((t) => serializeType(t, hierarchy.subtypes
      .filter((s) => includeArchived || !s.archived)));
}
async function typeCreate(ctx, body) {
  const hierarchy = await loadHierarchy(ctx);
  const name = cleanText(body?.name, { label: 'Type name', max: 255, required: true });
  if (hierarchy.types.some((t) => t.name.trim().toLowerCase() === name.toLowerCase())) {
    validationError(`A type named '${name}' already exists.`);
  }
  const row = await insertRow('transaction_types', {
    user_id: ctx.user.id, name, system_key: null,
    color: cleanText(body?.color, { max: 32 }) || '#63f1e3',
    icon: cleanText(body?.icon, { max: 64 }),
    archived: truthy(body?.archived),
    sort_order: has(body, 'sort_order') ? num(body.sort_order)
      : Math.max(0, ...hierarchy.types.map((t) => num(t.sort_order) + 1)),
    is_system: false,
  });
  return serializeType(mapType(row), []);
}
async function typeUpdate(ctx, id, body) {
  const hierarchy = await loadHierarchy(ctx);
  const existing = hierarchy.typesById.get(String(id));
  if (!existing) notFound();
  const updates = {};
  if (has(body, 'name')) {
    const name = cleanText(body.name, { label: 'Type name', max: 255, required: true });
    if (hierarchy.types.some((t) => !sameId(t.id, id)
      && t.name.trim().toLowerCase() === name.toLowerCase())) {
      validationError(`A type named '${name}' already exists.`);
    }
    updates.name = name;
  }
  if (has(body, 'color')) updates.color = cleanText(body.color, { max: 32 }) || '#63f1e3';
  if (has(body, 'icon')) updates.icon = cleanText(body.icon, { max: 64 });
  if (has(body, 'archived')) updates.archived = truthy(body.archived);
  if (has(body, 'sort_order')) updates.sort_order = num(body.sort_order);
  const row = Object.keys(updates).length
    ? await updateRow('transaction_types', id, updates)
    : await getOwned(ctx, 'transaction_types', id);
  ctx._hierarchy = null;
  const refreshed = await loadHierarchy(ctx);
  return serializeType(mapType(row), refreshed.subtypes);
}
async function typeDelete(ctx, id) {
  const hierarchy = await loadHierarchy(ctx);
  const existing = hierarchy.typesById.get(String(id));
  if (!existing) notFound();
  if (existing.is_system) validationError('System types cannot be deleted. You can archive them instead.');
  const transactions = await loadTransactions(ctx);
  if (transactions.some((tx) => sameId(tx.type_id, id))) {
    validationError('This type is used by transactions and cannot be deleted.');
  }
  if (hierarchy.subtypes.some((s) => sameId(s.type_id, id))) {
    validationError('Delete the subtypes of this type first.');
  }
  await deleteRows('transaction_types', (q) => q.eq('id', id).eq('user_id', ctx.user.id));
  return { message: 'Type deleted.', id };
}
async function subtypesList(ctx, query) {
  const hierarchy = await loadHierarchy(ctx);
  const includeArchived = includeArchivedDefaultTrue(query);
  const typeId = query.get('type_id');
  return hierarchy.subtypes
    .filter((s) => (includeArchived || !s.archived) && (!typeId || sameId(s.type_id, typeId)))
    .map(serializeSubtype);
}
async function subtypeCreate(ctx, body) {
  const hierarchy = await loadHierarchy(ctx);
  const typeId = cleanId(body?.type_id);
  const type = typeId ? hierarchy.typesById.get(String(typeId)) : null;
  if (!type) validationError('Please choose a transaction type for this subtype.');
  const name = cleanText(body?.name, { label: 'Subtype name', max: 255, required: true });
  if (hierarchy.subtypes.some((s) => sameId(s.type_id, type.id)
    && s.name.trim().toLowerCase() === name.toLowerCase())) {
    validationError(`A subtype named '${name}' already exists for this type.`);
  }
  const row = await insertRow('subtypes', {
    user_id: ctx.user.id, type_id: type.id, name, system_key: null,
    color: cleanText(body?.color, { max: 32 }) || type.color || '#63f1e3',
    icon: cleanText(body?.icon, { max: 64 }),
    archived: truthy(body?.archived),
    sort_order: has(body, 'sort_order') ? num(body.sort_order)
      : Math.max(0, ...hierarchy.subtypes.filter((s) => sameId(s.type_id, type.id))
        .map((s) => num(s.sort_order) + 1)),
    is_system: false,
    default_direction: cleanEnum(body?.default_direction ?? body?.direction,
      ['receive', 'payment'], { label: 'Default direction', fallback: 'payment' }),
  });
  return serializeSubtype(mapSubtype(row));
}
async function subtypeUpdate(ctx, id, body) {
  const hierarchy = await loadHierarchy(ctx);
  const existing = hierarchy.subtypesById.get(String(id));
  if (!existing) notFound();
  const updates = {};
  if (has(body, 'name')) {
    const name = cleanText(body.name, { label: 'Subtype name', max: 255, required: true });
    if (hierarchy.subtypes.some((s) => !sameId(s.id, id) && sameId(s.type_id, existing.type_id)
      && s.name.trim().toLowerCase() === name.toLowerCase())) {
      validationError(`A subtype named '${name}' already exists for this type.`);
    }
    updates.name = name;
  }
  if (has(body, 'type_id') && !isBlank(body.type_id) && !sameId(body.type_id, existing.type_id)) {
    const [transactions, categories] = await Promise.all([loadTransactions(ctx), loadCategories(ctx)]);
    if (transactions.some((tx) => sameId(tx.subtype_id, id))
      || categories.categories.some((c) => sameId(c.subtype_id, id))) {
      validationError('This subtype is in use and cannot be moved to another type.');
    }
    const type = hierarchy.typesById.get(String(body.type_id));
    if (!type) notFound();
    updates.type_id = type.id;
  }
  if (has(body, 'color')) updates.color = cleanText(body.color, { max: 32 }) || '#63f1e3';
  if (has(body, 'icon')) updates.icon = cleanText(body.icon, { max: 64 });
  if (has(body, 'archived')) updates.archived = truthy(body.archived);
  if (has(body, 'sort_order')) updates.sort_order = num(body.sort_order);
  if (has(body, 'default_direction') || has(body, 'direction')) {
    updates.default_direction = cleanEnum(body.default_direction ?? body.direction,
      ['receive', 'payment'], { label: 'Default direction', fallback: existing.default_direction });
  }
  const row = Object.keys(updates).length
    ? await updateRow('subtypes', id, updates)
    : await getOwned(ctx, 'subtypes', id);
  return serializeSubtype(mapSubtype(row));
}
async function subtypeDelete(ctx, id) {
  const hierarchy = await loadHierarchy(ctx);
  const existing = hierarchy.subtypesById.get(String(id));
  if (!existing) notFound();
  if (existing.is_system) validationError('System subtypes cannot be deleted. You can archive them instead.');
  const [transactions, categories] = await Promise.all([loadTransactions(ctx), loadCategories(ctx)]);
  if (transactions.some((tx) => sameId(tx.subtype_id, id))
    || categories.categories.some((c) => sameId(c.subtype_id, id))) {
    validationError('This subtype is in use and cannot be deleted.');
  }
  await deleteRows('subtypes', (q) => q.eq('id', id).eq('user_id', ctx.user.id));
  return { message: 'Subtype deleted.', id };
}

async function categoriesList(ctx, query) {
  const hierarchy = await loadHierarchy(ctx);
  const { categories } = await loadCategories(ctx, { seedDefaults: true });
  const includeArchived = truthy(query.get('include_archived'));
  return categories.filter((c) => includeArchived || !c.archived)
    .map((c) => serializeCategory(c, hierarchy));
}
function validateCategoryParent(categoryId, parentId, legacy, categories) {
  if (!parentId) return;
  if (categoryId && sameId(categoryId, parentId)) {
    validationError('A category cannot be its own parent.');
  }
  const parent = categories.find((c) => sameId(c.id, parentId));
  if (!parent) notFound();
  if (parent.type !== legacy) {
    validationError('A parent category must have the same type as its child.');
  }
  if (categoryId && categoryDescendantIds(categoryId, categories).has(String(parentId))) {
    validationError('A category cannot be moved under one of its own subcategories.');
  }
}
async function categoryCreate(ctx, body) {
  const hierarchy = await loadHierarchy(ctx);
  const { categories } = await loadCategories(ctx);
  const name = cleanText(body?.name, { label: 'Category name', max: 255, required: true });
  let subtype = null;
  if (!isBlank(body?.subtype_id)) {
    subtype = hierarchy.subtypesById.get(String(body.subtype_id));
    if (!subtype) notFound();
  }
  let legacy = normalizeLegacyType(body?.type);
  if (subtype) {
    const type = hierarchy.typesById.get(String(subtype.type_id));
    const subtypeLegacy = type?.key ? TYPE_KEY_TO_LEGACY[type.key] : null;
    if (legacy && subtypeLegacy && legacy !== subtypeLegacy) {
      validationError('The category type does not match the selected subtype.');
    }
    legacy = subtypeLegacy || legacy || 'expense';
  }
  legacy = legacy || 'expense';
  if (!subtype) {
    const type = hierarchy.typeByKey.get(LEGACY_TO_TYPE_KEY[legacy]);
    const key = defaultSubtypeKey(legacy, name);
    subtype = hierarchy.subtypes.find((s) => type && sameId(s.type_id, type.id) && s.key === key)
      || hierarchy.subtypes.find((s) => type && sameId(s.type_id, type.id)) || null;
  }
  const parentId = cleanId(body?.parent_id);
  validateCategoryParent(null, parentId, legacy, categories);
  const row = await insertRow('categories', {
    user_id: ctx.user.id, name, type_key: legacy,
    subtype_id: subtype?.id || null, parent_id: parentId,
    color: cleanText(body?.color, { max: 32 }) || '#63f1e3',
    icon: cleanText(body?.icon, { max: 64 }),
    archived: truthy(body?.archived),
    sort_order: has(body, 'sort_order') ? num(body.sort_order) : categories.length,
  });
  ctx._categories = null;
  return serializeCategory(mapCategory(row), hierarchy);
}
async function categoryUpdate(ctx, id, body) {
  const hierarchy = await loadHierarchy(ctx);
  const { categories } = await loadCategories(ctx);
  const existing = categories.find((c) => sameId(c.id, id));
  if (!existing) notFound();
  const updates = {};
  let legacy = existing.type;
  let subtypeId = existing.subtype_id;
  if (has(body, 'subtype_id')) {
    if (isBlank(body.subtype_id)) subtypeId = null;
    else {
      const subtype = hierarchy.subtypesById.get(String(body.subtype_id));
      if (!subtype) notFound();
      subtypeId = subtype.id;
      const type = hierarchy.typesById.get(String(subtype.type_id));
      if (type?.key && TYPE_KEY_TO_LEGACY[type.key]) legacy = TYPE_KEY_TO_LEGACY[type.key];
    }
  }
  if (has(body, 'type') && !isBlank(body.type)) {
    const requested = normalizeLegacyType(body.type);
    if (!requested) validationError('Category type must be income, expense, saving, debt or transfer.');
    if (requested !== legacy) {
      const [transactions, transfers, budgets] = await Promise.all([
        loadTransactions(ctx), loadTransfers(ctx), ownRows(ctx, 'budgets'),
      ]);
      const inUse = categories.some((c) => sameId(c.parent_id, id))
        || transactions.some((tx) => sameId(tx.category_id, id))
        || transfers.some((t) => sameId(t.category_id, id))
        || budgets.some((b) => sameId(b.category_id, id));
      if (inUse) validationError('This category is in use and its type cannot be changed.');
      legacy = requested;
      if (!has(body, 'subtype_id')) {
        const type = hierarchy.typeByKey.get(LEGACY_TO_TYPE_KEY[legacy]);
        const key = defaultSubtypeKey(legacy, body.name || existing.name);
        subtypeId = hierarchy.subtypes.find((s) => type && sameId(s.type_id, type.id) && s.key === key)?.id || null;
      }
    }
  }
  updates.type_key = legacy;
  updates.subtype_id = subtypeId;
  if (has(body, 'name')) updates.name = cleanText(body.name, { label: 'Category name', max: 255, required: true });
  if (has(body, 'parent_id')) {
    const parentId = cleanId(body.parent_id);
    validateCategoryParent(id, parentId, legacy, categories);
    updates.parent_id = parentId;
  }
  if (has(body, 'color')) updates.color = cleanText(body.color, { max: 32 }) || '#63f1e3';
  if (has(body, 'icon')) updates.icon = cleanText(body.icon, { max: 64 });
  if (has(body, 'archived')) updates.archived = truthy(body.archived);
  if (has(body, 'sort_order')) updates.sort_order = num(body.sort_order);
  const row = await updateRow('categories', id, updates);
  ctx._categories = null;
  return serializeCategory(mapCategory(row), hierarchy);
}
async function categoryDelete(ctx, id) {
  await getOwned(ctx, 'categories', id);
  for (const table of ['transactions', 'transfers', 'budgets', 'plans']) {
    await unwrap(supabase.from(table).update({ category_id: null })
      .eq('user_id', ctx.user.id).eq('category_id', id));
  }
  await unwrap(supabase.from('categories').update({ parent_id: null })
    .eq('user_id', ctx.user.id).eq('parent_id', id));
  await deleteRows('categories', (q) => q.eq('id', id).eq('user_id', ctx.user.id));
  ctx._categories = null;
  return { message: 'Category deleted.', id };
}

/* ---------------- finance: transactions / transfers ---------------- */

const LEGACY_CATEGORY_COMBOS = {
  income: ['income', 'debt'],
  expense: ['expenses', 'saving', 'debt'],
  saving: ['saving'],
  debt: ['debt'],
  transfer: ['transfer'],
};
/**
 * Resolve type/subtype/direction/legacy for a transaction the way the
 * backend does: subtype parent wins, category fills gaps, legacy slug
 * selects the system type, direction defaults from the subtype.
 */
function resolveHierarchy(input, hierarchy, categoriesById) {
  let type = null;
  let subtype = null;
  const category = input.category_id != null
    ? categoriesById.get(String(input.category_id)) : null;
  if (input.category_id != null && !category) notFound();
  if (!isBlank(input.subtype_id)) {
    subtype = hierarchy.subtypesById.get(String(input.subtype_id));
    if (!subtype) notFound();
    type = hierarchy.typesById.get(String(subtype.type_id)) || null;
  }
  if (!isBlank(input.type_id)) {
    const explicitType = hierarchy.typesById.get(String(input.type_id));
    if (!explicitType) notFound();
    if (type && !sameId(type.id, explicitType.id)) {
      validationError('The selected subtype does not belong to the selected type.');
    }
    type = explicitType;
  }
  const legacy = normalizeLegacyType(input.type);
  if (category?.subtype_id != null) {
    const categorySubtype = hierarchy.subtypesById.get(String(category.subtype_id));
    const categoryType = categorySubtype
      ? hierarchy.typesById.get(String(categorySubtype.type_id)) : null;
    if (subtype && categorySubtype && !sameId(subtype.id, categorySubtype.id)
      && input.categoryOnly !== true && !isBlank(input.subtype_id)) {
      validationError('The selected category does not match the selected subtype.');
    }
    if (!subtype && categorySubtype) {
      subtype = categorySubtype;
      type = type || categoryType;
    }
    if (type && categoryType && !sameId(type.id, categoryType.id) && !isBlank(input.type_id)) {
      validationError('The selected category does not match the selected type.');
    }
    if (legacy && categoryType?.key && TYPE_KEY_TO_LEGACY[categoryType.key]
      && legacy !== TYPE_KEY_TO_LEGACY[categoryType.key] && !isBlank(input.type)
      && input.legacyExplicit) {
      validationError('The selected category does not match the transaction type.');
    }
  } else if (category && !type) {
    const allowed = LEGACY_CATEGORY_COMBOS[category.type] || [];
    if (legacy && !allowed.includes(LEGACY_TO_TYPE_KEY[legacy])) {
      validationError('The selected category does not match the transaction type.');
    }
  }
  if (!type && legacy) type = hierarchy.typeByKey.get(LEGACY_TO_TYPE_KEY[legacy]) || null;
  if (!type) {
    validationError('Please select a transaction type (for example Income or Expenses).');
  }
  if (!subtype) {
    subtype = hierarchy.subtypes
      .filter((s) => sameId(s.type_id, type.id))
      .sort((a, b) => (a.archived - b.archived) || num(a.sort_order) - num(b.sort_order)
        || byCreated(a, b))[0] || null;
  }
  let direction = cleanEnum(input.direction, ['receive', 'payment'],
    { label: 'Direction', fallback: null });
  if (!direction) {
    direction = subtype?.default_direction
      || (type.key === 'income' ? 'receive' : 'payment');
  }
  const legacyOut = type.key ? (TYPE_KEY_TO_LEGACY[type.key]
    || (direction === 'receive' ? 'income' : 'expense'))
    : (direction === 'receive' ? 'income' : 'expense');
  return { type, subtype, direction, legacy: legacyOut, category };
}

async function validateTxLinks(ctx, body, existing = null) {
  const accountId = cleanId(body?.account_id) ?? existing?.account_id;
  if (!accountId) validationError('Please choose an account.');
  const account = await getOwned(ctx, 'accounts', accountId);
  let goalId = has(body, 'goal_id') ? cleanId(body.goal_id) : existing?.goal_id ?? null;
  let debtId = has(body, 'debt_id') ? cleanId(body.debt_id) : existing?.debt_id ?? null;
  if (goalId) await getOwned(ctx, 'goals', goalId);
  if (debtId) await getOwned(ctx, 'debts', debtId);
  return { account, accountId, goalId, debtId };
}

async function transactionCreate(ctx, body, overrides = {}) {
  const hierarchy = await loadHierarchy(ctx);
  const { categoriesById } = await loadCategories(ctx);
  const { account, accountId, goalId, debtId } = await validateTxLinks(ctx, body);
  const resolved = resolveHierarchy({
    type_id: body?.type_id, subtype_id: body?.subtype_id,
    category_id: cleanId(body?.category_id), type: body?.type,
    direction: overrides.direction ?? body?.direction,
    legacyExplicit: has(body, 'type'),
  }, hierarchy, categoriesById);
  const values = {
    user_id: ctx.user.id,
    account_id: accountId,
    category_id: cleanId(body?.category_id),
    type_id: resolved.type.id,
    subtype_id: resolved.subtype?.id || null,
    type_key: resolved.legacy,
    direction: resolved.direction,
    goal_id: goalId,
    debt_id: debtId,
    debt_event: overrides.debt_event ?? cleanEnum(body?.debt_event, ['', 'opening', 'settlement'],
      { label: 'Debt event', fallback: '' }),
    amount: positiveAmount(body?.amount),
    currency: cleanCurrency(body?.currency, { fallback: account.currency }),
    occurred_on: cleanDate(body?.date ?? body?.occurred_on, { fallback: ctx.today }),
    description: cleanText(body?.description, { max: 500 }),
    notes: cleanText(body?.notes ?? body?.note, { max: 10000 }),
    note: cleanText(body?.notes ?? body?.note, { max: 10000 }),
  };
  if (values.debt_event === 'opening' && isDebtIncreaseTx(values)) {
    validationError('Use “Add more” on the debt card to increase a debt, so the debt total stays exact.');
  }
  const atomic = !hasLinks(values) || await effectsSupported();
  if (atomic && hasLinks(values)) {
    Object.assign(values, await linkedEffects(ctx, mapTransaction(values)));
  }
  const row = await insertRow('transactions', values);
  const tx = mapTransaction(row);
  if (atomic) return serializeTransaction(tx, hierarchy);
  try {
    await adjustGoalDebtForTx(ctx, tx, +1);
  } catch (error) {
    await deleteRows('transactions', (q) => q.eq('id', tx.id)).catch(() => {});
    throw error;
  }
  return serializeTransaction(tx, hierarchy);
}

async function transactionsList(ctx, query) {
  const hierarchy = await loadHierarchy(ctx);
  const { categories } = await loadCategories(ctx);
  const { limit, offset } = parseLimitOffset(query);
  // Unified Finance filter (v13.7.5): month + type_ids + subtype_ids +
  // category_ids + account_ids; the legacy singular *_id params still
  // work and merge into the same filter. See lib/finance-filter.js.
  const filter = parseFinanceFilter(query);
  let rows = filterFinanceTransactions(
    await loadTransactions(ctx), filter,
    financeHierarchyIndex({ ...hierarchy, categories }),
  );
  rows.sort((a, b) => String(b.date).localeCompare(String(a.date)) || byCreated(b, a));
  return rows.slice(offset, offset + limit).map((tx) => serializeTransaction(tx, hierarchy));
}

async function transactionUpdate(ctx, id, body) {
  // Changing the Type to Transfer converts the record (v13.7.3): a
  // real transfer is created and this transaction is deleted. The
  // form sends convert_to explicitly; a transfer-shaped body
  // (from/to accounts) means the same thing.
  if (body?.convert_to === 'transfer'
    || (!has(body, 'convert_to') && isTransferPayload(body))) {
    return convertTransactionToTransfer(ctx, id, body);
  }
  if (has(body, 'convert_to') && body.convert_to !== 'transaction') {
    validationError('convert_to must be "transfer" or "transaction".');
  }
  const hierarchy = await loadHierarchy(ctx);
  const { categoriesById } = await loadCategories(ctx);
  const existingRow = await getOwnedOrNull(ctx, 'transactions', id);
  if (!existingRow) {
    // Editing a transfer from the Transactions list and changing its
    // Type to Income/Expenses/… used to PUT /transactions/<transfer-id>
    // and fail with "Not found." — convert it instead.
    const transferRow = await getOwnedOrNull(ctx, 'transfers', id);
    if (transferRow) return convertTransferToTransaction(ctx, id, body, transferRow);
    notFound('This transaction could not be found. It may have been '
      + 'deleted already — refresh the list and try again.');
  }
  const existing = mapTransaction(existingRow);
  const hierarchyTouched = has(body, 'type_id') || has(body, 'subtype_id')
    || has(body, 'category_id') || has(body, 'type');
  let resolved;
  if (!hierarchyTouched) {
    resolved = {
      type: hierarchy.typesById.get(String(existing.type_id)) || null,
      subtype: existing.subtype_id != null
        ? hierarchy.subtypesById.get(String(existing.subtype_id)) : null,
      direction: has(body, 'direction')
        ? cleanEnum(body.direction, ['receive', 'payment'], { label: 'Direction', fallback: existing.direction })
        : existing.direction,
      legacy: existing.type,
    };
    if (!resolved.type) {
      resolved = resolveHierarchy({
        type: existing.type, direction: resolved.direction,
        category_id: existing.category_id,
      }, hierarchy, categoriesById);
    }
  } else {
    const categoryOnly = has(body, 'category_id') && !has(body, 'type_id')
      && !has(body, 'subtype_id') && !has(body, 'type');
    resolved = resolveHierarchy({
      type_id: has(body, 'type_id') ? body.type_id
        : has(body, 'subtype_id') || categoryOnly ? null : existing.type_id,
      subtype_id: has(body, 'subtype_id') ? body.subtype_id
        : has(body, 'type_id') || categoryOnly ? null : existing.subtype_id,
      category_id: has(body, 'category_id') ? cleanId(body.category_id) : existing.category_id,
      type: has(body, 'type') ? body.type : null,
      direction: has(body, 'direction') ? body.direction
        : categoryOnly ? existing.direction : null,
      categoryOnly,
      legacyExplicit: has(body, 'type'),
    }, hierarchy, categoriesById);
  }
  const { account, accountId, goalId, debtId } = await validateTxLinks(ctx, body, existing);
  const values = {
    account_id: accountId,
    category_id: has(body, 'category_id') ? cleanId(body.category_id) : existing.category_id,
    type_id: resolved.type.id,
    subtype_id: resolved.subtype?.id || null,
    type_key: resolved.legacy,
    direction: resolved.direction,
    goal_id: goalId,
    debt_id: debtId,
    amount: has(body, 'amount') ? positiveAmount(body.amount) : existing.amount,
    currency: has(body, 'currency') && !isBlank(body.currency)
      ? cleanCurrency(body.currency) : existing.currency || account.currency,
    occurred_on: has(body, 'date') || has(body, 'occurred_on')
      ? cleanDate(body.date ?? body.occurred_on, { fallback: existing.date }) : existing.date,
    description: has(body, 'description')
      ? cleanText(body.description, { max: 500 }) : existing.description,
    notes: has(body, 'notes') || has(body, 'note')
      ? cleanText(body.notes ?? body.note, { max: 10000 }) : existing.notes,
  };
  values.note = values.notes;
  await validateDebtIncreaseTxEdit(ctx, existing, values);
  if ((hasLinks(existing) || hasLinks(values)) && await effectsSupported()) {
    const effects = await linkedEffects(
      ctx, mapTransaction({ ...existingRow, ...values }), existing);
    await ensureEffectsRecorded(ctx, [existing]);
    const atomicRow = await updateRow('transactions', id, { ...values, ...effects });
    const saved = mapTransaction(atomicRow);
    await syncDebtAfterOpeningTxEdit(ctx, existing, saved);
    return serializeTransaction(saved, hierarchy);
  }
  await adjustGoalDebtForTx(ctx, existing, -1);
  let row;
  try {
    row = await updateRow('transactions', id, values);
  } catch (error) {
    await adjustGoalDebtForTx(ctx, existing, +1).catch(() => {});
    throw error;
  }
  const updated = mapTransaction(row);
  await adjustGoalDebtForTx(ctx, updated, +1);
  await syncDebtAfterOpeningTxEdit(ctx, existing, updated);
  return serializeTransaction(updated, hierarchy);
}
async function transactionDelete(ctx, id) {
  const existing = mapTransaction(await getOwned(ctx, 'transactions', id));
  if (isDebtIncreaseTx(existing)) {
    // Deleting the movement from Transactions reverses the balance
    // effect but keeps the debt total: the entry becomes record-only
    // history. Delete it from the debt card history to reduce the
    // total instead (v13.11.1).
    await convertDebtIncreaseTxToRecordOnly(ctx, existing);
  } else if (existing.debt_event === 'opening' && existing.debt_id) {
    await unwrap(supabase.from('debts')
      .update({ opening_transaction_id: null, record_only: true })
      .eq('id', existing.debt_id).eq('user_id', ctx.user.id))
      .catch(() => {});
  }
  await deleteTransactionRow(ctx, existing);
  return { message: 'Transaction deleted.', id };
}

async function validateTransfer(ctx, body, existing = null) {
  // Each side is a money account or 'trading:<id>' (v14.25.0).
  const fromKey = cleanId(body?.from_account_id) ?? sideKey(existing, 'from');
  const toKey = cleanId(body?.to_account_id) ?? sideKey(existing, 'to');
  if (!fromKey || !toKey) validationError('Please choose both accounts for the transfer.');
  if (sameId(fromKey, toKey)) validationError('Choose two different accounts for a transfer.');
  const [fromTrading, toTrading] = [fromKey, toKey].map(tradingIdOf);
  if ((fromTrading || toTrading) && !moduleEnabled(ctx, 'trading')) {
    validationError('The trading module is not enabled for your account.');
  }
  const [fromAccount, toAccount] = await Promise.all([
    fromTrading ? getOwned(ctx, 'trading_accounts', fromTrading) : getOwned(ctx, 'accounts', fromKey),
    toTrading ? getOwned(ctx, 'trading_accounts', toTrading) : getOwned(ctx, 'accounts', toKey),
  ]);
  const categoryId = has(body, 'category_id') ? cleanId(body.category_id) : existing?.category_id ?? null;
  if (categoryId) {
    const category = mapCategory(await getOwned(ctx, 'categories', categoryId));
    if (category.type !== 'transfer') {
      validationError('The transfer category must be a transfer category.');
    }
  }
  const amount = has(body, 'amount') ? positiveAmount(body.amount) : existing.amount;
  let toAmount = has(body, 'to_amount')
    ? (isBlank(body.to_amount) ? null : positiveAmount(body.to_amount, 'Received amount'))
    : existing?.to_amount ?? null;
  let rate = has(body, 'exchange_rate')
    ? (isBlank(body.exchange_rate) ? null
      : cleanNumber(body.exchange_rate, { label: 'Exchange rate', required: true, max: 1e12 }))
    : existing?.exchange_rate ?? null;
  if (rate !== null && rate <= 0) validationError('Exchange rate must be greater than zero.');
  if (fromAccount.currency !== toAccount.currency) {
    if (toAmount === null && rate !== null) toAmount = r8(amount * rate);
    if (toAmount === null) {
      validationError('For a transfer between different currencies, enter the '
        + 'received amount or an exchange rate.');
    }
  }
  return {
    from_account_id: fromTrading ? null : fromKey,
    to_account_id: toTrading ? null : toKey,
    // Sent only when used: an older database has no such columns.
    ...(fromTrading || toTrading || existing?.from_trading_account_id || existing?.to_trading_account_id
      ? { from_trading_account_id: fromTrading, to_trading_account_id: toTrading } : {}),
    category_id: categoryId,
    from_amount: amount, to_amount: toAmount, rate,
    fee: has(body, 'fee') ? (cleanNumber(body.fee, { label: 'Fee', min: 0 }) ?? 0) : existing?.fee ?? 0,
    occurred_on: has(body, 'date') || has(body, 'occurred_on')
      ? cleanDate(body.date ?? body.occurred_on, { fallback: existing?.date || ctx.today })
      : existing?.date || ctx.today,
    description: has(body, 'description')
      ? cleanText(body.description, { max: 500 }) : existing?.description || '',
    note: has(body, 'notes') || has(body, 'note')
      ? cleanText(body.notes ?? body.note, { max: 20000 }) : existing?.notes || '',
  };
}
async function transfersList(ctx, query) {
  const { limit, offset } = parseLimitOffset(query);
  // Unified Finance filter (v13.7.5): period + either-side account +
  // category, gated by Type/Subtype (Transfer / Internal Transfer).
  const filter = parseFinanceFilter(query);
  const [transfers, accounts, hierarchy, categoryData] = await Promise.all([
    loadTransfers(ctx), loadAccounts(ctx), loadHierarchy(ctx), loadCategories(ctx),
  ]);
  const accountsById = new Map(accounts.map((a) => [String(a.id), a]));
  const rows = filterFinanceTransfers(
    transfers, filter,
    financeHierarchyIndex({ ...hierarchy, categories: categoryData.categories }),
  );
  rows.sort((a, b) => String(b.date).localeCompare(String(a.date)) || byCreated(b, a));
  return rows.slice(offset, offset + limit).map((t) => serializeTransfer(t, accountsById));
}
async function transferCreate(ctx, body) {
  const values = await validateTransfer(ctx, body);
  const row = await insertRow('transfers', { user_id: ctx.user.id, ...values });
  const [accounts, [transfer]] = await Promise.all([
    loadAccounts(ctx), nameTradingSides(ctx, [mapTransfer(row)]),
  ]);
  return serializeTransfer(transfer, new Map(accounts.map((a) => [String(a.id), a])));
}
async function transferUpdate(ctx, id, body) {
  // Changing the Type away from Transfer converts the record
  // (v13.7.3): a real transaction is created and this transfer is
  // deleted.
  if (body?.convert_to === 'transaction'
    || (!has(body, 'convert_to') && isTransactionPayload(body))) {
    return convertTransferToTransaction(ctx, id, body);
  }
  if (has(body, 'convert_to') && body.convert_to !== 'transfer') {
    validationError('convert_to must be "transfer" or "transaction".');
  }
  const existingRow = await getOwnedOrNull(ctx, 'transfers', id);
  if (!existingRow) {
    // Editing a transaction and changing its Type to Transfer used to
    // PUT /transfers/<transaction-id> and fail with "Not found.
    // (not_found)" — convert it instead (also fixes a cached old form).
    const transactionRow = await getOwnedOrNull(ctx, 'transactions', id);
    if (transactionRow) {
      return convertTransactionToTransfer(ctx, id, body, transactionRow);
    }
    notFound('This transfer could not be found. It may have been '
      + 'deleted already — refresh the list and try again.');
  }
  const existing = mapTransfer(existingRow);
  const values = await validateTransfer(ctx, body, existing);
  const row = await updateRow('transfers', id, values);
  const [accounts, [transfer]] = await Promise.all([
    loadAccounts(ctx), nameTradingSides(ctx, [mapTransfer(row)]),
  ]);
  return serializeTransfer(transfer, new Map(accounts.map((a) => [String(a.id), a])));
}
async function transferDelete(ctx, id) {
  await getOwned(ctx, 'transfers', id);
  await deleteRows('transfers', (q) => q.eq('id', id).eq('user_id', ctx.user.id));
  return { message: 'Transfer deleted.', id };
}

/* ---- converting between transaction and transfer (v13.7.3) ----
 *
 * Editing an entry and changing its Type across the
 * transaction/transfer boundary moves it between tables: create the
 * new record first (fully validated before anything is written),
 * then delete the original with the same side effects as a normal
 * delete, and compensate if the delete fails (restore goal/debt
 * amounts and planning links from snapshots, remove the new record)
 * so the money is never counted twice. Balances are computed from
 * transactions + transfers, so removing the original and adding the
 * converted record is exactly what makes them correct — e.g. a
 * 500 payment from VR Bank edited to Transfer VR Bank -> Cash leaves
 * VR Bank -500 (as before) and adds Cash +500, with no leftover
 * expense. See src/lib/convert-entry.js for the orchestration and
 * the clear error messages for every failure mode.
 */
async function convertTransactionToTransfer(ctx, id, body, existingRow = null) {
  const existing = mapTransaction(existingRow || await getOwned(
    ctx, 'transactions', id,
    'This transaction could not be found. It may have been deleted '
    + 'already — refresh the list and try again.'));
  const merged = transferBodyFromTransaction(existing, body || {});
  if (!has(body, 'category_id') && merged.category_id) {
    // No category was chosen for the transfer: keep the original
    // category only if it really is a transfer category, otherwise
    // drop it instead of failing or attaching a mismatched category.
    const categoryRow = await getOwnedOrNull(ctx, 'categories', merged.category_id);
    if (!categoryRow || mapCategory(categoryRow).type !== 'transfer') {
      merged.category_id = null;
    }
  }
  // Snapshots for compensation if deleting the original fails part-way.
  const [planLinks, goalSnapshot, debtSnapshot] = await Promise.all([
    ownRows(ctx, 'plan_links', (q) => q.eq('transaction_id', existing.id)),
    existing.goal_id ? getOwnedOrNull(ctx, 'goals', existing.goal_id) : null,
    existing.debt_id ? getOwnedOrNull(ctx, 'debts', existing.debt_id) : null,
  ]);
  const stages = { debtOpeningCleared: false, planLinksDeleted: false };
  const atomic = await ensureEffectsRecorded(ctx, [existing]);
  const created = await runEntryConversion({
    fromLabel: 'transaction', toLabel: 'transfer', originalId: existing.id,
    createNew: () => transferCreate(ctx, merged),
    deleteOriginal: async () => {
      if (isDebtIncreaseTx(existing)) {
        // The increase becomes record-only history (the transfer now
        // moves the money); the debt total is unchanged.
        await convertDebtIncreaseTxToRecordOnly(ctx, existing);
        stages.debtIncreaseConverted = true;
      } else if (existing.debt_event === 'opening' && existing.debt_id) {
        // Same as deleting a debt opening transaction: the debt
        // becomes record-only (the transfer now moves the money).
        await unwrap(supabase.from('debts')
          .update({ opening_transaction_id: null, record_only: true })
          .eq('id', existing.debt_id).eq('user_id', ctx.user.id));
        stages.debtOpeningCleared = true;
      }
      if (atomic) {
        await deleteTransactionRow(ctx, { ...existing, goal_id: null, debt_id: null });
        return;
      }
      await adjustGoalDebtForTx(ctx, existing, -1);
      await deleteRows('plan_links',
        (q) => q.eq('user_id', ctx.user.id).eq('transaction_id', existing.id),
        { expect: 0 });
      stages.planLinksDeleted = true;
      await deleteRows('transactions',
        (q) => q.eq('id', existing.id).eq('user_id', ctx.user.id));
    },
    restoreOriginal: async () => {
      const stillThere = await getOwnedOrNull(ctx, 'transactions', existing.id);
      if (!stillThere) return;
      if (goalSnapshot && !atomic) {
        await updateRow('goals', goalSnapshot.id,
          { current_amount: goalSnapshot.current_amount });
      }
      if (debtSnapshot && (!atomic || stages.debtOpeningCleared
        || stages.debtIncreaseConverted)) {
        await updateRow('debts', debtSnapshot.id, {
          ...(atomic ? {} : { paid_amount: debtSnapshot.paid_amount }),
          ...(stages.debtOpeningCleared ? {
            opening_transaction_id: debtSnapshot.opening_transaction_id,
            record_only: debtSnapshot.record_only,
          } : {}),
          ...(stages.debtIncreaseConverted
            ? { notes: debtSnapshot.notes || '' } : {}),
        });
      }
      if (stages.planLinksDeleted && planLinks.length) {
        const current = await ownRows(ctx, 'plan_links',
          (q) => q.eq('transaction_id', existing.id));
        const present = new Set(current.map((row) => String(row.id)));
        const missing = planLinks.filter((row) => !present.has(String(row.id)));
        if (missing.length) await insertRows('plan_links', missing);
      }
    },
    deleteNew: async (createdTransfer) => {
      await deleteRows('transfers',
        (q) => q.eq('id', createdTransfer.id).eq('user_id', ctx.user.id));
    },
  });
  await audit('transaction.converted_to_transfer', {
    transaction_id: existing.id, transfer_id: created.id,
    amount: created.amount, date: created.date,
  });
  return { ...created, converted_from_transaction_id: existing.id };
}

async function convertTransferToTransaction(ctx, id, body, existingRow = null) {
  const existing = mapTransfer(existingRow || await getOwned(
    ctx, 'transfers', id,
    'This transfer could not be found. It may have been deleted '
    + 'already — refresh the list and try again.'));
  const merged = transactionBodyFromTransfer(existing, body || {});
  if (!has(body, 'category_id') && merged.category_id) {
    // No category was chosen for the transaction: keep the transfer
    // category only if it belongs to the newly chosen type.
    const [hierarchy, { categoriesById }] = await Promise.all([
      loadHierarchy(ctx), loadCategories(ctx),
    ]);
    const category = categoriesById.get(String(merged.category_id));
    const categorySubtype = category?.subtype_id != null
      ? hierarchy.subtypesById.get(String(category.subtype_id)) : null;
    const categoryTypeId = categorySubtype?.type_id ?? null;
    if (!category || category.type === 'transfer'
      || (merged.type_id && categoryTypeId
        && !sameId(categoryTypeId, merged.type_id))) {
      merged.category_id = null;
    }
  }
  // Snapshots so compensation can restore goal/debt totals exactly
  // if deleting the original transfer fails after the transaction
  // (and its goal/debt effect) was created.
  const [goalSnapshot, debtSnapshot] = await Promise.all([
    merged.goal_id ? getOwnedOrNull(ctx, 'goals', merged.goal_id) : null,
    merged.debt_id ? getOwnedOrNull(ctx, 'debts', merged.debt_id) : null,
  ]);
  const atomic = !hasLinks(merged) || await effectsSupported();
  const created = await runEntryConversion({
    fromLabel: 'transfer', toLabel: 'transaction', originalId: existing.id,
    createNew: () => transactionCreate(ctx, merged),
    deleteOriginal: async () => {
      await deleteRows('transfers',
        (q) => q.eq('id', existing.id).eq('user_id', ctx.user.id));
    },
    deleteNew: async (createdTransaction) => {
      await deleteRows('transactions',
        (q) => q.eq('id', createdTransaction.id).eq('user_id', ctx.user.id));
      if (atomic) return; // the delete already reversed its effect
      if (goalSnapshot) {
        await updateRow('goals', goalSnapshot.id,
          { current_amount: goalSnapshot.current_amount });
      }
      if (debtSnapshot) {
        await updateRow('debts', debtSnapshot.id,
          { paid_amount: debtSnapshot.paid_amount });
      }
    },
  });
  await audit('transfer.converted_to_transaction', {
    transfer_id: existing.id, transaction_id: created.id,
    amount: created.amount, date: created.date,
  });
  return { ...created, converted_from_transfer_id: existing.id };
}

/* ---------------- finance: delete all transactions (v13.6.1) ----------------
 *
 * Scope: all accounts, or one owned account. Transfers are separate
 * and only deleted when explicitly included (default off); with an
 * account scope a transfer counts when the account is either side.
 * No new SQL/RPC: each table is removed with ONE PostgREST delete
 * statement filtered by user_id (plus account), which Postgres runs
 * atomically — either that statement deletes its rows or none.
 * Planning links point at transactions with ON DELETE CASCADE and a
 * debt's opening_transaction_id with ON DELETE SET NULL (setup.sql),
 * so plans/debts survive; goal current_amount / debt paid_amount are
 * reversed exactly like single-transaction delete does. The preview
 * counts are rechecked before anything is deleted, the account
 * password is re-entered, and partial failures (e.g. transactions
 * gone but the transfers statement failed) are reported exactly.
 */
/** One atomic delete statement, exact deleted count from PostgREST. */
async function deleteRowsCounted(table, build) {
  let query = supabase.from(table).delete({ count: 'exact' });
  if (build) query = build(query);
  const { error, count } = await query;
  if (error) throw mapDbError(error);
  return count ?? 0;
}
async function bulkDeleteLoad(ctx, accountId, includeTransfers) {
  const scope = normalizeBulkDeleteScope(accountId);
  // A scoped account must be the user's own (404 otherwise); use the
  // database row's id in filters, never the raw request value.
  const account = scope ? mapAccount(await getOwned(ctx, 'accounts', scope)) : null;
  const [transactions, transfers, accounts, planLinks] = await Promise.all([
    loadTransactions(ctx), loadTransfers(ctx), loadAccounts(ctx),
    ownRows(ctx, 'plan_links'),
  ]);
  const preview = bulkDeletePreview({
    transactions, transfers, accounts, planLinks,
    accountId: account?.id ?? null, includeTransfers,
  });
  return {
    account, preview,
    scopedTransactions: transactions
      .filter((tx) => transactionInBulkScope(tx, account?.id ?? null)),
    scopedTransfers: transfers
      .filter((t) => transferInBulkScope(t, account?.id ?? null)),
  };
}

async function transactionsBulkDeletePreview(ctx, query) {
  const includeTransfers = truthy(query.get('include_transfers'));
  const { account, preview } = await bulkDeleteLoad(
    ctx, query.get('account_id'), includeTransfers);
  return { ...preview, account_name: account?.name || null };
}

async function transactionsBulkDelete(ctx, body) {
  if (body?.confirmation !== 'DELETE') {
    validationError('Please type DELETE exactly to confirm deleting these transactions.');
  }
  const includeTransfers = body?.include_transfers === true;
  const { account, preview, scopedTransactions } = await bulkDeleteLoad(
    ctx, body?.account_id, includeTransfers);
  const expected = {
    transaction_count: body?.expected_transaction_count,
    transfer_count: body?.expected_transfer_count,
  };
  if (!bulkDeleteCountsMatch(preview, expected)) {
    fail(409, 'The numbers changed since the preview was shown, so nothing '
      + 'was deleted. Please review the updated preview and confirm again.',
    'preview_changed', { preview: { ...preview, account_name: account?.name || null } });
  }
  if (preview.total_to_delete === 0) {
    validationError('There is nothing to delete in the selected scope.');
  }
  const password = cleanPassword(body?.password);
  if (!(await reauthenticate(ctx, password))) {
    fail(401, 'Your password is incorrect. Nothing was deleted.', 'invalid_credentials');
  }

  // Goal/debt effects of the scoped transactions, aggregated so each
  // goal/debt is adjusted once — the same reversal single delete does.
  const fx = await ownFx(ctx);
  const [goalRows, debtRows] = await Promise.all([
    ownRows(ctx, 'goals'), ownRows(ctx, 'debts'),
  ]);
  const goalsById = new Map(goalRows.map((row) => [String(row.id), mapGoal(row)]));
  const debtsById = new Map(debtRows.map((row) => [String(row.id), mapDebt(row)]));
  const goalDeltas = new Map();
  const debtDeltas = new Map();
  const openingDebtIds = new Set();
  // With recorded effects the delete statement itself reverses every
  // goal/debt total; only the older schema needs the deltas below.
  const atomic = await ensureEffectsRecorded(ctx, scopedTransactions);
  for (const tx of scopedTransactions) {
    if (!atomic && tx.goal_id && goalsById.has(String(tx.goal_id))) {
      const delta = goalContribution(tx, goalsById.get(String(tx.goal_id)), fx);
      if (delta !== 0) goalDeltas.set(String(tx.goal_id), (goalDeltas.get(String(tx.goal_id)) || 0) + delta);
    }
    if (tx.debt_id && debtsById.has(String(tx.debt_id))) {
      // Only the initial opening makes the debt record-only; applied
      // increases become record-only history entries (below).
      if (tx.debt_event === 'opening' && !isDebtIncreaseTx(tx)
        && sameId(debtsById.get(String(tx.debt_id)).opening_transaction_id, tx.id)) {
        openingDebtIds.add(String(tx.debt_id));
      }
      const delta = atomic ? 0
        : debtContribution(tx, debtsById.get(String(tx.debt_id)), fx);
      if (delta !== 0) debtDeltas.set(String(tx.debt_id), (debtDeltas.get(String(tx.debt_id)) || 0) + delta);
    }
  }

  // One atomic statement per table, own rows only (user_id + RLS).
  let deletedTransactions;
  try {
    deletedTransactions = await deleteRowsCounted('transactions', (q) => {
      const own = q.eq('user_id', ctx.user.id);
      return account ? own.eq('account_id', account.id) : own;
    });
  } catch (error) {
    fail(error?.status || 500,
      `Nothing was deleted. ${describeError(error)}`, error?.code || null);
  }

  const warnings = [];
  let deletedTransfers = 0;
  if (includeTransfers) {
    try {
      deletedTransfers = await deleteRowsCounted('transfers', (q) => {
        const own = q.eq('user_id', ctx.user.id);
        return account
          ? own.or(`from_account_id.eq.${account.id},to_account_id.eq.${account.id}`)
          : own;
      });
    } catch (error) {
      warnings.push(`${deletedTransactions} transaction(s) were deleted, but the `
        + `transfers could not be deleted: ${describeError(error)}`);
    }
  }

  // Reverse stored goal/debt amounts now that the transactions are
  // gone; a failure here is reported, never hidden.
  for (const [goalId, delta] of goalDeltas) {
    try {
      const goal = goalsById.get(goalId);
      await unwrap(supabase.from('goals')
        .update({ current_amount: r8(goal.current_amount - delta) })
        .eq('id', goal.id).eq('user_id', ctx.user.id));
    } catch (error) {
      warnings.push(`A savings goal amount could not be adjusted back: ${describeError(error)}`);
    }
  }
  for (const [debtId, delta] of debtDeltas) {
    try {
      const debt = debtsById.get(debtId);
      await unwrap(supabase.from('debts')
        .update({ paid_amount: r8(debt.paid_amount - delta) })
        .eq('id', debt.id).eq('user_id', ctx.user.id));
    } catch (error) {
      warnings.push(`A debt paid amount could not be adjusted back: ${describeError(error)}`);
    }
  }
  // Applied increases whose movement was deleted become record-only
  // history entries, so totals/history stay exact (v13.11.1).
  for (const tx of scopedTransactions.filter(isDebtIncreaseTx)) {
    try {
      await convertDebtIncreaseTxToRecordOnly(ctx, tx);
    } catch (error) {
      warnings.push(`A debt increase history entry could not be kept: ${describeError(error)}`);
    }
  }
  // Debts whose opening transaction was deleted become record-only,
  // exactly as when that transaction is deleted on its own. (The FK
  // already nulled opening_transaction_id; this sets the flag.)
  const openingIds = [...openingDebtIds];
  for (let i = 0; i < openingIds.length; i += 100) {
    try {
      await unwrap(supabase.from('debts')
        .update({ opening_transaction_id: null, record_only: true })
        .eq('user_id', ctx.user.id)
        .in('id', openingIds.slice(i, i + 100)));
    } catch (error) {
      warnings.push(`A debt could not be marked record-only: ${describeError(error)}`);
    }
  }

  const changedNote = deletedTransactions !== preview.transactions.count
    || (includeTransfers && deletedTransfers !== preview.transfers.count
      && !warnings.length)
    ? ' The count changed since the preview, so the exact deleted '
      + 'numbers above are what was removed.'
    : '';
  await audit('transactions.bulk_deleted', {
    account_id: account?.id || null,
    account_name: account?.name || null,
    include_transfers: includeTransfers,
    deleted_transactions: deletedTransactions,
    deleted_transfers: deletedTransfers,
    preview_transaction_count: preview.transactions.count,
    preview_transfer_count: preview.transfers.count,
    date_min: preview.transactions.date_min,
    date_max: preview.transactions.date_max,
    planning_links_removed: preview.transactions.planning_link_count,
    partial: warnings.length > 0,
    warnings,
  });
  const result = {
    deleted_transactions: deletedTransactions,
    deleted_transfers: deletedTransfers,
    account_id: account?.id || null,
    account_name: account?.name || null,
    include_transfers: includeTransfers,
    preview,
    warnings,
  };
  if (warnings.length) {
    fail(500, `Partly done: deleted ${deletedTransactions} transaction(s)`
      + `${includeTransfers ? ` and ${deletedTransfers} transfer(s)` : ''}. `
      + warnings.join(' '), 'bulk_delete_partial', result);
  }
  return {
    ...result,
    message: `Deleted ${deletedTransactions} transaction(s)`
      + `${includeTransfers ? ` and ${deletedTransfers} transfer(s)` : ''}.`
      + changedNote,
  };
}

/* ---------------- finance: goals & debts ---------------- */

async function goalsList(ctx) {
  const fx = await freshFx(ctx);
  const rows = (await ownRows(ctx, 'goals')).map(mapGoal)
    .sort((a, b) => (a.archived - b.archived) || byCreated(a, b));
  return rows.map((goal) => serializeGoal(goal, fx, ctx.today));
}
function goalValues(ctx, body, existing = null) {
  return {
    name: has(body, 'name') || !existing
      ? cleanText(body?.name, { label: 'Goal name', max: 255, required: true }) : existing.name,
    target_amount: has(body, 'target_amount') || !existing
      ? (cleanNumber(body?.target_amount, { label: 'Target amount', min: 0 }) ?? 0)
      : existing.target_amount,
    current_amount: has(body, 'current_amount')
      ? (cleanNumber(body.current_amount, { label: 'Current amount' }) ?? 0)
      : existing?.current_amount ?? 0,
    currency: has(body, 'currency') && !isBlank(body.currency)
      ? cleanCurrency(body.currency) : existing?.currency || ctx.baseCurrency,
    deadline: has(body, 'target_date') || has(body, 'deadline')
      ? cleanDate(body.target_date ?? body.deadline) : existing?.target_date ?? null,
    status: has(body, 'status') ? cleanText(body.status, { max: 32 }) || 'active' : existing?.status || 'active',
    notes: has(body, 'notes') ? cleanText(body.notes, { max: 10000 }) : existing?.notes || '',
    color: has(body, 'color') ? cleanText(body.color, { max: 32 }) || '#63f1e3' : existing?.color || '#63f1e3',
    icon: has(body, 'icon') ? cleanText(body.icon, { max: 64 }) : existing?.icon || '',
    archived: has(body, 'archived') ? truthy(body.archived) : Boolean(existing?.archived),
  };
}
async function goalCreate(ctx, body) {
  const row = await insertRow('goals', { user_id: ctx.user.id, ...goalValues(ctx, body) });
  return serializeGoal(mapGoal(row), await freshFx(ctx), ctx.today);
}
async function goalUpdate(ctx, id, body) {
  const existing = mapGoal(await getOwned(ctx, 'goals', id));
  const row = await updateRow('goals', id, goalValues(ctx, body, existing));
  return serializeGoal(mapGoal(row), await freshFx(ctx), ctx.today);
}
async function goalDelete(ctx, id) {
  await getOwned(ctx, 'goals', id);
  await unwrap(supabase.from('transactions').update({ goal_id: null })
    .eq('user_id', ctx.user.id).eq('goal_id', id));
  await unwrap(supabase.from('budgets').update({ goal_id: null })
    .eq('user_id', ctx.user.id).eq('goal_id', id));
  await deleteRows('goals', (q) => q.eq('id', id).eq('user_id', ctx.user.id));
  return { message: 'Goal deleted.', id };
}

const debtOpeningDirection = (direction) => (direction === 'owed_by_me' ? 'receive' : 'payment');
const debtSettlementDirection = (direction) => (direction === 'owed_by_me' ? 'payment' : 'receive');
async function debtSubtype(ctx, direction) {
  const hierarchy = await loadHierarchy(ctx);
  const type = hierarchy.typeByKey.get('debt');
  const key = direction === 'owed_by_me' ? 'debt_i_owe' : 'debt_owed_to_me';
  return {
    type,
    subtype: hierarchy.subtypes.find((s) => type && sameId(s.type_id, type.id) && s.key === key) || null,
  };
}
async function createDebtOpeningTx(ctx, debt, overrides = {}) {
  const { type, subtype } = await debtSubtype(ctx, debt.direction);
  const direction = debtOpeningDirection(debt.direction);
  const notes = overrides.notes || '';
  const row = await insertRow('transactions', {
    user_id: ctx.user.id,
    account_id: overrides.account_id || debt.account_id,
    category_id: null,
    type_id: type?.id || null, subtype_id: subtype?.id || null,
    type_key: 'debt', direction, goal_id: null, debt_id: debt.id,
    debt_event: 'opening',
    amount: overrides.amount ?? debt.amount, currency: debt.currency,
    occurred_on: overrides.date || debt.start_date || ctx.today,
    description: overrides.description || (debt.direction === 'owed_by_me'
      ? `Received from ${debt.name}` : `Lent to ${debt.name}`),
    notes, note: notes,
  });
  return mapTransaction(row);
}

/* ---- Add more / increase debt history (v13.11.1, no SQL) ----
 * Applied increases are linked opening transactions (description
 * "Borrowed more from …" / "Lent more to …"); record-only increases
 * are structured lines in debts.notes. See src/lib/debts.js. */
async function debtHistory(ctx, debt, transactions = null, accounts = null) {
  const [txs, accs] = await Promise.all([
    transactions || loadTransactions(ctx),
    accounts || loadAccounts(ctx),
  ]);
  const names = new Map(accs.map((a) => [String(a.id), a.name]));
  return debtIncreaseHistory(debt, txs, names);
}
function attachDebtHistory(payload, debt, history) {
  return {
    ...payload,
    // Structured history lines never leak into displayed notes.
    notes: stripRecordOnlyIncreases(debt.notes),
    increase_history: history.entries,
    increase_total: history.increaseTotal,
    initial_amount: history.initialAmount,
    initial_applied: history.initialApplied,
    applied_amount: history.appliedAmount,
    record_only_amount: history.recordOnlyAmount,
    unapplied_amount: history.unappliedAmount,
  };
}
async function convertDebtIncreaseTxToRecordOnly(ctx, tx) {
  if (!isDebtIncreaseTx(tx) || !tx.debt_id) return false;
  const debtRow = await getOwnedOrNull(ctx, 'debts', tx.debt_id);
  if (!debtRow) return false;
  const debt = mapDebt(debtRow);
  const entries = parseRecordOnlyIncreases(debt.notes);
  if (entries.some((entry) => String(entry.id) === String(tx.id))) return true;
  entries.push({
    id: String(tx.id), date: tx.date, amount: tx.amount, notes: tx.notes || '',
  });
  await updateRow('debts', debt.id, {
    notes: notesWithRecordOnlyIncreases(debt.notes, entries),
  });
  return true;
}
async function validateDebtIncreaseTxEdit(ctx, existing, values) {
  const wasIncrease = isDebtIncreaseTx(existing);
  const becomesIncrease = isDebtIncreaseTx({
    debt_event: existing.debt_event, description: values.description,
  });
  if (!wasIncrease && becomesIncrease) {
    validationError('Use “Add more” on the debt card to increase a debt, so the debt total stays exact.');
  }
  if (!wasIncrease) return;
  if (!becomesIncrease) {
    validationError('This is an “Add more” history entry. Edit or delete it from the debt card history so the debt total stays exact.');
  }
  if (values.debt_id && !sameId(values.debt_id, existing.debt_id)) {
    validationError('An “Add more” history entry cannot move to another debt. Delete it from the debt card history and add it again there.');
  }
  const debtRow = existing.debt_id
    ? await getOwnedOrNull(ctx, 'debts', existing.debt_id) : null;
  if (!debtRow) return;
  const debt = mapDebt(debtRow);
  if (values.currency !== debt.currency || existing.currency !== debt.currency) {
    validationError(`An “Add more” entry stays in the debt currency (${debt.currency}). Edit it from the debt card history.`);
  }
  if (values.debt_id && sameId(values.debt_id, existing.debt_id)) {
    const plan = planDebtIncreaseEdit(debt, existing.amount, values.amount);
    if (plan.amountAfter < plan.paidAmount - moneyTolerance(debt.currency)) {
      validationError(`That would make the debt total less than the ${debt.direction === 'owed_to_me' ? 'received' : 'paid'} amount (${moneyText(plan.paidAmount, debt.currency)} ${debt.currency}). Remove a repayment first.`);
    }
  }
}
async function syncDebtAfterOpeningTxEdit(ctx, existing, updated) {
  if (isDebtIncreaseTx(existing)) {
    if (updated.debt_id && sameId(updated.debt_id, existing.debt_id)) {
      // Editing the movement amount adjusts the total by the exact
      // delta; paid/received is preserved.
      const debtRow = await getOwnedOrNull(ctx, 'debts', existing.debt_id);
      if (debtRow) {
        const debt = mapDebt(debtRow);
        const plan = planDebtIncreaseEdit(debt, existing.amount, updated.amount);
        if (plan.delta !== 0) {
          await updateRow('debts', debt.id, { amount: plan.amountAfter });
        }
      }
    } else {
      // Unlinked from the debt: keep total/history as record-only.
      await convertDebtIncreaseTxToRecordOnly(ctx, existing);
    }
    return;
  }
  // Editing a debt opening transaction keeps the debt in sync. With
  // "Add more" history the opening movement is only the initial
  // portion, so its amount must not overwrite the total.
  if (updated.debt_event === 'opening' && updated.debt_id) {
    const debtRow = await getOwnedOrNull(ctx, 'debts', updated.debt_id);
    const debt = debtRow ? mapDebt(debtRow) : null;
    const history = debt ? await debtHistory(ctx, debt) : null;
    const hasHistory = Boolean(history?.entries.length);
    await unwrap(supabase.from('debts').update({
      ...(hasHistory ? {} : { amount: updated.amount }),
      currency: updated.currency,
      account_id: updated.account_id, start_date: updated.date,
      opening_transaction_id: updated.id, record_only: false,
    }).eq('id', updated.debt_id).eq('user_id', ctx.user.id)).catch(() => {});
  }
}

async function adoptOrCreateOpening(ctx, debt) {
  if (debt.opening_transaction_id) {
    const existing = await supabase.from('transactions').select('*')
      .eq('id', debt.opening_transaction_id).eq('user_id', ctx.user.id).maybeSingle();
    if (existing.data && !isDebtIncreaseTx(mapTransaction(existing.data))) {
      return { tx: mapTransaction(existing.data), adopted: false };
    }
  }
  // Apply only the not-yet-applied initial portion: applied/record-
  // only increases are already accounted for and must never be
  // applied a second time (v13.11.1).
  const history = await debtHistory(ctx, debt);
  const applyAmount = history.entries.length
    ? history.unappliedAmount : debt.amount;
  if (!(applyAmount > moneyTolerance(debt.currency))) {
    return { tx: null, adopted: false, alreadyApplied: true };
  }
  const direction = debtOpeningDirection(debt.direction);
  const candidates = (await loadTransactions(ctx))
    .filter((tx) => sameId(tx.debt_id, debt.id) && !tx.debt_event
      && tx.direction === direction && tx.currency === debt.currency
      && Math.abs(tx.amount - applyAmount) <= moneyTolerance(debt.currency))
    .sort(byCreated);
  if (candidates.length) {
    const candidate = candidates[0];
    // An opening movement is not a repayment: undo its paid effect.
    const atomic = await ensureEffectsRecorded(ctx, [candidate]);
    if (!atomic) await adjustGoalDebtForTx(ctx, candidate, -1);
    const row = await updateRow('transactions', candidate.id, {
      debt_event: 'opening', ...(atomic ? { debt_effect: 0 } : {}),
    });
    const tx = mapTransaction(row);
    await updateRow('debts', debt.id, {
      opening_transaction_id: tx.id, account_id: tx.account_id,
      start_date: tx.date, record_only: false,
    });
    return { tx, adopted: true };
  }
  const tx = await createDebtOpeningTx(ctx, debt, { amount: applyAmount });
  await updateRow('debts', debt.id, { opening_transaction_id: tx.id, record_only: false });
  return { tx, adopted: false };
}
async function serializeDebtWithAccount(ctx, debt, fx) {
  const [accounts, transactions] = await Promise.all([
    loadAccounts(ctx), loadTransactions(ctx),
  ]);
  const accountName = debt.account_id
    ? accounts.find((a) => sameId(a.id, debt.account_id))?.name || null
    : null;
  const payload = serializeDebt(debt, fx, ctx.today, accountName);
  const history = await debtHistory(ctx, debt, transactions, accounts);
  return attachDebtHistory(payload, debt, history);
}
async function debtsList(ctx) {
  const fx = await freshFx(ctx);
  const [rows, accounts, transactions] = await Promise.all([
    ownRows(ctx, 'debts'), loadAccounts(ctx), loadTransactions(ctx),
  ]);
  const names = new Map(accounts.map((a) => [String(a.id), a.name]));
  return rows.map(mapDebt).sort(byCreated)
    .map((debt) => attachDebtHistory(
      serializeDebt(debt, fx, ctx.today, names.get(String(debt.account_id)) || null),
      debt,
      debtIncreaseHistory(debt, transactions, names),
    ));
}
async function debtCreate(ctx, body) {
  const direction = cleanEnum(body?.direction, ['owed_by_me', 'owed_to_me'],
    { label: 'Direction', fallback: 'owed_by_me' });
  // Merge into an existing debt for the same person + direction +
  // currency (v13.11.1): exactly an "Add more" increase on that debt,
  // never a second card. Without merge_into_debt_id a separate debt
  // is created, exactly as before.
  const mergeIntoId = cleanId(body?.merge_into_debt_id);
  if (mergeIntoId) {
    const existing = mapDebt(await getOwned(ctx, 'debts', mergeIntoId));
    const currency = cleanCurrency(body?.currency, { fallback: existing.currency });
    const candidates = findDebtMergeCandidates([existing], {
      name: body?.name, counterparty: body?.counterparty, direction, currency,
    });
    if (!candidates.length) {
      validationError('That debt is not for the same person, direction and currency, so it cannot be merged. Create a separate debt instead.');
    }
    const payload = await debtIncrease(ctx, existing.id, body);
    return { ...payload, merged_into_debt_id: existing.id };
  }
  const accountId = cleanId(body?.account_id);
  if (accountId) await getOwned(ctx, 'accounts', accountId);
  const applyToAccount = truthy(body?.apply_to_account);
  if (applyToAccount && !accountId) {
    validationError('Please choose an account to apply this debt to.');
  }
  const values = {
    user_id: ctx.user.id,
    name: cleanText(body?.name, { label: 'Name', max: 255, required: true }),
    counterparty: cleanText(body?.counterparty, { max: 255 }),
    direction,
    kind: direction === 'owed_to_me' ? 'owed' : 'owe',
    amount: positiveAmount(body?.amount),
    paid_amount: cleanNumber(body?.paid_amount, { label: 'Paid amount', min: 0 }) ?? 0,
    currency: cleanCurrency(body?.currency, { fallback: ctx.baseCurrency }),
    due_date: cleanDate(body?.due_date),
    notes: cleanText(body?.notes, { max: 10000 }),
    account_id: accountId,
    start_date: cleanDate(body?.start_date ?? body?.date, { fallback: ctx.today }),
    record_only: truthy(body?.record_only) || !applyToAccount,
    status: cleanText(body?.status, { max: 32 }) || 'open',
  };
  let debt = mapDebt(await insertRow('debts', values));
  if (applyToAccount) {
    await adoptOrCreateOpening(ctx, debt);
    debt = mapDebt(await getOwned(ctx, 'debts', debt.id));
  }
  return serializeDebtWithAccount(ctx, debt, await freshFx(ctx));
}
async function debtUpdate(ctx, id, body) {
  const existing = mapDebt(await getOwned(ctx, 'debts', id));
  const direction = has(body, 'direction')
    ? cleanEnum(body.direction, ['owed_by_me', 'owed_to_me'], { label: 'Direction', fallback: existing.direction })
    : existing.direction;
  const accountId = has(body, 'account_id') ? cleanId(body.account_id) : existing.account_id;
  if (accountId) await getOwned(ctx, 'accounts', accountId);
  const applyToAccount = truthy(body?.apply_to_account);
  if (applyToAccount && !accountId) validationError('Please choose an account to apply this debt to.');
  const currency = has(body, 'currency') && !isBlank(body.currency)
    ? cleanCurrency(body.currency) : existing.currency;
  const history = await debtHistory(ctx, existing);
  if (history.entries.length
    && (direction !== existing.direction || currency !== existing.currency)) {
    validationError('Direction and currency cannot change after “Add more” history exists, so every entry stays exact. Create a separate debt instead.');
  }
  const updates = {
    name: has(body, 'name')
      ? cleanText(body.name, { label: 'Name', max: 255, required: true }) : existing.name,
    counterparty: has(body, 'counterparty')
      ? cleanText(body.counterparty, { max: 255 }) : existing.counterparty,
    direction,
    kind: direction === 'owed_to_me' ? 'owed' : 'owe',
    amount: has(body, 'amount') ? positiveAmount(body.amount) : existing.amount,
    currency,
    due_date: has(body, 'due_date') ? cleanDate(body.due_date) : existing.due_date,
    // Displayed notes exclude structured history lines; saving the
    // form must preserve those lines exactly.
    notes: has(body, 'notes')
      ? notesWithRecordOnlyIncreases(
        cleanText(body.notes, { max: 10000 }),
        parseRecordOnlyIncreases(existing.notes),
      )
      : existing.notes,
    account_id: accountId,
    start_date: has(body, 'start_date') || has(body, 'date')
      ? cleanDate(body.start_date ?? body.date, { fallback: existing.start_date })
      : existing.start_date,
    record_only: has(body, 'record_only') ? truthy(body.record_only) : existing.record_only,
    status: has(body, 'status') ? cleanText(body.status, { max: 32 }) || 'open' : existing.status,
  };
  if (has(body, 'paid_amount')) {
    updates.paid_amount = cleanNumber(body.paid_amount, { label: 'Paid amount', min: 0 }) ?? 0;
  } else if (direction !== existing.direction) {
    // Recompute paid from linked transactions under the new direction,
    // preserving any manually recorded residual.
    const fx = await fxFor(ctx);
    const linked = (await loadTransactions(ctx)).filter((tx) => sameId(tx.debt_id, id));
    const oldContribution = linked.reduce(
      (sum, tx) => sum + debtContribution(tx, existing, fx), 0);
    const residual = existing.paid_amount - oldContribution;
    const probe = { ...existing, direction, currency: updates.currency };
    updates.paid_amount = r8(residual + linked.reduce(
      (sum, tx) => sum + debtContribution(tx, probe, fx), 0));
  }
  let debt = mapDebt(await updateRow('debts', id, updates));
  if (applyToAccount && !debt.opening_transaction_id) {
    await adoptOrCreateOpening(ctx, debt);
    debt = mapDebt(await getOwned(ctx, 'debts', id));
  } else if (debt.opening_transaction_id) {
    const { type, subtype } = await debtSubtype(ctx, debt.direction);
    await unwrap(supabase.from('transactions').update({
      // With increase history the opening movement is only the
      // initial portion; never overwrite it with the whole total.
      ...(history.entries.length ? {} : { amount: debt.amount }),
      currency: debt.currency,
      account_id: debt.account_id || existing.account_id,
      occurred_on: debt.start_date || ctx.today,
      direction: debtOpeningDirection(debt.direction),
      type_id: type?.id || null, subtype_id: subtype?.id || null,
      description: debt.direction === 'owed_by_me'
        ? `Received from ${debt.name}` : `Lent to ${debt.name}`,
    }).eq('id', debt.opening_transaction_id).eq('user_id', ctx.user.id)).catch(() => {});
  }
  return serializeDebtWithAccount(ctx, debt, await freshFx(ctx));
}

/* "Add more" (v13.11.1): borrowed more / lent more on an existing
 * debt. Total and remaining rise by exactly the increase, paid /
 * received is preserved. Apply-to-account creates one linked opening
 * movement (balance +increase when borrowing, −increase when
 * lending); record-only creates no movement and stores a structured
 * history line in notes. Either way a history/audit entry exists and
 * can be edited/deleted below. */
async function debtIncrease(ctx, id, body) {
  const debt = mapDebt(await getOwned(ctx, 'debts', id));
  const amount = roundMoney(positiveAmount(body?.amount, 'Increase amount'), debt.currency);
  if (!(amount > 0)) validationError('Increase amount must be greater than zero.');
  const applyToAccount = truthy(body?.apply_to_account)
    && !truthy(body?.record_only);
  const accountId = cleanId(body?.account_id) || debt.account_id;
  if (applyToAccount && !accountId) {
    validationError('Please choose an account to apply this increase to, or choose Record only.');
  }
  if (accountId) await getOwned(ctx, 'accounts', accountId);
  const date = cleanDate(body?.date ?? body?.start_date, { fallback: ctx.today });
  const notes = cleanText(body?.notes, { max: 10000 });
  const plan = planDebtIncrease(debt, amount, { applyToAccount });
  let transactionId = null;
  let nextNotes = debt.notes;
  if (applyToAccount) {
    const tx = await createDebtOpeningTx(ctx, debt, {
      amount, account_id: accountId, date, notes,
      description: debtIncreaseDescription(debt),
    });
    transactionId = tx.id;
  } else {
    const entries = parseRecordOnlyIncreases(debt.notes);
    entries.push({
      id: globalThis.crypto?.randomUUID?.()
        || `increase-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      date, amount, notes,
    });
    nextNotes = notesWithRecordOnlyIncreases(debt.notes, entries);
  }
  const updates = { amount: plan.amountAfter, notes: nextNotes };
  if (has(body, 'due_date') && !isBlank(body.due_date)) {
    updates.due_date = cleanDate(body.due_date);
  }
  let updated;
  try {
    updated = mapDebt(await updateRow('debts', id, updates));
  } catch (error) {
    // Never leave a balance movement without its debt increase.
    if (transactionId) {
      await deleteRows('transactions',
        (q) => q.eq('id', transactionId).eq('user_id', ctx.user.id),
        { expect: 0 }).catch(() => {});
    }
    throw error;
  }
  await audit('debt.increased', {
    debt_id: debt.id, amount, currency: debt.currency,
    direction: debt.direction, applied_to_account: applyToAccount,
    account_id: applyToAccount ? accountId : null, date,
    amount_before: plan.amountBefore, amount_after: plan.amountAfter,
    paid_amount: plan.paidAmount,
  });
  const payload = await serializeDebtWithAccount(ctx, updated, await freshFx(ctx));
  return {
    ...payload,
    increase: {
      amount, applied_to_account: applyToAccount,
      account_id: applyToAccount ? accountId : null,
      transaction_id: transactionId, date,
      amount_before: plan.amountBefore, amount_after: plan.amountAfter,
      remaining_before: plan.remainingBefore,
      remaining_after: plan.remainingAfter,
      paid_amount: plan.paidAmount, account_delta: plan.accountDelta,
    },
  };
}

async function findDebtIncreaseEntry(ctx, debt, entryId) {
  const history = await debtHistory(ctx, debt);
  const entry = history.entries.find((e) => String(e.id) === String(entryId));
  if (!entry) notFound('That history entry could not be found. Refresh the debts list and try again.');
  return entry;
}
/* "300.00" for money, "0.00431" for crypto, in error messages. */
const moneyText = (value, currency) => {
  const n = roundMoney(value, currency);
  return moneyDigits(currency) === 2 ? n.toFixed(2) : plainNumber(n);
};
function assertIncreaseEditKeepsPaid(debt, plan) {
  if (plan.amountAfter < plan.paidAmount - moneyTolerance(debt.currency)) {
    validationError(`That would make the debt total (${moneyText(plan.amountAfter, debt.currency)} ${debt.currency}) less than the ${debt.direction === 'owed_to_me' ? 'received' : 'paid'} amount (${moneyText(plan.paidAmount, debt.currency)} ${debt.currency}). Remove a repayment first.`);
  }
  if (!(plan.amountAfter > moneyTolerance(debt.currency))) {
    validationError('That would leave the debt with no amount. Delete the whole debt instead.');
  }
}
async function debtIncreaseUpdate(ctx, id, entryId, body) {
  const debt = mapDebt(await getOwned(ctx, 'debts', id));
  const entry = await findDebtIncreaseEntry(ctx, debt, entryId);
  const amount = roundMoney(positiveAmount(body?.amount, 'Increase amount'), debt.currency);
  if (!(amount > 0)) validationError('Increase amount must be greater than zero.');
  const applyToAccount = has(body, 'apply_to_account') || has(body, 'record_only')
    ? truthy(body?.apply_to_account) && !truthy(body?.record_only)
    : entry.applied;
  const accountId = cleanId(body?.account_id) || entry.account_id || debt.account_id;
  if (applyToAccount && !accountId) {
    validationError('Please choose an account to apply this increase to, or choose Record only.');
  }
  if (accountId) await getOwned(ctx, 'accounts', accountId);
  const date = cleanDate(body?.date, { fallback: entry.date || ctx.today });
  const notes = has(body, 'notes')
    ? cleanText(body.notes, { max: 10000 }) : entry.notes;
  const plan = planDebtIncreaseEdit(debt, entry.amount, amount);
  assertIncreaseEditKeepsPaid(debt, plan);

  let nextNotes = debt.notes;
  let transactionId = entry.transaction_id;
  if (entry.applied && applyToAccount) {
    const { type, subtype } = await debtSubtype(ctx, debt.direction);
    await updateRow('transactions', entry.transaction_id, {
      account_id: accountId, amount, currency: debt.currency,
      occurred_on: date, direction: debtOpeningDirection(debt.direction),
      type_id: type?.id || null, subtype_id: subtype?.id || null,
      description: debtIncreaseDescription(debt), notes, note: notes,
    });
  } else if (entry.applied && !applyToAccount) {
    await deleteRows('plan_links',
      (q) => q.eq('user_id', ctx.user.id).eq('transaction_id', entry.transaction_id),
      { expect: 0 });
    await deleteRows('transactions',
      (q) => q.eq('id', entry.transaction_id).eq('user_id', ctx.user.id));
    transactionId = null;
    const entries = parseRecordOnlyIncreases(debt.notes);
    entries.push({
      id: String(entry.transaction_id), date, amount, notes,
    });
    nextNotes = notesWithRecordOnlyIncreases(debt.notes, entries);
  } else if (!entry.applied && applyToAccount) {
    const tx = await createDebtOpeningTx(ctx, debt, {
      amount, account_id: accountId, date, notes,
      description: debtIncreaseDescription(debt),
    });
    transactionId = tx.id;
    const entries = parseRecordOnlyIncreases(debt.notes)
      .filter((e) => `note:${e.id}` !== String(entry.id));
    nextNotes = notesWithRecordOnlyIncreases(debt.notes, entries);
  } else {
    const entries = parseRecordOnlyIncreases(debt.notes)
      .map((e) => (`note:${e.id}` === String(entry.id)
        ? { ...e, date, amount, notes } : e));
    nextNotes = notesWithRecordOnlyIncreases(debt.notes, entries);
  }
  const updated = mapDebt(await updateRow('debts', id, {
    amount: plan.amountAfter, notes: nextNotes,
  }));
  await audit('debt.increase_edited', {
    debt_id: debt.id, entry_id: entry.id,
    amount_before: entry.amount, amount_after: amount,
    applied_to_account: applyToAccount, date,
    total_before: plan.amountBefore, total_after: plan.amountAfter,
    paid_amount: plan.paidAmount,
  });
  const payload = await serializeDebtWithAccount(ctx, updated, await freshFx(ctx));
  return { ...payload, increase: { amount, transaction_id: transactionId, applied_to_account: applyToAccount } };
}
async function debtIncreaseDelete(ctx, id, entryId) {
  const debt = mapDebt(await getOwned(ctx, 'debts', id));
  const entry = await findDebtIncreaseEntry(ctx, debt, entryId);
  const plan = planDebtIncreaseEdit(debt, entry.amount, 0);
  assertIncreaseEditKeepsPaid(debt, plan);
  let nextNotes = debt.notes;
  if (entry.applied) {
    await deleteRows('plan_links',
      (q) => q.eq('user_id', ctx.user.id).eq('transaction_id', entry.transaction_id),
      { expect: 0 });
    await deleteRows('transactions',
      (q) => q.eq('id', entry.transaction_id).eq('user_id', ctx.user.id));
  } else {
    const entries = parseRecordOnlyIncreases(debt.notes)
      .filter((e) => `note:${e.id}` !== String(entry.id));
    nextNotes = notesWithRecordOnlyIncreases(debt.notes, entries);
  }
  const updated = mapDebt(await updateRow('debts', id, {
    amount: plan.amountAfter, notes: nextNotes,
  }));
  await audit('debt.increase_deleted', {
    debt_id: debt.id, entry_id: entry.id, amount: entry.amount,
    applied_to_account: entry.applied,
    total_before: plan.amountBefore, total_after: plan.amountAfter,
    paid_amount: plan.paidAmount,
  });
  const payload = await serializeDebtWithAccount(ctx, updated, await freshFx(ctx));
  return { ...payload, deleted_increase_amount: entry.amount };
}
async function debtPayment(ctx, id, body) {
  const debt = mapDebt(await getOwned(ctx, 'debts', id));
  const accountId = cleanId(body?.account_id) || debt.account_id;
  if (!accountId) validationError('Please choose an account for this payment.');
  const account = await getOwned(ctx, 'accounts', accountId);
  const amount = positiveAmount(body?.amount);
  const currency = cleanCurrency(body?.currency, { fallback: debt.currency || account.currency });
  const date = cleanDate(body?.date, { fallback: ctx.today });
  const remaining = debt.amount - debt.paid_amount;
  // The remaining amount is in the debt's currency; compare like with
  // like (v13.21.1).
  const inDebtCurrency = (await fxFor(ctx)).convertBetween(amount, currency, debt.currency, date);
  if (inDebtCurrency === null) missingRateError(currency, debt.currency);
  if (inDebtCurrency > remaining + moneyTolerance(debt.currency)) {
    validationError(`The payment is more than the remaining amount (${moneyText(Math.max(remaining, 0), debt.currency)} ${debt.currency}).`);
  }
  const { type, subtype } = await debtSubtype(ctx, debt.direction);
  const values = {
    user_id: ctx.user.id, account_id: accountId, category_id: cleanId(body?.category_id),
    type_id: type?.id || null, subtype_id: subtype?.id || null, type_key: 'debt',
    direction: debtSettlementDirection(debt.direction), goal_id: null, debt_id: debt.id,
    debt_event: 'settlement', amount, currency, occurred_on: date,
    description: cleanText(body?.description, { max: 500 })
      || (debt.direction === 'owed_by_me' ? `Repaid ${debt.name}` : `Repayment from ${debt.name}`),
    notes: cleanText(body?.notes, { max: 10000 }),
    note: cleanText(body?.notes, { max: 10000 }),
  };
  const atomic = await effectsSupported();
  if (atomic) Object.assign(values, await linkedEffects(ctx, mapTransaction(values)));
  const tx = mapTransaction(await insertRow('transactions', values));
  if (!atomic) await adjustGoalDebtForTx(ctx, tx, +1);
  const updated = mapDebt(await getOwned(ctx, 'debts', id));
  const payload = await serializeDebtWithAccount(ctx, updated, await freshFx(ctx));
  return { ...payload, transaction_id: tx.id };
}
async function debtApplyToAccount(ctx, id, body) {
  let debt = mapDebt(await getOwned(ctx, 'debts', id));
  const accountId = cleanId(body?.account_id) || debt.account_id;
  if (!accountId) validationError('Please choose an account to apply this debt to.');
  await getOwned(ctx, 'accounts', accountId);
  if (!sameId(accountId, debt.account_id) || has(body, 'date') || has(body, 'start_date')) {
    debt = mapDebt(await updateRow('debts', id, {
      account_id: accountId,
      start_date: cleanDate(body?.start_date ?? body?.date, { fallback: debt.start_date || ctx.today }),
    }));
  }
  const { tx, adopted, alreadyApplied } = await adoptOrCreateOpening(ctx, debt);
  const updated = mapDebt(await getOwned(ctx, 'debts', id));
  const payload = await serializeDebtWithAccount(ctx, updated, await freshFx(ctx));
  return {
    ...payload,
    transaction_id: tx?.id ?? null,
    adopted_existing: adopted,
    already_applied: Boolean(alreadyApplied),
    applied_amount_now: tx ? tx.amount : 0,
  };
}
async function debtDelete(ctx, id) {
  const debt = mapDebt(await getOwned(ctx, 'debts', id));
  await unwrap(supabase.from('debts').update({ opening_transaction_id: null })
    .eq('id', id).eq('user_id', ctx.user.id));
  const linked = (await loadTransactions(ctx)).filter((tx) => sameId(tx.debt_id, id));
  for (const tx of linked) {
    if (tx.debt_event === 'opening' || tx.debt_event === 'settlement') {
      await deleteRows('plan_links', (q) => q.eq('user_id', ctx.user.id).eq('transaction_id', tx.id), { expect: 0 });
      await deleteRows('transactions', (q) => q.eq('id', tx.id).eq('user_id', ctx.user.id));
    } else {
      await unwrap(supabase.from('transactions').update({ debt_id: null })
        .eq('id', tx.id).eq('user_id', ctx.user.id));
    }
  }
  void debt;
  await unwrap(supabase.from('budgets').update({ debt_id: null })
    .eq('user_id', ctx.user.id).eq('debt_id', id));
  await deleteRows('debts', (q) => q.eq('id', id).eq('user_id', ctx.user.id));
  return { message: 'Debt deleted.', id };
}

/* ---------------- finance summary / calendar / analytics ---------------- */

async function budgetContext(ctx) {
  const [context, transactions, trades, planLinkRows] = await Promise.all([
    financeContext(ctx), loadTransactions(ctx), loadTrades(ctx), ownRows(ctx, 'plan_links'),
  ]);
  const planLinks = new Map();
  for (const link of planLinkRows) {
    const key = String(link.plan_id);
    if (!planLinks.has(key)) planLinks.set(key, []);
    planLinks.get(key).push(link.transaction_id);
  }
  return { ...context, transactions, trades, planLinks };
}

async function financeSummary(ctx, query) {
  // Unified Finance top filter (v13.7.5): when ANY filter is active,
  // every Finance figure below is calculated ONLY from the filtered
  // transactions + transfers (opening/overall excluded). When no
  // filter is active, figures are overall and opening balances are
  // included as entries. Overall totals for non-Finance views
  // (Dashboard/AI) ride along under explicit overall_* fields only.
  // See src/lib/finance-filter.js for the exact semantics.
  const filter = parseFinanceFilter(query);
  const filterActive = isFinanceFilterActive(filter);
  const calculationScope = financeCalculationScope(filter);
  const month = filter.month;
  const context = await financeContext(ctx);
  const index = financeHierarchyIndex(context);
  const fx = await freshFx(ctx);
  const quiet = fxQuiet(fx);
  const overallFx = await freshFx(ctx);
  const [allTransactions, accounts, transfers, goalRows, debtRows] = await Promise.all([
    loadTransactions(ctx), loadAccounts(ctx), loadTransfers(ctx),
    ownRows(ctx, 'goals'), ownRows(ctx, 'debts'),
  ]);
  const accountsById = new Map(accounts.map((a) => [String(a.id), a]));
  const filtered = filterFinanceTransactions(allTransactions, filter, index);
  const filteredTransfers = filterFinanceTransfers(transfers, filter, index);
  const totals = financeTotals(filtered, context.typesById, context.subtypesById, fx);
  const receivedPaid = entryReceivedPaidTotals(
    filtered, filteredTransfers, filter, accountsById, quiet,
  );
  const transferMovement = transferBaseMovement(filteredTransfers, filter, accountsById, quiet);
  const byCategory = [
    ...categoryBreakdown(filtered, context, fx),
    ...transferCategoryRows(filteredTransfers, filter, index, accountsById, quiet),
  ].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  const spending = spendingByCategory(filtered, context, fx);
  const typeTotals = typeTotalsWithTransfers(
    filtered, filteredTransfers, filter, index, accountsById, quiet,
  );
  const breakdowns = {
    by_type: typeTotals.by_type,
    by_subtype: typeTotals.by_subtype,
    by_direction: directionTotalsWithTransfers(
      filtered, filteredTransfers, filter, accountsById, quiet,
    ),
  };

  const anchorMonth = month || ctx.currentMonth;
  const withEntryFields = (entries, txRows, transferRows, entryFx, entryQuiet) => entries
    .map((entry) => {
      const monthTx = txRows.filter((tx) => monthKeyOf(tx.date) === entry.month);
      const monthTransfers = transferRows
        .filter((t) => monthKeyOf(t.date) === entry.month);
      const movement = transferBaseMovement(monthTransfers, filter, accountsById, entryQuiet);
      const entryTotals = entryReceivedPaidTotals(
        monthTx, monthTransfers, filter, accountsById, entryQuiet,
      );
      void entryFx;
      return {
        ...entry,
        received: entryTotals.received,
        paid: entryTotals.paid,
        net_movement: entryTotals.net,
        transfers_count: movement.count,
        transfer_receive: movement.receive,
        transfer_payment: movement.payment,
        transfer_net: movement.net,
      };
    });
  // Legacy trailing-12 cashflow (Dashboard only, never displayed in
  // Finance): period dimension ignored, overall FX bookkeeping kept
  // separate so it cannot pollute the Finance filtered FX warnings.
  const noPeriod = { ...filter, month: null };
  const cashflowMonths = monthRange(shiftMonth(anchorMonth, -11), anchorMonth);
  const legacyTx = filterFinanceTransactions(allTransactions, noPeriod, index);
  const legacyTransfers = filterFinanceTransfers(transfers, noPeriod, index);
  const cashflow = withEntryFields(
    monthlyFinanceEntries(
      legacyTx, cashflowMonths, context.typesById, context.subtypesById, overallFx,
    ),
    legacyTx, legacyTransfers, overallFx, fxQuiet(overallFx),
  );
  // Filter-exact cashflow for the Finance Calendar tab: the selected
  // month alone, or every month containing filtered entries.
  const filteredMonths = filteredEntryMonths(filtered, filteredTransfers, filter);
  const cashflowFiltered = withEntryFields(
    monthlyFinanceEntries(
      filtered, filteredMonths.length ? filteredMonths : [anchorMonth],
      context.typesById, context.subtypesById, fx,
    ),
    filtered, filteredTransfers, fx, quiet,
  );

  // Account cards: filtered net movement when filtered; overall
  // balance (opening entry included) when unfiltered. The overall
  // payload is computed on a separate FX context for Dashboard/AI.
  const overallAccountPayloads = accounts.map((account) => serializeAccount(
    account, allTransactions, transfers, overallFx, ctx.today,
  ));
  const overallById = new Map(overallAccountPayloads.map((a) => [String(a.id), a]));
  const accountPayloads = accounts.map((account) => {
    const overall = overallById.get(String(account.id));
    const display = accountDisplayAmount(
      account, overall, filtered, filteredTransfers, accountsById, quiet, filter,
    );
    return {
      ...overall,
      // Finance display fields: the only amounts Finance may show.
      calculation_scope: calculationScope,
      selected: display.selected,
      balance: display.display_amount,
      balance_base: display.display_amount_base,
      display_amount: display.display_amount,
      display_amount_base: display.display_amount_base,
      display_receive: display.display_receive,
      display_payment: display.display_payment,
      opening_included: display.opening_included,
      opening_balance_included: display.opening_balance_included,
      filtered_movement: display.movement,
      fx_excluded_count: display.fx_excluded_count,
      fx_excluded_currencies: display.fx_excluded_currencies,
      // Explicit overall figures for non-Finance consumers / editing.
      overall_balance: overall.balance,
      overall_balance_base: overall.balance_base,
    };
  });
  // Trading accounts are part of the overall balance, never of a
  // filtered movement (v14.25.0).
  const tradingSide = await tradingMoney(ctx, transfers, overallFx);
  const displayTotals = accountDisplayTotals(
    filterActive ? accountPayloads : [...accountPayloads, ...tradingSide.counted], filter);
  const overallTotals = overallAccountTotals(
    [...overallAccountPayloads, ...tradingSide.counted], normalizeFinanceFilter({}),
  );
  const totalsOut = {
    ...totals,
    calculation_scope: calculationScope,
    filter_active: filterActive,
    received: receivedPaid.received,
    paid: receivedPaid.paid,
    net_movement: receivedPaid.net,
    transactions_received: receivedPaid.transactions_received,
    transactions_paid: receivedPaid.transactions_paid,
    transfers_count: filteredTransfers.length,
    transfer_receive: transferMovement.receive,
    transfer_payment: transferMovement.payment,
    transfer_net: transferMovement.net,
    balance: displayTotals.total_balance_base,
    balance_base: displayTotals.total_balance_base,
    total_balance_base: displayTotals.total_balance_base,
    opening_included: displayTotals.opening_included,
  };

  let budgetPayloads = [];
  if (moduleEnabled(ctx, 'budget')) {
    const budgetCtx = await budgetContext(ctx);
    // Budgets overlapping the selected period (all when All time)
    // whose scope matches; actual from filtered transactions only.
    // Trade PnL is excluded while any Finance filter is active.
    budgetPayloads = (await ownRows(ctx, 'budgets')).map(mapBudget)
      .filter((budget) => !budget.archived
        && budgetMatchesFinanceFilter(budget, filter, index, ctx.today))
      .map((budget) => {
        const payload = serializeBudget(budget, {
          ...budgetCtx,
          transactions: filtered,
          trades: filterActive ? [] : budgetCtx.trades,
        }, fx, ctx.today);
        const display = budgetDisplayAmounts(payload, filter);
        return {
          ...payload,
          calculation_scope: calculationScope,
          ...display,
          actual_amount: display.display_actual,
          progress: display.display_progress_percent,
          progress_percent: display.display_progress_percent,
          remaining: display.display_remaining,
          difference: display.display_difference,
          status: display.display_status,
          alerts: display.display_alerts,
        };
      })
      .sort((a, b) => String(a.start_date).localeCompare(String(b.start_date))
        || String(a.name || a.category_name || '').localeCompare(
          String(b.name || b.category_name || '')));
  }

  const goalsFiltered = goalRows.map(mapGoal)
    .filter((goal) => goalMatchesFinanceFilter(goal, filter, index))
    .map((goal) => {
      const overall = serializeGoal(goal, overallFx, ctx.today);
      const display = goalDisplayAmounts(goal, filtered, index, quiet, filter, overall);
      return {
        ...overall,
        account_id: goal.account_id ?? null,
        calculation_scope: calculationScope,
        display_amount: display.display_amount,
        display_amount_base: display.display_amount_base,
        display_progress_percent: display.display_progress_percent,
        display_remaining: display.display_remaining,
        filtered_contribution: display.filtered_contribution,
        filtered_contribution_base: display.filtered_contribution_base,
        filtered_contribution_count: display.filtered_contribution_count,
        overall_current_amount: overall.current_amount,
        overall_current_amount_base: overall.current_amount_base,
      };
    });
  const accountNames = new Map(accounts.map((a) => [String(a.id), a.name]));
  const debtsFiltered = debtRows.map(mapDebt)
    .filter((debt) => debtMatchesFinanceFilter(debt, filter, index))
    .map((debt) => {
      const overall = serializeDebt(
        debt, overallFx, ctx.today,
        accountNames.get(String(debt.account_id)) || null,
      );
      const display = debtDisplayAmounts(debt, filtered, index, quiet, filter, overall);
      return {
        ...overall,
        notes: stripRecordOnlyIncreases(debt.notes),
        calculation_scope: calculationScope,
        display_received: display.display_received,
        display_paid: display.display_paid,
        display_net: display.display_net,
        display_amount: display.display_amount,
        display_paid_amount: display.display_paid_amount ?? null,
        display_remaining: display.display_remaining,
        display_progress_percent: display.display_progress_percent,
        filtered_movement: display.movement,
        filtered_received: display.movement.received,
        filtered_paid: display.movement.paid,
        filtered_net: display.movement.net,
        filtered_count: display.movement.count,
        overall_amount: overall.amount,
        overall_paid_amount: overall.paid_amount,
        overall_remaining_amount: overall.remaining_amount,
      };
    });

  const overallFxMissing = [...new Set([
    ...overallFx.missingCurrencies,
    ...overallTotals.fx_excluded_currencies,
  ])].sort();
  return {
    month: anchorMonth,
    period: month ? 'month' : 'all',
    filters: financeFilterEcho(filter),
    filter_active: filterActive,
    calculation_scope: calculationScope,
    base_currency: ctx.baseCurrency,
    ...totalsOut,
    savings: totals.saving,
    transactions_count: filtered.length,
    transfers_count: filteredTransfers.length,
    entries_count: filtered.length + filteredTransfers.length,
    by_category: byCategory,
    spending_by_category: spending,
    category_spending: spending,
    breakdowns,
    by_type: breakdowns.by_type,
    by_subtype: breakdowns.by_subtype,
    by_direction: breakdowns.by_direction,
    cashflow,
    cashflow_filtered: cashflowFiltered,
    accounts: accountPayloads,
    trading_accounts: tradingSide.accounts,
    balance_scope: calculationScope,
    account_scope: displayTotals.account_scope,
    selected_account_ids: displayTotals.account_ids,
    opening_included: displayTotals.opening_included,
    total_balance_by_currency: displayTotals.total_balance_by_currency,
    total_balance_base: displayTotals.total_balance_base,
    filtered_total_balance_base: filterActive ? displayTotals.total_balance_base : null,
    filtered_total_by_currency: filterActive
      ? displayTotals.total_balance_by_currency : null,
    overall_total_balance_by_currency: overallTotals.total_balance_by_currency,
    overall_total_balance_base: overallTotals.total_balance_base,
    total_balance_all_by_currency: overallTotals.total_balance_by_currency,
    total_balance_all_base: overallTotals.total_balance_base,
    fx_excluded_accounts: displayTotals.fx_excluded_currencies,
    overall_fx_excluded_accounts: overallTotals.fx_excluded_currencies,
    budgets: budgetPayloads,
    goals_filtered: goalsFiltered,
    debts_filtered: debtsFiltered,
    totals: totalsOut,
    fx_missing: fx.fxMissing,
    fx_missing_currencies: fx.missingCurrencies,
    overall_fx_missing_currencies: overallFxMissing,
    dashboard_fx_missing_currencies: [...new Set([
      ...fx.missingCurrencies, ...overallFxMissing,
    ])].sort(),
    fx_excluded: fx.excludedPayload(),
    fx_excluded_transactions: fx.excludedTransactionsPayload(),
  };
}

async function financeCalendar(ctx, query) {
  // Display month = selected period month, or the current month when
  // All time. Inside it, only filtered transactions/transfers appear
  // and every day amount derives from those entries alone (v13.7.5);
  // opening/overall balances never enter a calendar figure.
  const month = query.get('month') ? cleanMonth(query.get('month')) : ctx.currentMonth;
  const filter = { ...parseFinanceFilter(query), month };
  const context = await financeContext(ctx);
  const index = financeHierarchyIndex(context);
  const fx = await freshFx(ctx);
  const quiet = fxQuiet(fx);
  const bounds = monthBounds(month);
  const [allTransactions, transfers, accounts] = await Promise.all([
    loadTransactions(ctx), loadTransfers(ctx), loadAccounts(ctx),
  ]);
  const accountsById = new Map(accounts.map((a) => [String(a.id), a]));
  const rows = filterFinanceTransactions(allTransactions, filter, index);
  const transferRows = filterFinanceTransfers(transfers, filter, index);
  const days = [];
  for (let date = bounds.start; date <= bounds.end; date = addDays(date, 1)) {
    const dayRows = rows.filter((tx) => tx.date === date);
    const dayTransfers = transferRows.filter((t) => t.date === date);
    const movement = transferBaseMovement(dayTransfers, filter, accountsById, quiet);
    const receivedPaid = entryReceivedPaidTotals(
      dayRows, dayTransfers, filter, accountsById, quiet,
    );
    days.push({
      date,
      ...financeTotals(dayRows, context.typesById, context.subtypesById, fx),
      received: receivedPaid.received,
      paid: receivedPaid.paid,
      net_movement: receivedPaid.net,
      calculation_scope: 'filtered',
      transfers_count: movement.count,
      transfer_receive: movement.receive,
      transfer_payment: movement.payment,
      transfer_net: movement.net,
      transactions: dayRows
        .sort((a, b) => byCreated(b, a))
        .map((tx) => serializeTransaction(tx, context)),
      transfers: dayTransfers
        .sort((a, b) => byCreated(b, a))
        .map((t) => serializeTransfer(t, accountsById)),
    });
  }
  const monthTotals = entryReceivedPaidTotals(
    rows, transferRows, filter, accountsById, quiet,
  );
  return {
    month, label: monthLabel(month), base_currency: ctx.baseCurrency, days,
    filters: financeFilterEcho(filter),
    calculation_scope: 'filtered',
    received: monthTotals.received,
    paid: monthTotals.paid,
    net_movement: monthTotals.net,
    transactions_count: rows.length,
    transfers_count: transferRows.length,
    // Category breakdown of exactly the month/filter rows shown above,
    // including filtered transfer categories.
    by_category: [
      ...categoryBreakdown(rows, context, fx),
      ...transferCategoryRows(transferRows, filter, index, accountsById, quiet),
    ].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)),
    fx_missing: fx.fxMissing, fx_missing_currencies: fx.missingCurrencies,
    fx_excluded_transactions: fx.excludedTransactionsPayload(),
  };
}

async function financeAnalytics(ctx, query) {
  // Range (v13.10.0): range=6|12|24|all|custom with from/to for
  // custom; months= kept for back-compat. The range ALWAYS applies
  // and intersects the unified Finance top filter (v13.7.5):
  // every KPI/chart/monthly/spending/budget/breakdown/trend figure
  // comes from entries inside the selected range AND the filters.
  // Filtered: filtered-only, trend cumulative from 0, opening and
  // overall balances excluded. Unfiltered: totals inside the
  // range, Current balance overall (opening included) and the
  // balance trend overall with its cutoff capped at the range end.
  let parsedRange;
  try {
    parsedRange = parseAnalyticsRangeParams({
      range: query.get('range'), months: query.get('months'),
      from: query.get('from'), to: query.get('to'),
    });
  } catch (e) { validationError(e.message); }
  const filter = parseFinanceFilter(query);
  const filterActive = isFinanceFilterActive(filter);
  const calculationScope = financeCalculationScope(filter);
  const context = await financeContext(ctx);
  const index = financeHierarchyIndex(context);
  const fx = await freshFx(ctx);
  const quiet = fxQuiet(fx);
  const overallFx = await freshFx(ctx);
  const [transactions, transfers, accounts] = await Promise.all([
    loadTransactions(ctx), loadTransfers(ctx), loadAccounts(ctx),
  ]);
  const accountsById = new Map(accounts.map((a) => [String(a.id), a]));
  const rangeWindow = resolveAnalyticsRange(parsedRange, {
    currentMonth: ctx.currentMonth,
    earliestMonth: earliestEntryMonth(transactions, transfers),
  });
  // Effective window = range ∩ selected filter month (the other
  // filter dimensions narrow the entry set inside the window).
  const effective = intersectAnalyticsRange(rangeWindow, filter);
  const monthKeys = effective.monthKeys;
  const windowStart = effective.from;
  const windowEnd = effective.to;
  const filtered = filterFinanceTransactions(transactions, filter, index);
  const filteredTransfers = filterFinanceTransfers(transfers, filter, index);
  const windowRows = filtered.filter((tx) => dateInAnalyticsWindow(tx.date, effective));
  const windowTransfers = filteredTransfers
    .filter((t) => dateInAnalyticsWindow(t.date, effective));
  const monthly = monthlyFinanceEntries(
    windowRows, monthKeys, context.typesById, context.subtypesById, fx,
  ).map((entry) => {
    const monthTx = windowRows.filter((tx) => monthKeyOf(tx.date) === entry.month);
    const monthTransfers = windowTransfers
      .filter((t) => monthKeyOf(t.date) === entry.month);
    const movement = transferBaseMovement(monthTransfers, filter, accountsById, quiet);
    const receivedPaid = entryReceivedPaidTotals(
      monthTx, monthTransfers, filter, accountsById, quiet,
    );
    return {
      ...entry,
      received: receivedPaid.received,
      paid: receivedPaid.paid,
      net_movement: receivedPaid.net,
      transfers_count: movement.count,
      transfer_receive: movement.receive,
      transfer_payment: movement.payment,
      transfer_net: movement.net,
    };
  });
  const spending = spendingByCategory(windowRows, context, fx);
  const typeTotals = typeTotalsWithTransfers(
    windowRows, windowTransfers, filter, index, accountsById, quiet,
  );
  const breakdowns = {
    by_type: typeTotals.by_type,
    by_subtype: typeTotals.by_subtype,
    by_direction: directionTotalsWithTransfers(
      windowRows, windowTransfers, filter, accountsById, quiet,
    ),
  };
  const totals = financeTotals(windowRows, context.typesById, context.subtypesById, fx);
  const receivedPaid = entryReceivedPaidTotals(
    windowRows, windowTransfers, filter, accountsById, quiet,
  );
  const transferMovement = transferBaseMovement(
    windowTransfers, filter, accountsById, quiet,
  );

  let budgetVsActual = [];
  if (moduleEnabled(ctx, 'budget')) {
    const budgetCtx = await budgetContext(ctx);
    budgetVsActual = (await ownRows(ctx, 'budgets')).map(mapBudget)
      .filter((budget) => !budget.archived
        && !effective.empty
        // Exact-window overlap (custom partial months honoured),
        // intersected with the top-filter match when filtered.
        && overlapsPeriod(budget, windowStart, windowEnd, ctx.today)
        && (!filterActive
          || budgetMatchesFinanceFilter(budget, filter, index, ctx.today)))
      .map((budget) => {
        const payload = serializeBudget(budget, {
          ...budgetCtx,
          transactions: windowRows,
          trades: filterActive ? [] : budgetCtx.trades.filter((trade) => {
            const date = tradeEffectiveDate(trade);
            return date && dateInAnalyticsWindow(date, effective);
          }),
        }, fx, ctx.today);
        const display = budgetDisplayAmounts(payload, filter);
        return {
          ...payload,
          calculation_scope: calculationScope,
          ...display,
          actual_amount: display.display_actual,
          progress: display.display_progress_percent,
          progress_percent: display.display_progress_percent,
          remaining: display.display_remaining,
          difference: display.display_difference,
          status: display.display_status,
          alerts: display.display_alerts,
        };
      });
  }

  // Account display total + trend.
  const overallAccountPayloads = accounts.map((account) => serializeAccount(
    account, transactions, transfers, overallFx, ctx.today,
  ));
  const overallById = new Map(overallAccountPayloads.map((a) => [String(a.id), a]));
  const displayPayloads = accounts.map((account) => {
    const display = accountDisplayAmount(
      account, overallById.get(String(account.id)),
      windowRows, windowTransfers, accountsById, quiet, filter,
    );
    return {
      id: account.id, currency: account.currency,
      display_amount: display.display_amount,
      display_amount_base: display.display_amount_base,
      fx_excluded_currencies: display.fx_excluded_currencies,
    };
  });
  const tradingSide = await tradingMoney(ctx, transfers, overallFx);
  const displayTotals = accountDisplayTotals(
    filterActive ? displayPayloads : [...displayPayloads, ...tradingSide.counted], filter);
  const overallTotals = overallAccountTotals(
    [...overallAccountPayloads, ...tradingSide.counted], normalizeFinanceFilter({}),
  );

  let balanceTrend;
  let trendFxExcluded = [];
  if (filterActive) {
    balanceTrend = filteredCumulativeTrend(
      windowRows, windowTransfers, filter, accountsById, quiet, monthKeys,
    ).map((point) => ({
      ...point,
      label: monthLabel(point.month),
      // Partial last month (custom To / filter month): the point
      // is dated at the exact window end, never past it.
      date: monthBounds(point.month).end < windowEnd
        ? monthBounds(point.month).end : windowEnd,
      calculation_scope: 'filtered',
      opening_included: false,
    }));
  } else {
    // Overall balance history (opening included) for the range window.
    const trendFx = await freshFx(ctx);
    let openingBase = 0;
    for (const account of accounts) {
      const converted = trendFx.toBaseOrNone(
        account.opening_balance, account.currency, ctx.today,
      );
      if (converted === null) trendFx.recordExcluded(account.currency, account.opening_balance);
      else openingBase += converted;
    }
    const events = [];
    // Trading accounts in the total: start balance, then every deposit,
    // withdrawal and closed trade on its day (transfers included here).
    for (const account of tradingSide.counted) {
      const start = trendFx.toBaseOrNone(account.initial_balance, account.currency, ctx.today);
      if (start === null) { trendFx.recordExcluded(account.currency, account.initial_balance); continue; }
      openingBase += start;
      for (const event of tradingBalanceEvents(account, tradingSide.movements, tradingSide.trades,
        { statusOf: tradeStatus, dateOf: tradeEffectiveDate })) {
        if (event.date && (!windowEnd || event.date > windowEnd)) continue;
        const amount = trendFx.toBaseOrNone(event.amount, account.currency, event.date || ctx.today);
        if (amount === null) trendFx.recordExcluded(account.currency, event.amount, true);
        else if (event.date) events.push({ date: event.date, delta: amount });
        else openingBase += amount;
      }
    }
    for (const tx of transactions) {
      if (!windowEnd || tx.date > windowEnd) continue;
      const baseAmount = trendFx.toBaseOrNone(tx.amount, tx.currency, tx.date);
      if (baseAmount === null) {
        trendFx.recordExcluded(tx.currency, tx.amount, true);
        continue;
      }
      events.push({ date: tx.date, delta: tx.direction === 'receive' ? baseAmount : -baseAmount });
    }
    for (const transfer of transfers) {
      if (!windowEnd || transfer.date > windowEnd) continue;
      const fromCurrency = accountsById.get(String(transfer.from_account_id))?.currency;
      const toCurrency = accountsById.get(String(transfer.to_account_id))?.currency;
      const arrivedBase = transfer.to_trading_account_id ? 0 : trendFx.toBaseOrNone(
        transfer.to_amount ?? transfer.amount, toCurrency, transfer.date,
      );
      if (transfer.to_trading_account_id) {
        // already in the trading events above
      } else if (arrivedBase === null) {
        trendFx.recordExcluded(toCurrency, transfer.to_amount ?? transfer.amount, true);
      } else events.push({ date: transfer.date, delta: arrivedBase });
      if (transfer.from_trading_account_id) continue;
      const leftBase = trendFx.toBaseOrNone(transfer.amount, fromCurrency, transfer.date);
      const feeBase = trendFx.toBaseOrNone(transfer.fee, fromCurrency, transfer.date);
      if (leftBase === null || feeBase === null) {
        if (leftBase === null) trendFx.recordExcluded(fromCurrency, transfer.amount, true);
        if (feeBase === null && transfer.fee) {
          trendFx.recordExcluded(fromCurrency, transfer.fee, true);
        }
      } else events.push({ date: transfer.date, delta: -leftBase - feeBase });
    }
    events.sort((a, b) => a.date.localeCompare(b.date));
    balanceTrend = monthKeys.map((month) => {
      const bounds = monthBounds(month);
      // Cutoff capped at the range end (and at today inside the
      // current month, as before; future Custom months keep
      // their own month-end cutoff).
      const cutoff = [bounds.end, windowEnd,
        ...(month === ctx.currentMonth ? [ctx.today] : [])]
        .filter(Boolean).sort()[0];
      const balance = openingBase + events
        .filter((event) => event.date <= cutoff)
        .reduce((sum, event) => sum + event.delta, 0);
      return {
        month, label: monthLabel(month), date: cutoff,
        balance: r2(balance), balance_base: r2(balance),
        calculation_scope: 'overall', opening_included: true,
      };
    });
    trendFxExcluded = trendFx.excludedTransactionsPayload();
    fx.absorb(trendFx);
  }

  return {
    months: monthKeys.length,
    range: rangeWindow.range,
    range_from: rangeWindow.range_from,
    range_to: rangeWindow.range_to,
    range_months: rangeWindow.range_months,
    effective_from: effective.from,
    effective_to: effective.to,
    period: filter.month ? 'month' : (filterActive ? 'filtered' : 'range'),
    filters: financeFilterEcho(filter),
    filter_active: filterActive,
    calculation_scope: calculationScope,
    base_currency: ctx.baseCurrency,
    monthly,
    category_spending: spending,
    spending_by_category: spending,
    budget_vs_actual: budgetVsActual,
    balance_trend: balanceTrend,
    balance_trend_scope: calculationScope,
    balance_trend_fx_excluded: trendFxExcluded,
    breakdowns,
    by_type: breakdowns.by_type,
    by_subtype: breakdowns.by_subtype,
    by_direction: breakdowns.by_direction,
    balance_scope: calculationScope,
    account_scope: displayTotals.account_scope,
    selected_account_ids: displayTotals.account_ids,
    opening_included: displayTotals.opening_included,
    total_balance_base: displayTotals.total_balance_base,
    total_balance_by_currency: displayTotals.total_balance_by_currency,
    overall_total_balance_base: overallTotals.total_balance_base,
    overall_total_balance_by_currency: overallTotals.total_balance_by_currency,
    totals: {
      ...totals,
      calculation_scope: calculationScope,
      filter_active: filterActive,
      received: receivedPaid.received,
      paid: receivedPaid.paid,
      net_movement: receivedPaid.net,
      transfers_count: windowTransfers.length,
      transfer_receive: transferMovement.receive,
      transfer_payment: transferMovement.payment,
      transfer_net: transferMovement.net,
      balance: displayTotals.total_balance_base,
      balance_base: displayTotals.total_balance_base,
      opening_included: displayTotals.opening_included,
    },
    fx_missing: fx.fxMissing,
    fx_missing_currencies: fx.missingCurrencies,
    fx_excluded: fx.excludedPayload(),
    fx_excluded_transactions: fx.excludedTransactionsPayload(),
  };
}

/* ---------------- exchange rates ---------------- */

function serializeRate(rate) {
  return {
    id: rate.id, currency: rate.currency, base_currency: rate.base_currency,
    rate: rate.rate, inverse_rate: rate.rate ? r8(1 / rate.rate) : null,
    date: rate.date, note: rate.note || '', ...(rate.live ? { live: true } : {}),
  };
}
async function ratesList(ctx, query) {
  const { limit, offset } = parseLimitOffset(query, 10000, 10000);
  const rates = (await loadRatesWithLive(ctx))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || byCreated(b, a));
  return {
    base_currency: ctx.baseCurrency,
    rates: rates.slice(offset, offset + limit).map(serializeRate),
  };
}
async function rateCreate(ctx, body) {
  const currency = cleanCurrency(body?.currency, { label: 'Currency' });
  if (!currency) validationError('Please choose a currency.');
  if (currency === ctx.baseCurrency) {
    validationError('The rate currency cannot be your base currency.');
  }
  const rate = cleanNumber(body?.rate, { label: 'Rate', required: true, max: 1e12 });
  if (rate <= 0) validationError('Rate must be greater than zero.');
  const date = cleanDate(body?.date, { fallback: ctx.today });
  const note = cleanText(body?.note, { max: 500 });
  const existing = (await ownRows(ctx, 'exchange_rates'))
    .find((row) => row.quote_currency === currency && row.rate_date === date);
  const values = {
    user_id: ctx.user.id, base_currency: ctx.baseCurrency,
    quote_currency: currency, rate, rate_date: date, note,
  };
  const row = existing
    ? await updateRow('exchange_rates', existing.id, values)
    : await insertRow('exchange_rates', values);
  ctx._rates = null; ctx._liveRates = null; ctx._fx = null;
  return serializeRate(mapRate(row));
}
async function rateUpdate(ctx, id, body) {
  const existing = mapRate(await getOwned(ctx, 'exchange_rates', id));
  const currency = has(body, 'currency') && !isBlank(body.currency)
    ? cleanCurrency(body.currency) : existing.currency;
  if (currency === ctx.baseCurrency) {
    validationError('The rate currency cannot be your base currency.');
  }
  const rate = has(body, 'rate')
    ? cleanNumber(body.rate, { label: 'Rate', required: true, max: 1e12 }) : existing.rate;
  if (rate <= 0) validationError('Rate must be greater than zero.');
  const date = has(body, 'date') ? cleanDate(body.date, { fallback: existing.date }) : existing.date;
  const clash = (await ownRows(ctx, 'exchange_rates')).some((row) => !sameId(row.id, id)
    && row.quote_currency === currency && row.rate_date === date);
  if (clash) fail(409, 'An exchange rate for this currency and date already exists.', 'conflict');
  const row = await updateRow('exchange_rates', id, {
    quote_currency: currency, rate, rate_date: date,
    note: has(body, 'note') ? cleanText(body.note, { max: 500 }) : existing.note,
  });
  ctx._rates = null; ctx._liveRates = null; ctx._fx = null;
  return serializeRate(mapRate(row));
}
async function rateDelete(ctx, id) {
  await getOwned(ctx, 'exchange_rates', id);
  await deleteRows('exchange_rates', (q) => q.eq('id', id).eq('user_id', ctx.user.id));
  ctx._rates = null; ctx._liveRates = null; ctx._fx = null;
  return { message: 'Exchange rate deleted.', id };
}

/* ---------------- budgets & planning ---------------- */

const BUDGET_CATEGORY_LEGACY = {
  expense: 'expense', category: 'expense', monthly: 'expense', yearly: 'expense',
  income: 'income', saving: 'saving', debt_repayment: 'debt',
};
async function validateItemRefs(ctx, body, existing, kind, { isBudget }) {
  const context = await financeContext(ctx);
  const refs = {
    type_id: has(body, 'type_id') ? cleanId(body.type_id) : existing?.type_id ?? null,
    subtype_id: has(body, 'subtype_id') ? cleanId(body.subtype_id) : existing?.subtype_id ?? null,
    category_id: has(body, 'category_id') ? cleanId(body.category_id) : existing?.category_id ?? null,
    account_id: has(body, 'account_id') ? cleanId(body.account_id) : existing?.account_id ?? null,
    goal_id: isBudget ? (has(body, 'goal_id') ? cleanId(body.goal_id) : existing?.goal_id ?? null) : null,
    debt_id: isBudget ? (has(body, 'debt_id') ? cleanId(body.debt_id) : existing?.debt_id ?? null) : null,
  };
  if (refs.type_id && !context.typesById.has(String(refs.type_id))) notFound();
  if (refs.subtype_id) {
    const subtype = context.subtypesById.get(String(refs.subtype_id));
    if (!subtype) notFound();
    if (!refs.type_id) refs.type_id = subtype.type_id;
  }
  if (refs.category_id) {
    const category = context.categoriesById.get(String(refs.category_id));
    if (!category) notFound();
    if (isBudget && BUDGET_CATEGORY_LEGACY[kind]
      && category.type !== BUDGET_CATEGORY_LEGACY[kind]) {
      validationError('The selected category does not match this budget kind.');
    }
    if (category.subtype_id && !refs.subtype_id) {
      refs.subtype_id = category.subtype_id;
      const subtype = context.subtypesById.get(String(category.subtype_id));
      if (subtype && !refs.type_id) refs.type_id = subtype.type_id;
    }
  }
  if (refs.account_id) await getOwned(ctx, 'accounts', refs.account_id);
  if (refs.goal_id) await getOwned(ctx, 'goals', refs.goal_id);
  if (refs.debt_id) await getOwned(ctx, 'debts', refs.debt_id);
  return refs;
}
function itemAnchors(ctx, body, existing, kind) {
  let periodType = cleanEnum(body?.period_type, ['month', 'year', 'custom'],
    { label: 'Period type', fallback: existing?.period_type || 'month' });
  if (kind === 'yearly' && periodType === 'month' && isBlank(body?.month) && !existing) {
    periodType = 'year';
  }
  const startDate = has(body, 'start_date') || has(body, 'period_start')
    ? cleanDate(body.start_date ?? body.period_start) : existing?.start_date ?? null;
  const endDate = has(body, 'end_date') || has(body, 'period_end')
    ? cleanDate(body.end_date ?? body.period_end) : existing?.end_date ?? null;
  if (periodType === 'custom') {
    if (!startDate) validationError('Please choose a start date for the custom period.');
    if (endDate && endDate < startDate) validationError('The end date must be after the start date.');
  }
  const month = has(body, 'month') && !isBlank(body.month)
    ? cleanMonth(body.month)
    : existing?.month || (startDate ? startDate.slice(0, 7) : ctx.currentMonth);
  const year = has(body, 'year') && !isBlank(body.year)
    ? Number(body.year) : existing?.year ?? Number(month.slice(0, 4));
  if (!Number.isInteger(year) || year < 1900 || year > 2200) {
    validationError('Year must be between 1900 and 2200.');
  }
  return { period_type: periodType, month, year, period_start: startDate, period_end: endDate };
}

async function budgetsList(ctx, query) {
  const { limit, offset } = parseLimitOffset(query, 500, 2000);
  const month = query.get('month') ? cleanMonth(query.get('month')) : null;
  const year = query.get('year') ? Number(query.get('year')) : null;
  const kind = query.get('kind');
  const includeArchived = truthy(query.get('include_archived'));
  const budgetCtx = await budgetContext(ctx);
  const fx = await freshFx(ctx);
  let rows = (await ownRows(ctx, 'budgets')).map(mapBudget);
  if (month) rows = rows.filter((b) => b.month === month);
  if (year) rows = rows.filter((b) => num(b.year) === year);
  if (kind) rows = rows.filter((b) => b.kind === kind);
  if (!includeArchived) rows = rows.filter((b) => !b.archived);
  rows.sort((a, b) => String(b.month).localeCompare(String(a.month)) || byCreated(a, b));
  return rows.slice(offset, offset + limit)
    .map((budget) => serializeBudget(budget, budgetCtx, fx, ctx.today));
}
async function budgetCreate(ctx, body) {
  const kind = cleanEnum(body?.kind, BUDGET_KINDS, {
    label: 'Budget kind', fallback: body?.category_id ? 'category' : 'monthly',
  });
  const refs = await validateItemRefs(ctx, body, null, kind, { isBudget: true });
  const anchors = itemAnchors(ctx, body, null, kind);
  const row = await insertRow('budgets', {
    user_id: ctx.user.id, kind,
    name: cleanText(body?.name, { max: 255 }),
    ...anchors,
    amount: cleanNumber(body?.planned_amount ?? body?.amount,
      { label: 'Planned amount', min: 0 }) ?? 0,
    currency: cleanCurrency(body?.currency, { fallback: ctx.baseCurrency }),
    ...refs,
    // cleanNumber returns null when absent, which would override the
    // DB default (80) and fail the NOT NULL check (23502).
    alert_threshold: cleanNumber(body?.alert_threshold, { label: 'Alert threshold', min: 0 }) ?? 80,
    capital_amount: cleanNumber(body?.capital_amount, { label: 'Capital amount', min: 0 }),
    max_risk_percent: cleanNumber(body?.max_risk_percent, { label: 'Maximum risk percent', min: 0 }),
    daily_loss_limit: cleanNumber(body?.daily_loss_limit, { label: 'Daily loss limit', min: 0 }),
    weekly_loss_limit: cleanNumber(body?.weekly_loss_limit, { label: 'Weekly loss limit', min: 0 }),
    notes: cleanText(body?.notes, { max: 10000 }),
    archived: truthy(body?.archived),
  });
  const budgetCtx = await budgetContext(ctx);
  return serializeBudget(mapBudget(row), budgetCtx, await freshFx(ctx), ctx.today);
}
async function budgetUpdate(ctx, id, body) {
  const existing = mapBudget(await getOwned(ctx, 'budgets', id));
  const kind = has(body, 'kind')
    ? cleanEnum(body.kind, BUDGET_KINDS, { label: 'Budget kind', fallback: existing.kind })
    : existing.kind;
  const refs = await validateItemRefs(ctx, body, existing, kind, { isBudget: true });
  const anchors = itemAnchors(ctx, body, existing, kind);
  const row = await updateRow('budgets', id, {
    kind,
    name: has(body, 'name') ? cleanText(body.name, { max: 255 }) : existing.name,
    ...anchors,
    amount: has(body, 'planned_amount') || has(body, 'amount')
      ? (cleanNumber(body.planned_amount ?? body.amount, { label: 'Planned amount', min: 0 }) ?? 0)
      : existing.planned_amount,
    currency: has(body, 'currency') && !isBlank(body.currency)
      ? cleanCurrency(body.currency) : existing.currency,
    ...refs,
    alert_threshold: has(body, 'alert_threshold')
      ? (cleanNumber(body.alert_threshold, { label: 'Alert threshold', min: 0 })
        ?? existing.alert_threshold ?? 80)
      : existing.alert_threshold ?? 80,
    capital_amount: has(body, 'capital_amount')
      ? cleanNumber(body.capital_amount, { label: 'Capital amount', min: 0 }) : existing.capital_amount,
    max_risk_percent: has(body, 'max_risk_percent')
      ? cleanNumber(body.max_risk_percent, { label: 'Maximum risk percent', min: 0 }) : existing.max_risk_percent,
    daily_loss_limit: has(body, 'daily_loss_limit')
      ? cleanNumber(body.daily_loss_limit, { label: 'Daily loss limit', min: 0 }) : existing.daily_loss_limit,
    weekly_loss_limit: has(body, 'weekly_loss_limit')
      ? cleanNumber(body.weekly_loss_limit, { label: 'Weekly loss limit', min: 0 }) : existing.weekly_loss_limit,
    notes: has(body, 'notes') ? cleanText(body.notes, { max: 10000 }) : existing.notes,
    archived: has(body, 'archived') ? truthy(body.archived) : existing.archived,
  });
  const budgetCtx = await budgetContext(ctx);
  return serializeBudget(mapBudget(row), budgetCtx, await freshFx(ctx), ctx.today);
}
async function budgetDelete(ctx, id) {
  await getOwned(ctx, 'budgets', id);
  await deleteRows('budgets', (q) => q.eq('id', id).eq('user_id', ctx.user.id));
  return { message: 'Budget deleted.', id };
}
function shiftDateByMonths(dateStr, delta) {
  if (!dateStr) return null;
  const targetMonth = shiftMonth(dateStr.slice(0, 7), delta);
  const bounds = monthBounds(targetMonth);
  const day = Math.min(Number(dateStr.slice(8, 10)), Number(bounds.end.slice(8, 10)));
  return `${targetMonth}-${String(day).padStart(2, '0')}`;
}
const monthDelta = (from, to) => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12
  + (Number(to.slice(5, 7)) - Number(from.slice(5, 7)));
async function budgetsCopy(ctx, body) {
  const from = cleanMonth(body?.from_month ?? body?.source_month, { required: true });
  const to = cleanMonth(body?.to_month ?? body?.target_month, { required: true });
  const rows = (await ownRows(ctx, 'budgets')).map(mapBudget);
  const source = rows.filter((b) => !b.archived && (b.period_type || 'month') === 'month' && b.month === from);
  const target = rows.filter((b) => b.month === to);
  const identity = (b) => [b.kind, b.category_id, b.name, b.type_id, b.subtype_id,
    b.account_id, b.goal_id, b.debt_id].map((v) => String(v ?? '')).join('|');
  const existingIdentities = new Set(target.map(identity));
  const delta = monthDelta(from, to);
  let copied = 0;
  for (const budget of source) {
    if (existingIdentities.has(identity(budget))) continue;
    await insertRow('budgets', {
      user_id: ctx.user.id, kind: budget.kind, name: budget.name,
      period_type: 'month', month: to, year: Number(to.slice(0, 4)),
      period_start: shiftDateByMonths(budget.start_date, delta),
      period_end: shiftDateByMonths(budget.end_date, delta),
      amount: budget.planned_amount, currency: budget.currency,
      type_id: budget.type_id, subtype_id: budget.subtype_id,
      category_id: budget.category_id, account_id: budget.account_id,
      goal_id: budget.goal_id, debt_id: budget.debt_id,
      alert_threshold: budget.alert_threshold ?? 80, capital_amount: budget.capital_amount,
      max_risk_percent: budget.max_risk_percent,
      daily_loss_limit: budget.daily_loss_limit, weekly_loss_limit: budget.weekly_loss_limit,
      notes: budget.notes, archived: false,
    });
    copied += 1;
  }
  return { copied };
}
async function budgetsOverview(ctx, query) {
  const month = query.get('month') ? cleanMonth(query.get('month')) : ctx.currentMonth;
  const bounds = monthBounds(month);
  const budgetCtx = await budgetContext(ctx);
  const fx = await freshFx(ctx);
  const all = (await ownRows(ctx, 'budgets')).map(mapBudget);
  // Archived rows are returned too (the UI's "Show archived" toggle
  // filters client-side), but every total/alert below is active-only.
  const payloads = all.filter((b) => overlapsPeriod(b, bounds.start, bounds.end, ctx.today))
    .map((budget) => serializeBudget(budget, budgetCtx, fx, ctx.today));
  const activePayloads = payloads.filter((p) => !p.archived);
  const byKind = totalsByKind(activePayloads);
  const limitPayloads = activePayloads.filter((p) => !['income', 'saving', 'investment', 'debt_repayment'].includes(p.kind));
  const targetPayloads = activePayloads.filter((p) => ['income', 'saving', 'investment', 'debt_repayment'].includes(p.kind));
  const trend = monthRange(shiftMonth(month, -5), month).map((trendMonth) => {
    const rows = all.filter((b) => !b.archived && (b.period_type || 'month') === 'month'
      && b.month === trendMonth)
      .map((budget) => serializeBudget(budget, budgetCtx, fx, ctx.today));
    // kinds: income and spending are shown one by one, never summed.
    return {
      month: trendMonth, label: monthLabel(trendMonth), ...itemKindTotals(rows),
      kinds: totalsByKind(rows),
    };
  });
  const alerts = activePayloads.flatMap((payload) => (payload.alerts || []).map((message) => ({
    budget_id: payload.id, name: payload.name, kind: payload.kind, message,
    level: payload.status === 'exceeded' ? 'danger'
      : payload.status === 'near_limit' ? 'warning' : 'info',
  })));
  return {
    month, label: monthLabel(month), base_currency: ctx.baseCurrency,
    budgets: payloads, items: payloads,
    by_kind: byKind, totals_by_kind: byKind,
    summary: {
      overall: itemKindTotals(activePayloads),
      limit: itemKindTotals(limitPayloads),
      target: itemKindTotals(targetPayloads),
      by_kind: byKind,
    },
    totals: itemKindTotals(activePayloads),
    adherence: adherenceSummary(activePayloads,
      (kind) => ['income', 'saving', 'investment', 'debt_repayment'].includes(kind)),
    trend, alerts,
    fx_missing: fx.fxMissing, fx_missing_currencies: fx.missingCurrencies,
    fx_excluded_transactions: fx.excludedTransactionsPayload(),
  };
}

async function plansList(ctx, query) {
  const { limit, offset } = parseLimitOffset(query, 500, 2000);
  const month = query.get('month') ? cleanMonth(query.get('month')) : null;
  const year = query.get('year') ? Number(query.get('year')) : null;
  const kind = query.get('kind');
  const includeArchived = truthy(query.get('include_archived'));
  const budgetCtx = await budgetContext(ctx);
  const fx = await freshFx(ctx);
  let rows = (await ownRows(ctx, 'plans')).map(mapPlan);
  if (month) rows = rows.filter((p) => p.month === month);
  if (year) rows = rows.filter((p) => num(p.year) === year);
  if (kind) rows = rows.filter((p) => p.kind === kind);
  if (!includeArchived) rows = rows.filter((p) => !p.archived);
  rows.sort((a, b) => String(b.month).localeCompare(String(a.month)) || byCreated(a, b));
  return rows.slice(offset, offset + limit)
    .map((plan) => serializePlan(plan, budgetCtx, fx, ctx.today));
}
async function planCreate(ctx, body) {
  const kind = cleanEnum(body?.kind, PLAN_KINDS, { label: 'Plan kind', fallback: 'monthly' });
  const refs = await validateItemRefs(ctx, body, null, kind, { isBudget: false });
  const anchors = itemAnchors(ctx, body, null, kind);
  const row = await insertRow('plans', {
    user_id: ctx.user.id, kind,
    name: cleanText(body?.title ?? body?.name, { max: 255 }),
    ...anchors,
    planned_amount: cleanNumber(body?.planned_amount ?? body?.amount,
      { label: 'Planned amount', min: 0 }) ?? 0,
    currency: cleanCurrency(body?.currency, { fallback: ctx.baseCurrency }),
    type_id: refs.type_id, subtype_id: refs.subtype_id,
    category_id: refs.category_id, account_id: refs.account_id,
    notes: cleanText(body?.notes, { max: 10000 }),
    archived: truthy(body?.archived),
  });
  const budgetCtx = await budgetContext(ctx);
  return serializePlan(mapPlan(row), budgetCtx, await freshFx(ctx), ctx.today);
}
async function planUpdate(ctx, id, body) {
  const existing = mapPlan(await getOwned(ctx, 'plans', id));
  const kind = has(body, 'kind')
    ? cleanEnum(body.kind, PLAN_KINDS, { label: 'Plan kind', fallback: existing.kind })
    : existing.kind;
  const refs = await validateItemRefs(ctx, body, existing, kind, { isBudget: false });
  const anchors = itemAnchors(ctx, body, existing, kind);
  const row = await updateRow('plans', id, {
    kind,
    name: has(body, 'title') || has(body, 'name')
      ? cleanText(body.title ?? body.name, { max: 255 }) : existing.title,
    ...anchors,
    planned_amount: has(body, 'planned_amount') || has(body, 'amount')
      ? (cleanNumber(body.planned_amount ?? body.amount, { label: 'Planned amount', min: 0 }) ?? 0)
      : existing.planned_amount,
    currency: has(body, 'currency') && !isBlank(body.currency)
      ? cleanCurrency(body.currency) : existing.currency,
    type_id: refs.type_id, subtype_id: refs.subtype_id,
    category_id: refs.category_id, account_id: refs.account_id,
    notes: has(body, 'notes') ? cleanText(body.notes, { max: 10000 }) : existing.notes,
    archived: has(body, 'archived') ? truthy(body.archived) : existing.archived,
  });
  const budgetCtx = await budgetContext(ctx);
  return serializePlan(mapPlan(row), budgetCtx, await freshFx(ctx), ctx.today);
}
async function planDelete(ctx, id) {
  await getOwned(ctx, 'plans', id);
  await deleteRows('plan_links', (q) => q.eq('user_id', ctx.user.id).eq('plan_id', id), { expect: 0 });
  await deleteRows('plans', (q) => q.eq('id', id).eq('user_id', ctx.user.id));
  return { message: 'Plan deleted.', id };
}
async function plansCopy(ctx, body) {
  const from = cleanMonth(body?.from_month ?? body?.source_month, { required: true });
  const to = cleanMonth(body?.to_month ?? body?.target_month, { required: true });
  const rows = (await ownRows(ctx, 'plans')).map(mapPlan);
  const source = rows.filter((p) => !p.archived && (p.period_type || 'month') === 'month' && p.month === from);
  const identity = (p) => [p.kind, p.title, p.type_id, p.subtype_id, p.category_id, p.account_id]
    .map((v) => String(v ?? '')).join('|');
  const existingIdentities = new Set(rows.filter((p) => p.month === to).map(identity));
  const delta = monthDelta(from, to);
  let copied = 0;
  for (const plan of source) {
    if (existingIdentities.has(identity(plan))) continue;
    await insertRow('plans', {
      user_id: ctx.user.id, kind: plan.kind, name: plan.title,
      period_type: 'month', month: to, year: Number(to.slice(0, 4)),
      period_start: shiftDateByMonths(plan.start_date, delta),
      period_end: shiftDateByMonths(plan.end_date, delta),
      planned_amount: plan.planned_amount, currency: plan.currency,
      type_id: plan.type_id, subtype_id: plan.subtype_id,
      category_id: plan.category_id, account_id: plan.account_id,
      notes: plan.notes, archived: false,
    });
    copied += 1;
  }
  return { copied };
}
async function planningOverview(ctx, query) {
  let start;
  let end;
  let month = null;
  if (query.get('year')) {
    const year = Number(query.get('year'));
    if (!Number.isInteger(year) || year < 1900 || year > 2200) validationError('Year must be between 1900 and 2200.');
    start = `${year}-01-01`; end = `${year}-12-31`;
    month = `${year}-01`;
  } else {
    month = query.get('month') ? cleanMonth(query.get('month')) : ctx.currentMonth;
    ({ start, end } = monthBounds(month));
  }
  const budgetCtx = await budgetContext(ctx);
  const fx = await freshFx(ctx);
  const all = (await ownRows(ctx, 'plans')).map(mapPlan);
  const inPeriod = all.filter((p) => overlapsPeriod(p, start, end, ctx.today));
  const payloads = inPeriod.filter((p) => !p.archived)
    .map((plan) => serializePlan(plan, budgetCtx, fx, ctx.today));
  // Archived plans ride along for "Show archived" only: they count in
  // no total and raise no missing-rate warning (own fx).
  const archivedFx = await freshFx(ctx);
  const archived = inPeriod.filter((p) => p.archived)
    .map((plan) => serializePlan(plan, budgetCtx, archivedFx, ctx.today));
  const plans = [...payloads, ...archived];
  const byKind = totalsByKind(payloads);
  const expensePayloads = payloads.filter((p) => ['expense', 'monthly', 'yearly'].includes(p.kind));
  const targetPayloads = payloads.filter((p) => !['expense', 'monthly', 'yearly'].includes(p.kind));
  const trend = monthRange(shiftMonth(month, -5), month).map((trendMonth) => {
    const rows = all.filter((p) => !p.archived && (p.period_type || 'month') === 'month'
      && p.month === trendMonth)
      .map((plan) => serializePlan(plan, budgetCtx, fx, ctx.today));
    // kinds: income and spending are shown one by one, never summed.
    return {
      month: trendMonth, label: monthLabel(trendMonth), ...itemKindTotals(rows),
      kinds: totalsByKind(rows),
    };
  });
  return {
    month, label: monthLabel(month), base_currency: ctx.baseCurrency,
    plans, items: plans,
    by_kind: byKind, totals_by_kind: byKind,
    summary: {
      overall: itemKindTotals(payloads),
      expense: itemKindTotals(expensePayloads),
      target: itemKindTotals(targetPayloads),
      by_kind: byKind,
    },
    totals: itemKindTotals(payloads),
    adherence: adherenceSummary(expensePayloads, () => false),
    trend,
    fx_missing: fx.fxMissing, fx_missing_currencies: fx.missingCurrencies,
    fx_excluded_transactions: fx.excludedTransactionsPayload(),
  };
}
async function planLinksGet(ctx, id) {
  const plan = mapPlan(await getOwned(ctx, 'plans', id));
  const budgetCtx = await budgetContext(ctx);
  const payload = serializePlan(plan, budgetCtx, await freshFx(ctx), ctx.today);
  return {
    plan_id: id,
    transaction_ids: payload.linked_transaction_ids,
    linked_transaction_ids: payload.linked_transaction_ids,
    plan: payload,
  };
}
async function planLinksReplace(ctx, id, body) {
  const plan = mapPlan(await getOwned(ctx, 'plans', id));
  const rawIds = [
    ...(Array.isArray(body?.transaction_ids) ? body.transaction_ids : []),
    ...(Array.isArray(body?.ids) ? body.ids : []),
    ...(body?.transaction_id ? [body.transaction_id] : []),
  ].map(String);
  const ids = [...new Set(rawIds)];
  if (ids.length > 1000) validationError('Too many linked transactions (maximum 1000).');
  const transactions = await loadTransactions(ctx);
  const ownedIds = new Set(transactions.map((tx) => String(tx.id)));
  if (ids.some((txId) => !ownedIds.has(txId))) notFound();
  const oldLinks = (await ownRows(ctx, 'plan_links')).filter((l) => sameId(l.plan_id, id));
  await deleteRows('plan_links', (q) => q.eq('user_id', ctx.user.id).eq('plan_id', id), { expect: 0 });
  try {
    await insertRows('plan_links', ids.map((txId) => ({
      user_id: ctx.user.id, plan_id: id, transaction_id: txId,
    })));
  } catch (error) {
    await insertRows('plan_links', oldLinks.map((link) => ({
      user_id: ctx.user.id, plan_id: id, transaction_id: link.transaction_id,
    }))).catch(() => {});
    throw error;
  }
  const budgetCtx = await budgetContext(ctx);
  return serializePlan(plan, budgetCtx, await freshFx(ctx), ctx.today);
}

/* ---------------- work hours ---------------- */

async function loadWorkSettings(ctx) {
  const { data, error } = await supabase.from('work_settings').select('*')
    .eq('user_id', ctx.user.id).maybeSingle();
  if (error) throw mapDbError(error);
  if (data) return mapWorkSettings(data, ctx.baseCurrency);
  const row = await insertRow('work_settings', {
    user_id: ctx.user.id, contract_hours_week: 40, contract_hours_month: 173.33,
    daily_overtime_threshold_hours: 8, hourly_wage: null, currency: ctx.baseCurrency,
  });
  return mapWorkSettings(row, ctx.baseCurrency);
}
async function workSettingsGet(ctx) {
  return serializeWorkSettings(await loadWorkSettings(ctx), ctx.baseCurrency);
}
async function workSettingsUpdate(ctx, body) {
  const existing = await loadWorkSettings(ctx);
  const updates = {};
  const ranged = (value, label, min, max) => {
    const n = cleanNumber(value, { label, required: true });
    if (n < min || n > max) validationError(`${label} must be between ${min} and ${max}.`);
    return n;
  };
  if (has(body, 'contract_hours_per_week') && !isBlank(body.contract_hours_per_week)) {
    updates.contract_hours_week = ranged(body.contract_hours_per_week, 'Contract hours per week', 0, 168);
  }
  if (has(body, 'contract_hours_per_month') && !isBlank(body.contract_hours_per_month)) {
    updates.contract_hours_month = ranged(body.contract_hours_per_month, 'Contract hours per month', 0, 744);
  }
  if (has(body, 'daily_overtime_threshold_hours') && !isBlank(body.daily_overtime_threshold_hours)) {
    updates.daily_overtime_threshold_hours = ranged(
      body.daily_overtime_threshold_hours, 'Daily overtime threshold', 0, 24);
  }
  if (has(body, 'hourly_wage')) {
    updates.hourly_wage = isBlank(body.hourly_wage) ? null
      : cleanNumber(body.hourly_wage, { label: 'Hourly wage', min: 0 });
  }
  if (has(body, 'wage_currency') && !isBlank(body.wage_currency)) {
    updates.currency = cleanCurrency(body.wage_currency, { label: 'Wage currency' });
  }
  if (Object.keys(updates).length) {
    await unwrap(supabase.from('work_settings').update(updates).eq('user_id', ctx.user.id));
  }
  void existing;
  return workSettingsGet(ctx);
}
const loadWorkEntries = async (ctx) => (await ownRows(ctx, 'work_entries')).map(mapWorkEntry)
  .sort((a, b) => String(a.date).localeCompare(String(b.date)) || byCreated(a, b));
function workEntryValues(ctx, body, existing = null) {
  const entryType = cleanEnum(body?.entry_type ?? body?.kind, WORK_ENTRY_TYPES, {
    label: 'Entry type', fallback: existing?.entry_type || 'work',
  });
  const cleanTime = (value, label) => {
    if (isBlank(value)) return null;
    const match = /^(\d{2}):(\d{2})/.exec(String(value));
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) {
      validationError(`${label} must be a time in HH:MM format.`);
    }
    return `${match[1]}:${match[2]}`;
  };
  const startTime = has(body, 'start_time') ? cleanTime(body.start_time, 'Start time')
    : existing?.start_time ?? null;
  const endTime = has(body, 'end_time') ? cleanTime(body.end_time, 'End time')
    : existing?.end_time ?? null;
  if (entryType === 'work' && Boolean(startTime) !== Boolean(endTime)) {
    validationError('Please enter both a start and an end time, or neither.');
  }
  const breakMinutes = has(body, 'break_minutes')
    ? Math.round(cleanNumber(body.break_minutes, { label: 'Break minutes', min: 0, max: 1440 }) ?? 0)
    : existing?.break_minutes ?? 0;
  const probe = { entry_type: entryType, start_time: startTime, end_time: endTime, break_minutes: 0 };
  if (entryType === 'work' && startTime && breakMinutes > workDurationMinutes(probe)) {
    validationError('The break cannot be longer than the shift.');
  }
  return {
    work_date: has(body, 'date') || has(body, 'work_date') || !existing
      ? cleanDate(body?.date ?? body?.work_date, { fallback: existing?.date || ctx.today })
      : existing.date,
    start_time: startTime,
    end_time: endTime,
    break_minutes: breakMinutes,
    kind: entryType,
    shift_name: has(body, 'shift_name') ? cleanText(body.shift_name, { max: 255 }) : existing?.shift_name || '',
    workplace: has(body, 'workplace') ? cleanText(body.workplace, { max: 255 }) : existing?.workplace || '',
    note: has(body, 'notes') || has(body, 'note')
      ? cleanText(body.notes ?? body.note, { max: 10000 }) : existing?.notes || '',
    paid: entryType === 'absence_unpaid' ? false
      : has(body, 'paid') ? truthy(body.paid) : existing ? effectivePaid(existing) : true,
  };
}
async function workEntriesList(ctx, query) {
  const month = query.get('month') ? cleanMonth(query.get('month')) : null;
  const settings = await loadWorkSettings(ctx);
  let entries = await loadWorkEntries(ctx);
  if (month) entries = entries.filter((e) => monthKeyOf(e.date) === month);
  return entries.map((entry) => serializeWorkEntry(entry, settings));
}
async function workEntryCreate(ctx, body) {
  const settings = await loadWorkSettings(ctx);
  const row = await insertRow('work_entries', {
    user_id: ctx.user.id, ...workEntryValues(ctx, body),
  });
  return serializeWorkEntry(mapWorkEntry(row), settings);
}
async function workEntryUpdate(ctx, id, body) {
  const settings = await loadWorkSettings(ctx);
  const existing = mapWorkEntry(await getOwned(ctx, 'work_entries', id));
  const row = await updateRow('work_entries', id, workEntryValues(ctx, body, existing));
  return serializeWorkEntry(mapWorkEntry(row), settings);
}
async function workEntryDelete(ctx, id) {
  await getOwned(ctx, 'work_entries', id);
  await deleteRows('work_entries', (q) => q.eq('id', id).eq('user_id', ctx.user.id));
  return { message: 'Work entry deleted.', id };
}
async function workSummaryRoute(ctx, query) {
  const month = query.get('month') ? cleanMonth(query.get('month')) : ctx.currentMonth;
  const [entries, settings] = await Promise.all([loadWorkEntries(ctx), loadWorkSettings(ctx)]);
  return workSummary(entries, settings, month, ctx.today);
}
function workReportRange(ctx, query) {
  let start;
  let end;
  if (query.get('month')) {
    const bounds = monthBounds(cleanMonth(query.get('month')));
    start = bounds.start; end = bounds.end;
  } else {
    start = query.get('start') ? cleanDate(query.get('start'))
      : monthBounds(ctx.currentMonth).start;
    end = query.get('end') ? cleanDate(query.get('end')) : ctx.today;
  }
  if (end < start) validationError('The end date must be after the start date.');
  if (daysBetween(start, end) > 3662) validationError('The report period can be at most about 10 years.');
  return { start, end };
}
async function workReportRoute(ctx, query) {
  const { start, end } = workReportRange(ctx, query);
  const [entries, settings] = await Promise.all([loadWorkEntries(ctx), loadWorkSettings(ctx)]);
  return workReport(entries, settings, start, end);
}
async function workReportCsv(ctx, query) {
  const report = await workReportRoute(ctx, query);
  // Formal CSV (v12.6): UTF-8 BOM, CRLF, quoting, formula-injection
  // guard, dd/mmm/yyyy + ISO dates, totals row reconciling with the
  // work report totals for the same period.
  const escapeCell = (value) => {
    let text = String(value ?? '');
    if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) || text !== text.trim()
      ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const title = (value) => String(value || '').replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
  const lines = [['Date', 'Date (ISO)', 'Entry type', 'Shift name', 'Workplace',
    'Start time', 'End time', 'Break (minutes)', 'Worked hours', 'Paid hours',
    'Overtime hours', 'Paid', 'Notes'].map(escapeCell).join(',')];
  for (const entry of report.entries) {
    lines.push([fmtReportDate(entry.date), entry.date, title(entry.entry_type),
      entry.shift_name, entry.workplace, entry.start_time || '', entry.end_time || '',
      entry.break_minutes, Number(entry.worked_hours ?? 0).toFixed(2),
      Number(entry.paid_hours ?? entry.total_hours ?? 0).toFixed(2),
      Number(entry.overtime_hours ?? 0).toFixed(2), entry.paid ? 'Yes' : 'No', entry.notes]
      .map(escapeCell).join(','));
  }
  const totals = report.totals || {};
  lines.push(['Total', '', '', '', '', '', '',
    report.entries.reduce((sum, e) => sum + Number(e.break_minutes || 0), 0),
    Number(totals.worked_hours ?? totals.hours ?? 0).toFixed(2),
    Number(totals.paid_hours ?? 0).toFixed(2),
    Number(totals.overtime_hours ?? 0).toFixed(2), '', '']
    .map(escapeCell).join(','));
  return {
    blob: new Blob([`\uFEFF${lines.join('\r\n')}\r\n`],
      { type: 'text/csv;charset=utf-8' }),
    filename: `FinJournal-OS-Work-Hours-${report.start}-to-${report.end}.csv`,
  };
}

/* ---------------- shopping lists (v13.5.0) ----------------
 * Checklist only: lists carry name/date/store/notes/is_template,
 * items carry name/quantity/unit/type/subtype/category/note/checked
 * (type/subtype/category are editable free text with sensible
 * defaults in the form; custom values persist on the item). No
 * prices, no money totals — progress is item counts
 * (src/lib/shopping.js). Templates are lists flagged is_template:
 * save-as-template copies a list into a template, create-from-
 * template copies it back into a fresh unchecked list, duplicate
 * copies any list, reset unchecks a list in place. Every row is
 * owner-only (RLS + user_id filters here); an item can only be
 * created inside a list the caller owns (checked here and enforced
 * again by the composite (list_id, user_id) foreign key).
 */

const serializeShoppingItem = (item) => ({ ...item });
function serializeShoppingList(list, items) {
  const sorted = sortShoppingItems(items || []);
  return {
    ...list,
    items: sorted.map(serializeShoppingItem),
    ...shoppingTotals(sorted),
  };
}
async function loadShoppingHierarchy(ctx) {
  const [typeRows, categoryRows] = await Promise.all([
    ownRows(ctx, 'shopping_types'), ownRows(ctx, 'shopping_categories'),
  ]);
  const types = sortShoppingHierarchyRows(typeRows.map(mapShoppingType));
  const categories = sortShoppingHierarchyRows(
    categoryRows.map(mapShoppingCategory));
  return {
    types, categories,
    nested: nestShoppingHierarchy(types, categories),
  };
}
const shoppingHierarchyPayload = (hierarchy) => ({
  shopping_types: hierarchy.nested,
  shopping_categories: hierarchy.categories,
  hierarchy: hierarchy.nested,
});
async function loadShopping(ctx) {
  const [listRows, itemRows, hierarchy] = await Promise.all([
    ownRows(ctx, 'shopping_lists'), ownRows(ctx, 'shopping_items'),
    loadShoppingHierarchy(ctx),
  ]);
  const lists = listRows.map(mapShoppingList);
  const items = itemRows.map(mapShoppingItem);
  const byList = new Map(lists.map((list) => [String(list.id), []]));
  for (const item of items) {
    if (byList.has(String(item.list_id))) byList.get(String(item.list_id)).push(item);
  }
  return { lists, items, byList, hierarchy };
}
const sortShoppingLists = (lists) => [...lists].sort((a, b) =>
  String(b.date || '').localeCompare(String(a.date || ''))
  || String(b.created_at || '').localeCompare(String(a.created_at || ''))
  || String(a.name).localeCompare(String(b.name)));

async function shoppingListsList(ctx, query) {
  const { lists, byList, hierarchy } = await loadShopping(ctx);
  let rows = sortShoppingLists(lists);
  const search = String(query.get('search') || '').trim().toLowerCase();
  if (search) {
    rows = rows.filter((list) => [list.name, list.store]
      .some((value) => String(value || '').toLowerCase().includes(search)));
  }
  const store = String(query.get('store') || '').trim().toLowerCase();
  if (store) rows = rows.filter((list) => list.store.toLowerCase() === store);
  if (query.get('from')) {
    const from = cleanDate(query.get('from'), { label: 'From date' });
    rows = rows.filter((list) => list.date && list.date >= from);
  }
  if (query.get('to')) {
    const to = cleanDate(query.get('to'), { label: 'To date' });
    rows = rows.filter((list) => list.date && list.date <= to);
  }
  // ?is_template=true|false (or ?templates=only|exclude) filters the
  // reusable templates in or out; without it every list is returned
  // with its is_template flag so the UI can split them itself.
  const templateFilter = query.get('is_template') ?? query.get('templates');
  if (templateFilter !== null && templateFilter !== '') {
    const want = ['true', '1', 'only', 'yes'].includes(
      String(templateFilter).toLowerCase());
    rows = rows.filter((list) => isTemplateList(list) === want);
  }
  const payloads = rows.map((list) =>
    serializeShoppingList(list, byList.get(String(list.id))));
  return {
    lists: payloads, shopping_lists: payloads, items: payloads,
    templates: payloads.filter(isTemplateList),
    regular_lists: payloads.filter((list) => !isTemplateList(list)),
    ...shoppingHierarchyPayload(hierarchy),
  };
}
async function shoppingListGet(ctx, id) {
  const list = mapShoppingList(await getOwned(ctx, 'shopping_lists', id,
    'Shopping list not found.'));
  const items = (await ownRows(ctx, 'shopping_items',
    (q) => q.eq('list_id', id))).map(mapShoppingItem);
  return serializeShoppingList(list, items);
}
function shoppingListValues(ctx, body, existing = null) {
  const dateGiven = has(body, 'date') || has(body, 'list_date');
  return {
    name: has(body, 'name') || !existing
      ? cleanText(body?.name, { max: 255, label: 'List name', required: true })
      : existing.name,
    list_date: dateGiven
      ? cleanDate(body.date ?? body.list_date, { label: 'List date' })
      : existing ? existing.date : ctx.today,
    store: has(body, 'store')
      ? cleanText(body.store, { max: 255, label: 'Store' })
      : existing?.store || '',
    notes: has(body, 'notes') || has(body, 'note')
      ? cleanText(body.notes ?? body.note, { max: 10000, label: 'Notes' })
      : existing?.notes || '',
    is_template: has(body, 'is_template') || has(body, 'template')
      ? truthy(body.is_template ?? body.template)
      : Boolean(existing?.is_template),
  };
}
async function shoppingListCreate(ctx, body) {
  const row = await insertRow('shopping_lists', {
    user_id: ctx.user.id, ...shoppingListValues(ctx, body),
  });
  return serializeShoppingList(mapShoppingList(row), []);
}
async function shoppingListUpdate(ctx, id, body) {
  const existing = mapShoppingList(await getOwned(ctx, 'shopping_lists', id,
    'Shopping list not found.'));
  await updateRow('shopping_lists', id, shoppingListValues(ctx, body, existing));
  return shoppingListGet(ctx, id);
}
async function shoppingListDelete(ctx, id) {
  await getOwned(ctx, 'shopping_lists', id, 'Shopping list not found.');
  // Items go with the list (composite FK on delete cascade).
  await deleteRows('shopping_lists',
    (q) => q.eq('id', id).eq('user_id', ctx.user.id));
  return { message: 'Shopping list deleted.', id };
}
async function shoppingListDuplicate(ctx, id, body) {
  const source = await shoppingListGet(ctx, id);
  const { lists } = await loadShopping(ctx);
  const name = has(body, 'name') && !isBlank(body.name)
    ? cleanText(body.name, { max: 255, label: 'List name', required: true })
    : duplicateListName(source.name, lists.map((list) => list.name));
  const resetChecked = !(body?.reset_checked === false
    || body?.keep_checked === true);
  const row = await insertRow('shopping_lists', {
    user_id: ctx.user.id,
    name,
    list_date: has(body, 'date') || has(body, 'list_date')
      ? cleanDate(body.date ?? body.list_date, { label: 'List date' })
      : source.date || ctx.today,
    store: has(body, 'store')
      ? cleanText(body.store, { max: 255, label: 'Store' }) : source.store,
    notes: has(body, 'notes') || has(body, 'note')
      ? cleanText(body.notes ?? body.note, { max: 10000, label: 'Notes' })
      : source.notes,
    // Duplicating a template makes another template unless the
    // caller says otherwise; create-from-template is the route that
    // turns a template back into a regular shopping list.
    is_template: has(body, 'is_template') || has(body, 'template')
      ? truthy(body.is_template ?? body.template)
      : Boolean(source.is_template),
  });
  try {
    await insertRows('shopping_items', source.items.map((item, index) => ({
      user_id: ctx.user.id, list_id: row.id, name: item.name,
      quantity: item.quantity, unit: item.unit, type: item.type || '',
      subtype: item.subtype || '', category: item.category,
      shopping_type_id: item.shopping_type_id || null,
      shopping_category_id: item.shopping_category_id || null,
      note: item.note,
      checked: resetChecked ? false : item.checked,
      checked_at: resetChecked ? null : item.checked_at,
      sort_order: item.sort_order ?? index,
    })));
  } catch (error) {
    await deleteRows('shopping_lists',
      (q) => q.eq('id', row.id).eq('user_id', ctx.user.id),
      { expect: 0 }).catch(() => {});
    throw error;
  }
  return shoppingListGet(ctx, row.id);
}
async function shoppingSaveAsTemplate(ctx, id, body) {
  const source = await shoppingListGet(ctx, id);
  const { lists } = await loadShopping(ctx);
  const name = has(body, 'name') && !isBlank(body.name)
    ? cleanText(body.name, { max: 255, label: 'Template name', required: true })
    : templateListName(source.name, lists.map((list) => list.name));
  // A template copy starts unchecked and keeps every item's
  // quantity/unit/type/subtype/category; the source list is untouched.
  return shoppingListDuplicate(ctx, id, {
    name, is_template: true, reset_checked: true,
    date: has(body, 'date') || has(body, 'list_date')
      ? (body.date ?? body.list_date) : source.date,
    store: has(body, 'store') ? body.store : source.store,
  });
}
async function shoppingCreateFromTemplate(ctx, id, body) {
  const source = await shoppingListGet(ctx, id);
  if (!isTemplateList(source)) {
    validationError('This list is not a template. Save it as a template first.');
  }
  const { lists } = await loadShopping(ctx);
  const name = has(body, 'name') && !isBlank(body.name)
    ? cleanText(body.name, { max: 255, label: 'List name', required: true })
    : listNameFromTemplate(source.name, lists.map((list) => list.name));
  // The new list is a regular list for the next shop: unchecked,
  // dated today unless the caller picks a date; template unchanged.
  return shoppingListDuplicate(ctx, id, {
    name, is_template: false, reset_checked: true,
    date: has(body, 'date') || has(body, 'list_date')
      ? (body.date ?? body.list_date) : ctx.today,
    store: has(body, 'store') ? body.store : source.store,
  });
}
async function shoppingResetList(ctx, id) {
  await getOwned(ctx, 'shopping_lists', id, 'Shopping list not found.');
  const rows = await unwrap(supabase.from('shopping_items')
    .update({ checked: false, checked_at: null })
    .eq('user_id', ctx.user.id).eq('list_id', id).eq('checked', true)
    .select('id'));
  const reset = Array.isArray(rows) ? rows.length : 0;
  return {
    message: reset
      ? `${reset} ${reset === 1 ? 'item' : 'items'} unchecked — ready for the next shop.`
      : 'Nothing to reset — every item is already unchecked.',
    reset,
    unchecked: reset,
    list: await shoppingListGet(ctx, id),
  };
}
async function shoppingClearChecked(ctx, id) {
  await getOwned(ctx, 'shopping_lists', id, 'Shopping list not found.');
  const cleared = await deleteRows('shopping_items',
    (q) => q.eq('user_id', ctx.user.id).eq('list_id', id).eq('checked', true),
    { expect: 0 });
  return {
    message: cleared
      ? `${cleared} checked ${cleared === 1 ? 'item' : 'items'} cleared.`
      : 'No checked items to clear.',
    cleared,
    list: await shoppingListGet(ctx, id),
  };
}

/* ---------------- shopping types & categories (v13.17.9) ----------------
 * Editable per-user hierarchy, like Finance: Shopping Types, each
 * containing Categories inside it. Presets are seeded by SQL; from
 * then on every row is the user's own (add / rename / delete /
 * reorder, move a category to another type). Deleting a type
 * cascades to its categories and unlinks its items, which keep
 * their text type/category snapshot — nothing is lost. Renaming or
 * moving updates the linked items' snapshot text so lists, search
 * and reports always show the current names. Owner-only throughout
 * (RLS + user_id filters here + database guard triggers).
 */

const shoppingNameKey = (name) => String(name || '').trim().toLowerCase();

async function shoppingHierarchyGet(ctx) {
  return shoppingHierarchyPayload(await loadShoppingHierarchy(ctx));
}

function assertShoppingNameAvailable(rows, name, excludeId, label) {
  const wanted = shoppingNameKey(name);
  if (rows.some((row) => shoppingNameKey(row.name) === wanted
    && String(row.id) !== String(excludeId))) {
    validationError(`A ${label} with this name already exists.`);
  }
}

const nextShoppingSortOrder = (rows) => rows.reduce(
  (max, row) => Math.max(max, num(row.sort_order) + 10), 10);

async function shoppingTypeCreate(ctx, body) {
  const name = cleanText(body?.name, {
    max: 100, label: 'Shopping type name', required: true,
  });
  const hierarchy = await loadShoppingHierarchy(ctx);
  assertShoppingNameAvailable(hierarchy.types, name, null, 'shopping type');
  const row = await insertRow('shopping_types', {
    user_id: ctx.user.id, name,
    sort_order: has(body, 'sort_order')
      ? Math.trunc(cleanNumber(body.sort_order, { label: 'Sort order' }) ?? 0)
      : nextShoppingSortOrder(hierarchy.types),
  });
  return { ...mapShoppingType(row), categories: [] };
}

async function shoppingTypeUpdate(ctx, id, body) {
  const existing = mapShoppingType(await getOwned(ctx, 'shopping_types', id,
    'Shopping type not found.'));
  const name = has(body, 'name')
    ? cleanText(body.name, {
      max: 100, label: 'Shopping type name', required: true,
    })
    : existing.name;
  if (shoppingNameKey(name) !== shoppingNameKey(existing.name)) {
    const hierarchy = await loadShoppingHierarchy(ctx);
    assertShoppingNameAvailable(hierarchy.types, name, id, 'shopping type');
  }
  const row = await updateRow('shopping_types', id, {
    name,
    sort_order: has(body, 'sort_order')
      ? Math.trunc(cleanNumber(body.sort_order, { label: 'Sort order' })
        ?? existing.sort_order)
      : existing.sort_order,
  });
  if (name !== existing.name) {
    // Keep linked items' snapshot text current (lists/search/reports).
    await unwrap(supabase.from('shopping_items').update({ type: name })
      .eq('user_id', ctx.user.id).eq('shopping_type_id', id));
  }
  const hierarchy = await loadShoppingHierarchy(ctx);
  return hierarchy.nested.find((type) => String(type.id) === String(row.id))
    || { ...mapShoppingType(row), categories: [] };
}

async function shoppingTypeDelete(ctx, id) {
  const existing = mapShoppingType(await getOwned(ctx, 'shopping_types', id,
    'Shopping type not found.'));
  // Categories cascade; items unlink and keep their name snapshot.
  await deleteRows('shopping_types',
    (q) => q.eq('id', id).eq('user_id', ctx.user.id));
  return {
    message: 'Shopping type deleted. Its categories were deleted and '
      + 'its items keep their type and category names.',
    id, name: existing.name,
  };
}

async function shoppingCategoryCreate(ctx, body) {
  const typeId = cleanId(body?.shopping_type_id ?? body?.type_id);
  if (!typeId) validationError('Choose a shopping type for this category.');
  await getOwned(ctx, 'shopping_types', typeId, 'Shopping type not found.');
  const name = cleanText(body?.name, {
    max: 100, label: 'Shopping category name', required: true,
  });
  const hierarchy = await loadShoppingHierarchy(ctx);
  const siblings = hierarchy.categories
    .filter((category) => String(category.shopping_type_id) === String(typeId));
  assertShoppingNameAvailable(siblings, name, null, 'shopping category');
  const row = await insertRow('shopping_categories', {
    user_id: ctx.user.id, shopping_type_id: typeId, name,
    sort_order: has(body, 'sort_order')
      ? Math.trunc(cleanNumber(body.sort_order, { label: 'Sort order' }) ?? 0)
      : nextShoppingSortOrder(siblings),
  });
  return mapShoppingCategory(row);
}

async function shoppingCategoryUpdate(ctx, id, body) {
  const existing = mapShoppingCategory(await getOwned(
    ctx, 'shopping_categories', id, 'Shopping category not found.'));
  const name = has(body, 'name')
    ? cleanText(body.name, {
      max: 100, label: 'Shopping category name', required: true,
    })
    : existing.name;
  const typeId = has(body, 'shopping_type_id') || has(body, 'type_id')
    ? cleanId(body.shopping_type_id ?? body.type_id)
    : existing.shopping_type_id;
  if (!typeId) validationError('Choose a shopping type for this category.');
  const type = mapShoppingType(await getOwned(ctx, 'shopping_types', typeId,
    'Shopping type not found.'));
  const hierarchy = await loadShoppingHierarchy(ctx);
  const siblings = hierarchy.categories
    .filter((category) => String(category.shopping_type_id) === String(typeId));
  assertShoppingNameAvailable(siblings, name, id, 'shopping category');
  const row = await updateRow('shopping_categories', id, {
    name, shopping_type_id: typeId,
    sort_order: has(body, 'sort_order')
      ? Math.trunc(cleanNumber(body.sort_order, { label: 'Sort order' })
        ?? existing.sort_order)
      : existing.sort_order,
  });
  if (name !== existing.name
    || String(typeId) !== String(existing.shopping_type_id)) {
    await unwrap(supabase.from('shopping_items')
      .update({
        category: name, shopping_type_id: typeId, type: type.name,
      })
      .eq('user_id', ctx.user.id).eq('shopping_category_id', id));
    if (name !== existing.name) {
      // v13.17.9: an item defined by its category (stored name is
      // the old category name) follows the rename; an older item
      // with its own custom name is never renamed.
      await unwrap(supabase.from('shopping_items')
        .update({ name })
        .eq('user_id', ctx.user.id).eq('shopping_category_id', id)
        .eq('name', existing.name));
    }
  }
  return mapShoppingCategory(row);
}

async function shoppingCategoryDelete(ctx, id) {
  const existing = mapShoppingCategory(await getOwned(
    ctx, 'shopping_categories', id, 'Shopping category not found.'));
  await deleteRows('shopping_categories',
    (q) => q.eq('id', id).eq('user_id', ctx.user.id));
  return {
    message: 'Shopping category deleted. Its items keep their '
      + 'type and category names.',
    id, name: existing.name,
  };
}

/** Reorder types (or one type's categories) to the given id order. */
async function shoppingHierarchyReorder(ctx, body, kind) {
  const ids = Array.isArray(body?.ids) ? body.ids.map(String) : null;
  if (!ids || !ids.length || new Set(ids).size !== ids.length) {
    validationError('Send the full new order as a list of ids.');
  }
  const hierarchy = await loadShoppingHierarchy(ctx);
  let rows;
  let table;
  if (kind === 'types') {
    rows = hierarchy.types;
    table = 'shopping_types';
  } else {
    const typeId = cleanId(body?.shopping_type_id ?? body?.type_id);
    if (!typeId) validationError('Choose a shopping type to reorder.');
    await getOwned(ctx, 'shopping_types', typeId, 'Shopping type not found.');
    rows = hierarchy.categories
      .filter((category) => String(category.shopping_type_id) === String(typeId));
    table = 'shopping_categories';
  }
  const known = new Set(rows.map((row) => String(row.id)));
  if (ids.length !== rows.length || ids.some((id) => !known.has(id))) {
    validationError('The new order must list every '
      + `${kind === 'types' ? 'shopping type' : 'category of this type'} exactly once.`);
  }
  for (const [index, id] of ids.entries()) {
    await updateRow(table, id, { sort_order: (index + 1) * 10 });
  }
  return shoppingHierarchyGet(ctx);
}

/**
 * Find or create the hierarchy rows one legacy mapping points at
 * (restore of a pre-v13.17.9 backup, or a legacy item create).
 * Preset rows are recreated with their preset_key only when the
 * mapping needs them and they are absent.
 */
async function resolveLegacyShoppingRows(ctx, hierarchy, mapping) {
  let type = null;
  if (mapping.typeKey) {
    type = hierarchy.types.find((row) => row.preset_key === mapping.typeKey)
      || null;
    if (!type) {
      const preset = SHOPPING_PRESET_TYPES
        .find((row) => row.key === mapping.typeKey);
      type = mapShoppingType(await insertRow('shopping_types', {
        user_id: ctx.user.id, name: preset?.name || mapping.typeKey,
        preset_key: mapping.typeKey,
        sort_order: nextShoppingSortOrder(hierarchy.types),
      }));
      hierarchy.types.push(type);
    }
  } else {
    type = hierarchy.types.find(
      (row) => shoppingNameKey(row.name) === shoppingNameKey(mapping.typeName))
      || null;
    if (!type) {
      type = mapShoppingType(await insertRow('shopping_types', {
        user_id: ctx.user.id, name: mapping.typeName,
        sort_order: nextShoppingSortOrder(hierarchy.types),
      }));
      hierarchy.types.push(type);
    }
  }
  let category = null;
  if (mapping.categoryKey) {
    category = hierarchy.categories
      .find((row) => row.preset_key === mapping.categoryKey) || null;
    if (!category) {
      const presetType = SHOPPING_PRESET_TYPES
        .find((row) => row.key === mapping.typeKey);
      const preset = presetType?.categories
        .find((row) => row.key === mapping.categoryKey);
      category = mapShoppingCategory(await insertRow('shopping_categories', {
        user_id: ctx.user.id, shopping_type_id: type.id,
        name: preset?.name || mapping.categoryKey,
        preset_key: mapping.categoryKey,
        sort_order: nextShoppingSortOrder(hierarchy.categories
          .filter((row) => String(row.shopping_type_id) === String(type.id))),
      }));
      hierarchy.categories.push(category);
    }
  } else {
    category = hierarchy.categories.find((row) => String(row.shopping_type_id)
      === String(type.id)
      && shoppingNameKey(row.name) === shoppingNameKey(mapping.categoryName))
      || null;
    if (!category) {
      category = mapShoppingCategory(await insertRow('shopping_categories', {
        user_id: ctx.user.id, shopping_type_id: type.id,
        name: mapping.categoryName,
        sort_order: nextShoppingSortOrder(hierarchy.categories
          .filter((row) => String(row.shopping_type_id) === String(type.id))),
      }));
      hierarchy.categories.push(category);
    }
  }
  return { type, category };
}

/**
 * After restoring a backup: seed the presets when the backup carried
 * no hierarchy at all (pre-v13.17.9 backup), then file every
 * unlinked item that still carries legacy type/subtype/category
 * text. Items already linked (current backups) are untouched, and
 * an unclassified item stays unclassified.
 */
async function linkLegacyShoppingItems(ctx) {
  let hierarchy = await loadShoppingHierarchy(ctx);
  if (!hierarchy.types.length) {
    const { error } = await supabase.rpc('seed_shopping_hierarchy',
      { p_user_id: ctx.user.id });
    if (error) throw mapDbError(error);
    hierarchy = await loadShoppingHierarchy(ctx);
  }
  const items = (await ownRows(ctx, 'shopping_items')).map(mapShoppingItem)
    .filter((item) => !item.shopping_type_id && !item.shopping_category_id
      && (item.type || item.subtype || item.category));
  let linked = 0;
  for (const item of items) {
    const mapping = mapLegacyShoppingClassification(item);
    if (!mapping) continue;
    const { type, category } = await resolveLegacyShoppingRows(
      ctx, hierarchy, mapping);
    await updateRow('shopping_items', item.id, {
      shopping_type_id: type.id, shopping_category_id: category.id,
      type: type.name, category: category.name,
    });
    linked += 1;
  }
  return linked;
}

/**
 * Resolve an item body's classification to linked hierarchy rows +
 * snapshot text. Explicit shopping_type_id / shopping_category_id
 * win (category must be inside the type; category alone implies its
 * type; type alone leaves the category empty). Without ids, an
 * existing item keeps its links, and a new item's legacy free text
 * is mapped into the hierarchy exactly like the SQL migration.
 */
async function resolveShoppingClassification(ctx, body, existing = null) {
  const hasTypeId = has(body, 'shopping_type_id');
  const hasCategoryId = has(body, 'shopping_category_id');
  if (!hasTypeId && !hasCategoryId) {
    if (existing) {
      return {
        shopping_type_id: existing.shopping_type_id || null,
        shopping_category_id: existing.shopping_category_id || null,
        type: has(body, 'type') || has(body, 'item_type')
          ? cleanText(body.type ?? body.item_type, { max: 100, label: 'Type' })
          : existing.type || '',
        subtype: has(body, 'subtype')
          ? cleanText(body.subtype, { max: 100, label: 'Subtype' })
          : existing.subtype || '',
        category: has(body, 'category')
          ? cleanText(body.category, { max: 100, label: 'Category' })
          : existing.category || '',
      };
    }
    const legacy = {
      name: body?.name,
      type: cleanText(body?.type ?? body?.item_type, { max: 100, label: 'Type' }),
      subtype: cleanText(body?.subtype, { max: 100, label: 'Subtype' }),
      category: cleanText(body?.category, { max: 100, label: 'Category' }),
    };
    const mapping = mapLegacyShoppingClassification(legacy);
    if (!mapping) {
      const { name: _legacyName, ...legacyText } = legacy;
      return {
        shopping_type_id: null, shopping_category_id: null, ...legacyText,
      };
    }
    const hierarchy = await loadShoppingHierarchy(ctx);
    const { type, category } = await resolveLegacyShoppingRows(
      ctx, hierarchy, mapping);
    return {
      shopping_type_id: type.id, shopping_category_id: category.id,
      type: type.name, subtype: legacy.subtype, category: category.name,
    };
  }
  const typeId = hasTypeId ? cleanId(body.shopping_type_id)
    : existing?.shopping_type_id || null;
  const categoryId = hasCategoryId ? cleanId(body.shopping_category_id)
    : existing?.shopping_category_id || null;
  let type = null;
  let category = null;
  if (categoryId) {
    category = mapShoppingCategory(await getOwned(
      ctx, 'shopping_categories', categoryId, 'Shopping category not found.'));
  }
  if (typeId) {
    type = mapShoppingType(await getOwned(ctx, 'shopping_types', typeId,
      'Shopping type not found.'));
  }
  if (category && type
    && String(category.shopping_type_id) !== String(type.id)) {
    validationError('That category is not inside the chosen shopping type.');
  }
  if (category && !type) {
    type = mapShoppingType(await getOwned(ctx, 'shopping_types',
      category.shopping_type_id, 'Shopping type not found.'));
  }
  return {
    shopping_type_id: type?.id || null,
    shopping_category_id: category?.id || null,
    type: type?.name || '',
    // Filing into the hierarchy retires the legacy subtype snapshot
    // for this item; clearing the type keeps whatever text was sent.
    subtype: type ? '' : cleanText(body?.subtype ?? existing?.subtype, {
      max: 100, label: 'Subtype',
    }),
    category: category?.name || '',
  };
}

function shoppingItemValues(body, existing = null, classification = null) {
  const quantityGiven = has(body, 'quantity') || has(body, 'qty');
  const quantity = quantityGiven || !existing
    ? cleanNumber(body?.quantity ?? body?.qty,
      { label: 'Quantity', required: false }) ?? existing?.quantity ?? 1
    : existing.quantity;
  if (!(quantity > 0) || quantity > 1000000) {
    validationError('Quantity must be greater than zero.');
  }
  const checkedGiven = has(body, 'checked');
  const checked = checkedGiven ? truthy(body.checked)
    : existing ? existing.checked : false;
  // v13.17.9: Type + Category define a new item, so its stored
  // name is the Category name and no free-text name is needed.
  // An explicit name still wins (legacy custom names, backups,
  // older clients); on update without a name, a custom legacy
  // name is preserved and a category-derived name follows the
  // newly chosen category.
  const explicitName = has(body, 'name') && !isBlank(body.name)
    ? cleanText(body.name, { max: 255, label: 'Item name', required: true })
    : '';
  const derivedName = shoppingItemNameForSave({
    existing, categoryName: classification?.category || '',
  });
  const name = explicitName || derivedName;
  if (!name) {
    validationError('Choose a type and a category for this item.');
  }
  if (existing && isCustomShoppingItemName(existing)
    && explicitName && explicitName !== existing.name
    && classification?.category
    && explicitName === classification.category) {
    // A category-derived rename must never overwrite a custom
    // legacy name (the UI already sends the preserved name; this
    // guards any other caller).
    return shoppingItemValues(
      { ...body, name: existing.name }, existing, classification);
  }
  return {
    name,
    quantity,
    unit: has(body, 'unit')
      ? cleanText(body.unit, { max: 50, label: 'Unit' })
      : existing?.unit || '',
    // Classification (linked type/category + snapshot text) is
    // resolved by resolveShoppingClassification; the fallbacks keep
    // the legacy free-text behaviour for any direct caller.
    shopping_type_id: classification?.shopping_type_id
      ?? existing?.shopping_type_id ?? null,
    shopping_category_id: classification?.shopping_category_id
      ?? existing?.shopping_category_id ?? null,
    type: classification ? classification.type
      : has(body, 'type') || has(body, 'item_type')
        ? cleanText(body.type ?? body.item_type, { max: 100, label: 'Type' })
        : existing?.type || '',
    subtype: classification ? classification.subtype
      : has(body, 'subtype')
        ? cleanText(body.subtype, { max: 100, label: 'Subtype' })
        : existing?.subtype || '',
    category: classification ? classification.category
      : has(body, 'category')
        ? cleanText(body.category, { max: 100, label: 'Category' })
        : existing?.category || '',
    note: has(body, 'note') || has(body, 'notes')
      ? cleanText(body.note ?? body.notes, { max: 2000, label: 'Note' })
      : existing?.note || '',
    checked,
    checked_at: checked
      ? (existing?.checked && existing.checked_at
        ? existing.checked_at : new Date().toISOString())
      : null,
    sort_order: has(body, 'sort_order')
      ? Math.trunc(cleanNumber(body.sort_order,
        { label: 'Sort order' }) ?? existing?.sort_order ?? 0)
      : existing?.sort_order ?? 0,
  };
}
async function shoppingItemsList(ctx, listId) {
  await getOwned(ctx, 'shopping_lists', listId, 'Shopping list not found.');
  const items = (await ownRows(ctx, 'shopping_items',
    (q) => q.eq('list_id', listId))).map(mapShoppingItem);
  const sorted = sortShoppingItems(items).map(serializeShoppingItem);
  return { items: sorted, shopping_items: sorted, ...shoppingTotals(items) };
}
async function shoppingItemCreate(ctx, listId, body) {
  // Add is Type + Category (+ quantity/unit): the stored name is
  // the Category name. A legacy explicit name still works.
  await getOwned(ctx, 'shopping_lists', listId, 'Shopping list not found.');
  const classification = await resolveShoppingClassification(ctx, body);
  const values = shoppingItemValues(body, null, classification);
  if (!has(body, 'sort_order')) {
    const siblings = await ownRows(ctx, 'shopping_items',
      (q) => q.eq('list_id', listId));
    values.sort_order = siblings.reduce(
      (max, row) => Math.max(max, num(row.sort_order) + 1), 0);
  }
  const row = await insertRow('shopping_items', {
    user_id: ctx.user.id, list_id: listId, ...values,
  });
  return serializeShoppingItem(mapShoppingItem(row));
}
async function shoppingItemUpdate(ctx, itemId, body, listId = null) {
  const existing = mapShoppingItem(await getOwned(ctx, 'shopping_items',
    itemId, 'Shopping item not found.'));
  if (listId && !sameId(existing.list_id, listId)) {
    notFound('Shopping item not found.');
  }
  // Moving an item to another of the user's own lists is allowed.
  let targetListId = existing.list_id;
  if (has(body, 'list_id') && !isBlank(body.list_id)
    && !sameId(body.list_id, existing.list_id)) {
    await getOwned(ctx, 'shopping_lists', body.list_id,
      'Shopping list not found.');
    targetListId = String(body.list_id);
  }
  const classification = await resolveShoppingClassification(
    ctx, body, existing);
  const row = await updateRow('shopping_items', itemId, {
    ...shoppingItemValues(body, existing, classification),
    list_id: targetListId,
  });
  return serializeShoppingItem(mapShoppingItem(row));
}
async function shoppingItemToggle(ctx, itemId, body, listId = null) {
  const existing = mapShoppingItem(await getOwned(ctx, 'shopping_items',
    itemId, 'Shopping item not found.'));
  const checked = has(body, 'checked') ? truthy(body.checked) : !existing.checked;
  return shoppingItemUpdate(ctx, itemId, { checked }, listId);
}
async function shoppingItemDelete(ctx, itemId, listId = null) {
  const existing = mapShoppingItem(await getOwned(ctx, 'shopping_items',
    itemId, 'Shopping item not found.'));
  if (listId && !sameId(existing.list_id, listId)) {
    notFound('Shopping item not found.');
  }
  await deleteRows('shopping_items',
    (q) => q.eq('id', itemId).eq('user_id', ctx.user.id));
  return { message: 'Shopping item deleted.', id: itemId, list_id: existing.list_id };
}
async function shoppingOverview(ctx) {
  const { lists, byList, hierarchy } = await loadShopping(ctx);
  const payloads = sortShoppingLists(lists).map((list) =>
    serializeShoppingList(list, byList.get(String(list.id))));
  // Templates are reusable starting points, not shopping in
  // progress: overview counts/progress cover regular lists only.
  const regular = payloads.filter((list) => !isTemplateList(list));
  const templates = payloads.filter(isTemplateList);
  const totals = shoppingTotals(regular.flatMap((list) => list.items));
  const open = regular.filter((list) => list.remaining_items > 0);
  return {
    lists: regular, shopping_lists: regular,
    all_lists: payloads, templates,
    open_lists: open,
    lists_count: regular.length,
    templates_count: templates.length,
    open_lists_count: open.length,
    completed_lists_count: regular.filter((list) => list.complete).length,
    ...totals,
    totals: { lists: regular.length, templates: templates.length, ...totals },
    ...shoppingHierarchyPayload(hierarchy),
  };
}
/** Report section: lists dated in the period (undated lists count by
 *  creation date), item-count progress only — no prices, no money. */
async function shoppingReportSection(ctx, period) {
  const { lists, byList, hierarchy } = await loadShopping(ctx);
  // Templates are not shopping done in the period, so they stay out
  // of the report totals (counted separately as templates_count).
  const templates = lists.filter(isTemplateList);
  const inPeriod = lists.filter((list) => !isTemplateList(list)).filter((list) => {
    const date = list.date || String(list.created_at || '').slice(0, 10);
    return date >= period.start && date <= period.end;
  });
  const payloads = sortShoppingLists(inPeriod).map((list) =>
    serializeShoppingList(list, byList.get(String(list.id))));
  const allItems = payloads.flatMap((list) => list.items);
  const breakdown = (field) => groupShoppingItemsBy(allItems, field)
    .map(({ items: _items, progress_percent: _pct, complete: _done, ...row }) => row)
    .sort((a, b) => b.total_items - a.total_items
      || a.name.localeCompare(b.name));
  const totals = shoppingTotals(allItems);
  return {
    lists: payloads, shopping_lists: payloads, items: payloads,
    lists_count: payloads.length,
    templates_count: templates.length,
    ...totals,
    totals: { lists: payloads.length, templates: templates.length, ...totals },
    summary: { lists: payloads.length, templates: templates.length, ...totals },
    by_type: breakdown('type'),
    by_subtype: breakdown('subtype'),
    by_category: breakdown('category'),
    shopping_types_count: hierarchy.types.length,
    shopping_categories_count: hierarchy.categories.length,
  };
}

/* ---------------- trading accounts & movements ---------------- */

async function tradingAccountsList(ctx) {
  const [accounts, mappedMovements, trades] = await Promise.all([
    ownRows(ctx, 'trading_accounts'), loadMovements(ctx), loadTrades(ctx),
  ]);
  return accounts.map(mapTradingAccount)
    .sort((a, b) => (b.is_default - a.is_default) || (a.archived - b.archived) || byCreated(a, b))
    .map((account) => tradingAccountPayload(
      account,
      mappedMovements.filter((m) => sameId(m.trading_account_id, account.id)),
      trades,
    ));
}
const TRADING_ACCOUNT_TYPES = ['real', 'demo', 'cent', 'standard', 'ecn', 'prop', 'other'];
function tradingAccountValues(body, existing = null) {
  // UI sends Ubuntu labels (Real/Cent/ECN/Pro...); lowercase before the
  // allowlist so they keep their type instead of collapsing to other.
  const accountTypeRaw = (has(body, 'account_type') && !isBlank(body.account_type)
    ? cleanText(body.account_type, { max: 32 }) : existing?.account_type || 'real')
    .toLowerCase();
  return {
    broker_name: has(body, 'broker_name') || !existing
      ? cleanText(body?.broker_name, { max: 255 }) : existing.broker_name,
    account_number: has(body, 'account_number') || !existing
      ? (isBlank(body?.account_number) ? '' : String(body.account_number).trim().slice(0, 64))
      : String(existing.account_number ?? ''),
    account_type: TRADING_ACCOUNT_TYPES.includes(accountTypeRaw) ? accountTypeRaw
      : accountTypeRaw === 'pro' ? 'prop' : 'other',
    platform: has(body, 'platform') || !existing
      ? cleanText(body?.platform, { max: 64 }) : existing.platform,
    server_name: has(body, 'server_name') || !existing
      ? cleanText(body?.server_name, { max: 255 }) : existing.server_name,
    currency: has(body, 'currency') && !isBlank(body.currency)
      ? cleanCurrency(body.currency) : existing?.currency || 'USD',
    leverage: has(body, 'leverage') && !isBlank(body.leverage)
      ? Math.max(1, Math.round(cleanNumber(body.leverage, { label: 'Leverage', min: 1, max: 100000 })))
      : existing?.leverage ?? 100,
    initial_balance: has(body, 'initial_balance') || !existing
      ? (cleanNumber(body?.initial_balance, { label: 'Initial balance' }) ?? 0)
      : existing.initial_balance,
    notes: has(body, 'notes') ? cleanText(body.notes, { max: 10000 }) : existing?.notes || '',
    is_default: has(body, 'is_default') ? truthy(body.is_default) : Boolean(existing?.is_default),
    archived: has(body, 'archived') ? truthy(body.archived) : Boolean(existing?.archived),
    // null = automatic (every account except demo and prop).
    ...(has(body, 'in_total_balance') ? {
      in_total_balance: isBlank(body.in_total_balance) ? null : truthy(body.in_total_balance),
    } : {}),
  };
}
async function clearOtherDefaultTradingAccounts(ctx, keepId) {
  await unwrap(supabase.from('trading_accounts').update({ is_default: false })
    .eq('user_id', ctx.user.id).neq('id', keepId));
}
async function tradingAccountCreate(ctx, body) {
  const values = tradingAccountValues(body);
  const row = await insertRow('trading_accounts', { user_id: ctx.user.id, ...values });
  if (values.is_default) await clearOtherDefaultTradingAccounts(ctx, row.id);
  return tradingAccountPayload(mapTradingAccount(row), [], []);
}
async function tradingAccountGet(ctx, id) {
  const account = mapTradingAccount(await getOwned(ctx, 'trading_accounts', id));
  const [movements, trades] = await Promise.all([loadMovements(ctx), loadTrades(ctx)]);
  return tradingAccountPayload(
    account,
    movements.filter((m) => sameId(m.trading_account_id, id)),
    trades,
  );
}
async function tradingAccountUpdate(ctx, id, body) {
  const existing = mapTradingAccount(await getOwned(ctx, 'trading_accounts', id));
  const values = tradingAccountValues(body, existing);
  const row = await updateRow('trading_accounts', id, values);
  if (values.is_default) await clearOtherDefaultTradingAccounts(ctx, id);
  void row;
  return tradingAccountGet(ctx, id);
}
async function tradingAccountDefault(ctx, id) {
  await getOwned(ctx, 'trading_accounts', id);
  await clearOtherDefaultTradingAccounts(ctx, id);
  await updateRow('trading_accounts', id, { is_default: true });
  return tradingAccountGet(ctx, id);
}
async function tradingAccountDelete(ctx, id) {
  await getOwned(ctx, 'trading_accounts', id);
  // Transfers with this account go too, as when a bank account is deleted.
  if ((await loadTransfers(ctx)).some((t) => sameId(t.from_trading_account_id, id)
    || sameId(t.to_trading_account_id, id))) {
    await deleteRows('transfers', (q) => q.eq('user_id', ctx.user.id)
      .or(['from_trading_account_id', 'to_trading_account_id'].map((c) => [c, 'eq', id].join('.')).join(',')), { expect: 0 });
  }
  await unwrap(supabase.from('trades').update({ trading_account_id: null })
    .eq('user_id', ctx.user.id).eq('trading_account_id', id));
  await deleteRows('trading_cash_movements',
    (q) => q.eq('user_id', ctx.user.id).eq('trading_account_id', id), { expect: 0 });
  await deleteRows('trading_accounts', (q) => q.eq('id', id).eq('user_id', ctx.user.id));
  return { message: 'Trading account deleted.', id };
}
const MOVEMENT_KINDS = ['deposit', 'withdrawal', 'bonus', 'fee', 'adjustment'];
function serializeMovement(movement) {
  return {
    id: movement.id, trading_account_id: movement.trading_account_id,
    kind: movement.kind, amount: r8(movement.amount), date: movement.date,
    note: movement.note || '', created_at: movement.created_at || null,
    // A transfer with another account of the user (v14.25.0).
    transfer_id: movement.transfer_id || null, transfer_fee: Boolean(movement.transfer_fee),
    other_key: movement.other_key || null, other_amount: movement.other_amount ?? null,
  };
}
function movementValues(ctx, body, existing = null) {
  const kind = cleanEnum(body?.kind, MOVEMENT_KINDS, {
    label: 'Movement kind', fallback: existing?.kind || 'deposit',
  });
  const amount = has(body, 'amount') || !existing
    ? cleanNumber(body?.amount, { label: 'Amount', required: true }) : existing.amount;
  if (kind === 'adjustment') {
    if (amount === 0) validationError('An adjustment amount must not be zero.');
  } else if (amount <= 0) {
    validationError('Amount must be greater than zero.');
  }
  return {
    kind, amount,
    occurred_on: has(body, 'date') || has(body, 'occurred_on') || !existing
      ? cleanDate(body?.date ?? body?.occurred_on, { fallback: existing?.date || ctx.today })
      : existing.date,
    note: has(body, 'note') ? cleanText(body.note, { max: 10000 }) : existing?.note || '',
  };
}
async function movementsList(ctx, accountId) {
  await getOwned(ctx, 'trading_accounts', accountId);
  const rows = (await loadMovements(ctx))
    .filter((m) => sameId(m.trading_account_id, accountId))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || byCreated(b, a));
  return rows.map(serializeMovement);
}
async function movementCreate(ctx, accountId, body) {
  await getOwned(ctx, 'trading_accounts', accountId);
  const row = await insertRow('trading_cash_movements', {
    user_id: ctx.user.id, trading_account_id: accountId, ...movementValues(ctx, body),
  });
  return serializeMovement(mapMovement(row));
}
async function movementUpdate(ctx, accountId, movementId, body) {
  await getOwned(ctx, 'trading_accounts', accountId);
  const existing = mapMovement(await getOwned(ctx, 'trading_cash_movements', movementId));
  if (!sameId(existing.trading_account_id, accountId)) notFound();
  const row = await updateRow('trading_cash_movements', movementId,
    movementValues(ctx, body, existing));
  return serializeMovement(mapMovement(row));
}
async function movementDelete(ctx, accountId, movementId) {
  await getOwned(ctx, 'trading_accounts', accountId);
  const existing = mapMovement(await getOwned(ctx, 'trading_cash_movements', movementId));
  if (!sameId(existing.trading_account_id, accountId)) notFound();
  await deleteRows('trading_cash_movements',
    (q) => q.eq('id', movementId).eq('user_id', ctx.user.id));
  return { message: 'Movement deleted.', id: movementId };
}

/* ---------------- trading symbols ---------------- */

async function loadSymbols(ctx, { seedIfEmpty = false } = {}) {
  let rows = await ownRows(ctx, 'trading_symbols');
  if (rows.length === 0 && seedIfEmpty) {
    try { await supabase.rpc('seed_user_symbols', { p_user_id: ctx.user.id }); } catch { /* old schema */ }
    rows = await ownRows(ctx, 'trading_symbols');
    if (rows.length === 0) {
      rows = await insertRows('trading_symbols', DEFAULT_SYMBOLS.map((symbol, index) => ({
        user_id: ctx.user.id, name: symbol.name,
        contract_size: symbol.contract_size, pip_size: symbol.pip_size,
        pip_value_per_lot: symbol.pip_value_per_lot, digits: symbol.digits,
        currency: symbol.currency, sort_order: index,
      })));
    }
  }
  return rows.map(mapSymbol)
    .sort((a, b) => (a.archived - b.archived) || num(a.sort_order) - num(b.sort_order) || byCreated(a, b));
}
function serializeSymbol(symbol) {
  return {
    id: symbol.id, name: symbol.name,
    contract_size: symbol.contract_size, pip_size: symbol.pip_size,
    pip_value_per_lot: symbol.pip_value_per_lot, pip_value: symbol.pip_value_per_lot,
    digits: symbol.digits, currency: symbol.currency,
    archived: Boolean(symbol.archived), sort_order: num(symbol.sort_order),
    created_at: symbol.created_at || null,
  };
}
async function symbolsList(ctx, query) {
  const includeArchived = truthy(query.get('include_archived'));
  const symbols = await loadSymbols(ctx, { seedIfEmpty: true });
  return symbols.filter((s) => includeArchived || !s.archived).map(serializeSymbol);
}
function symbolValues(body, existing = null) {
  const currencyRaw = has(body, 'currency') && !isBlank(body.currency)
    ? String(body.currency).trim().toUpperCase() : existing?.currency || 'USD';
  if (!/^[A-Z]{3,10}$/.test(currencyRaw)) validationError('Symbol currency must be a currency code.');
  const positive = (value, label, fallback) => {
    if (isBlank(value)) return fallback;
    const n = cleanNumber(value, { label, required: true, max: 1e12 });
    if (n <= 0) validationError(`${label} must be greater than zero.`);
    return n;
  };
  return {
    contract_size: positive(body?.contract_size, 'Contract size', existing?.contract_size ?? 100000),
    pip_size: positive(body?.pip_size, 'Pip size', existing?.pip_size ?? 0.0001),
    pip_value_per_lot: has(body, 'pip_value_per_lot') || has(body, 'pip_value')
      ? (isBlank(body.pip_value_per_lot ?? body.pip_value) ? null
        : positive(body.pip_value_per_lot ?? body.pip_value, 'Pip value per lot', null))
      : existing?.pip_value_per_lot ?? null,
    digits: has(body, 'digits') && !isBlank(body.digits)
      ? Math.min(10, Math.max(0, Math.round(num(body.digits)))) : existing?.digits ?? 5,
    currency: currencyRaw,
    archived: has(body, 'archived') ? truthy(body.archived) : Boolean(existing?.archived),
  };
}
async function symbolCreate(ctx, body) {
  const symbols = await loadSymbols(ctx, { seedIfEmpty: true });
  const name = displaySymbolName(cleanText(body?.name, { label: 'Symbol name', max: 64, required: true }));
  if (symbols.some((s) => normalizeSymbolName(s.name) === normalizeSymbolName(name))) {
    fail(409, `You already have a symbol named ${name}.`, 'conflict');
  }
  const row = await insertRow('trading_symbols', {
    user_id: ctx.user.id, name, ...symbolValues(body),
    sort_order: has(body, 'sort_order') ? num(body.sort_order)
      : Math.max(-1, ...symbols.map((s) => num(s.sort_order))) + 1,
  });
  return serializeSymbol(mapSymbol(row));
}
async function symbolUpdate(ctx, id, body) {
  const existing = mapSymbol(await getOwned(ctx, 'trading_symbols', id));
  const updates = symbolValues(body, existing);
  if (has(body, 'name')) {
    const name = displaySymbolName(cleanText(body.name, { label: 'Symbol name', max: 64, required: true }));
    const symbols = await loadSymbols(ctx);
    if (symbols.some((s) => !sameId(s.id, id)
      && normalizeSymbolName(s.name) === normalizeSymbolName(name))) {
      fail(409, `You already have a symbol named ${name}.`, 'conflict');
    }
    updates.name = name;
  }
  if (has(body, 'sort_order')) updates.sort_order = num(body.sort_order);
  const row = await updateRow('trading_symbols', id, updates);
  return serializeSymbol(mapSymbol(row));
}
async function symbolDelete(ctx, id) {
  await getOwned(ctx, 'trading_symbols', id);
  await unwrap(supabase.from('trades').update({ symbol_id: null })
    .eq('user_id', ctx.user.id).eq('symbol_id', id));
  await deleteRows('trading_symbols', (q) => q.eq('id', id).eq('user_id', ctx.user.id));
  return { message: 'Symbol deleted.', id };
}
async function symbolsReorder(ctx, body) {
  const rawIds = body?.ids ?? body?.order ?? [];
  if (!Array.isArray(rawIds)) validationError('Please send the symbol order as a list of ids.');
  const ids = rawIds.map(String);
  if (ids.length > 10000) validationError('Too many symbols in the order list.');
  if (new Set(ids).size !== ids.length) validationError('The symbol order contains duplicates.');
  const symbols = await loadSymbols(ctx, { seedIfEmpty: true });
  const byId = new Map(symbols.map((s) => [String(s.id), s]));
  if (ids.some((id) => !byId.has(id))) notFound();
  const ordered = [
    ...ids.map((id) => byId.get(id)),
    ...symbols.filter((s) => !ids.includes(String(s.id))),
  ];
  for (let index = 0; index < ordered.length; index += 1) {
    if (num(ordered[index].sort_order) !== index) {
      await updateRow('trading_symbols', ordered[index].id, { sort_order: index });
      ordered[index].sort_order = index;
    }
  }
  return ordered.map(serializeSymbol);
}
async function resolveSymbol(ctx, instrument, explicitId) {
  const symbols = await loadSymbols(ctx, { seedIfEmpty: true });
  if (!isBlank(explicitId)) {
    const symbol = symbols.find((s) => sameId(s.id, explicitId));
    if (!symbol) notFound();
    return symbol;
  }
  const normalized = normalizeSymbolName(instrument);
  return symbols.find((s) => normalizeSymbolName(s.name) === normalized) || null;
}

/* ---------------- trades ---------------- */

const ORDER_TYPES = ['buy', 'buy_limit', 'buy_stop', 'sell', 'sell_limit', 'sell_stop'];
const TRADE_STATUSES = ['pending', 'open', 'closed', 'cancelled'];
async function signedAttachmentUrls(attachments) {
  const paths = attachments.map((a) => a.storage_path).filter(Boolean);
  const urls = new Map();
  if (!paths.length) return urls;
  try {
    const { data } = await supabase.storage.from('trade-attachments')
      .createSignedUrls(paths, 3600);
    for (const entry of data || []) {
      if (entry.signedUrl) urls.set(entry.path, entry.signedUrl);
    }
  } catch { /* metadata still returned; apiBlob download path works */ }
  return urls;
}
function serializeAttachment(attachment, signedUrls = new Map()) {
  const signedUrl = signedUrls.get(attachment.storage_path) || null;
  return {
    id: attachment.id, trade_id: attachment.trade_id,
    filename: attachment.filename, content_type: attachment.content_type,
    size_bytes: attachment.size_bytes, caption: attachment.caption,
    created_at: attachment.created_at || null,
    download_url: `/trades/${attachment.trade_id}/attachments/${attachment.id}/download`,
    signed_url: signedUrl,
    url: signedUrl,
  };
}
async function loadAttachmentsByTrade(ctx, tradeIds = null) {
  let rows = (await ownRows(ctx, 'trade_attachments')).map(mapAttachment);
  if (tradeIds) rows = rows.filter((a) => tradeIds.some((id) => sameId(a.trade_id, id)));
  rows.sort(byCreated);
  const signedUrls = await signedAttachmentUrls(rows);
  const byTrade = new Map();
  for (const attachment of rows) {
    const key = String(attachment.trade_id);
    if (!byTrade.has(key)) byTrade.set(key, []);
    byTrade.get(key).push(serializeAttachment(attachment, signedUrls));
  }
  return byTrade;
}
function serializeTrade(trade, fx, attachments = []) {
  const status = tradeStatus(trade);
  const date = tradeEffectiveDate(trade);
  const pnlBase = trade.profit_loss === null
    ? null : fx.toBaseOrNone(trade.profit_loss, trade.currency, date);
  const openPnlBase = trade.open_profit_loss === null
    ? null : fx.toBaseOrNone(trade.open_profit_loss, trade.currency, date);
  const fxMissing = (trade.profit_loss !== null && pnlBase === null)
    || (trade.open_profit_loss !== null && openPnlBase === null);
  if (fxMissing) fx.recordExcluded(trade.currency, trade.profit_loss ?? trade.open_profit_loss);
  const screenshot = attachments.find((a) => a.caption === 'Screenshot');
  return {
    id: trade.id,
    trading_account_id: trade.trading_account_id ?? null,
    instrument: trade.instrument,
    symbol_id: trade.symbol_id ?? null,
    risk_auto: trade.risk_auto,
    session_auto: trade.session_auto,
    direction: trade.direction,
    order_type: trade.order_type || trade.direction || 'buy',
    entry_price: trade.entry_price,
    exit_price: trade.exit_price,
    stop_loss: trade.stop_loss,
    take_profit: trade.take_profit,
    lot_size: trade.lot_size,
    risk_amount: trade.risk_amount,
    risk_percent: trade.risk_percent ?? null,
    profit_loss: trade.profit_loss === null ? null : r2(trade.profit_loss),
    gross_profit_loss: trade.gross_profit_loss ?? null,
    open_profit_loss: trade.open_profit_loss === null ? null : r2(trade.open_profit_loss),
    status,
    result: tradeResult(trade),
    close_reason: status === 'closed' && ['take_profit', 'stop_loss', 'manual_close'].includes(trade.close_reason)
      ? trade.close_reason : null,
    mae: trade.mae, mfe: trade.mfe,
    profit_loss_base: pnlBase === null ? null : r2(pnlBase),
    pnl_base: pnlBase === null ? null : r2(pnlBase),
    open_profit_loss_base: openPnlBase === null ? null : r2(openPnlBase),
    fx_missing: fxMissing,
    base_currency: fx.base_currency,
    currency: trade.currency,
    strategy: trade.strategy || '',
    session: trade.session || 'Other',
    close_session: trade.close_session || null,
    opened_at: trade.opened_at,
    closed_at: trade.closed_at,
    notes: trade.notes || '',
    emotions: trade.emotions || '',
    risk_reward: tradeRiskReward(trade),
    source: trade.source || 'manual',
    commission: trade.commission,
    swap: trade.swap,
    screenshot_url: screenshot ? screenshot.download_url : null,
    attachment_count: attachments.length,
    attachments,
    attachments_bytes: attachments.reduce((sum, a) => sum + num(a.size_bytes), 0),
    created_at: trade.created_at || null,
  };
}
async function serializeTrades(ctx, trades, fx) {
  const byTrade = await loadAttachmentsByTrade(ctx, trades.map((t) => t.id));
  return trades.map((trade) => serializeTrade(trade, fx, byTrade.get(String(trade.id)) || []));
}

function tradePrice(body, key, label, existing = undefined) {
  if (!has(body, key)) return existing;
  if (isBlank(body[key])) return null;
  const value = cleanNumber(body[key], { label, required: true, max: 1e12 });
  if (value <= 0) validationError(`${label} must be greater than zero.`);
  return value;
}
function validateTradeState(values) {
  const status = values.status;
  if (values.close_reason && status !== 'closed') {
    validationError('A close reason can only be set on a closed trade.');
  }
  if (values.result && status === 'pending' || values.result && status === 'open') {
    validationError('A result can only be set on a closed or cancelled trade.');
  }
  if (status === 'closed' && values.profit_loss === null && values.result) {
    validationError('Enter the profit/loss for a closed trade before setting a result.');
  }
  if (values.opened_at && values.closed_at && values.closed_at < values.opened_at) {
    validationError('The close time cannot be before the open time.');
  }
}
async function applyTradeAutomation(ctx, values, symbol, existing = null) {
  if (values.risk_auto && symbol) {
    const risk = riskAmountFromSymbol(symbol, values.entry_price, values.stop_loss, values.lot_size);
    if (risk !== null) {
      // v14.8.0: the symbol's currency becomes the trade's currency.
      const converted = convertAmount(risk, symbolCurrencyRate({
        symbol, target: values.currency, price: values.stop_loss,
        date: String(values.opened_at || '').slice(0, 10), fx: await ownFx(ctx),
      }));
      // No exchange rate: keep the recorded risk of an unchanged trade,
      // else the rate it was recorded with (v14.11.0).
      const same = (keys) => existing
        && keys.every((key) => String(existing[key] ?? '') === String(values[key] ?? ''));
      const recorded = same(['currency', 'symbol_id'])
        ? recordedRate(riskAmountFromSymbol(symbol, existing.entry_price, existing.stop_loss,
          existing.lot_size), existing.risk_amount) : null;
      values.risk_amount = converted
        ?? (same(['entry_price', 'stop_loss', 'lot_size', 'currency', 'symbol_id'])
          ? existing.risk_amount : convertAmount(risk, recorded));
    }
  }
  if (values.session_auto) {
    values.session = values.opened_at ? sessionLabelAt(new Date(values.opened_at)) : 'Other';
    values.close_session = values.closed_at ? sessionLabelAt(new Date(values.closed_at)) : null;
  }
}
async function tradeValues(ctx, body, existing = null) {
  const isCreate = !existing;
  let account = null;
  const accountId = has(body, 'trading_account_id')
    ? cleanId(body.trading_account_id) : existing?.trading_account_id ?? null;
  if (accountId) {
    account = ctx.importAccount
      || mapTradingAccount(await getOwned(ctx, 'trading_accounts', accountId));
  }

  let status = has(body, 'status') && !isBlank(body.status)
    ? String(body.status).trim().toLowerCase() : existing ? tradeStatus(existing) : 'open';
  if (status === 'planned') status = 'pending';
  if (!TRADE_STATUSES.includes(status)) {
    validationError(`Status must be one of: ${TRADE_STATUSES.join(', ')}.`);
  }
  const orderType = has(body, 'order_type') && !isBlank(body.order_type)
    ? cleanEnum(body.order_type, ORDER_TYPES, { label: 'Order type' })
    : existing?.order_type || (body?.direction === 'sell' ? 'sell' : 'buy');
  const direction = orderType.startsWith('sell') ? 'sell' : 'buy';
  if (has(body, 'direction') && !isBlank(body.direction) && !has(body, 'order_type')) {
    const requested = cleanEnum(body.direction, ['buy', 'sell'], { label: 'Direction' });
    if (requested !== direction && existing) {
      // Direction-only change flips a plain buy/sell order type.
      if (['buy', 'sell'].includes(orderType)) {
        return tradeValues(ctx, { ...body, order_type: requested }, existing);
      }
    }
  }

  const openedAtRaw = has(body, 'opened_at') ? body.opened_at : existing?.opened_at;
  const openedAt = isBlank(openedAtRaw) ? null : parseDateTimeInput(String(openedAtRaw), ctx.timezone);
  if (isCreate && !openedAt) validationError('Please enter the date and time the trade was opened.');
  if (!isBlank(openedAtRaw) && !openedAt) validationError('The opened date/time is not valid.');
  let closedAt = has(body, 'closed_at')
    ? (isBlank(body.closed_at) ? null : parseDateTimeInput(String(body.closed_at), ctx.timezone))
    : existing?.closed_at ?? null;
  if (has(body, 'closed_at') && !isBlank(body.closed_at) && !closedAt) {
    validationError('The closed date/time is not valid.');
  }
  if (status === 'closed' && !closedAt) closedAt = openedAt;
  if (status !== 'closed' && isCreate) closedAt = closedAt || null;

  const symbol = await resolveSymbol(ctx,
    body?.instrument ?? existing?.instrument,
    has(body, 'symbol_id') ? body.symbol_id : existing?.symbol_id);
  const instrument = cleanText(body?.instrument ?? existing?.instrument ?? symbol?.name,
    { label: 'Instrument', max: 64, required: true }).toUpperCase();

  const values = {
    trading_account_id: accountId,
    symbol_id: symbol?.id || null,
    instrument,
    direction,
    order_type: orderType,
    status,
    entry_price: tradePrice(body, 'entry_price', 'Entry price', existing?.entry_price),
    exit_price: tradePrice(body, 'exit_price', 'Exit price', existing?.exit_price ?? null),
    stop_loss: tradePrice(body, 'stop_loss', 'Stop loss', existing?.stop_loss ?? null),
    take_profit: tradePrice(body, 'take_profit', 'Take profit', existing?.take_profit ?? null),
    lot_size: has(body, 'lot_size') && !isBlank(body.lot_size)
      ? cleanNumber(body.lot_size, { label: 'Lot size', required: true, max: 1e6 })
      : existing?.lot_size ?? 0.01,
    risk_amount: has(body, 'risk_amount')
      ? (isBlank(body.risk_amount) ? null
        : cleanNumber(body.risk_amount, { label: 'Risk amount', min: 0 }))
      : existing?.risk_amount ?? null,
    risk_percent: has(body, 'risk_percent')
      ? (isBlank(body.risk_percent) ? null
        : cleanNumber(body.risk_percent, { label: 'Risk percent', min: 0 }))
      : existing?.risk_percent ?? null,
    // Sent and stored without commission and swap.
    gross_profit_loss: has(body, 'profit_loss')
      ? (isBlank(body.profit_loss) ? null : cleanNumber(body.profit_loss, { label: 'Profit/loss' }))
      : existing?.gross_profit_loss ?? null,
    open_profit_loss: has(body, 'open_profit_loss')
      ? (isBlank(body.open_profit_loss) ? null
        : cleanNumber(body.open_profit_loss, { label: 'Open profit/loss' }))
      : existing?.open_profit_loss ?? null,
    mae: has(body, 'mae') ? (isBlank(body.mae) ? null : cleanNumber(body.mae, { label: 'MAE' }))
      : existing?.mae ?? null,
    mfe: has(body, 'mfe') ? (isBlank(body.mfe) ? null : cleanNumber(body.mfe, { label: 'MFE' }))
      : existing?.mfe ?? null,
    commission: has(body, 'commission')
      ? (isBlank(body.commission) ? null : cleanNumber(body.commission, { label: 'Commission' }))
      : existing?.commission ?? null,
    swap: has(body, 'swap') ? (isBlank(body.swap) ? null : cleanNumber(body.swap, { label: 'Swap' }))
      : existing?.swap ?? null,
    currency: has(body, 'currency') && !isBlank(body.currency)
      ? cleanCurrency(body.currency) : existing?.currency || account?.currency || 'USD',
    strategy: has(body, 'strategy') ? cleanText(body.strategy, { max: 255 }) : existing?.strategy || '',
    session: has(body, 'session') && !isBlank(body.session)
      ? cleanEnum(body.session, SESSION_LABELS, { label: 'Session' })
      : existing?.session || 'Other',
    close_session: has(body, 'close_session')
      ? (isBlank(body.close_session) ? null
        : cleanEnum(body.close_session, SESSION_LABELS, { label: 'Close session' }))
      : existing?.close_session ?? null,
    risk_auto: has(body, 'risk_auto') ? truthy(body.risk_auto) : existing?.risk_auto ?? true,
    session_auto: has(body, 'session_auto') ? truthy(body.session_auto) : existing?.session_auto ?? true,
    opened_at: openedAt,
    closed_at: closedAt,
    notes: has(body, 'notes') ? cleanText(body.notes, { max: 20000 }) : existing?.notes || '',
    emotions: has(body, 'emotions') ? cleanText(body.emotions, { max: 500 }) : existing?.emotions || '',
    result: has(body, 'result')
      ? (isBlank(body.result) ? null
        : cleanEnum(body.result, ['win', 'loss', 'break_even', 'cancel'], { label: 'Result' }))
      : existing?.result ?? null,
    close_reason: has(body, 'close_reason')
      ? (isBlank(body.close_reason) ? null
        : cleanEnum(body.close_reason, ['take_profit', 'stop_loss', 'manual_close'],
          { label: 'Close reason' }))
      : existing?.close_reason ?? null,
  };
  values.profit_loss = netProfitLoss(values.gross_profit_loss, values.commission, values.swap);
  if (values.entry_price === null || values.entry_price === undefined) {
    validationError('Please enter the entry price.');
  }
  if (values.lot_size <= 0) validationError('Lot size must be greater than zero.');
  if (status === 'cancelled') values.result = values.result || 'cancel';
  if (status === 'pending' || status === 'open') values.result = has(body, 'result') ? values.result : null;
  validateTradeState(values);
  // Manual risk wins over automation when explicitly sent.
  const riskExplicit = has(body, 'risk_amount') && !isBlank(body.risk_amount);
  if (!riskExplicit) await applyTradeAutomation(ctx, values, symbol, existing);
  else if (values.session_auto) {
    values.session = values.opened_at ? sessionLabelAt(new Date(values.opened_at)) : values.session;
    values.close_session = values.closed_at ? sessionLabelAt(new Date(values.closed_at)) : null;
  }
  if (has(body, 'stop_loss') && isBlank(body.stop_loss) && !has(body, 'risk_amount')
    && values.risk_auto) {
    values.risk_amount = null;
  }
  return values;
}
function tradeDbValues(values) {
  return {
    trading_account_id: values.trading_account_id,
    symbol_id: values.symbol_id,
    instrument: values.instrument,
    direction: values.direction,
    order_type: values.order_type,
    status: values.status,
    result: values.result,
    close_reason: values.close_reason,
    entry_price: values.entry_price,
    exit_price: values.exit_price,
    stop_loss: values.stop_loss,
    take_profit: values.take_profit,
    lot_size: values.lot_size,
    risk_amount: values.risk_amount,
    risk_percent: values.risk_percent,
    pnl: values.gross_profit_loss,
    open_pnl: values.open_profit_loss,
    mae: values.mae,
    mfe: values.mfe,
    commission: values.commission,
    swap: values.swap,
    currency: values.currency,
    strategy: values.strategy,
    session: values.session,
    close_session: values.close_session,
    risk_auto: values.risk_auto,
    session_auto: values.session_auto,
    opened_at: values.opened_at,
    closed_at: values.closed_at,
    notes: values.notes,
    emotions: values.emotions,
    source: 'manual',
  };
}
/** v14.8.0: only trades of a period (closing day, else opening day). */
function tradesInRange(trades, query) {
  const start = cleanDate(query.get('start'));
  const end = cleanDate(query.get('end'));
  if (!start && !end) return trades;
  return trades.filter((trade) => {
    const date = tradeEffectiveDate(trade);
    return date && (!start || date >= start) && (!end || date <= end);
  });
}
async function tradesList(ctx, query) {
  const { limit, offset } = parseLimitOffset(query);
  let rows = tradesInRange(await loadTrades(ctx), query);
  const status = query.get('status');
  if (status) {
    const normalized = status === 'planned' ? 'pending' : status;
    if (!TRADE_STATUSES.includes(normalized)) validationError('Invalid trade status filter.');
    rows = rows.filter((t) => tradeStatus(t) === normalized);
  }
  const orderType = query.get('order_type');
  if (orderType) {
    if (!ORDER_TYPES.includes(orderType)) validationError('Invalid order type filter.');
    rows = rows.filter((t) => (t.order_type || t.direction) === orderType);
  }
  const accountId = query.get('account_id') || query.get('trading_account_id');
  if (accountId) {
    await getOwned(ctx, 'trading_accounts', accountId);
    rows = rows.filter((t) => sameId(t.trading_account_id, accountId));
  }
  const symbolId = query.get('symbol_id');
  if (symbolId) {
    await getOwned(ctx, 'trading_symbols', symbolId);
    rows = rows.filter((t) => sameId(t.symbol_id, symbolId));
  }
  const result = query.get('result');
  if (result) {
    if (['take_profit', 'stop_loss', 'manual_close'].includes(result)) {
      rows = rows.filter((t) => t.close_reason === result);
    } else if (['win', 'loss', 'break_even', 'cancel'].includes(result)) {
      rows = rows.filter((t) => tradeResult(t) === result);
    } else {
      validationError('Invalid result filter.');
    }
  }
  rows.sort((a, b) => String(b.opened_at || '').localeCompare(String(a.opened_at || ''))
    || byCreated(b, a));
  const fx = await freshFx(ctx);
  return serializeTrades(ctx, rows.slice(offset, offset + limit), fx);
}
/* v14.21.0: the user's own cTrader robot sends trades to ctrader_sync(). */
async function ctraderCall(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error && ['PGRST202', '42883'].includes(error.code)) {
    fail(503, 'The cTrader connection is not set up on the server yet.', 'not_configured');
  }
  if (error) throw error;
  return data ?? null;
}
const ctraderStatus = () => ctraderCall('ctrader_status');
/** Direct connection (v14.22.0): the ctrader-link Edge Function. */
async function ctraderEdge(body) {
  return invokeEdge('ctrader-link', body, {
    headers: { Authorization: `Bearer ${await freshSessionToken()}` },
  });
}
async function ctraderConnect(body) {
  const key = await ctraderCall('ctrader_connect', { p_from: body?.from || null });
  return { code: [SUPABASE_URL, SUPABASE_ANON_KEY, key].join('|'), status: await ctraderStatus() };
}
async function tradeCreate(ctx, body) {
  const values = await tradeValues(ctx, body);
  const row = await insertRow('trades', { user_id: ctx.user.id, ...tradeDbValues(values) });
  const fx = await freshFx(ctx);
  return serializeTrade(mapTrade(row), fx, []);
}
/**
 * Trades from a file (v14.25.0), already read and checked in the
 * preview. Every row passes the same rules as a trade typed by hand;
 * a trade that is already in the journal is left out unless the user
 * ticked it. All or nothing is saved.
 */
const TRADE_IMPORT_MAX = 5000;
async function tradeImport(ctx, body) {
  const rows = Array.isArray(body?.trades) ? body.trades : [];
  if (!rows.length) validationError('There are no trades to import.');
  if (rows.length > TRADE_IMPORT_MAX) validationError(`Please import at most ${TRADE_IMPORT_MAX} trades at once.`);
  const accountId = cleanId(body?.trading_account_id);
  if (!accountId) validationError('Please choose the trading account for these trades.');
  const importAccount = mapTradingAccount(await getOwned(ctx, 'trading_accounts', accountId));
  // One read of symbols and rates for all rows.
  tableCache.clear();
  const shared = { ...ctx, sharedReads: true, importAccount };
  const ready = []; const failed = [];
  for (let index = 0; index < rows.length; index += 1) {
    try {
      ready.push({ index, again: truthy(rows[index]?.allow_duplicate),
        values: await tradeValues(shared, { ...rows[index], trading_account_id: accountId }) });
    } catch (error) {
      if (!error?.status) throw error;
      failed.push({ index, message: describeError(error) });
    }
  }
  const known = (await loadTrades(ctx))
    .filter((t) => !t.trading_account_id || sameId(t.trading_account_id, accountId))
    .map((t) => ({ ...t, status: tradeStatus(t) }));
  const doubled = findDuplicates(ready.map((r) => r.values), known);
  const fresh = ready.filter((r, i) => r.again || !doubled[i]).map((r) => ({
    id: crypto.randomUUID(), user_id: ctx.user.id, ...tradeDbValues(r.values), source: 'import',
  }));
  try {
    await insertRows('trades', fresh);
  } catch (error) {
    await tradeImportUndo(ctx, { ids: fresh.map((row) => row.id) }).catch(() => {});
    throw error;
  }
  return {
    imported: fresh.length, skipped: ready.length - fresh.length, failed,
    ids: fresh.map((row) => row.id),
  };
}
/** Takes back one import: only trades that came from a file. */
async function tradeImportUndo(ctx, body) {
  const ids = (Array.isArray(body?.ids) ? body.ids : []).slice(0, TRADE_IMPORT_MAX).map(String);
  let deleted = 0;
  for (let i = 0; i < ids.length; i += 100) {
    deleted += await deleteRows('trades', (q) => q.eq('user_id', ctx.user.id)
      .eq('source', 'import').in('id', ids.slice(i, i + 100)), { expect: 0 });
  }
  return { deleted };
}
async function tradeGet(ctx, id) {
  const trade = mapTrade(await getOwned(ctx, 'trades', id));
  const fx = await freshFx(ctx);
  const [payload] = await serializeTrades(ctx, [trade], fx);
  return payload;
}
async function tradeUpdate(ctx, id, body) {
  const existing = mapTrade(await getOwned(ctx, 'trades', id));
  const values = await tradeValues(ctx, body, existing);
  const row = await updateRow('trades', id, tradeDbValues(values));
  const fx = await freshFx(ctx);
  const [payload] = await serializeTrades(ctx, [mapTrade(row)], fx);
  return payload;
}
async function tradeDelete(ctx, id) {
  await getOwned(ctx, 'trades', id);
  const attachments = (await ownRows(ctx, 'trade_attachments')).map(mapAttachment)
    .filter((a) => sameId(a.trade_id, id));
  await deleteRows('trades', (q) => q.eq('id', id).eq('user_id', ctx.user.id));
  const paths = attachments.map((a) => a.storage_path).filter(Boolean);
  if (paths.length) {
    await supabase.storage.from('trade-attachments').remove(paths).catch(() => {});
  }
  return { message: 'Trade deleted.', id };
}
async function tradeTransition(ctx, id, body) {
  const existing = mapTrade(await getOwned(ctx, 'trades', id));
  const action = cleanEnum(body?.action, ['activate', 'cancel', 'close', 'reopen'],
    { label: 'Action', fallback: null });
  if (!action) validationError('Please choose a trade action.');
  const status = tradeStatus(existing);
  const merged = { ...existing };
  const nowIso = new Date().toISOString();
  const parseOptional = (value, label) => {
    if (isBlank(value)) return null;
    const parsed = parseDateTimeInput(String(value), ctx.timezone);
    if (!parsed) validationError(`${label} is not valid.`);
    return parsed;
  };
  if (action === 'activate') {
    if (status !== 'pending') validationError('Only a pending trade can be activated.');
    merged.status = 'open';
    if (has(body, 'entry_price')) merged.entry_price = tradePrice(body, 'entry_price', 'Entry price');
    merged.opened_at = parseOptional(body?.opened_at, 'Opened date/time') || nowIso;
    merged.closed_at = null; merged.exit_price = null; merged.gross_profit_loss = null;
    merged.open_profit_loss = has(body, 'open_profit_loss')
      ? (isBlank(body.open_profit_loss) ? null : num(body.open_profit_loss)) : null;
    merged.result = null; merged.close_reason = null;
  } else if (action === 'cancel') {
    if (status !== 'pending') validationError('Only a pending trade can be cancelled.');
    merged.status = 'cancelled';
    merged.closed_at = null; merged.exit_price = null;
    merged.gross_profit_loss = null; merged.open_profit_loss = null;
    merged.result = 'cancel'; merged.close_reason = null; merged.close_session = null;
  } else if (action === 'close') {
    if (status !== 'open') validationError('Only an open trade can be closed.');
    merged.status = 'closed';
    if (has(body, 'profit_loss')) {
      merged.gross_profit_loss = isBlank(body.profit_loss) ? null : num(body.profit_loss);
    }
    if (merged.gross_profit_loss === null) {
      validationError('Please enter the profit/loss to close this trade.');
    }
    for (const [key, label] of [['commission', 'Commission'], ['swap', 'Swap']]) {
      if (has(body, key)) merged[key] = isBlank(body[key]) ? null : cleanNumber(body[key], { label });
    }
    merged.closed_at = parseOptional(body?.closed_at, 'Closed date/time') || nowIso;
    if (has(body, 'exit_price')) merged.exit_price = tradePrice(body, 'exit_price', 'Exit price');
    if (has(body, 'currency') && !isBlank(body.currency)) {
      merged.currency = cleanCurrency(body.currency);
    } else if (merged.trading_account_id) {
      const account = mapTradingAccount(await getOwned(ctx, 'trading_accounts', merged.trading_account_id));
      merged.currency = account.currency || merged.currency;
    }
    merged.open_profit_loss = null;
    if (has(body, 'result')) {
      merged.result = isBlank(body.result) ? null
        : cleanEnum(body.result, ['win', 'loss', 'break_even'], { label: 'Result' });
    }
    if (has(body, 'close_reason')) {
      merged.close_reason = isBlank(body.close_reason) ? null
        : cleanEnum(body.close_reason, ['take_profit', 'stop_loss', 'manual_close'],
          { label: 'Close reason' });
    }
  } else if (action === 'reopen') {
    if (status !== 'closed' && status !== 'cancelled') {
      validationError('Only a closed or cancelled trade can be reopened.');
    }
    merged.status = 'open';
    if (has(body, 'entry_price')) merged.entry_price = tradePrice(body, 'entry_price', 'Entry price');
    if (has(body, 'opened_at')) merged.opened_at = parseOptional(body.opened_at, 'Opened date/time') || merged.opened_at;
    merged.closed_at = null; merged.exit_price = null; merged.gross_profit_loss = null;
    merged.open_profit_loss = has(body, 'open_profit_loss')
      ? (isBlank(body.open_profit_loss) ? null : num(body.open_profit_loss)) : null;
    merged.result = null; merged.close_reason = null; merged.close_session = null;
  }
  if (has(body, 'session') && !merged.session_auto) {
    merged.session = cleanEnum(body.session, SESSION_LABELS, { label: 'Session', fallback: merged.session });
  }
  if (has(body, 'close_session') && !merged.session_auto) {
    merged.close_session = isBlank(body.close_session) ? null
      : cleanEnum(body.close_session, SESSION_LABELS, { label: 'Close session' });
  }
  merged.profit_loss = netProfitLoss(merged.gross_profit_loss, merged.commission, merged.swap);
  validateTradeState(merged);
  const symbol = await resolveSymbol(ctx, merged.instrument, merged.symbol_id);
  if (symbol) merged.symbol_id = symbol.id;
  await applyTradeAutomation(ctx, merged, symbol, existing);
  const row = await updateRow('trades', id, tradeDbValues(merged));
  const fx = await freshFx(ctx);
  const [payload] = await serializeTrades(ctx, [mapTrade(row)], fx);
  return payload;
}
async function tradesAnalyticsRoute(ctx, query) {
  let trades = tradesInRange(await loadTrades(ctx), query);
  const accountId = query.get('account_id') || query.get('trading_account_id');
  if (accountId) {
    await getOwned(ctx, 'trading_accounts', accountId);
    trades = trades.filter((t) => sameId(t.trading_account_id, accountId));
  }
  const fx = await freshFx(ctx);
  return tradeAnalytics(trades, fx, ctx.timezone);
}

/* ---------------- trade attachments ---------------- */

const ATTACHMENT_TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf',
};
function attachmentExtension(filename) {
  const match = /\.([a-z0-9]+)$/i.exec(filename || '');
  return match ? match[1].toLowerCase() : '';
}
async function validateAttachmentFile(file, { allowBmp = false, maxBytes = 15 * 1024 * 1024 } = {}) {
  const extension = attachmentExtension(file.name);
  const allowed = allowBmp ? { ...ATTACHMENT_TYPES, bmp: 'image/bmp' } : ATTACHMENT_TYPES;
  if (!allowed[extension]) {
    fail(415, 'Only PNG, JPG, WebP, GIF and PDF files can be attached to a trade.',
      'unsupported_file_type');
  }
  if (!file.size) validationError('That file is empty.');
  if (file.size > maxBytes) {
    fail(413, `That file is too large. Attachments can be at most ${Math.round(maxBytes / 1024 / 1024)} MB.`,
      'file_too_large');
  }
  const declared = (file.type || '').toLowerCase();
  const generic = ['', 'application/octet-stream', 'binary/octet-stream'];
  if (!generic.includes(declared) && declared !== allowed[extension]
    && !(extension === 'jpg' && declared === 'image/jpg')) {
    fail(415, 'The file type does not match its extension.', 'unsupported_file_type');
  }
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const startsWith = (bytes) => bytes.every((byte, i) => head[i] === byte);
  const magicOk = {
    png: startsWith([0x89, 0x50, 0x4e, 0x47]),
    jpg: startsWith([0xff, 0xd8, 0xff]),
    jpeg: startsWith([0xff, 0xd8, 0xff]),
    gif: startsWith([0x47, 0x49, 0x46, 0x38]),
    webp: startsWith([0x52, 0x49, 0x46, 0x46]) && head[8] === 0x57 && head[9] === 0x45,
    pdf: startsWith([0x25, 0x50, 0x44, 0x46]),
    bmp: startsWith([0x42, 0x4d]),
  }[extension];
  if (!magicOk) {
    fail(415, 'That file does not look like a valid image or PDF.', 'unsupported_file_type');
  }
  return { extension, contentType: allowed[extension] };
}
const cleanFilename = (name) => String(name || 'attachment')
  .split(/[\\/]/).pop().trim().slice(0, 512) || 'attachment';
async function attachmentsList(ctx, tradeId) {
  await getOwned(ctx, 'trades', tradeId);
  const byTrade = await loadAttachmentsByTrade(ctx, [tradeId]);
  return byTrade.get(String(tradeId)) || [];
}
async function attachmentsUpload(ctx, tradeId, formData, onProgress) {
  await getOwned(ctx, 'trades', tradeId);
  const files = [
    ...formData.getAll('files').filter((f) => f && typeof f === 'object' && f.size !== undefined),
    ...formData.getAll('file').filter((f) => f && typeof f === 'object' && f.size !== undefined),
  ];
  if (!files.length) validationError('Please choose a file to upload.');
  let captions = [];
  const captionsRaw = formData.get('captions');
  if (typeof captionsRaw === 'string' && captionsRaw) {
    try { captions = JSON.parse(captionsRaw); } catch { captions = []; }
  }
  const singleCaption = formData.get('caption');
  const existing = (await ownRows(ctx, 'trade_attachments')).map(mapAttachment)
    .filter((a) => sameId(a.trade_id, tradeId));
  if (existing.length + files.length > 20) {
    validationError('A trade can have at most 20 attachments.');
  }
  const totalBytes = existing.reduce((sum, a) => sum + a.size_bytes, 0)
    + files.reduce((sum, f) => sum + f.size, 0);
  if (totalBytes > 100 * 1024 * 1024) {
    fail(413, 'Attachments for one trade can be at most 100 MB in total.', 'file_too_large');
  }
  const validated = [];
  for (const file of files) validated.push(await validateAttachmentFile(file));
  const uploadedPaths = [];
  const inserted = [];
  try {
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      const { extension, contentType } = validated[i];
      const path = `${ctx.user.id}/${tradeId}/${crypto.randomUUID()}.${extension}`;
      const { error } = await supabase.storage.from('trade-attachments')
        .upload(path, file, { contentType, upsert: false });
      if (error) throw mapDbError(error);
      uploadedPaths.push(path);
      const caption = cleanNullableText(captions[i] ?? singleCaption, { max: 1000, label: 'Caption' });
      const row = await insertRow('trade_attachments', {
        user_id: ctx.user.id, trade_id: tradeId, storage_path: path,
        file_name: cleanFilename(file.name), content_type: contentType,
        size_bytes: file.size, caption,
      });
      inserted.push(mapAttachment(row));
      onProgress?.(Math.round(((i + 1) / files.length) * 100));
    }
  } catch (error) {
    if (uploadedPaths.length) {
      await supabase.storage.from('trade-attachments').remove(uploadedPaths).catch(() => {});
    }
    for (const attachment of inserted) {
      await deleteRows('trade_attachments', (q) => q.eq('id', attachment.id)).catch(() => {});
    }
    throw error;
  }
  const signedUrls = await signedAttachmentUrls(inserted);
  const payloads = inserted.map((a) => serializeAttachment(a, signedUrls));
  return payloads.length === 1 ? payloads[0] : { attachments: payloads, items: payloads };
}
async function attachmentUpdate(ctx, tradeId, attachmentId, body) {
  await getOwned(ctx, 'trades', tradeId);
  const existing = mapAttachment(await getOwned(ctx, 'trade_attachments', attachmentId));
  if (!sameId(existing.trade_id, tradeId)) notFound();
  if (!has(body, 'caption')) validationError('Please send a caption.');
  const caption = cleanNullableText(body.caption, { max: 1000, label: 'Caption' });
  const row = await updateRow('trade_attachments', attachmentId, { caption });
  const attachment = mapAttachment(row);
  return serializeAttachment(attachment, await signedAttachmentUrls([attachment]));
}
async function attachmentDelete(ctx, tradeId, attachmentId) {
  await getOwned(ctx, 'trades', tradeId);
  const existing = mapAttachment(await getOwned(ctx, 'trade_attachments', attachmentId));
  if (!sameId(existing.trade_id, tradeId)) notFound();
  await deleteRows('trade_attachments', (q) => q.eq('id', attachmentId).eq('user_id', ctx.user.id));
  if (existing.storage_path) {
    await supabase.storage.from('trade-attachments').remove([existing.storage_path]).catch(() => {});
  }
  return { message: 'Attachment deleted.', id: attachmentId };
}
async function attachmentDownload(ctx, tradeId, attachmentId) {
  await getOwned(ctx, 'trades', tradeId);
  const existing = mapAttachment(await getOwned(ctx, 'trade_attachments', attachmentId));
  if (!sameId(existing.trade_id, tradeId)) notFound();
  const { data, error } = await supabase.storage.from('trade-attachments')
    .download(existing.storage_path);
  if (error || !data) notFound('Attachment file not found.');
  return { blob: data, filename: existing.filename };
}
async function screenshotUpload(ctx, tradeId, formData) {
  await getOwned(ctx, 'trades', tradeId);
  const file = formData.get('file');
  if (!file || typeof file !== 'object') validationError('Please choose a screenshot file.');
  await validateAttachmentFile(file, { allowBmp: true, maxBytes: 5 * 1024 * 1024 });
  if (!file.type?.startsWith('image/') && attachmentExtension(file.name) === 'pdf') {
    fail(415, 'A screenshot must be an image file.', 'unsupported_file_type');
  }
  const existing = (await ownRows(ctx, 'trade_attachments')).map(mapAttachment)
    .filter((a) => sameId(a.trade_id, tradeId) && a.caption === 'Screenshot');
  const fd = new FormData();
  fd.append('file', file);
  fd.append('caption', 'Screenshot');
  await attachmentsUpload(ctx, tradeId, fd);
  for (const old of existing) {
    await attachmentDelete(ctx, tradeId, old.id).catch(() => {});
  }
  return tradeGet(ctx, tradeId);
}
async function screenshotDownload(ctx, tradeId) {
  await getOwned(ctx, 'trades', tradeId);
  const screenshot = (await ownRows(ctx, 'trade_attachments')).map(mapAttachment)
    .filter((a) => sameId(a.trade_id, tradeId) && a.caption === 'Screenshot')
    .sort(byCreated)[0];
  if (!screenshot) notFound('This trade has no screenshot.');
  return attachmentDownload(ctx, tradeId, screenshot.id);
}

/* ---------------- market clock & AI ---------------- */

function marketClockRoute(query) {
  const timezone = query.get('timezone') || 'Europe/Berlin';
  if (!isValidTimeZone(timezone)) validationError('Please choose a valid timezone.');
  return marketClock(timezone);
}

const rateLimitBuckets = new Map();
function checkRateLimit(key, limit, windowMs, message) {
  const now = Date.now();
  const bucket = (rateLimitBuckets.get(key) || []).filter((t) => now - t < windowMs);
  if (bucket.length >= limit) fail(429, message, 'rate_limited');
  bucket.push(now);
  rateLimitBuckets.set(key, bucket);
}

async function aiChat(ctx, body) {
  const message = cleanText(body?.message ?? body?.question,
    { label: 'Message', max: 4000, required: true });
  checkRateLimit(`ai:${ctx.user.id}`, 60, 60 * 60 * 1000,
    'Too many AI requests. Please wait a while and try again.');
  const query = new URLSearchParams({ month: ctx.currentMonth });
  const [summary, trades] = await Promise.all([
    moduleEnabled(ctx, 'finance')
      ? financeSummary(ctx, query)
      : Promise.resolve(null),
    moduleEnabled(ctx, 'trading') ? loadTrades(ctx) : Promise.resolve([]),
  ]);
  const fx = await freshFx(ctx);
  const analytics = tradeAnalytics(trades, fx, ctx.timezone);
  const data = {
    base_currency: ctx.baseCurrency,
    month: ctx.currentMonth,
    income: summary?.income ?? 0,
    expenses: summary?.expenses ?? 0,
    net: summary?.net ?? 0,
    balances_by_currency: summary?.overall_total_balance_by_currency
      || summary?.total_balance_by_currency || {},
    total_balance_base: summary?.overall_total_balance_base
      ?? summary?.total_balance_base ?? null,
    fx_excluded_accounts: summary?.overall_fx_excluded_accounts
      || summary?.fx_excluded_accounts || [],
    accounts_count: summary?.accounts?.length ?? 0,
    budgets_count: summary?.budgets?.length ?? 0,
    closed_trades: analytics.closed_trades,
    open_trades: analytics.open_trades,
    pending_trades: analytics.pending_trades,
    win_rate: analytics.win_rate,
    net_pnl: analytics.net_pnl,
    commission_total: analytics.commission_total,
    swap_total: analytics.swap_total,
    profit_factor: analytics.profit_factor,
    max_drawdown: analytics.max_drawdown,
    average_risk_reward: analytics.average_risk_reward,
    fx_missing_currencies: [...new Set([
      ...(summary?.fx_missing_currencies || []),
      ...analytics.fx_missing_currencies,
    ])].sort(),
    top_categories: (summary?.spending_by_category || []).slice(0, 5)
      .map((row) => ({ name: row.category_name || row.name, amount: row.amount })),
    strategy_pnl: analytics.by_strategy.slice(0, 5)
      .map((row) => ({ name: row.name, net_pnl: row.net_pnl })),
  };
  // Slightly longer than the function's own limit, so its clear
  // reason reaches the page. No offline substitute (v13.21.0).
  const result = await invokeEdge('ai-assistant', {
    summary: buildAiSummary(data), question: message,
  }, { timeoutMs: 95_000 });
  if (!result?.ok || result.mode !== 'ai' || !result.answer) {
    fail(503, 'The AI assistant is not available right now. Please try again later.', 'ai_unavailable');
  }
  return { reply: result.answer, source: 'ai' };
}

/* ---------------- reports ---------------- */

/** Dates of every record an all-time report of this scope covers. */
async function reportRecordDates(ctx, scope) {
  const covers = (module, own) => (scope === own || scope === 'combined') && moduleEnabled(ctx, module);
  const [transactions, trades, work, shopping] = await Promise.all([
    covers('finance', 'finance') ? loadTransactions(ctx) : [],
    covers('trading', 'trading') ? loadTrades(ctx) : [],
    covers('work') ? loadWorkEntries(ctx) : [],
    covers('shopping') ? loadShopping(ctx) : null,
  ]);
  return [
    ...transactions.map((tx) => tx.date),
    ...trades.map(tradeEffectiveDate),
    ...work.map((entry) => entry.date),
    ...(shopping?.lists || []).filter((list) => !isTemplateList(list))
      .map((list) => list.date || list.created_at),
  ];
}
async function buildReport(ctx, params) {
  const scope = params.scope || 'combined';
  if (!['finance', 'trading', 'combined'].includes(scope)) {
    validationError('Scope must be finance, trading or combined.');
  }
  if (scope === 'finance' && !moduleEnabled(ctx, 'finance')) {
    fail(403, 'The finance module is not enabled for your account. Please contact the administrator.', 'module_disabled');
  }
  if (scope === 'trading' && !moduleEnabled(ctx, 'trading')) {
    fail(403, 'The trading module is not enabled for your account. Please contact the administrator.', 'module_disabled');
  }
  let period = resolveReportPeriod(params, ctx.today);
  if (period.error) validationError(period.error);
  const allTime = period.type === 'all';
  if (allTime) period = recordedPeriod(period, await reportRecordDates(ctx, scope), ctx.today);
  // Charts of an all-time report start and end with their own records.
  const chartMonths = (dates) => {
    const { start, end } = recordedPeriod(period, dates, ctx.today);
    return monthRange(start.slice(0, 7), end.slice(0, 7));
  };
  const includeAttachments = truthy(params.include_attachments);
  const fx = await freshFx(ctx);
  const context = await financeContext(ctx);
  const inPeriod = (date) => date >= period.start && date <= period.end;

  let finance = null;
  if ((scope === 'finance' || scope === 'combined') && moduleEnabled(ctx, 'finance')) {
    const [allTransactions, transfers, accounts] = await Promise.all([
      loadTransactions(ctx), loadTransfers(ctx), loadAccounts(ctx),
    ]);
    const rows = allTransactions.filter((tx) => inPeriod(tx.date));
    const totals = financeTotals(rows, context.typesById, context.subtypesById, fx);
    const monthKeys = chartMonths(rows.map((tx) => tx.date));
    const days = reportDays(period);
    const accountPayloads = accounts.map((account) => serializeAccount(
      account, allTransactions, transfers, fx, ctx.today,
    ));
    const { counted } = await tradingMoney(ctx, transfers, fx);
    accountPayloads.push(...counted);
    finance = {
      ...totals,
      transactions_count: rows.length,
      by_category: categoryBreakdown(rows, context, fx),
      spending_by_category: spendingByCategory(rows, context, fx),
      category_spending: spendingByCategory(rows, context, fx),
      breakdowns: financeBreakdowns(rows, context.typesById, context.subtypesById, fx),
      monthly: monthlyFinanceEntries(rows, monthKeys, context.typesById, context.subtypesById, fx),
      // One month (or less): the chart shows each of its days.
      daily: days && dailyFinanceEntries(rows, days, context.typesById, context.subtypesById, fxQuiet(fx)),
      accounts: accountPayloads,
      total_balance_base: r2(accountPayloads.reduce((sum, p) => sum + (p.balance_base ?? 0), 0)),
      fx_excluded_accounts: [...new Set(accountPayloads
        .filter((p) => p.balance_base === null).map((p) => p.currency))],
    };
    finance.by_type = finance.breakdowns.by_type;
    finance.by_subtype = finance.breakdowns.by_subtype;
    finance.by_direction = finance.breakdowns.by_direction;
  }

  let trading = null;
  let periodTrades = [];
  if ((scope === 'trading' || scope === 'combined') && moduleEnabled(ctx, 'trading')) {
    const allTrades = await loadTrades(ctx);
    periodTrades = allTrades.filter((trade) => {
      const date = tradeEffectiveDate(trade);
      return date && inPeriod(date);
    });
    const analytics = tradeAnalytics(periodTrades, fx, ctx.timezone);
    const register = [...periodTrades]
      .sort((a, b) => String(tradeEffectiveDate(a)).localeCompare(String(tradeEffectiveDate(b)))
        || byCreated(a, b))
      .slice(0, 500)
      .map((trade) => {
        const status = tradeStatus(trade);
        const pnlBase = status === 'closed' && trade.profit_loss !== null
          && trade.profit_loss !== undefined
          ? fx.toBaseOrNone(Number(trade.profit_loss), trade.currency,
            tradeEffectiveDate(trade))
          : null;
        return {
          id: trade.id, date: tradeEffectiveDate(trade), instrument: trade.instrument,
          direction: trade.direction, order_type: trade.order_type,
          status, result: tradeResult(trade),
          close_reason: trade.close_reason, entry_price: trade.entry_price,
          exit_price: trade.exit_price, lot_size: trade.lot_size,
          profit_loss: trade.profit_loss, currency: trade.currency,
          profit_loss_base: pnlBase === null ? null : Math.round(pnlBase * 100) / 100,
          fx_missing: status === 'closed' && trade.profit_loss !== null && pnlBase === null,
          strategy: trade.strategy, session: trade.session,
          opened_at: trade.opened_at, closed_at: trade.closed_at,
        };
      });
    const monthKeys = chartMonths(periodTrades.map(tradeEffectiveDate));
    const monthly = monthKeys.map((month) => {
      const rows = periodTrades.filter((t) => monthKeyOf(tradeEffectiveDate(t)) === month);
      const closed = rows.filter((t) => tradeStatus(t) === 'closed' && t.profit_loss !== null);
      return {
        month, label: monthLabel(month), trades: rows.length,
        net_pnl: r2(closed.reduce((sum, trade) => {
          const converted = fx.toBaseOrNone(trade.profit_loss, trade.currency, tradeEffectiveDate(trade));
          return sum + (converted ?? 0);
        }, 0)),
      };
    });
    const tradingAccounts = moduleEnabled(ctx, 'trading')
      ? await tradingAccountsList(ctx) : [];
    trading = {
      ...analytics,
      trades: register,
      trades_truncated: periodTrades.length > 500,
      trading_accounts: tradingAccounts,
      monthly,
    };
  }

  let budgets = null;
  let planning = null;
  if (scope === 'combined' && (moduleEnabled(ctx, 'budget') || moduleEnabled(ctx, 'planning'))) {
    const budgetCtx = await budgetContext(ctx);
    if (moduleEnabled(ctx, 'budget')) {
      const payloads = (await ownRows(ctx, 'budgets')).map(mapBudget)
        .filter((b) => !b.archived && (allTime || overlapsPeriod(b, period.start, period.end, ctx.today)))
        .map((budget) => serializeBudget(budget, budgetCtx, fx, ctx.today));
      budgets = {
        items: payloads, budgets: payloads,
        by_kind: totalsByKind(payloads),
        summary: { overall: itemKindTotals(payloads), by_kind: totalsByKind(payloads) },
        adherence: adherenceSummary(payloads,
          (kind) => ['income', 'saving', 'investment', 'debt_repayment'].includes(kind)),
        ...itemKindTotals(payloads),
      };
    }
    if (moduleEnabled(ctx, 'planning')) {
      const payloads = (await ownRows(ctx, 'plans')).map(mapPlan)
        .filter((p) => !p.archived && (allTime || overlapsPeriod(p, period.start, period.end, ctx.today)))
        .map((plan) => serializePlan(plan, budgetCtx, fx, ctx.today));
      planning = {
        items: payloads, plans: payloads,
        by_kind: totalsByKind(payloads),
        summary: { overall: itemKindTotals(payloads), by_kind: totalsByKind(payloads) },
        adherence: adherenceSummary(
          payloads.filter((p) => ['expense', 'monthly', 'yearly'].includes(p.kind)), () => false),
        ...itemKindTotals(payloads),
      };
    }
  }

  let work = null;
  if (scope === 'combined' && moduleEnabled(ctx, 'work')) {
    const [entries, settings] = await Promise.all([loadWorkEntries(ctx), loadWorkSettings(ctx)]);
    work = workReport(entries, settings, period.start, period.end);
  }

  let shopping = null;
  if (scope === 'combined' && moduleEnabled(ctx, 'shopping')) {
    shopping = await shoppingReportSection(ctx, period);
  }

  let attachments = null;
  if (includeAttachments) {
    attachments = [];
    if (trading && periodTrades.length) {
      const tradeIds = new Set(periodTrades.map((t) => String(t.id)));
      const rows = (await ownRows(ctx, 'trade_attachments')).map(mapAttachment)
        .filter((a) => tradeIds.has(String(a.trade_id))
          && (a.content_type?.startsWith('image/')
            || /\.(png|jpe?g|gif|webp|bmp)$/i.test(a.filename || '')))
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))
          || String(a.trade_id).localeCompare(String(b.trade_id))
          || String(a.filename).localeCompare(String(b.filename)))
        .slice(0, 24);
      const tradesById = new Map(periodTrades.map((t) => [String(t.id), t]));
      for (const attachment of rows) {
        let dataUri = null;
        try {
          const { data } = await supabase.storage.from('trade-attachments')
            .download(attachment.storage_path);
          if (data && data.size <= 2 * 1024 * 1024) {
            const bytes = new Uint8Array(await data.arrayBuffer());
            dataUri = `data:${attachment.content_type || 'image/jpeg'};base64,${bytesToBase64(bytes)}`;
          }
        } catch { /* appendix metadata still listed */ }
        const trade = tradesById.get(String(attachment.trade_id));
        attachments.push({
          id: attachment.id, trade_id: attachment.trade_id,
          instrument: trade?.instrument || null,
          date: trade ? tradeEffectiveDate(trade) : null,
          filename: attachment.filename, caption: attachment.caption,
          content_type: attachment.content_type, size_bytes: attachment.size_bytes,
          data_uri: dataUri,
        });
      }
    }
  }

  const now = new Date();
  const generatedParts = zonedParts(now, ctx.timezone);
  return {
    app_version: APP_VERSION,
    scope,
    scope_label: { finance: 'Finance', trading: 'Trading', combined: 'Combined' }[scope],
    period: {
      type: period.type, label: period.label, start: period.start, end: period.end,
      month: period.month || null, year: period.year || null,
    },
    base_currency: ctx.baseCurrency,
    generated_at: isoInTz(now, ctx.timezone),
    generated_at_label: `${String(generatedParts.day).padStart(2, '0')} `
      + `${monthLabel(generatedParts.date.slice(0, 7)).split(' ')[0]} ${generatedParts.year}, `
      + `${generatedParts.time} ${tzAbbreviation(now, ctx.timezone)}`,
    prepared_for: {
      name: ctx.profile.name || '', email: ctx.profile.email,
      base_currency: ctx.baseCurrency,
    },
    generated_for: {
      name: ctx.profile.name || '', email: ctx.profile.email,
      base_currency: ctx.baseCurrency,
    },
    finance, trading, budgets, planning, work, shopping, attachments,
    fx_missing: fx.fxMissing,
    fx_missing_currencies: fx.missingCurrencies,
    fx_excluded: fx.excludedPayload(),
    fx_excluded_transactions: fx.excludedTransactionsPayload(),
  };
}
const reportParamsFromQuery = (query) => ({
  scope: query.get('scope') || undefined,
  period: query.get('period') || undefined,
  month: query.get('month') || undefined,
  year: query.get('year') || undefined,
  start: query.get('start') || undefined,
  end: query.get('end') || undefined,
  include_attachments: query.get('include_attachments') || undefined,
});
async function reportRoute(ctx, query) {
  return buildReport(ctx, reportParamsFromQuery(query));
}
async function imageToJpeg(dataUri) {
  // Browser-only conversion for embedding appendix photos in the PDF.
  if (typeof document === 'undefined' || !dataUri) return null;
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = dataUri;
    });
    const maxDimension = 1200;
    const scale = Math.min(1, maxDimension / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    if (!blob) return null;
    return {
      jpegBytes: new Uint8Array(await blob.arrayBuffer()),
      width: canvas.width, height: canvas.height,
    };
  } catch {
    return null;
  }
}
async function reportPdf(ctx, params) {
  const report = await buildReport(ctx, params);
  const appendix = report.attachments ? [] : null;
  for (const attachment of report.attachments || []) {
    const converted = attachment.data_uri ? await imageToJpeg(attachment.data_uri) : null;
    appendix.push({
      caption: attachment.caption, filename: attachment.filename,
      jpegBytes: converted?.jpegBytes || null,
      width: converted?.width || 0, height: converted?.height || 0,
    });
  }
  await loadPdfFont(report);
  const blob = buildReportPdfBlob(report, appendix);
  return {
    blob,
    filename: `FinJournal-OS-${report.scope_label || 'Combined'}-Report-`
      + `${report.period.start}-to-${report.period.end}.pdf`,
    report,
  };
}
async function reportEmail(ctx, query, body) {
  const allowed = ['scope', 'period', 'month', 'year', 'start', 'end'];
  const extra = Object.keys(body || {}).filter((key) => !allowed.includes(key));
  if (extra.length) {
    validationError(`Unexpected field(s): ${extra.join(', ')}. `
      + 'The report is always sent to your own account email address.');
  }
  checkRateLimit(`report-email:${ctx.user.id}`, 10, 60 * 60 * 1000,
    'Too many report emails. Please wait a while and try again.');
  const params = {
    ...body,
    include_attachments: query.get('include_attachments') || undefined,
  };
  const { blob, filename, report } = await reportPdf(ctx, params);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const appendixNote = params.include_attachments
    ? ' The trade-photo appendix is included.' : '';
  // Inline logo data URI (v13.17.9): report email header needs no
  // binary logo file on the host; clients that block data: images
  // simply show the wordmark beside it.
  const logoUrl = LOGO_REPORT_DATA_URI;
  const { subject, text, html } = buildReportEmail(
    report, ctx.profile.name || '', filename, appendixNote, logoUrl);
  let result;
  try {
    result = await invokeEdge('send-email', {
      kind: 'report', subject, text, html,
      attachment_base64: bytesToBase64(bytes), filename,
    });
  } catch (error) {
    if (error instanceof ApiError && (error.code === 'email_not_configured'
      || error.code === 'not_configured')) {
      fail(503, 'Email is not configured, so the report could not be sent.', 'not_configured');
    }
    if (error instanceof ApiError) throw error;
    fail(502, 'The report email could not be sent. Please try again later.', 'send_failed');
  }
  if (result && result.ok === false) {
    if (result.error === 'email_not_configured') {
      fail(503, result.message || 'Email is not configured, so the report could not be sent.',
        'not_configured');
    }
    fail(502, result.message || 'The report email could not be sent. Please try again later.',
      result.error || 'send_failed');
  }
  return {
    ok: true,
    message: 'Report sent to your email address.',
    sent_to: ctx.profile.email,
  };
}

/* ---------------- admin ---------------- */

async function adminUsers(ctx, query) {
  const { limit, offset } = parseLimitOffset(query, 500, 1000);
  const profiles = await selectAll('profiles');
  profiles.sort(byCreated);
  return profiles.slice(offset, offset + limit).map((profile) => serializeUser(profile));
}
async function adminUserPatch(ctx, id, body) {
  const target = await fetchProfile(id);
  if (!target) notFound();
  const isSelf = sameId(id, ctx.user.id);
  const targetRole = ROLES.includes(target.role) ? target.role : 'user';
  const targetVerified = target.email_verified ?? (target.status !== 'unverified');
  let emailSent = null;
  const forbidden = (message) => fail(403, message, 'forbidden');

  // Validate everything before applying (Edge calls are sequential and
  // the Edge Function enforces the same matrix; these pre-checks only
  // give good errors). Unchanged fields are no-ops, so a form that
  // sends the whole user object does not trip the matrix.
  let statusAction = null;
  let effectiveStatus = target.status;
  if (has(body, 'status') && !isBlank(body.status)) {
    const nextStatus = cleanEnum(body.status,
      ['unverified', 'pending', 'approved', 'blocked', 'rejected'], { label: 'Status' });
    if (nextStatus !== target.status) {
      if (isSelf) validationError('You cannot change your own account status.');
      if (!canManageTarget(ctx.role, targetRole)) {
        forbidden(targetRole === 'owner'
          ? 'The owner account cannot be blocked or changed by anyone.'
          : `A ${ROLE_LABELS[ctx.role]} cannot change the status of a ${ROLE_LABELS[targetRole]} account.`);
      }
      const transitions = {
        unverified: ['blocked', 'rejected'],
        pending: ['approved', 'blocked', 'rejected'],
        approved: ['blocked'],
        blocked: ['approved'],
        rejected: ['approved'],
      };
      if (!(transitions[target.status] || []).includes(nextStatus)) {
        if (target.status === 'unverified' && nextStatus === 'approved') {
          validationError('This user has not verified their email address yet and cannot be approved.');
        }
        validationError(`An account cannot move from ${target.status} to ${nextStatus}.`);
      }
      if (nextStatus === 'blocked' && targetRole === 'admin'
        && target.status === 'approved') {
        const profiles = await selectAll('profiles');
        const approvedAdmins = profiles.filter((x) => x.role === 'admin' && x.status === 'approved');
        const hasOwner = profiles.some((x) => x.role === 'owner' && x.status === 'approved');
        if (approvedAdmins.length <= 1 && !hasOwner) {
          validationError('The only administrator cannot be blocked.');
        }
      }
      effectiveStatus = nextStatus;
      if (nextStatus === 'approved') {
        statusAction = target.status === 'pending' ? 'approve' : 'activate';
      } else if (nextStatus === 'rejected' || target.status !== 'approved') {
        // pending/unverified -> blocked/rejected is a rejection.
        statusAction = 'reject';
      } else {
        statusAction = 'block';
      }
    }
  }
  let roleAction = null;
  if (has(body, 'role') && !isBlank(body.role)) {
    const nextRole = cleanEnum(body.role, ROLES, { label: 'Role' });
    if (nextRole !== targetRole) {
      if (nextRole === 'owner') {
        validationError('Ownership cannot be assigned as a role. '
          + 'Use Transfer ownership instead.');
      }
      if (isSelf) validationError('You cannot change your own role.');
      if (!canSetRole(ctx.role, targetRole, nextRole)) {
        forbidden(targetRole === 'owner'
          ? "The owner's role cannot be changed. Ownership moves only through Transfer ownership."
          : `A ${ROLE_LABELS[ctx.role]} cannot assign the ${ROLE_LABELS[nextRole]} role to a ${ROLE_LABELS[targetRole]} account.`);
      }
      if (nextRole !== 'user'
        && (effectiveStatus !== 'approved' || !targetVerified)) {
        validationError('Only an approved, verified user can be given a '
          + 'staff role (admin, manager or support).');
      }
      if (nextRole !== 'admin' && targetRole === 'admin'
        && target.status === 'approved') {
        const profiles = await selectAll('profiles');
        const admins = profiles.filter((x) => x.role === 'admin' && x.status === 'approved');
        const hasOwner = profiles.some((x) => x.role === 'owner' && x.status === 'approved');
        if (admins.length <= 1 && !hasOwner) {
          validationError('The only administrator cannot be demoted.');
        }
      }
      roleAction = nextRole;
    }
  }
  let modulesUpdate = null;
  if (has(body, 'modules') && body.modules && typeof body.modules === 'object') {
    const current = normalizeModules(target.modules);
    const merged = { ...current };
    for (const key of MODULE_KEYS) {
      const value = key === 'budget' ? (body.modules.budget ?? body.modules.budgets) : body.modules[key];
      if (value !== undefined) merged[key] = Boolean(value);
    }
    merged.budgets = merged.budget;
    if (MODULE_KEYS.some((key) => merged[key] !== current[key])) {
      if (!canSetModules(ctx.role, targetRole)) {
        forbidden(targetRole === 'owner'
          ? "The owner's module access cannot be restricted."
          : isSelf
            ? 'You cannot change your own module access.'
            : 'Module access can only be changed by the owner or an admin, '
              + "and an admin cannot change another admin's modules.");
      }
      modulesUpdate = merged;
    }
  }

  // The Edge Function emails the account notice itself; report its
  // email_sent truthfully instead of sending a second notice.
  if (statusAction) {
    const result = await invokeEdge('admin-actions', { action: statusAction, user_id: id });
    if (emailSent === null) emailSent = result?.email_sent ?? null;
  }
  if (roleAction) {
    const result = await invokeEdge('admin-actions', {
      action: 'set_role', user_id: id, role: roleAction,
    });
    if (emailSent === null) emailSent = result?.email_sent ?? null;
  }
  if (modulesUpdate) {
    await invokeEdge('admin-actions', {
      action: 'set_modules', user_id: id, modules: modulesUpdate,
    });
  }
  const updated = await fetchProfile(id);
  return { ...serializeUser(updated), email_sent: emailSent };
}
async function adminUserDelete(ctx, id, body) {
  if (body?.confirmation !== 'DELETE') {
    validationError('Please type DELETE exactly to confirm deleting this user.');
  }
  if (sameId(id, ctx.user.id)) validationError('You cannot delete your own account here.');
  const target = await fetchProfile(id);
  if (!target) notFound();
  const targetRole = ROLES.includes(target.role) ? target.role : 'user';
  if (!canDeleteTarget(ctx.role, targetRole)) {
    fail(403, targetRole === 'owner'
      ? 'The owner account cannot be deleted.'
      : `A ${ROLE_LABELS[ctx.role]} cannot delete a ${ROLE_LABELS[targetRole]} account.`,
    'forbidden');
  }
  if (targetRole === 'admin' && target.status === 'approved') {
    const profiles = await selectAll('profiles');
    const admins = profiles.filter((x) => x.role === 'admin' && x.status === 'approved');
    const hasOwner = profiles.some((x) => x.role === 'owner' && x.status === 'approved');
    if (admins.length <= 1 && !hasOwner) {
      validationError('The only administrator cannot be deleted.');
    }
  }
  const result = await invokeEdge('admin-actions', {
    action: 'delete_user', user_id: id, confirm: 'DELETE',
  });
  return {
    message: `User ${target.email} and all of their data have been permanently deleted.`,
    deleted_user_id: id,
    warnings: result?.warnings || [],
  };
}

async function adminTransferOwnership(ctx, body) {
  if (!ctx.isOwner) {
    fail(403, 'Only the owner can transfer ownership.', 'forbidden');
  }
  const userId = cleanId(body?.user_id ?? body?.id);
  if (!userId) validationError('Choose the user who will become the new owner.');
  if (sameId(userId, ctx.user.id)) {
    validationError('You are already the owner of this FinJournal OS.');
  }
  const password = cleanPassword(body?.password ?? body?.current_password,
    { label: 'Your current password' });
  const target = await fetchProfile(userId);
  if (!target) notFound();
  const targetVerified = target.email_verified ?? (target.status !== 'unverified');
  if (target.status !== 'approved' || !targetVerified) {
    validationError('The new owner must be an approved, email-verified user.');
  }
  const result = await invokeEdge('admin-actions', {
    action: 'transfer_ownership', user_id: userId, password,
  });
  const updated = await fetchProfile(userId);
  return {
    ...result,
    message: `Ownership has been transferred to ${target.email}. `
      + 'Your account is now an administrator.',
    user: updated ? serializeUser(updated) : null,
  };
}

async function adminAuditLog(ctx, query) {
  const { limit, offset } = parseLimitOffset(query, 100, 500);
  const eventType = query.get('event_type') || query.get('action');
  if (query.get('event_type') && query.get('action')
    && query.get('event_type') !== query.get('action')) {
    validationError('Please filter by only one event type.');
  }
  const grouped = truthy(query.get('grouped'));
  const rows = (await selectAll('audit_log')).reverse();
  rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))
    || String(b.id).localeCompare(String(a.id)));
  const eventTypeCounts = new Map();
  for (const row of rows) {
    eventTypeCounts.set(row.action, (eventTypeCounts.get(row.action) || 0) + 1);
  }
  const filtered = eventType ? rows.filter((row) => row.action === eventType) : rows;
  const serializeEntry = (row, count = 1, range = null) => ({
    id: row.id,
    created_at: row.created_at,
    actor_user_id: row.actor_id || null,
    actor_email: row.actor_email || null,
    action: row.action,
    event_type: row.action,
    details: row.details && typeof row.details === 'object' ? row.details : {},
    count,
    first_at: range?.first || row.created_at,
    last_at: range?.last || row.created_at,
    range_start: range?.first || row.created_at,
    range_end: range?.last || row.created_at,
  });
  let entries;
  let totalGroups = null;
  if (grouped) {
    const groups = [];
    for (const row of filtered) {
      const actorKey = (row.actor_email || row.actor_id || '').toLowerCase();
      const last = groups[groups.length - 1];
      if (last && last.action === row.action && last.actorKey === actorKey) {
        last.rows.push(row);
      } else {
        groups.push({ action: row.action, actorKey, rows: [row] });
      }
    }
    totalGroups = groups.length;
    entries = groups.slice(offset, offset + limit).map((group) => serializeEntry(
      group.rows[0],
      group.rows.length,
      {
        first: group.rows[group.rows.length - 1].created_at,
        last: group.rows[0].created_at,
      },
    ));
  } else {
    entries = filtered.slice(offset, offset + limit).map((row) => serializeEntry(row));
  }
  const total = grouped ? totalGroups : filtered.length;
  const hasMore = offset + entries.length < total;
  return {
    entries, items: entries,
    total, total_entries: filtered.length, total_groups: totalGroups,
    limit, offset, has_more: hasMore,
    next_offset: hasMore ? offset + entries.length : null,
    event_type: eventType || null,
    grouped,
    event_types: [...eventTypeCounts.entries()]
      .map(([action, count]) => ({ action, event_type: action, count }))
      .sort((a, b) => b.count - a.count),
    showing_from: entries.length ? offset + 1 : 0,
    showing_to: offset + entries.length,
  };
}

function emailSettingsUnknownPayload() {
  // Fallback only: the send-email function could not be asked (older
  // deployed version without kind:"status", or it is unreachable).
  // configured:null means UNKNOWN -- the card must not claim
  // "Not configured" or list secrets as missing on this evidence.
  return {
    provider: null,
    configured: null,
    host: null, port: null, user: null, from_address: null, sender_name: null,
    tls: null, ssl: false, timeout: null,
    password_set: null, api_key_set: null,
    missing: [],
    warnings: ['Email status could not be read from the send-email Edge '
      + 'Function. Its secrets (SMTP_* or RESEND_API_KEY + EMAIL_FROM) are '
      + 'set in the Supabase Dashboard under Edge Functions → Secrets. '
      + 'Use “Send test email” to check whether sending works. '
      + 'SMTP must use port 465: Supabase Edge Functions block outbound '
      + 'ports 25 and 587.'],
    hint: null,
  };
}
async function adminEmailSettings() {
  // Ask the function itself: it alone can see the Edge Function
  // secrets, and kind:"status" returns only non-secret facts
  // (configured/provider/from/host/port, booleans for password/key).
  let result;
  try {
    result = await invokeEdge('send-email', { kind: 'status' });
  } catch {
    return emailSettingsUnknownPayload();
  }
  if (!result || result.ok !== true || typeof result.configured !== 'boolean') {
    return emailSettingsUnknownPayload();
  }
  const configured = result.configured;
  return {
    provider: result.provider || null,
    configured,
    host: result.host || null,
    port: result.port ?? null,
    user: null, // never reported by the function (not needed to display)
    from_address: result.from_address || null,
    sender_name: result.sender_name || null,
    tls: result.tls ?? null, ssl: false, timeout: null,
    password_set: result.password_set ?? null,
    api_key_set: result.api_key_set ?? null,
    missing: configured ? [] : (Array.isArray(result.missing) ? result.missing : []),
    warnings: configured ? [] : ['Email is sent by the send-email Edge '
      + 'Function. Set its secrets (SMTP_* or RESEND_API_KEY + EMAIL_FROM) '
      + 'in the Supabase Dashboard under Edge Functions → Secrets. '
      + 'SMTP must use port 465: Supabase Edge Functions block outbound '
      + 'ports 25 and 587.'],
    hint: configured ? null : EMAIL_ERROR_HINTS.not_configured,
  };
}
async function adminEmailTest(ctx) {
  let result;
  try {
    result = await invokeEdge('send-email', { kind: 'test' });
  } catch (error) {
    if (error instanceof ApiError && (error.code === 'email_not_configured'
      || error.code === 'not_configured')) {
      fail(503, 'Email is not configured, so the test email could not be sent.', 'not_configured');
    }
    // Surface the function's sanitized provider detail to the admin.
    const detail = error?.data?.detail;
    if (typeof detail === 'string' && detail.trim()) {
      fail(error.status || 502,
        `The test email could not be sent. Detail: ${detail.trim()}`,
        error.code || 'send_failed');
    }
    throw error;
  }
  if (result && result.ok === false) {
    if (result.error === 'email_not_configured') {
      fail(503, result.message || 'Email is not configured, so the test email could not be sent.',
        'not_configured');
    }
    fail(502, (result.message || 'The test email could not be sent.')
      + (result.detail ? ` Detail: ${result.detail}` : ''),
    result.error || 'send_failed');
  }
  return {
    ok: true,
    message: `Test email sent to ${ctx.profile.email}. Please check your inbox (and spam folder).`,
    sent_to: ctx.profile.email,
    provider: result?.provider || null,
  };
}

async function adminSystem(ctx) {
  const [statsResult, storageResult, sizesResult, profiles] = await Promise.all([
    supabase.rpc('project_stats'),
    supabase.rpc('user_storage_stats'),
    supabase.rpc('user_data_sizes'),
    selectAll('profiles'),
  ]);
  const stats = statsResult.data || {};
  const storageRows = Array.isArray(storageResult.data) ? storageResult.data : [];
  const byStatus = { unverified: 0, pending: 0, approved: 0, blocked: 0, rejected: 0 };
  for (const profile of profiles) {
    if (byStatus[profile.status] !== undefined) byStatus[profile.status] += 1;
  }
  const now = Date.now();
  const online = profiles
    .filter((p) => p.last_seen_at && now - Date.parse(p.last_seen_at) < 5 * 60 * 1000)
    .map((p) => ({
      id: p.id, name: p.name || '', email: p.email, role: p.role,
      last_page: p.current_page || null, last_seen_at: p.last_seen_at,
    }));
  const buckets = stats.storage?.buckets || {};
  const attachmentsBytes = num(buckets['trade-attachments']?.bytes);
  const backupsBytes = num(buckets['personal-backups']?.bytes);
  const backupsCount = num(buckets['personal-backups']?.objects);
  const databaseBytes = num(stats.database_size_bytes);
  // user_storage_stats (v12.5+) returns counts only across the user
  // tables; on an older schema the count fields are absent and stay
  // null rather than a fake 0. v14.5.0: the size of a user's data is
  // measured (user_data_sizes), never a share of the whole database —
  // most of that is the database's own system files.
  const sizes = Array.isArray(sizesResult.data)
    ? new Map(sizesResult.data.map((row) => [row.user_id, num(row.data_bytes)])) : null;
  const userDataBytes = sizes ? [...sizes.values()].reduce((sum, v) => sum + v, 0) : null;
  const lastBackupAt = storageRows.reduce((latest, row) => (
    row.last_backup_at && (!latest || row.last_backup_at > latest)
      ? row.last_backup_at : latest), null);
  const rpcBackupsCount = storageRows.length
    ? storageRows.reduce((sum, row) => sum + num(row.backup_count), 0)
    : backupsCount;
  const storagePayload = storageRows.map((row) => {
    const hasCounts = row.records_count !== undefined && row.records_count !== null;
    const records = hasCounts ? num(row.records_count) : null;
    const dataBytes = sizes ? (sizes.get(row.user_id) ?? 0) : null;
    return {
      id: row.user_id, name: row.name || '', email: row.email,
      attachments_count: num(row.attachment_count),
      attachments_bytes: num(row.attachment_bytes),
      backups_count: num(row.backup_count),
      backups_bytes: num(row.backup_bytes),
      personal_backups_bytes: num(row.backup_bytes),
      last_backup_at: row.last_backup_at || null,
      records,
      trades: hasCounts ? num(row.trades_count) : null,
      transactions: hasCounts ? num(row.transactions_count) : null,
      budgets: hasCounts ? num(row.budgets_count) : null,
      plans: hasCounts ? num(row.plans_count) : null,
      work_entries: hasCounts ? num(row.work_entries_count) : null,
      shopping_lists: row.shopping_lists_count != null
        ? num(row.shopping_lists_count) : null,
      shopping_items: row.shopping_items_count != null
        ? num(row.shopping_items_count) : null,
      data_bytes: dataBytes,
      total_bytes: num(row.total_bytes),
      used_bytes: dataBytes === null ? null : dataBytes + num(row.total_bytes),
    };
  }).sort((a, b) => num(b.used_bytes) - num(a.used_bytes));
  const notes = [
    'Supabase edition: host CPU, memory, disk and uptime belong to the '
      + 'Supabase platform and are not available to the app.',
    'Whole-server backups are managed in the Supabase Dashboard '
      + '(Database → Backups); users keep personal backups in the app.',
  ];
  if (!sizes) notes.push('Sizes per user need the latest database update (upgrade-v14.5.0.sql).');
  if (statsResult.error) notes.push('Project statistics RPC is unavailable; counts may be incomplete.');
  return {
    users_total: profiles.length,
    users_unverified: byStatus.unverified,
    users_pending: byStatus.pending,
    users_approved: byStatus.approved,
    users_blocked: byStatus.blocked,
    users_rejected: byStatus.rejected,
    database: {
      size_bytes: databaseBytes, limit_bytes: null, used_percent: null,
      user_data_bytes: userDataBytes,
      system_bytes: userDataBytes === null || !databaseBytes
        ? null : Math.max(0, databaseBytes - userDataBytes),
      records_total: stats.records_total ?? null,
      tables_count: stats.tables ? Object.keys(stats.tables).length : null,
      largest_table: null, connected: !statsResult.error,
    },
    storage: {
      attachments_bytes: attachmentsBytes,
      attachments_count: num(buckets['trade-attachments']?.objects),
      backups_bytes: backupsBytes, backups_count: rpcBackupsCount,
      last_backup_at: lastBackupAt,
      size_bytes: attachmentsBytes + backupsBytes,
      limit_bytes: null, used_percent: null,
    },
    email_configured: null,
    email_provider: null,
    email_warnings: emailSettingsUnknownPayload().warnings,
    ollama_url_configured: false,
    ollama_model: null,
    project: {
      name: 'FinJournal OS', ref: null, region: null, plan: null,
      status: statsResult.error ? 'unavailable' : 'connected',
      postgres_version: null, app_version: APP_VERSION,
      schema_version: stats.schema_version || null,
    },
    host: {
      hostname: 'Supabase', os: 'Supabase project',
      cpu: { percent: null, cores: null },
      memory: { total_bytes: null, used_bytes: null, percent: null },
      disk: { total_bytes: null, used_bytes: null, percent: null },
      uptime_seconds: null,
    },
    app: {
      version: APP_VERSION,
      database_bytes: databaseBytes,
      uploads_bytes: attachmentsBytes,
      attachments_bytes: attachmentsBytes,
      backups_bytes: backupsBytes,
      total_bytes: databaseBytes + attachmentsBytes + backupsBytes,
      backups_count: rpcBackupsCount,
      last_backup_at: lastBackupAt,
      process: { pid: null, memory_bytes: null, uptime_seconds: null },
    },
    users: {
      total: profiles.length,
      approved: byStatus.approved,
      pending: byStatus.pending,
      blocked: byStatus.blocked,
      unverified: byStatus.unverified,
      rejected: byStatus.rejected,
      online_count: online.length,
      online,
      storage: storagePayload,
    },
    notes,
    generated_at: new Date().toISOString(),
    project_stats: stats,
  };
}

/* Files (v15.1.0): a link to the Owner's own file server. The database
 * decides who gets the address; here it is only passed on. */
async function filesRpc(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error?.code === 'PGRST202') {
    fail(503, 'Files needs the latest database upgrade. Run 0044_v15_1_0_files_link.sql '
      + 'in the Supabase SQL Editor, then reload the app.', 'schema_upgrade_required');
  }
  if (error?.message === 'invalid_url') {
    validationError('Please enter an address that starts with https:// or http://, without a user name or password.');
  }
  if (error?.message === 'user_not_approved') validationError('Only approved users can be switched on.');
  if (error) throw mapDbError(error);
  return data;
}
async function filesLink() {
  const url = await filesRpc('files_link');
  return { url: /^https?:\/\//i.test(url || '') ? url : '' };
}
function adminFiles(ctx) {
  if (!ctx.isOwner) fail(403, 'Only the Owner can manage Files.', 'owner_required');
  return filesRpc('files_settings');
}
async function adminFilesSave(ctx, body) {
  if (!ctx.isOwner) fail(403, 'Only the Owner can manage Files.', 'owner_required');
  if (has(body, 'url')) return filesRpc('set_cubby_url', { p_url: String(body.url ?? '') });
  return filesRpc('set_files_access', { p_user: cleanId(body?.user_id), p_on: truthy(body?.enabled) });
}

/* AI usage (v13.21.0): Owner only, enforced again in the database. */
function requireOwner(ctx) {
  if (!ctx.isOwner) fail(403, 'Only the Owner can see AI usage.', 'owner_required');
}
async function aiUsageRpc(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error?.code === 'PGRST202') {
    fail(503, 'AI usage needs the latest database upgrade. Run upgrade-v13.21.0.sql '
      + 'in the Supabase SQL Editor, then reload the app.', 'schema_upgrade_required');
  }
  if (error) throw mapDbError(error);
  return data;
}
async function adminAiUsage(ctx) {
  requireOwner(ctx);
  return aiUsageRpc('ai_usage_report');
}
async function adminAiCredit(ctx, body) {
  requireOwner(ctx);
  const amount = cleanNumber(String(body?.amount_usd ?? '').trim().replace(',', '.'),
    { label: 'Balance', min: 0, max: 1e6, required: true });
  await aiUsageRpc('set_ai_credit', { p_amount: amount });
  return adminAiUsage(ctx);
}

async function adminBackupsStatus(ctx) {
  const [{ data }, storageResult, profiles] = await Promise.all([
    supabase.rpc('project_stats'),
    supabase.rpc('user_storage_stats'),
    selectAll('profiles').catch(() => []),
  ]);
  const buckets = data?.storage?.buckets || {};
  const storageRows = Array.isArray(storageResult.data) ? storageResult.data : [];
  // Per-user backup counts / last backup come from the RPC rows
  // (personal_backups metadata); bucket objects only size the total.
  // On an older schema without last_backup_at, stay null, not fake.
  const hasBackupMeta = storageRows.some((row) => 'last_backup_at' in row);
  const totalBackups = storageRows.length
    ? storageRows.reduce((sum, row) => sum + num(row.backup_count), 0)
    : num(buckets['personal-backups']?.objects);
  return {
    platform: { plan: null, backups_available: null, retention_days: null, last_backup_at: null },
    personal_backups: {
      total_backups: totalBackups,
      users_with_backups: storageRows.length
        ? storageRows.filter((row) => num(row.backup_count) > 0).length : null,
      total_users: profiles.length || null,
      total_bytes: num(buckets['personal-backups']?.bytes),
      last_backup_at: hasBackupMeta
        ? storageRows.reduce((latest, row) => (
          row.last_backup_at && (!latest || row.last_backup_at > latest)
            ? row.last_backup_at : latest), null)
        : null,
      count: totalBackups,
      bytes: num(buckets['personal-backups']?.bytes),
    },
    message: 'Whole-server backups are not created by the app on the Supabase '
      + 'edition. Use the Supabase Dashboard (Database → Backups) for '
      + 'whole-project backups; each user can create and restore personal '
      + 'backups from Settings → My backup.',
  };
}
const wholeServerBackupUnavailable = () => fail(501,
  'Whole-server backups are not available in the app on the Supabase edition. '
  + 'Use the Supabase Dashboard (Database → Backups) for whole-project backups, '
  + 'or restore a personal backup from Settings → My backup.',
  'not_available_on_supabase');

/* ---------------- personal backups ----------------
 * Archive format identical to the server edition (manifest.json +
 * data.json + attachments/<file> in a .tar.gz, server collection and
 * column names), stored in the `personal-backups` Storage bucket with
 * a `personal_backups` metadata row. Attachment files are included.
 * Restore: validate -> owner check -> password reauth -> safety
 * snapshot -> replace own rows with ID remapping; on failure the
 * safety snapshot data is re-applied (atomic-as-possible: the
 * browser client has no multi-table transaction).
 */

const BACKUP_FORMAT = 'finjournal-personal-backup';
const BACKUP_RETENTION = 10;
const BACKUP_MAX_UPLOAD = 50 * 1024 * 1024;
const BACKUP_FILENAME_RE = /^finjournal-my-backup-\d{8}-\d{6}(-\d+)?\.tar\.gz$/;

// key, table, fk {serverColumn: collection}, renames {server: db}, columns (server names)
const BACKUP_COLLECTIONS = [
  { key: 'transaction_types', table: 'transaction_types', fk: {}, renames: { key: 'system_key' },
    columns: ['name', 'key', 'color', 'icon', 'archived', 'sort_order', 'is_system'] },
  { key: 'subtypes', table: 'subtypes', fk: { type_id: 'transaction_types' }, renames: { key: 'system_key' },
    columns: ['type_id', 'name', 'key', 'color', 'icon', 'archived', 'sort_order', 'is_system', 'default_direction'] },
  { key: 'accounts', table: 'accounts', fk: {}, renames: { type: 'kind' },
    columns: ['name', 'type', 'currency', 'opening_balance', 'archived', 'color', 'icon', 'notes', 'sort_order', 'is_default'] },
  // Before transfers: a transfer can point at a trading account.
  { key: 'trading_accounts', table: 'trading_accounts', fk: {}, renames: {},
    columns: ['broker_name', 'account_number', 'account_type', 'platform', 'server_name', 'currency', 'leverage', 'initial_balance', 'notes', 'is_default', 'archived', 'in_total_balance'] },
  { key: 'goals', table: 'goals', fk: {}, renames: { target_date: 'deadline' },
    columns: ['name', 'target_amount', 'current_amount', 'currency', 'target_date', 'status', 'notes', 'color', 'icon', 'archived'] },
  { key: 'debts', table: 'debts', fk: { account_id: 'accounts' }, renames: {},
    columns: ['name', 'counterparty', 'direction', 'amount', 'paid_amount', 'currency', 'due_date', 'notes', 'account_id', 'start_date', 'record_only', 'opening_transaction_id', 'status'] },
  { key: 'categories', table: 'categories', fk: { subtype_id: 'subtypes', parent_id: 'categories' },
    renames: { type: 'type_key' },
    columns: ['name', 'type', 'subtype_id', 'parent_id', 'color', 'icon', 'archived', 'sort_order'] },
  { key: 'transactions', table: 'transactions',
    fk: { account_id: 'accounts', category_id: 'categories', type_id: 'transaction_types', subtype_id: 'subtypes', goal_id: 'goals', debt_id: 'debts' },
    renames: { date: 'occurred_on', type: 'type_key' },
    columns: ['account_id', 'category_id', 'type_id', 'subtype_id', 'type', 'direction', 'goal_id', 'debt_id', 'debt_event', 'amount', 'currency', 'date', 'description', 'notes'] },
  { key: 'transfers', table: 'transfers',
    fk: { from_account_id: 'accounts', to_account_id: 'accounts', category_id: 'categories',
      from_trading_account_id: 'trading_accounts', to_trading_account_id: 'trading_accounts' },
    renames: { amount: 'from_amount', exchange_rate: 'rate', date: 'occurred_on', notes: 'note' },
    columns: ['from_account_id', 'to_account_id', 'from_trading_account_id', 'to_trading_account_id', 'category_id', 'amount', 'to_amount', 'exchange_rate', 'fee', 'date', 'description', 'notes'] },
  { key: 'budgets', table: 'budgets',
    fk: { category_id: 'categories', type_id: 'transaction_types', subtype_id: 'subtypes', account_id: 'accounts', goal_id: 'goals', debt_id: 'debts' },
    renames: { planned_amount: 'amount', start_date: 'period_start', end_date: 'period_end' },
    columns: ['category_id', 'month', 'planned_amount', 'currency', 'kind', 'name', 'period_type', 'year', 'start_date', 'end_date', 'type_id', 'subtype_id', 'account_id', 'goal_id', 'debt_id', 'archived', 'notes', 'alert_threshold', 'capital_amount', 'max_risk_percent', 'daily_loss_limit', 'weekly_loss_limit'] },
  { key: 'plans', table: 'plans',
    fk: { type_id: 'transaction_types', subtype_id: 'subtypes', category_id: 'categories', account_id: 'accounts' },
    renames: { title: 'name', start_date: 'period_start', end_date: 'period_end' },
    columns: ['kind', 'title', 'period_type', 'month', 'year', 'start_date', 'end_date', 'planned_amount', 'currency', 'type_id', 'subtype_id', 'category_id', 'account_id', 'notes', 'archived'] },
  { key: 'plan_transaction_links', table: 'plan_links',
    fk: { plan_id: 'plans', transaction_id: 'transactions' }, renames: {},
    columns: ['plan_id', 'transaction_id'] },
  { key: 'shopping_types', table: 'shopping_types', fk: {}, renames: {},
    columns: ['name', 'preset_key', 'sort_order'] },
  { key: 'shopping_categories', table: 'shopping_categories',
    fk: { shopping_type_id: 'shopping_types' }, renames: {},
    columns: ['shopping_type_id', 'name', 'preset_key', 'sort_order'] },
  { key: 'shopping_lists', table: 'shopping_lists', fk: {}, renames: {},
    columns: ['name', 'list_date', 'store', 'notes', 'is_template'] },
  { key: 'shopping_items', table: 'shopping_items',
    fk: { list_id: 'shopping_lists', shopping_type_id: 'shopping_types',
      shopping_category_id: 'shopping_categories' }, renames: {},
    columns: ['list_id', 'name', 'quantity', 'unit', 'type', 'subtype', 'category', 'shopping_type_id', 'shopping_category_id', 'note', 'checked', 'checked_at', 'sort_order'] },
  { key: 'trading_cash_movements', table: 'trading_cash_movements',
    fk: { trading_account_id: 'trading_accounts' }, renames: { date: 'occurred_on' },
    columns: ['trading_account_id', 'kind', 'amount', 'date', 'note'] },
  { key: 'trading_symbols', table: 'trading_symbols', fk: {}, renames: {},
    columns: ['name', 'contract_size', 'pip_size', 'pip_value_per_lot', 'digits', 'currency', 'archived', 'sort_order'] },
  { key: 'trades', table: 'trades',
    fk: { trading_account_id: 'trading_accounts', symbol_id: 'trading_symbols' },
    renames: { profit_loss: 'pnl', open_profit_loss: 'open_pnl' },
    columns: ['trading_account_id', 'instrument', 'symbol_id', 'risk_auto', 'session_auto', 'direction', 'order_type', 'entry_price', 'exit_price', 'stop_loss', 'take_profit', 'lot_size', 'risk_amount', 'risk_percent', 'profit_loss', 'open_profit_loss', 'status', 'result', 'close_reason', 'mae', 'mfe', 'currency', 'strategy', 'session', 'close_session', 'opened_at', 'closed_at', 'notes', 'emotions', 'source', 'commission', 'swap'] },
  { key: 'trade_attachments', table: 'trade_attachments', fk: { trade_id: 'trades' },
    renames: { filename: 'file_name', stored_name: 'storage_path' },
    columns: ['trade_id', 'filename', 'stored_name', 'content_type', 'size_bytes', 'caption', 'label'] },
  { key: 'exchange_rates', table: 'exchange_rates', fk: {},
    renames: { currency: 'quote_currency', date: 'rate_date' },
    columns: ['currency', 'base_currency', 'rate', 'date', 'note'] },
  { key: 'work_entries', table: 'work_entries', fk: {},
    renames: { date: 'work_date', entry_type: 'kind', notes: 'note' },
    columns: ['date', 'start_time', 'end_time', 'break_minutes', 'entry_type', 'absence_type', 'shift_name', 'workplace', 'notes', 'paid'] },
  { key: 'work_settings', table: 'work_settings', fk: {},
    renames: { contract_hours_per_week: 'contract_hours_week', contract_hours_per_month: 'contract_hours_month', wage_currency: 'currency' },
    columns: ['contract_hours_per_week', 'contract_hours_per_month', 'daily_overtime_threshold_hours', 'hourly_wage', 'wage_currency'] },
];

function backupRowToServer(collection, row) {
  const inverse = {};
  for (const [server, db] of Object.entries(collection.renames)) inverse[db] = server;
  const out = { id: row.id };
  for (const column of collection.columns) {
    const dbColumn = collection.renames[column] || column;
    let value = row[dbColumn];
    if (collection.key === 'transactions' && column === 'notes') value = row.notes ?? row.note ?? '';
    if (collection.key === 'debts' && column === 'direction' && !value) {
      value = row.kind === 'owed' ? 'owed_to_me' : 'owed_by_me';
    }
    if (collection.key === 'work_entries' && column === 'entry_type') {
      value = normalizeWorkEntryType(value);
    }
    out[column] = value === undefined ? null : value;
  }
  if (row.created_at) out.created_at = row.created_at;
  return out;
}

async function collectBackupData(ctx) {
  const warnings = [];
  const data = {
    profile: {
      full_name: ctx.profile.name || '',
      base_currency: ctx.baseCurrency,
      timezone: ctx.timezone,
      language: normalizeLanguage(ctx.profile.language),
    },
  };
  const files = [];
  for (const collection of BACKUP_COLLECTIONS) {
    const rows = await ownRows(ctx, collection.table);
    rows.sort(byCreated);
    const serialised = [];
    for (const row of rows) {
      const entry = backupRowToServer(collection, row);
      if (collection.key === 'trade_attachments') {
        let archiveName = null;
        if (row.storage_path) {
          const { data: blob, error } = await supabase.storage
            .from('trade-attachments').download(row.storage_path);
          if (!error && blob) {
            const extension = attachmentExtension(row.file_name);
            archiveName = `attachments/att-${row.id}${extension ? `.${extension}` : ''}`;
            files.push({ name: archiveName, bytes: new Uint8Array(await blob.arrayBuffer()) });
          } else {
            warnings.push(`The file for attachment '${row.file_name}' could not be `
              + 'downloaded from storage and is not included in the backup.');
          }
        }
        entry._archive_name = archiveName;
      }
      serialised.push(entry);
    }
    data[collection.key] = serialised;
  }
  const { data: settingsRow } = await supabase.from('user_settings').select('*')
    .eq('user_id', ctx.user.id).maybeSingle();
  data.user_settings = settingsRow?.settings || {};
  data.legacy_screenshots = [];
  return { data, files, warnings };
}
const backupCounts = (data) => {
  const counts = {};
  for (const collection of BACKUP_COLLECTIONS) {
    counts[collection.key] = Array.isArray(data[collection.key]) ? data[collection.key].length : 0;
  }
  counts.legacy_screenshots = Array.isArray(data.legacy_screenshots)
    ? data.legacy_screenshots.length : 0;
  return counts;
};
function backupSummary(row) {
  return {
    filename: row.file_name,
    label: row.label || '',
    created_at: row.created_at,
    size_bytes: num(row.size_bytes),
    counts: row.counts && typeof row.counts === 'object' ? row.counts : {},
    // Null when unknown (legacy/imported row) — never claim the
    // current app version made a backup it may not have made.
    app_version: row.app_version || null,
    source: row.source || 'manual',
    warnings: [],
  };
}
const BACKUP_CORE_COUNTS = ['accounts', 'transactions', 'trades'];
// Present-but-zero core counts beside positive other counts are stale
// placeholders (live old-backup shape), not real contents.
const backupCountsMissing = (counts) => backupCountsNeedEnrichment(counts);
/**
 * Legacy rows may lack counts/app_version metadata, or carry stale
 * zero core counts. Lazily read the archive once (manifest + data.json
 * row counts as ground truth), show real values, and backfill the row
 * so later lists need no download. Best-effort: any failure returns
 * the plain summary. Storage path fallbacks cover older rows whose
 * storage_path lacks the user-id prefix the bucket RLS expects.
 */
async function downloadBackupBlob(ctx, row) {
  const candidates = [...new Set([
    row.storage_path,
    row.file_name ? `${ctx.user.id}/${row.file_name}` : null,
    row.file_name,
  ].filter(Boolean))];
  for (const path of candidates) {
    const { data: blob, error } = await supabase.storage
      .from('personal-backups').download(path);
    if (!error && blob) return blob;
  }
  return null;
}
async function enrichBackupSummary(ctx, row) {
  const countsMissing = backupCountsMissing(row.counts);
  if ((!countsMissing && row.app_version)
    || num(row.size_bytes) > BACKUP_MAX_UPLOAD) {
    return backupSummary(row);
  }
  try {
    const blob = await downloadBackupBlob(ctx, row);
    if (!blob) return backupSummary(row);
    const entries = await parseTarGz(new Uint8Array(await blob.arrayBuffer()),
      { maxMembers: 5000, maxMemberBytes: 200 * 1024 * 1024 });
    const manifestEntry = findArchiveEntry(entries, 'manifest.json');
    if (!manifestEntry) return backupSummary(row);
    const manifest = JSON.parse(bytesToText(manifestEntry.bytes));
    if (!manifest || manifest.format !== BACKUP_FORMAT) return backupSummary(row);
    const updates = {};
    if (countsMissing) {
      // data.json row counts are ground truth and win over both the
      // stored row and the manifest; zeros never overwrite positives.
      let dataCounts = {};
      const dataEntry = findArchiveEntry(entries, 'data.json');
      if (dataEntry) {
        try { dataCounts = dataJsonCounts(JSON.parse(bytesToText(dataEntry.bytes))); }
        catch { /* fall back to manifest counts */ }
      }
      const merged = mergeBackupCounts(manifest.counts, row.counts, dataCounts);
      if (Object.keys(merged).length) updates.counts = merged;
    }
    if (!row.app_version && typeof manifest.app_version === 'string'
      && manifest.app_version) {
      updates.app_version = manifest.app_version;
    }
    if (!Object.keys(updates).length) return backupSummary(row);
    await supabase.from('personal_backups').update(updates)
      .eq('id', row.id).eq('user_id', ctx.user.id);
    return backupSummary({ ...row, ...updates });
  } catch {
    return backupSummary(row);
  }
}
async function pruneBackups(ctx, protectedFilenames = []) {
  const rows = (await ownRows(ctx, 'personal_backups'))
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const excess = rows.slice(BACKUP_RETENTION)
    .filter((row) => !protectedFilenames.includes(row.file_name));
  for (const row of excess) {
    if (row.storage_path) {
      await supabase.storage.from('personal-backups').remove([row.storage_path]).catch(() => {});
    }
    await deleteRows('personal_backups', (q) => q.eq('id', row.id)).catch(() => {});
  }
}
async function createPersonalBackup(ctx, { label = '', source = 'manual', protect = [] } = {}) {
  const cleanLabel = typeof label === 'string' ? label.trim().slice(0, 120) : '';
  if (label !== null && label !== undefined && typeof label !== 'string') {
    validationError('The backup label must be text.');
  }
  const { data, files, warnings } = await collectBackupData(ctx);
  const createdAt = new Date();
  const dataBytes = textToBytes(JSON.stringify(data));
  const counts = backupCounts(data);
  const manifest = {
    format: BACKUP_FORMAT,
    format_version: 1,
    app_version: APP_VERSION,
    created_at: createdAt.toISOString(),
    owner: { email: ctx.profile.email, name: ctx.profile.name || '' },
    label: cleanLabel,
    source,
    counts,
    data_sha256: await sha256Hex(dataBytes),
    warnings,
  };
  const stamp = createdAt.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const existing = await ownRows(ctx, 'personal_backups');
  let highest = 0;
  for (const row of existing) {
    const match = new RegExp(`^finjournal-my-backup-${stamp}(?:-(\\d+))?\\.tar\\.gz$`)
      .exec(row.file_name || '');
    if (match) highest = Math.max(highest, match[1] ? Number(match[1]) : 1);
  }
  const filename = highest
    ? `finjournal-my-backup-${stamp}-${highest + 1}.tar.gz`
    : `finjournal-my-backup-${stamp}.tar.gz`;
  const archive = await buildTarGz([
    { name: 'manifest.json', bytes: textToBytes(JSON.stringify(manifest, null, 2)) },
    { name: 'data.json', bytes: dataBytes },
    ...files,
  ], Math.floor(createdAt.getTime() / 1000));
  // Verify the archive we just built parses back with its
  // checksum intact before storing it: a backup that cannot be
  // restored must fail here, not months later at restore time.
  try {
    const checkEntries = await parseBackupArchiveBytes(archive,
      { maxMembers: 5000, maxMemberBytes: 200 * 1024 * 1024 });
    const checkManifest = findArchiveEntry(checkEntries, 'manifest.json');
    const checkData = findArchiveEntry(checkEntries, 'data.json');
    if (!checkManifest || !checkData
      || (manifest.data_sha256
        && await sha256Hex(checkData.bytes) !== manifest.data_sha256)) {
      throw new Error('roundtrip mismatch');
    }
  } catch {
    fail(500, 'The backup archive could not be verified after creation, '
      + 'so it was not stored. Please try creating the backup again.',
      'backup_create_failed');
  }
  const storagePath = `${ctx.user.id}/${filename}`;
  const { error: uploadError } = await supabase.storage.from('personal-backups')
    .upload(storagePath, new Blob([archive], { type: 'application/gzip' }),
      { contentType: 'application/gzip', upsert: false });
  if (uploadError) throw mapDbError(uploadError);
  let row;
  try {
    // Adaptive PGRST204 retry: this insert is also the restore
    // safety snapshot, and a live personal_backups table missing a
    // newer metadata column (app_version / checksum / counts / ...)
    // must not block the snapshot -- drop that column and retry.
    const payload = {
      user_id: ctx.user.id, file_name: filename, storage_path: storagePath,
      label: cleanLabel, size_bytes: archive.length, counts, source,
      app_version: APP_VERSION, checksum: manifest.data_sha256,
    };
    const inserted = await restoreWrite('personal_backups', payload,
      (current) => supabase.from('personal_backups')
        .insert(current).select('*').single());
    // Keep the summary complete even if a metadata column was dropped.
    row = { ...payload, ...(inserted || {}) };
  } catch (error) {
    await supabase.storage.from('personal-backups').remove([storagePath]).catch(() => {});
    throw error;
  }
  await pruneBackups(ctx, [filename, ...protect]);
  const summary = backupSummary(row);
  if (archive.length > BACKUP_MAX_UPLOAD) {
    summary.warnings = [...warnings,
      'This backup is larger than 50 MB, so it cannot be restored through the '
      + 'upload option. Download and keep it safe, and consider removing large '
      + 'trade attachments before creating the next backup.'];
  } else {
    summary.warnings = warnings;
  }
  return summary;
}

async function parseBackupArchive(bytes, filename) {
  // Content is sniffed (gzip tar / plain tar / zip / wrapped
  // JSON); the filename -- including iOS duplicate suffixes such
  // as "finjournal-my-backup-20261218-165348 2.tar.gz" -- and the
  // MIME type are ignored. Every distinct failure keeps its own
  // specific message instead of one generic "damaged" error.
  const warnings = [];
  let entries;
  try {
    entries = await parseBackupArchiveBytes(bytes, {
      maxMembers: 5000, maxMemberBytes: 200 * 1024 * 1024, warnings,
    });
  } catch (error) {
    if (error instanceof BackupArchiveError) fail(422, error.message, error.code);
    fail(422, 'This backup file could not be read. Please choose the '
      + 'personal backup file created from My backup (.tar.gz), or '
      + 'download the backup again.', 'invalid_backup');
  }
  const byName = new Map(entries.map((entry) => [
    normalizeArchiveEntryName(entry.name), entry.bytes,
  ]));
  const found = [...byName.keys()].filter(Boolean).slice(0, 10).join(', ');
  if (!byName.has('manifest.json')) {
    fail(422, 'This archive does not contain manifest.json, so it is not a '
      + `FinJournal OS personal backup${found ? ` (it contains: ${found})` : ''}. `
      + 'Choose the personal backup file created from My backup (.tar.gz).',
      'backup_missing_manifest');
  }
  if (!byName.has('data.json')) {
    fail(422, 'This archive contains manifest.json but no data.json, so the '
      + 'backup data itself is missing. Choose the full personal backup '
      + 'file created from My backup (.tar.gz).', 'backup_missing_data');
  }
  let manifest;
  try {
    manifest = JSON.parse(bytesToText(byName.get('manifest.json')));
  } catch {
    fail(422, 'This backup is damaged (manifest.json cannot be parsed). '
      + 'Download or copy it again, or choose another backup file.',
      'backup_invalid_manifest');
  }
  let data;
  try {
    data = JSON.parse(bytesToText(byName.get('data.json')));
  } catch {
    fail(422, 'This backup is damaged (data.json cannot be parsed). '
      + 'Download or copy it again, or choose another backup file.',
      'backup_invalid_data');
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)
    || manifest.format !== BACKUP_FORMAT) {
    if (manifest && (manifest.backup_format || manifest.database)) {
      fail(422, 'This looks like a whole-server (administrator) backup, not a personal '
        + 'backup. Personal backups are created from My backup and only '
        + 'contain your own data.', 'whole_server_backup');
    }
    const format = manifest && typeof manifest.format === 'string'
      ? ` (its format is "${manifest.format.slice(0, 60)}")` : '';
    fail(422, `This archive is not a FinJournal OS personal backup${format}. `
      + 'Choose the personal backup file created from My backup (.tar.gz).',
      'backup_unsupported_format');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    fail(422, 'This backup is damaged (data.json does not contain backup records). '
      + 'Choose another backup file.', 'backup_invalid_data');
  }
  if (Number(manifest.format_version) > 1) {
    fail(422, 'This backup was created by a newer version of FinJournal OS '
      + 'and cannot be restored here.', 'backup_newer_version');
  }
  if (Array.isArray(manifest.warnings)) warnings.push(...manifest.warnings);
  if (manifest.data_sha256) {
    const actual = await sha256Hex(byName.get('data.json'));
    if (!actual) {
      warnings.push('The backup checksum could not be verified in this browser.');
    } else if (actual !== String(manifest.data_sha256).trim().toLowerCase()) {
      fail(422, 'This backup file is damaged (its data checksum does not match '
        + 'the manifest). Download or copy it again, or choose another '
        + 'backup file. Nothing was restored.', 'backup_checksum_mismatch');
    }
  }
  const collections = {};
  let totalRows = 0;
  for (const collection of BACKUP_COLLECTIONS) {
    const rows = Array.isArray(data?.[collection.key]) ? data[collection.key] : [];
    collections[collection.key] = rows;
    totalRows += rows.length;
  }
  if (totalRows > 200000) {
    fail(422, 'This backup contains too many records.', 'backup_too_large');
  }
  const counts = backupCounts({ ...collections, legacy_screenshots: data?.legacy_screenshots });
  if (manifest.counts && typeof manifest.counts === 'object'
    && Object.entries(counts).some(([key, value]) => manifest.counts[key] !== undefined
      && manifest.counts[key] !== value)) {
    warnings.push('The record counts in the backup manifest differ from the '
      + 'contents; the counts shown here were recomputed from the file.');
  }
  const attachmentBytes = new Map();
  for (const [name, content] of byName) {
    if (name.startsWith('attachments/')) attachmentBytes.set(name, content);
  }
  const missingAttachments = (collections.trade_attachments || [])
    .filter((row) => row?._archive_name
      && !attachmentBytesFor({ attachmentBytes }, row._archive_name)).length
    + (Array.isArray(data?.legacy_screenshots) ? data.legacy_screenshots : [])
      .filter((row) => row?.archive_name
        && !attachmentBytesFor({ attachmentBytes }, row.archive_name)).length;
  if (missingAttachments) {
    warnings.push(`${missingAttachments} attachment file(s) named in this `
      + 'backup are missing from the archive, so those trade photos will '
      + 'not be restored. The backup records themselves are complete.');
  }
  return {
    filename, size_bytes: bytes.length, manifest, data,
    profile: data?.profile || {}, collections,
    legacy_screenshots: Array.isArray(data?.legacy_screenshots) ? data.legacy_screenshots : [],
    attachmentBytes, counts, warnings,
    owner_email: String(manifest.owner?.email || ''),
  };
}
/**
 * Attachment bytes by the name recorded in data.json, tolerant of
 * "./" prefixes, wrapper folders and backslash paths in either
 * the recorded name or the archive member name.
 */
function attachmentBytesFor(parsed, archiveName) {
  if (!archiveName || !parsed?.attachmentBytes) return null;
  const normalized = normalizeArchiveEntryName(archiveName);
  if (parsed.attachmentBytes.has(normalized)) {
    return parsed.attachmentBytes.get(normalized);
  }
  const base = normalized.split('/').pop();
  if (parsed.attachmentBytes.has(`attachments/${base}`)) {
    return parsed.attachmentBytes.get(`attachments/${base}`);
  }
  for (const [name, content] of parsed.attachmentBytes) {
    if (name.split('/').pop() === base) return content;
  }
  return null;
}
async function loadBackupArchive(ctx, formData) {
  const file = formData?.get('file');
  // Accept any File/Blob the picker handed us, whatever its name
  // (iOS duplicate suffixes, no extension) or MIME type: the
  // content sniffing in parseBackupArchive decides validity.
  if (file && typeof file === 'object'
    && typeof file.arrayBuffer === 'function' && typeof file.size === 'number') {
    if (file.size === 0) {
      fail(422, 'That file is empty (0 bytes), so there is nothing to '
        + 'restore. Download the backup again and choose the new file.',
        'backup_empty');
    }
    if (file.size > BACKUP_MAX_UPLOAD) {
      fail(413, 'This backup file is too large. Personal backups can be at most 50 MB.',
        'file_too_large');
    }
    let bytes;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      fail(422, 'That file could not be read from this device. If it is '
        + 'still downloading or stored in iCloud, wait for it to finish, '
        + 'then choose it again. Nothing was restored.', 'backup_unreadable');
    }
    if (!bytes.length) {
      fail(422, 'That file is empty (0 bytes), so there is nothing to '
        + 'restore. Download the backup again and choose the new file.',
        'backup_empty');
    }
    return parseBackupArchive(bytes,
      cleanFilename(file.name || 'finjournal-my-backup.tar.gz'));
  }
  const filename = typeof formData?.get('filename') === 'string'
    ? formData.get('filename').trim() : '';
  if (!filename) {
    validationError('Please choose one of your stored backups or upload a personal backup file.');
  }
  if (!BACKUP_FILENAME_RE.test(filename)) notFound('Backup not found.');
  const row = (await ownRows(ctx, 'personal_backups'))
    .find((backup) => backup.file_name === filename);
  if (!row) notFound('Backup not found.');
  const blob = await downloadBackupBlob(ctx, row);
  if (!blob) fail(500, 'The backup file could not be read. Please try again.');
  return parseBackupArchive(new Uint8Array(await blob.arrayBuffer()), filename);
}

async function myBackupsList(ctx) {
  const rows = (await ownRows(ctx, 'personal_backups'))
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const backups = await Promise.all(rows.map((row) => enrichBackupSummary(ctx, row)));
  return { backups, retention: BACKUP_RETENTION };
}
async function myBackupCreate(ctx, body) {
  if (body !== null && body !== undefined && typeof body !== 'object') {
    validationError('Please send the backup label as JSON, for example {"label": "Before holiday"}.');
  }
  const backup = await createPersonalBackup(ctx, { label: body?.label ?? '' });
  await audit('personal_backup.created', {
    filename: backup.filename, label: backup.label,
    source: backup.source, counts: backup.counts,
  });
  return { backup };
}
async function myBackupDownload(ctx, filename) {
  if (!BACKUP_FILENAME_RE.test(filename)) notFound('Backup not found.');
  const row = (await ownRows(ctx, 'personal_backups'))
    .find((backup) => backup.file_name === filename);
  if (!row) notFound('Backup not found.');
  const stored = await downloadBackupBlob(ctx, row);
  if (!stored) notFound('Backup not found.');
  await audit('personal_backup.downloaded', { filename });
  // Hand the browser a real gzip file with a gzip MIME type. If
  // storage/the browser already decompressed it, the bytes are a
  // plain tar; saving those under a .tar.gz name is one way the
  // iPhone copy became unreadable, so re-compress before saving.
  try {
    const bytes = new Uint8Array(await stored.arrayBuffer());
    if (looksLikeTar(bytes)) {
      return {
        blob: new Blob([await gzipBytes(bytes)], { type: 'application/gzip' }),
        filename,
      };
    }
    return { blob: new Blob([bytes], { type: 'application/gzip' }), filename };
  } catch {
    return { blob: stored, filename };
  }
}
async function myBackupDelete(ctx, filename) {
  if (!BACKUP_FILENAME_RE.test(filename)) notFound('Backup not found.');
  const row = (await ownRows(ctx, 'personal_backups'))
    .find((backup) => backup.file_name === filename);
  if (!row) notFound('Backup not found.');
  if (row.storage_path) {
    await supabase.storage.from('personal-backups').remove([row.storage_path]).catch(() => {});
  }
  await deleteRows('personal_backups', (q) => q.eq('id', row.id).eq('user_id', ctx.user.id));
  await audit('personal_backup.deleted', { filename });
  return { message: 'Backup deleted.', filename };
}
async function myBackupPreview(ctx, formData) {
  const parsed = await loadBackupArchive(ctx, formData);
  const ownerMatch = parsed.owner_email.trim().toLowerCase()
    === (ctx.profile.email || '').trim().toLowerCase();
  const warnings = [...parsed.warnings];
  if (!ownerMatch) {
    warnings.unshift(`This backup belongs to ${parsed.owner_email}, not to your `
      + 'account, so it cannot be restored here.');
  }
  return {
    preview: {
      filename: parsed.filename,
      created_at: parsed.manifest.created_at || null,
      owner_email: parsed.owner_email,
      owner_name: parsed.manifest.owner?.name || '',
      app_version: parsed.manifest.app_version || '',
      format_version: parsed.manifest.format_version,
      size_bytes: parsed.size_bytes,
      counts: parsed.counts,
      owner_match: ownerMatch,
      warnings: warnings.slice(0, 50),
    },
  };
}

function orderedCategories(rows) {
  const byId = new Map(rows.map((row) => [String(row.id), row]));
  const ordered = [];
  const placed = new Set();
  const visit = (row, depth = 0) => {
    if (placed.has(String(row.id)) || depth > rows.length) return;
    const parent = row.parent_id != null ? byId.get(String(row.parent_id)) : null;
    if (parent) visit(parent, depth + 1);
    if (!placed.has(String(row.id))) {
      placed.add(String(row.id));
      ordered.push(row);
    }
  };
  rows.forEach((row) => visit(row));
  return ordered;
}

/** After a lost connection: did the restore transaction commit? */
async function restoredRowsPresent(ctx, prepared) {
  const [table, rows] = Object.entries(prepared)
    .find(([name, list]) => name !== 'work_settings' && list.length) || [];
  if (!table) return false;
  try { return Boolean(await getOwnedOrNull(ctx, table, rows[0].id)); } catch { return false; }
}
/** Older-schema restore writes (not one transaction, see above). */
async function writeRestoreStepByStep(ctx, {
  prepared, debtOpenings, profileUpdates, userSettings,
}) {
  // Null self/circular references first. Adaptive PGRST204 retry:
  // if that column is absent live there is nothing to null, so the
  // update drops it and becomes a no-op instead of failing.
  await restoreWrite('categories', { parent_id: null },
    (current) => supabase.from('categories').update(current)
      .eq('user_id', ctx.user.id));
  await restoreWrite('debts', { opening_transaction_id: null },
    (current) => supabase.from('debts').update(current)
      .eq('user_id', ctx.user.id));
  for (const collection of [...BACKUP_COLLECTIONS].reverse()) {
    if (collection.key === 'work_settings') continue;
    await deleteRows(collection.table, (q) => q.eq('user_id', ctx.user.id), { expect: 0 });
  }
  for (const collection of BACKUP_COLLECTIONS) {
    const rows = prepared[collection.table] || [];
    if (collection.key === 'work_settings') {
      if (rows[0]) {
        await restoreWrite('work_settings', rows[0],
          (current) => supabase.from('work_settings')
            .upsert(current, { onConflict: 'user_id' }));
      }
      continue;
    }
    await insertRestoreRows(collection.table, rows);
  }
  for (const { id, opening_transaction_id } of debtOpenings) {
    // Adaptive retry (a missing opening_transaction_id column drops
    // to a no-op); still best-effort, as before, for other errors.
    await restoreWrite('debts', { opening_transaction_id },
      (current) => supabase.from('debts').update(current)
        .eq('id', id).eq('user_id', ctx.user.id)).catch(() => {});
  }
  if (Object.keys(profileUpdates).length) {
    await restoreWrite('profiles', profileUpdates,
      (current) => supabase.from('profiles').update(current)
        .eq('id', ctx.user.id).select('*').single());
  }
  if (userSettings) {
    await restoreWrite('user_settings',
      { user_id: ctx.user.id, settings: userSettings },
      (current) => supabase.from('user_settings')
        .upsert(current, { onConflict: 'user_id' }));
  }
}

/** True when the 0034 restore function is not installed yet. */
const restoreRpcMissing = (error) => ['PGRST202', '42883'].includes(error?.code);

/**
 * Replace all of the user's rows with parsed backup collections.
 * Rows are fully prepared (and attachment files uploaded) first;
 * then restore_user_data() swaps everything in ONE database
 * transaction, so a failure leaves the current data untouched.
 * Before upgrade-v13.20.3.sql runs, the older step-by-step writes
 * are used. A thrown error carries `restoreState`: 'unchanged',
 * 'unknown' (connection lost while the database was working) or
 * 'partial' (older step-by-step path).
 */
async function replaceUserData(ctx, parsed) {
  const uploadedPaths = [];
  let restoreState = 'unchanged';
  const oldAttachments = (await ownRows(ctx, 'trade_attachments')).map(mapAttachment);
  const oldPaths = oldAttachments.map((a) => a.storage_path).filter(Boolean);
  try {
    const idMaps = {};
    const restoredCounts = {};
    const prepared = {}; // table -> rows, ready to insert
    for (const collection of BACKUP_COLLECTIONS) {
      let rows = parsed.collections[collection.key] || [];
      if (collection.key === 'categories') rows = orderedCategories(rows);
      const idMap = new Map();
      idMaps[collection.key] = idMap;
      if (collection.key === 'work_settings') {
        const settings = rows[0];
        if (settings) {
          const values = { user_id: ctx.user.id };
          for (const column of collection.columns) {
            values[collection.renames[column] || column] = settings[column] ?? null;
          }
          applyRestoreDefaults('work_settings', values);
          sanitizeRestoreRow('work_settings', values);
          pruneRestoreValues('work_settings', values);
          prepared.work_settings = [values];
        }
        restoredCounts[collection.key] = rows.length;
        continue;
      }
      const inserts = [];
      const naturalKeys = new Map();
      for (const row of rows) {
        const newId = crypto.randomUUID();
        idMap.set(String(row.id), newId);
        const values = { id: newId, user_id: ctx.user.id };
        for (const column of collection.columns) {
          let value = row[column] === undefined ? null : row[column];
          if (collection.key === 'debts' && column === 'opening_transaction_id') value = null;
          if (collection.fk[column] && value !== null) {
            value = idMaps[collection.fk[column]]?.get(String(value)) ?? null;
          }
          values[collection.renames[column] || column] = value;
        }
        if (collection.key === 'debts') {
          values.kind = values.direction === 'owed_to_me' ? 'owed' : 'owe';
        }
        if (collection.key === 'transactions') {
          values.note = values.notes || '';
          values.type_key = normalizeLegacyType(values.type_key) || 'expense';
          if (!values.account_id) {
            fail(422, 'This backup is damaged (a transaction has no account).', 'invalid_backup');
          }
        }
        if (collection.key === 'work_entries') {
          values.kind = normalizeWorkEntryType(values.kind);
        }
        if (collection.key === 'trade_attachments') {
          const archiveName = row._archive_name;
          const bytes = archiveName ? attachmentBytesFor(parsed, archiveName) : null;
          if (!bytes || !values.trade_id) continue; // missing file: skip row, warned earlier
          const extension = attachmentExtension(values.file_name)
            || attachmentExtension(archiveName);
          const path = `${ctx.user.id}/${values.trade_id}/${crypto.randomUUID()}`
            + `${extension ? `.${extension}` : ''}`;
          const { error } = await supabase.storage.from('trade-attachments')
            .upload(path, new Blob([bytes], { type: values.content_type || 'application/octet-stream' }),
              { contentType: values.content_type || 'application/octet-stream', upsert: false });
          if (error) throw mapDbError(error);
          uploadedPaths.push(path);
          values.storage_path = path;
          values.size_bytes = bytes.length;
        }
        applyRestoreDefaults(collection.table, values);
        if (sanitizeRestoreRow(collection.key, values) === null) continue;
        pruneRestoreValues(collection.table, values);
        const naturalKey = restoreNaturalKey(collection.key, values);
        if (naturalKey && naturalKeys.has(naturalKey)) {
          // Duplicate on a natural unique key: keep the first row and
          // point every later reference at it instead of failing.
          idMap.set(String(row.id), naturalKeys.get(naturalKey));
          continue;
        }
        if (naturalKey) naturalKeys.set(naturalKey, newId);
        inserts.push(values);
      }
      // Legacy screenshots become Screenshot attachments on their trade.
      // They ride in the same inserts batch below, so the adaptive
      // PGRST204 insert covers legacy attachment payloads too.
      if (collection.key === 'trade_attachments') {
        for (const legacy of parsed.legacy_screenshots) {
          const bytes = attachmentBytesFor(parsed, legacy.archive_name);
          const tradeId = idMaps.trades?.get(String(legacy.trade_id));
          if (!bytes || !tradeId) continue;
          const extension = attachmentExtension(legacy.stored_name)
            || attachmentExtension(legacy.archive_name) || 'png';
          const path = `${ctx.user.id}/${tradeId}/${crypto.randomUUID()}.${extension}`;
          const contentType = ATTACHMENT_TYPES[extension] || 'image/png';
          const { error } = await supabase.storage.from('trade-attachments')
            .upload(path, new Blob([bytes], { type: contentType }),
              { contentType, upsert: false });
          if (error) throw mapDbError(error);
          uploadedPaths.push(path);
          inserts.push({
            id: crypto.randomUUID(), user_id: ctx.user.id, trade_id: tradeId,
            storage_path: path, file_name: cleanFilename(legacy.stored_name || `screenshot.${extension}`),
            content_type: contentType, size_bytes: Math.min(bytes.length, 15728640), caption: 'Screenshot',
          });
        }
      }
      prepared[collection.table] = inserts;
      restoredCounts[collection.key] = inserts.length;
    }
    restoredCounts.legacy_screenshots = parsed.legacy_screenshots.length;
    // Debt opening links from debt_event='opening'. The pointer is
    // the INITIAL opening only — applied "Add more" increases are
    // history entries, never the opening (v13.11.1).
    const debtOpenings = [...new Map((prepared.transactions || [])
      .filter((row) => row.debt_event === 'opening' && row.debt_id
        && !isDebtIncreaseTx(mapTransaction(row)))
      .map((row) => [row.debt_id, { id: row.debt_id, opening_transaction_id: row.id }]))
      .values()];
    // Profile settings only; role/status/modules/credentials untouched.
    const profileUpdates = {};
    if (typeof parsed.profile.full_name === 'string') profileUpdates.name = parsed.profile.full_name;
    if (SUPPORTED_CURRENCIES.includes(parsed.profile.base_currency)) {
      profileUpdates.base_currency = parsed.profile.base_currency;
    }
    if (isValidTimeZone(parsed.profile.timezone)) profileUpdates.timezone = parsed.profile.timezone;
    if (normalizeLanguage(parsed.profile.language)) {
      profileUpdates.language = normalizeLanguage(parsed.profile.language);
    }
    const userSettings = parsed.data?.user_settings
      && typeof parsed.data.user_settings === 'object' ? parsed.data.user_settings : null;

    restoreState = 'unknown';
    const { error: rpcError } = await supabase.rpc('restore_user_data', {
      p_tables: prepared,
      p_debt_openings: debtOpenings,
      p_profile: profileUpdates,
      p_user_settings: userSettings,
    });
    if (restoreRpcMissing(rpcError)) {
      restoreState = 'partial';
      await writeRestoreStepByStep(ctx, {
        prepared, debtOpenings, profileUpdates, userSettings,
      });
    } else if (rpcError) {
      // A database error code means Postgres rolled everything back.
      // No code (network/gateway failure): the swap may have
      // finished, so look for a restored row before judging.
      if (rpcError.code) {
        restoreState = 'unchanged';
        throw mapDbError(rpcError);
      }
      if (!(await restoredRowsPresent(ctx, prepared))) throw mapDbError(rpcError);
    }
    restoreState = 'done';
    // Shopping hierarchy (v13.17.9): a pre-hierarchy backup carries
    // no shopping_types, so seed the presets and file its items
    // from their legacy type/subtype/category text; a current
    // backup restores its hierarchy above and this only links any
    // item that arrived unlinked with legacy text.
    // The data itself is already saved, so a failure here must not
    // report the whole restore as failed.
    restoredCounts.shopping_items_linked = await linkLegacyShoppingItems(ctx)
      .catch(() => 0);
    // Remove old attachment files only after the new data is in place.
    const stalePaths = oldPaths.filter((path) => !uploadedPaths.includes(path));
    if (stalePaths.length) {
      await supabase.storage.from('trade-attachments').remove(stalePaths).catch(() => {});
    }
    return restoredCounts;
  } catch (error) {
    // Unknown outcome: the new rows may be live and need these files.
    if (uploadedPaths.length && restoreState !== 'unknown') {
      await supabase.storage.from('trade-attachments').remove(uploadedPaths).catch(() => {});
    }
    if (error && typeof error === 'object') error.restoreState = restoreState;
    throw error;
  }
}

async function myBackupRestore(ctx, formData, onProgress) {
  const confirmation = formData?.get('confirmation');
  if (confirmation !== 'RESTORE') {
    validationError('Please type RESTORE exactly to confirm that you want to '
      + 'replace your current data with this backup.');
  }
  const password = formData?.get('password');
  if (typeof password !== 'string' || !password
    || !(await reauthenticate(ctx, password))) {
    fail(403, 'The password you entered is incorrect, so nothing was restored.',
      'invalid_credentials');
  }
  const parsed = await loadBackupArchive(ctx, formData);
  if (parsed.owner_email.trim().toLowerCase() !== (ctx.profile.email || '').trim().toLowerCase()) {
    fail(403, `This backup belongs to ${parsed.owner_email}, not to your account, `
      + 'so it cannot be restored here. Nothing was changed.', 'owner_mismatch');
  }
  onProgress?.(50);
  // Safety snapshot first (also kept in memory for rollback).
  const safetyData = await collectBackupData(ctx);
  const storedFilename = typeof formData.get('filename') === 'string'
    ? formData.get('filename') : null;
  const safety = await createPersonalBackup(ctx, {
    label: `Before restore ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    source: 'auto-before-restore',
    protect: storedFilename ? [storedFilename] : [],
  });
  let restoredCounts;
  try {
    restoredCounts = await replaceUserData(ctx, parsed);
  } catch (error) {
    let state = error?.restoreState || 'partial';
    if (state === 'partial') {
      // Older schema: put the safety snapshot back.
      try {
        await replaceUserData(ctx, {
          collections: Object.fromEntries(BACKUP_COLLECTIONS.map((collection) => [
            collection.key, safetyData.data[collection.key] || [],
          ])),
          legacy_screenshots: [],
          attachmentBytes: new Map(safetyData.files.map((f) => [f.name, f.bytes])),
          profile: safetyData.data.profile,
          data: safetyData.data,
        });
        state = 'unchanged';
      } catch { /* reported truthfully below; the safety backup remains */ }
    }
    if (state === 'unchanged') {
      if (error instanceof ApiError && error.status < 500) throw error;
      fail(500, 'The restore failed, so your current data was not changed. '
        + 'Please try again, or contact the administrator if it keeps happening.');
    }
    if (state === 'unknown') {
      fail(503, 'The connection was lost during the restore, so it is not certain '
        + 'whether it finished. Wait two minutes, reload the app and check your data. '
        + `Your previous data is saved in the backup ${safety.filename}.`, 'restore_unknown');
    }
    fail(500, 'The restore stopped part-way and your previous data could not be put '
      + 'back automatically, so some records may be missing. Do not enter new data. '
      + `Restore the backup ${safety.filename} to get everything back.`, 'restore_partial');
  }
  onProgress?.(100);
  await audit('personal_backup.restored', {
    filename: parsed.filename, safety_backup: safety.filename,
    restored_counts: restoredCounts,
  });
  return {
    message: 'Your backup was restored successfully. Please log in again.',
    restored_counts: restoredCounts,
    safety_backup: { filename: safety.filename, label: safety.label },
    relogin_required: true,
    warnings: parsed.warnings.slice(0, 50),
  };
}

/* ---------------- router ---------------- */

const PUBLIC_AUTH_PATHS = new Set([
  '/auth/login', '/auth/register', '/auth/verify-email',
  '/auth/resend-verification', '/auth/forgot-password', '/auth/reset-password',
]);

function parsePath(path) {
  const text = String(path || '/');
  const [pathname, queryString = ''] = text.split('?');
  let clean = pathname.startsWith('/') ? pathname : `/${pathname}`;
  if (clean.startsWith('/api/')) clean = clean.slice(4);
  if (clean.length > 1 && clean.endsWith('/')) clean = clean.slice(0, -1);
  return { pathname: clean, query: new URLSearchParams(queryString) };
}

async function route(method, pathname, query, body, formData, onProgress) {
  const seg = pathname.split('/').filter(Boolean).map((part) => {
    try { return decodeURIComponent(part); } catch { return part; }
  });
  const is = (...parts) => seg.length === parts.length
    && parts.every((part, i) => part === '*' || part === seg[i]);
  const id = (index) => seg[index];

  // Public / meta
  if (is('health')) return { status: 'ok', version: APP_VERSION };
  if (is('version')) return { version: APP_VERSION, app_version: APP_VERSION };
  if (is('market', 'clock') && method === 'GET') return marketClockRoute(query);

  // Auth
  if (is('auth', 'login') && method === 'POST') return authLogin(body);
  if (is('auth', 'register') && method === 'POST') return authRegister(body);
  if (is('auth', 'verify-email') && method === 'POST') return authVerifyEmail(body);
  if (is('auth', 'resend-verification') && method === 'POST') return authResendVerification(body);
  if (is('auth', 'forgot-password') && method === 'POST') return authForgotPassword(body);
  if (is('auth', 'reset-password') && method === 'POST') return authResetPassword(body);
  if (is('auth', 'logout') && method === 'POST') {
    await clearSession();
    return { message: 'You have been signed out.' };
  }
  if (is('auth', 'me') && method === 'GET') return authMe();
  if (is('auth', 'me') && method === 'DELETE') return authDeleteMe(body);
  if (is('auth', 'me', 'settings') && ['PATCH', 'PUT', 'POST'].includes(method)) return authSettings(body);
  if (is('auth', 'me', 'password') && method === 'POST') return authChangePassword(body);
  if (is('auth', 'heartbeat') && method === 'POST') return authHeartbeat(body);

  if (is('files', 'link') && method === 'GET') return filesLink(await requireContext());

  // Admin (v12.4.0 roles): users + system are staff (owner/admin/
  // manager/support), audit is owner/admin/manager, email settings/
  // test + backups status are owner/admin. PATCH/DELETE enter at
  // staff level and apply the per-target matrix inside, so manager/
  // support get a precise refusal instead of a generic one.
  if (seg[0] === 'admin') {
    if (is('admin', 'users') && method === 'GET') {
      return adminUsers(await requireContext({ staff: true }), query);
    }
    if (is('admin', 'users', '*') && ['PATCH', 'PUT'].includes(method)) {
      return adminUserPatch(await requireContext({ staff: true }), id(2), body);
    }
    if (is('admin', 'users', '*') && method === 'DELETE') {
      return adminUserDelete(await requireContext({ staff: true }), id(2), body);
    }
    if (is('admin', 'transfer-ownership') && method === 'POST') {
      return adminTransferOwnership(await requireContext({ admin: true }), body);
    }
    if (is('admin', 'system') && method === 'GET') {
      return adminSystem(await requireContext({ staff: true }));
    }
    if (is('admin', 'files') && method === 'GET') {
      return adminFiles(await requireContext({ admin: true }));
    }
    if (is('admin', 'files') && method === 'PATCH') {
      return adminFilesSave(await requireContext({ admin: true }), body);
    }
    if (is('admin', 'ai-usage') && method === 'GET') {
      return adminAiUsage(await requireContext({ admin: true }));
    }
    if (is('admin', 'ai-credit') && method === 'POST') {
      return adminAiCredit(await requireContext({ admin: true }), body);
    }
    if (is('admin', 'email-settings') && method === 'GET') {
      await requireContext({ admin: true });
      return adminEmailSettings();
    }
    if (is('admin', 'email-test') && method === 'POST') {
      return adminEmailTest(await requireContext({ admin: true }));
    }
    if (is('admin', 'audit-log') && method === 'GET') {
      return adminAuditLog(await requireContext({ audit: true }), query);
    }
    if (is('admin', 'backups') && method === 'GET') {
      return adminBackupsStatus(await requireContext({ admin: true }));
    }
    if (is('admin', 'backups') && method === 'POST') {
      await requireContext({ admin: true });
      wholeServerBackupUnavailable();
    }
    if (is('admin', 'backups', 'preview-upload') && method === 'POST') {
      await requireContext({ admin: true });
      wholeServerBackupUnavailable();
    }
    if (is('admin', 'backups', 'restore') && method === 'POST') {
      await requireContext({ admin: true });
      wholeServerBackupUnavailable();
    }
    if (is('admin', 'backups', '*', 'preview') && method === 'POST') {
      await requireContext({ admin: true });
      wholeServerBackupUnavailable();
    }
    if (is('admin', 'backups', '*', 'download') && method === 'GET') {
      await requireContext({ admin: true });
      wholeServerBackupUnavailable();
    }
    await requireContext({ staff: true });
    notFound();
  }

  // Personal backups (no module gate: your own data is yours)
  if (seg[0] === 'my-backups') {
    const ctx = await requireContext();
    if (is('my-backups') && method === 'GET') return myBackupsList(ctx);
    if (is('my-backups') && method === 'POST') return myBackupCreate(ctx, body);
    if (is('my-backups', 'preview') && method === 'POST') return myBackupPreview(ctx, formData);
    if (is('my-backups', 'restore') && method === 'POST') return myBackupRestore(ctx, formData, onProgress);
    if (is('my-backups', '*', 'download') && method === 'GET') return myBackupDownload(ctx, id(1));
    if (is('my-backups', '*') && method === 'DELETE') return myBackupDelete(ctx, id(1));
    notFound();
  }

  // Reports & AI
  if (is('reports') && method === 'GET') {
    return reportRoute(await requireContext({ module: 'reports' }), query);
  }
  if (is('reports', 'pdf') && method === 'GET') {
    return reportPdf(await requireContext({ module: 'reports' }), reportParamsFromQuery(query));
  }
  if (is('reports', 'email') && method === 'POST') {
    return reportEmail(await requireContext({ module: 'reports' }), query, body);
  }
  if (seg[0] === 'ctrader') {
    await requireContext({ module: 'trading' });
    if (is('ctrader', 'status') && method === 'GET') return ctraderStatus();
    if (is('ctrader', 'connect') && method === 'POST') return ctraderConnect(body);
    if (is('ctrader', 'connect') && method === 'DELETE') return ctraderCall('ctrader_disconnect');
    if (is('ctrader', 'config') && method === 'GET') return ctraderEdge({ action: 'config' });
    if (is('ctrader', 'link') && method === 'POST') return ctraderEdge({ action: 'link', ...body });
    if (is('ctrader', 'link') && method === 'DELETE') return ctraderCall('ctrader_unlink');
    if (is('ctrader', 'sync') && method === 'POST') return ctraderEdge({ action: 'sync' });
    // An open Trading page: keep looking every 10 seconds for a while.
    if (is('ctrader', 'watch') && method === 'POST') return ctraderEdge({ action: 'watch' });
  }
  if (is('ai', 'chat') && method === 'POST') {
    return aiChat(await requireContext({ module: 'ai' }), body);
  }

  // Exchange rates: any approved user.
  if (seg[0] === 'exchange-rates') {
    const ctx = await requireContext();
    if (is('exchange-rates') && method === 'GET') return ratesList(ctx, query);
    if (is('exchange-rates') && method === 'POST') return rateCreate(ctx, body);
    if (is('exchange-rates', '*') && ['PUT', 'PATCH'].includes(method)) return rateUpdate(ctx, id(1), body);
    if (is('exchange-rates', '*') && method === 'DELETE') return rateDelete(ctx, id(1));
    notFound();
  }

  // Budgets
  if (seg[0] === 'budgets') {
    const ctx = await requireContext({ module: 'budget' });
    if (is('budgets') && method === 'GET') return budgetsList(ctx, query);
    if (is('budgets') && method === 'POST') return budgetCreate(ctx, body);
    if (is('budgets', 'overview') && method === 'GET') return budgetsOverview(ctx, query);
    if (is('budgets', 'copy') && method === 'POST') return budgetsCopy(ctx, body);
    if (is('budgets', '*') && ['PUT', 'PATCH'].includes(method)) return budgetUpdate(ctx, id(1), body);
    if (is('budgets', '*') && method === 'DELETE') return budgetDelete(ctx, id(1));
    notFound();
  }

  // Planning
  if (seg[0] === 'planning') {
    const ctx = await requireContext({ module: 'planning' });
    if (is('planning', 'plans') && method === 'GET') return plansList(ctx, query);
    if (is('planning', 'plans') && method === 'POST') return planCreate(ctx, body);
    if (is('planning', 'plans', 'copy') && method === 'POST') return plansCopy(ctx, body);
    if (is('planning', 'overview') && method === 'GET') return planningOverview(ctx, query);
    if (is('planning', 'plans', '*', 'links') && method === 'GET') return planLinksGet(ctx, id(2));
    if (is('planning', 'plans', '*', 'links') && ['POST', 'PUT', 'PATCH'].includes(method)) {
      return planLinksReplace(ctx, id(2), body);
    }
    if (is('planning', 'plans', '*') && ['PUT', 'PATCH'].includes(method)) return planUpdate(ctx, id(2), body);
    if (is('planning', 'plans', '*') && method === 'DELETE') return planDelete(ctx, id(2));
    notFound();
  }

  // Shopping lists / checklist / templates (v13.5.0)
  if (seg[0] === 'shopping') {
    const ctx = await requireContext({ module: 'shopping' });
    if ((is('shopping') || is('shopping', 'lists')) && method === 'GET') {
      return shoppingListsList(ctx, query);
    }
    if (is('shopping', 'lists') && method === 'POST') return shoppingListCreate(ctx, body);
    if (is('shopping', 'overview') && method === 'GET') return shoppingOverview(ctx);
    if ((is('shopping', 'types') || is('shopping', 'hierarchy')) && method === 'GET') {
      return shoppingHierarchyGet(ctx);
    }
    if (is('shopping', 'types') && method === 'POST') return shoppingTypeCreate(ctx, body);
    if (is('shopping', 'types', 'reorder') && method === 'POST') {
      return shoppingHierarchyReorder(ctx, body, 'types');
    }
    if (is('shopping', 'types', '*') && ['PUT', 'PATCH'].includes(method)) {
      return shoppingTypeUpdate(ctx, id(2), body);
    }
    if (is('shopping', 'types', '*') && method === 'DELETE') {
      return shoppingTypeDelete(ctx, id(2));
    }
    if (is('shopping', 'categories') && method === 'POST') {
      return shoppingCategoryCreate(ctx, body);
    }
    if (is('shopping', 'categories', 'reorder') && method === 'POST') {
      return shoppingHierarchyReorder(ctx, body, 'categories');
    }
    if (is('shopping', 'categories', '*') && ['PUT', 'PATCH'].includes(method)) {
      return shoppingCategoryUpdate(ctx, id(2), body);
    }
    if (is('shopping', 'categories', '*') && method === 'DELETE') {
      return shoppingCategoryDelete(ctx, id(2));
    }
    if (is('shopping', 'lists', '*') && method === 'GET') return shoppingListGet(ctx, id(2));
    if (is('shopping', 'lists', '*') && ['PUT', 'PATCH'].includes(method)) {
      return shoppingListUpdate(ctx, id(2), body);
    }
    if (is('shopping', 'lists', '*') && method === 'DELETE') return shoppingListDelete(ctx, id(2));
    if (is('shopping', 'lists', '*', 'duplicate') && method === 'POST') {
      return shoppingListDuplicate(ctx, id(2), body);
    }
    if (is('shopping', 'lists', '*', 'save-as-template') && method === 'POST') {
      return shoppingSaveAsTemplate(ctx, id(2), body);
    }
    if (is('shopping', 'lists', '*', 'create-from-template') && method === 'POST') {
      return shoppingCreateFromTemplate(ctx, id(2), body);
    }
    if ((is('shopping', 'lists', '*', 'reset')
      || is('shopping', 'lists', '*', 'uncheck-all')) && method === 'POST') {
      return shoppingResetList(ctx, id(2));
    }
    if (is('shopping', 'lists', '*', 'clear-checked') && method === 'POST') {
      return shoppingClearChecked(ctx, id(2));
    }
    if (is('shopping', 'lists', '*', 'items') && method === 'GET') {
      return shoppingItemsList(ctx, id(2));
    }
    if (is('shopping', 'lists', '*', 'items') && method === 'POST') {
      return shoppingItemCreate(ctx, id(2), body);
    }
    if (is('shopping', 'lists', '*', 'items', '*') && ['PUT', 'PATCH'].includes(method)) {
      return shoppingItemUpdate(ctx, id(4), body, id(2));
    }
    if (is('shopping', 'lists', '*', 'items', '*') && method === 'DELETE') {
      return shoppingItemDelete(ctx, id(4), id(2));
    }
    if (is('shopping', 'lists', '*', 'items', '*', 'toggle') && method === 'POST') {
      return shoppingItemToggle(ctx, id(4), body, id(2));
    }
    if (is('shopping', 'items', '*') && ['PUT', 'PATCH'].includes(method)) {
      return shoppingItemUpdate(ctx, id(2), body);
    }
    if (is('shopping', 'items', '*') && method === 'DELETE') {
      return shoppingItemDelete(ctx, id(2));
    }
    if (is('shopping', 'items', '*', 'toggle') && method === 'POST') {
      return shoppingItemToggle(ctx, id(2), body);
    }
    notFound();
  }

  // Work hours
  if (seg[0] === 'work') {
    const ctx = await requireContext({ module: 'work' });
    if (is('work', 'settings') && method === 'GET') return workSettingsGet(ctx);
    if (is('work', 'settings') && ['PUT', 'PATCH', 'POST'].includes(method)) return workSettingsUpdate(ctx, body);
    if (is('work', 'entries') && method === 'GET') return workEntriesList(ctx, query);
    if (is('work', 'entries') && method === 'POST') return workEntryCreate(ctx, body);
    if (is('work', 'entries', '*') && ['PUT', 'PATCH'].includes(method)) return workEntryUpdate(ctx, id(2), body);
    if (is('work', 'entries', '*') && method === 'DELETE') return workEntryDelete(ctx, id(2));
    if (is('work', 'summary') && method === 'GET') return workSummaryRoute(ctx, query);
    if (is('work', 'report') && method === 'GET') return workReportRoute(ctx, query);
    if (is('work', 'report.csv') && method === 'GET') return workReportCsv(ctx, query);
    notFound();
  }

  // Trading accounts / symbols / trades
  if (seg[0] === 'trading-accounts' || seg[0] === 'trading' || seg[0] === 'trades') {
    const ctx = await requireContext({ module: 'trading' });
    if (is('trading-accounts') && method === 'GET') return tradingAccountsList(ctx);
    if (is('trading-accounts') && method === 'POST') return tradingAccountCreate(ctx, body);
    if (is('trading-accounts', '*') && method === 'GET') return tradingAccountGet(ctx, id(1));
    if (is('trading-accounts', '*') && ['PUT', 'PATCH'].includes(method)) return tradingAccountUpdate(ctx, id(1), body);
    if (is('trading-accounts', '*') && method === 'DELETE') return tradingAccountDelete(ctx, id(1));
    if (is('trading-accounts', '*', 'default') && method === 'POST') return tradingAccountDefault(ctx, id(1));
    if (is('trading-accounts', '*', 'movements') && method === 'GET') return movementsList(ctx, id(1));
    if (is('trading-accounts', '*', 'movements') && method === 'POST') return movementCreate(ctx, id(1), body);
    if (is('trading-accounts', '*', 'movements', '*') && ['PUT', 'PATCH'].includes(method)) {
      return movementUpdate(ctx, id(1), id(3), body);
    }
    if (is('trading-accounts', '*', 'movements', '*') && method === 'DELETE') {
      return movementDelete(ctx, id(1), id(3));
    }
    if (is('trading', 'symbols') && method === 'GET') return symbolsList(ctx, query);
    if (is('trading', 'symbols') && method === 'POST') return symbolCreate(ctx, body);
    if (is('trading', 'symbols', 'reorder') && method === 'POST') return symbolsReorder(ctx, body);
    if (is('trading', 'symbols', 'order') && ['PUT', 'POST'].includes(method)) return symbolsReorder(ctx, body);
    if (is('trading', 'symbols', '*') && method === 'GET') {
      return serializeSymbol(mapSymbol(await getOwned(ctx, 'trading_symbols', id(2))));
    }
    if (is('trading', 'symbols', '*') && ['PUT', 'PATCH'].includes(method)) return symbolUpdate(ctx, id(2), body);
    if (is('trading', 'symbols', '*') && method === 'DELETE') return symbolDelete(ctx, id(2));
    if (is('trades', 'analytics') && method === 'GET') return tradesAnalyticsRoute(ctx, query);
    if (is('trades') && method === 'GET') return tradesList(ctx, query);
    if (is('trades') && method === 'POST') return tradeCreate(ctx, body);
    if (is('trades', 'import') && method === 'POST') return tradeImport(ctx, body);
    if (is('trades', 'import', 'undo') && method === 'POST') return tradeImportUndo(ctx, body);
    if (is('trades', '*') && method === 'GET') return tradeGet(ctx, id(1));
    if (is('trades', '*') && ['PUT', 'PATCH'].includes(method)) return tradeUpdate(ctx, id(1), body);
    if (is('trades', '*') && method === 'DELETE') return tradeDelete(ctx, id(1));
    if (is('trades', '*', 'transition') && method === 'POST') return tradeTransition(ctx, id(1), body);
    if (is('trades', '*', 'attachments') && method === 'GET') return attachmentsList(ctx, id(1));
    if (is('trades', '*', 'attachments') && method === 'POST') {
      return attachmentsUpload(ctx, id(1), formData, onProgress);
    }
    if (is('trades', '*', 'attachments', '*') && ['PATCH', 'PUT'].includes(method)) {
      return attachmentUpdate(ctx, id(1), id(3), body);
    }
    if (is('trades', '*', 'attachments', '*') && method === 'DELETE') {
      return attachmentDelete(ctx, id(1), id(3));
    }
    if (is('trades', '*', 'attachments', '*', 'download') && method === 'GET') {
      return attachmentDownload(ctx, id(1), id(3));
    }
    if (is('trades', '*', 'screenshot') && method === 'POST') return screenshotUpload(ctx, id(1), formData);
    if (is('trades', '*', 'screenshot') && method === 'GET') return screenshotDownload(ctx, id(1));
    notFound();
  }

  // Finance
  const financeRoots = ['accounts', 'categories', 'finance', 'transactions',
    'transfers', 'goals', 'debts'];
  if (financeRoots.includes(seg[0])) {
    const ctx = await requireContext({ module: 'finance' });
    if (is('accounts') && method === 'GET') return accountsList(ctx);
    if (is('accounts') && method === 'POST') return accountCreate(ctx, body);
    if (is('accounts', '*') && ['PUT', 'PATCH'].includes(method)) return accountUpdate(ctx, id(1), body);
    if (is('accounts', '*') && method === 'DELETE') return accountDelete(ctx, id(1));
    if (is('categories') && method === 'GET') return categoriesList(ctx, query);
    if (is('categories') && method === 'POST') return categoryCreate(ctx, body);
    if (is('categories', '*') && ['PUT', 'PATCH'].includes(method)) return categoryUpdate(ctx, id(1), body);
    if (is('categories', '*') && method === 'DELETE') return categoryDelete(ctx, id(1));
    if (is('finance', 'types') && method === 'GET') return typesList(ctx, query);
    if (is('finance', 'types') && method === 'POST') return typeCreate(ctx, body);
    if (is('finance', 'types', '*') && ['PUT', 'PATCH'].includes(method)) return typeUpdate(ctx, id(2), body);
    if (is('finance', 'types', '*') && method === 'DELETE') return typeDelete(ctx, id(2));
    if (is('finance', 'subtypes') && method === 'GET') return subtypesList(ctx, query);
    if (is('finance', 'subtypes') && method === 'POST') return subtypeCreate(ctx, body);
    if (is('finance', 'subtypes', '*') && ['PUT', 'PATCH'].includes(method)) return subtypeUpdate(ctx, id(2), body);
    if (is('finance', 'subtypes', '*') && method === 'DELETE') return subtypeDelete(ctx, id(2));
    if (is('finance', 'summary') && method === 'GET') return financeSummary(ctx, query);
    if (is('finance', 'calendar') && method === 'GET') return financeCalendar(ctx, query);
    if (is('finance', 'analytics') && method === 'GET') return financeAnalytics(ctx, query);
    if (is('transactions') && method === 'GET') return transactionsList(ctx, query);
    if (is('transactions') && method === 'POST') return transactionCreate(ctx, body);
    if (is('transactions', 'bulk-delete-preview') && method === 'GET') {
      return transactionsBulkDeletePreview(ctx, query);
    }
    if (is('transactions', 'bulk-delete') && method === 'POST') {
      return transactionsBulkDelete(ctx, body);
    }
    if (is('transactions', '*') && ['PUT', 'PATCH'].includes(method)) return transactionUpdate(ctx, id(1), body);
    if (is('transactions', '*') && method === 'DELETE') return transactionDelete(ctx, id(1));
    if (is('transfers') && method === 'GET') return transfersList(ctx, query);
    if (is('transfers') && method === 'POST') return transferCreate(ctx, body);
    if (is('transfers', '*') && ['PUT', 'PATCH'].includes(method)) return transferUpdate(ctx, id(1), body);
    if (is('transfers', '*') && method === 'DELETE') return transferDelete(ctx, id(1));
    if (is('goals') && method === 'GET') return goalsList(ctx);
    if (is('goals') && method === 'POST') return goalCreate(ctx, body);
    if (is('goals', '*') && ['PUT', 'PATCH'].includes(method)) return goalUpdate(ctx, id(1), body);
    if (is('goals', '*') && method === 'DELETE') return goalDelete(ctx, id(1));
    if (is('debts') && method === 'GET') return debtsList(ctx);
    if (is('debts') && method === 'POST') return debtCreate(ctx, body);
    if (is('debts', '*', 'payments') && method === 'POST') return debtPayment(ctx, id(1), body);
    if (is('debts', '*', 'apply-to-account') && method === 'POST') return debtApplyToAccount(ctx, id(1), body);
    if (is('debts', '*', 'increases') && method === 'POST') return debtIncrease(ctx, id(1), body);
    if (is('debts', '*', 'increases', '*') && ['PUT', 'PATCH'].includes(method)) {
      return debtIncreaseUpdate(ctx, id(1), id(3), body);
    }
    if (is('debts', '*', 'increases', '*') && method === 'DELETE') {
      return debtIncreaseDelete(ctx, id(1), id(3));
    }
    if (is('debts', '*') && ['PUT', 'PATCH'].includes(method)) return debtUpdate(ctx, id(1), body);
    if (is('debts', '*') && method === 'DELETE') return debtDelete(ctx, id(1));
    notFound();
  }

  notFound();
}

/* ---------------- public api surface ---------------- */

function withTimeout(promise, timeoutMs) {
  const limit = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!limit || limit <= 0) return promise;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => reject(new ApiError(504,
        'The request timed out. Please try again.', 'timeout')), limit);
    }),
  ]);
}
function handleUnauthorized(error, pathname, options) {
  if (error?.status === 401 && !options?.skipAuthRedirect
    && !PUBLIC_AUTH_PATHS.has(pathname) && getToken()) {
    forgetCacheUser();
    storage()?.removeItem(TOKEN_KEY);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('finjournal:unauthorized'));
    }
  }
  throw error;
}

export async function api(path, options = {}) {
  const { pathname, query } = parsePath(path);
  const method = String(options.method || 'GET').toUpperCase();
  const isForm = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const cacheable = method === 'GET' && options.cache !== false && isCacheableGet(path);
  const run = () => {
    nextContextShares = cacheable && !options.fresh;
    try {
      return withTimeout(
        route(method, pathname, query, isForm ? null : options.body ?? null,
          isForm ? options.body : null, options.onProgress),
        options.timeoutMs,
      );
    } finally { nextContextShares = false; }
  };
  try {
    if (cacheable) {
      ensureCacheUser();
      const hit = queryCache.lookup(path);
      if (hit.state === 'fresh') return hit.value;
      if (hit.state === 'stale' && !options.fresh) {
        // Instant navigation: serve the shared copy now, revalidate
        // in the background and tell listeners when fresh data lands.
        queryCache.fetchThrough(path, run)
          .then(() => emitCacheEvent('finjournal:cache-updated', { path }))
          .catch(() => { /* stale copy stays; real load surfaces errors */ });
        return hit.value;
      }
      return await queryCache.fetchThrough(path, run);
    }
    const changes = mutationInvalidatesCache(path, method);
    let result;
    try { result = await run(); } finally {
      // Also after an error: part of the change may have been saved.
      if (changes) tableCache.clear(tablesUntouchedBy(path));
    }
    if (changes) {
      // A figure the user just changed must never be shown stale:
      // drop the shared cache; the app re-warms main pages quietly.
      queryCache.clear();
      emitCacheEvent('finjournal:cache-invalidated', { path, method });
    }
    return result;
  } catch (error) {
    return handleUnauthorized(
      error instanceof ApiError ? error : mapDbError(error), pathname, options);
  }
}

export async function apiBlob(path, fallbackFilename, options = {}) {
  const { pathname, query } = parsePath(path);
  try {
    const result = await withTimeout(
      route('GET', pathname, query, null, null), options.timeoutMs ?? 90000);
    if (result && result.blob instanceof Blob) {
      return { blob: result.blob, filename: result.filename || fallbackFilename };
    }
    fail(500, 'The download could not be prepared. Please try again.');
  } catch (error) {
    return handleUnauthorized(
      error instanceof ApiError ? error : mapDbError(error), pathname, options);
  }
}

export async function apiUpload(path, formData, onProgress, options = {}) {
  const { pathname, query } = parsePath(path);
  // Supabase Storage uploads do not report byte progress; report
  // coarse stage progress (start / routed stages / done) instead.
  onProgress?.(5);
  try {
    const result = await withTimeout(
      route('POST', pathname, query, null, formData,
        (percent) => onProgress?.(Math.max(5, Math.min(99, percent)))),
      options.timeoutMs ?? 180000,
    );
    onProgress?.(100);
    if (mutationInvalidatesCache(path, 'POST')) {
      queryCache.clear();
      tableCache.clear(tablesUntouchedBy(path));
      emitCacheEvent('finjournal:cache-invalidated', { path, method: 'POST' });
    }
    return result;
  } catch (error) {
    return handleUnauthorized(
      error instanceof ApiError ? error : mapDbError(error), pathname, options);
  }
}

export function sendHeartbeat(page) {
  if (!getToken()) return;
  api('/auth/heartbeat', { method: 'POST', body: { page: page || null } })
    .catch(() => { /* presence is best-effort */ });
}
