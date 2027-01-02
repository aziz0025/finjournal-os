import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, asList, describeError } from '../api.js';
import {
  DIRECTIONS, categoriesOf, defaultDirection, describeTransaction, directionLabel,
  groupCategories, idOrNull, legacyTypeOf, loadHierarchy, normalizeDirection,
  subtypesOf, typeColor, typeKeyOf,
} from '../financeTypes.js';
import {
  debtIncreaseLabel, debtRemaining, debtStatus, filterDebts,
  findDebtMergeCandidates, groupDebts, normalizeDebtDirection,
  summarizeDebtMovements, summarizeDebts,
} from '../lib/debts.js';
import {
  accountMatchesFinanceFilter, debtMatchesFinanceFilter,
  filterFinanceTransfers, financeHierarchyIndex, goalMatchesFinanceFilter,
  normalizeFinanceFilter,
} from '../lib/finance-filter.js';
import {
  clampPercent, convertedToBase, convertToBase, countLabel, crossRate,
  currentMonth, debtMagnitude, debtSplitLabel, fmtDate, fmtMoney, fmtRate,
  fmtSignedMoney, fxMissingOf, humanLabel, monthLabel, normalizeBreakdown,
  normalizeDebtRows, parseNumber, positiveAmountError, statusChipClass, today,
} from '../utils.js';
import { moneyTolerance, plainNumber, roundMoney } from '../lib/roundMoney.js';
import { getNumberLocale } from '../lib/i18n.js';
import { formatMarketDateTime } from '../lib/market.js';
import { transferRate } from '../lib/marketRates.js';
import { useMarketSnapshot } from '../lib/useMarketSnapshot.js';
import { CategorySelect, ConfirmDelete, CurrencySelect, Empty, ErrorBox, Field, Icon, Loading, Modal, MonthPicker, DateInput, Progress, RowMore, Scrollable, SectionHead, ShowMore, Stat, leftOf, toneOf, useQuickAdd, NumericInput, useNotice } from '../components/ui.jsx';
import { CashFlowChart } from '../components/charts.jsx';
import TypesManager from '../components/TypesManager.jsx';
import { sideKey, tradingIdOf, tradingKey } from '../lib/trading-money.js';
import StatementImport from '../components/StatementImport.jsx';
import DeleteAllTransactions from '../components/DeleteAllTransactions.jsx';
import FinanceAnalytics from './FinanceAnalytics.jsx';
import { descriptionText, presetText, userText } from '../lib/userText.js';

const TABS = [
  ['accounts', 'Accounts'], ['transactions', 'Transactions'], ['transfers', 'Transfers'],
  ['types', 'Types'], ['budgets', 'Budgets'], ['goals', 'Goals'], ['debts', 'Debts'],
  ['calendar', 'Calendar'], ['analytics', 'Analytics'],
];
const ACCOUNT_TYPES = ['bank', 'cash', 'wallet', 'crypto', 'savings', 'other'];
/* Calendar cell on phone/tablet: whole amount, no currency. The full
   figure stays in the wider layout and for screen readers. */
const shortAmount = (v) => Number(v || 0).toLocaleString(getNumberLocale(), { maximumFractionDigits: 0, signDisplay: 'exceptZero' });
const firstDefined = (...vals) => vals.find((v) => v !== undefined && v !== null);
// Debt is never shown as a negative figure: net debt amounts display
// as a positive magnitude with a caption naming the direction.
// (Display only — no calculation changes.)
const debtNetCaption = (net, receivedLabel, paidLabel) => (
  Number(net) < 0 ? paidLabel : receivedLabel
);

export default function Finance({ user, modules, go, sub, onSubChange }) {
  const base = user?.base_currency || 'EUR';
  const [tab, setTabState] = useState(
    TABS.some(([id]) => id === sub) ? sub : 'accounts');
  // Hash sub-route (#/finance/transactions) <-> tab, both directions.
  useEffect(() => {
    if (sub && TABS.some(([id]) => id === sub)) setTabState(sub);
  }, [sub]);
  const setTab = (id) => { setTabState(id); onSubChange?.(id); };
  // Unified top filter (v13.7.5): Period + Type + Subtype + Category +
  // Account drive EVERY Finance tab and the KPI cards. When ANY filter
  // is active every displayed Finance amount is calculated ONLY from
  // the filtered transactions + transfers (opening/overall excluded);
  // with no filter amounts are overall, opening included and labelled
  // (src/lib/finance-filter.js). Default is NO filtering at all — all
  // time, all types/subtypes/categories/accounts — until the user
  // explicitly selects something. Filters survive hash
  // navigation away and back (sessionStorage); a fresh session still
  // defaults to NO filtering.
  const [savedFilters] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem('fj-finance-filters') || 'null') || {}; }
    catch { return {}; }
  });
  const [month, setMonth] = useState(savedFilters.month || ''); // '' = All time
  const [typeIds, setTypeIds] = useState(Array.isArray(savedFilters.typeIds) ? savedFilters.typeIds : []);
  const [subtypeIds, setSubtypeIds] = useState(Array.isArray(savedFilters.subtypeIds) ? savedFilters.subtypeIds : []);
  const [categoryIds, setCategoryIds] = useState(Array.isArray(savedFilters.categoryIds) ? savedFilters.categoryIds : []);
  const [accountIds, setAccountIds] = useState(Array.isArray(savedFilters.accountIds) ? savedFilters.accountIds : []);
  useEffect(() => {
    try {
      sessionStorage.setItem('fj-finance-filters',
        JSON.stringify({ month, typeIds, subtypeIds, categoryIds, accountIds }));
    } catch { /* storage unavailable */ }
  }, [month, typeIds, subtypeIds, categoryIds, accountIds]);
  const [filterSheet, setFilterSheet] = useState(null); // 'type'|'subtype'|'category'|'account'
  const calendarMonth = month || currentMonth();
  const periodLabel = month ? monthLabel(month) : 'All time';
  const financeFilter = normalizeFinanceFilter({
    month: month || null, typeIds, subtypeIds, categoryIds, accountIds,
  });
  const filterQuery = [
    month ? `month=${month}` : '',
    typeIds.length ? `type_ids=${typeIds.join(',')}` : '',
    subtypeIds.length ? `subtype_ids=${subtypeIds.join(',')}` : '',
    categoryIds.length ? `category_ids=${categoryIds.join(',')}` : '',
    accountIds.length ? `account_ids=${accountIds.join(',')}` : '',
  ].filter(Boolean).join('&');
  // Calendar displays one month (selected period, else current month)
  // and applies every other filter dimension inside it.
  const calendarQuery = [
    `month=${calendarMonth}`,
    typeIds.length ? `type_ids=${typeIds.join(',')}` : '',
    subtypeIds.length ? `subtype_ids=${subtypeIds.join(',')}` : '',
    categoryIds.length ? `category_ids=${categoryIds.join(',')}` : '',
    accountIds.length ? `account_ids=${accountIds.join(',')}` : '',
  ].filter(Boolean).join('&');
  const activeFilterCount = (month ? 1 : 0) + typeIds.length + subtypeIds.length
    + categoryIds.length + accountIds.length;
  const clearFilters = () => {
    setMonth(''); setTypeIds([]); setSubtypeIds([]);
    setCategoryIds([]); setAccountIds([]);
  };
  const [data, setData] = useState({
    accounts: [], categories: [], transactions: [], transfers: [], budgets: [], goals: [], debts: [],
    hierarchy: { types: [], subtypes: [], categories: [] },
  });
  const [summary, setSummary] = useState(null);
  const [rates, setRates] = useState([]);
  const [calendar, setCalendar] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useNotice();
  const [editing, setEditing] = useState(null); // {kind, item|null}
  const [showImport, setShowImport] = useState(false);
  const [showDeleteAll, setShowDeleteAll] = useState(false);
  useQuickAdd('transaction', () => setEditing({ kind: 'transactions', item: null }));
  const [deleting, setDeleting] = useState(null); // {kind, item}
  const [debtAction, setDebtAction] = useState(null); // {mode: 'pay'|'apply'|'increase'|'increase-edit', debt, entry?}
  const [deletingIncrease, setDeletingIncrease] = useState(null); // {debt, entry}
  // Debts local search/filter (v13.11.0), on top of the Finance top
  // filter. Survives save/delete refreshes like every other state
  // here, so editing a debt keeps the user's place (v13.10.2).
  const [debtQuery, setDebtQuery] = useState('');
  const [debtDirectionFilter, setDebtDirectionFilter] = useState('all');
  const [debtStatusFilter, setDebtStatusFilter] = useState('all');
  const [txLimit, setTxLimit] = useState(100); // render cap, Show more below
  // v13.10.2: after the first load, refreshes are silent — the list is
  // never unmounted behind a spinner, so tab, filters, Show-more count
  // and scroll position survive edit/add/delete. The saved (or next)
  // row is highlighted briefly and kept in view.
  const loadedRef = useRef(false);
  const [highlightKey, setHighlightKey] = useState(null);
  useEffect(() => {
    if (!highlightKey) return undefined;
    const t = setTimeout(() => setHighlightKey(null), 4000);
    return () => clearTimeout(t);
  }, [highlightKey]);
  const rowKeyOf = (endpoint, id) => (id == null ? null : `${endpoint}-${id}`);

  const load = useCallback(async (silent = false) => {
    if (!silent && !loadedRef.current) setLoading(true);
    setError('');
    try {
      // Master lists (accounts/categories/goals/debts) stay unfiltered
      // for forms and pickers; transactions, transfers, summary and
      // calendar all receive the same top filter. Filtered budgets,
      // goals and debts for the tabs arrive inside the summary.
      const [accounts, categories, transactions, transfers, goals, debts, sum, cal] = await Promise.all([
        api('/accounts'), api('/categories?include_archived=true'),
        api(`/transactions?limit=all${filterQuery ? `&${filterQuery}` : ''}`),
        api(`/transfers?limit=all${filterQuery ? `&${filterQuery}` : ''}`),
        api('/goals'), api('/debts'),
        api(`/finance/summary${filterQuery ? `?${filterQuery}` : ''}`),
        api(`/finance/calendar?${calendarQuery}`),
      ]);
      // Exchange rates are best-effort here: Finance must keep working
      // even if they are unavailable.
      const [ratesRes] = await Promise.allSettled([api('/exchange-rates')]);
      setRates(ratesRes.status === 'fulfilled'
        ? (Array.isArray(ratesRes.value) ? ratesRes.value : (ratesRes.value?.rates || [])) : []);
      const cats = asList(categories);
      const hierarchy = await loadHierarchy(cats);
      setData({
        accounts: asList(accounts), categories: cats, transactions: asList(transactions),
        transfers: asList(transfers),
        budgets: sum?.budgets || [],
        goals: asList(goals), debts: asList(debts),
        hierarchy,
      });
      setSummary(sum); setCalendar(cal);
    } catch (e) { setError(describeError(e)); } finally { loadedRef.current = true; setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month, typeIds.join(','), subtypeIds.join(','), categoryIds.join(','), accountIds.join(',')]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setTxLimit(100); }, [filterQuery]);

  const tradingAccounts = summary?.trading_accounts || [];
  const accountName = (id) => data.accounts.find((a) => String(a.id) === String(id))?.name || '—';
  const categoryName = (id) => data.categories.find((c) => String(c.id) === String(id))?.name || '—';
  const addBtn = (kind, label) => <button className="btn btn-gold btn-sm" onClick={() => setEditing({ kind, item: null })}><Icon name="plus" size={16} />{label}</button>;
  const rowActions = (kind, item) => (
    <span className="row row-actions">
      <button className="btn btn-ghost btn-sm" onClick={() => setEditing({ kind, item })}>Edit</button>
      <button className="btn btn-ghost btn-sm" onClick={() => setDeleting({ kind, item })}>Delete</button>
    </span>
  );

  async function doDelete() {
    const { kind, item } = deleting;
    const endpoint = item?.__transfer ? 'transfers' : kind;
    // Throws on failure: ConfirmDelete keeps the dialog open with the error.
    // Highlight the row that takes the deleted row's place.
    const rows = kind === 'transactions' ? transactionRows
      : kind === 'transfers' ? filteredTransfers
        : kind === 'debts' ? data.debts : [];
    const idx = rows.findIndex((r) => String(r.id) === String(item.id)
      && Boolean(r.__transfer) === Boolean(item.__transfer));
    const neighbor = idx >= 0 ? (rows[idx + 1] || rows[idx - 1]) : null;
    await api(`/${endpoint}/${item.id}`, { method: 'DELETE' });
    setDeleting(null);
    setNotice('Deleted.');
    if (neighbor) {
      setHighlightKey(rowKeyOf(neighbor.__transfer ? 'transfers' : kind, neighbor.id));
    }
    load(true);
  }

  const hierarchyIndex = useMemo(
    () => financeHierarchyIndex(data.hierarchy),
    [data.hierarchy],
  );
  const budgetRows = useMemo(() => (summary?.budgets || []).map((b) => ({
    ...b,
    label: userText(b.name) || presetText(b.category_name || (b.category_id ? categoryName(b.category_id) : '')) || humanLabel(b.kind, 'Budget'),
    planned: Number(firstDefined(b.display_planned_base, b.planned_base, b.planned_amount, b.planned, b.amount, 0)),
    actual: Number(firstDefined(b.display_actual, b.actual_amount, b.actual, 0)),
    progress: firstDefined(b.display_progress_percent, b.progress_percent, b.progress, b.progress_pct, b.percent_used),
    displayRemaining: firstDefined(b.display_remaining, b.remaining),
    displayStatus: firstDefined(b.display_status, b.status),
  })),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [summary, data.categories]);

  // v13.7.5 calculation scope: any active top filter => filtered-only
  // amounts; no filter => overall amounts with opening included.
  const filterActive = activeFilterCount > 0;
  const calculationScope = summary?.calculation_scope
    || (filterActive ? 'filtered' : 'overall');
  // Accounts tab: only selected accounts are listed. Identity/editing
  // uses the master account rows; every displayed amount comes from
  // the summary display fields (filtered net movement, or overall
  // balance with opening included when unfiltered).
  const visibleAccounts = data.accounts
    .filter((a) => accountMatchesFinanceFilter(a, financeFilter));
  const summaryAccountById = new Map(
    (summary?.accounts || []).map((a) => [String(a.id), a]),
  );
  // FX warnings follow the same scope: filtered entries when filtered,
  // overall balances only when unfiltered — never mixed.
  const fxMissing = fxMissingOf(summary);
  const totalBalanceBase = (() => {
    const provided = firstDefined(summary?.total_balance_base);
    return provided !== undefined ? Number(provided) : null;
  })();
  const accountScopeLabel = accountIds.length
    ? `Selected accounts (${visibleAccounts.length})` : 'All accounts';
  const balanceScopeLabel = filterActive
    ? `Filtered · ${accountScopeLabel}` : `Overall · ${accountScopeLabel}`;

  // Saving / Debt movements are reported separately — never folded into
  // income or expenses. Shown when the backend aggregates provide them.
  const savingTotal = summary ? firstDefined(summary.saving, summary.savings, summary.saving_net, summary.by_type?.saving) : undefined;
  const debtTotal = summary ? debtMagnitude(summary) : undefined;
  // Same helper the adapter uses, so the tab can never drift from the
  // server-filtered list (period + either-side account + category,
  // gated by Transfer / Internal Transfer type/subtype selection).
  const filteredTransfers = useMemo(
    () => filterFinanceTransfers(data.transfers, financeFilter, hierarchyIndex),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data.transfers, hierarchyIndex, filterQuery],
  );
  // Goals/Debts tabs: filtered views from the summary (visibility +
  // filtered contribution/movement), merged over the master rows so
  // Edit/Delete keep every field. Fallback: same visibility helper.
  const goalRows = useMemo(() => {
    if (Array.isArray(summary?.goals_filtered)) {
      const master = new Map(data.goals.map((g) => [String(g.id), g]));
      // Master current/target stay on the row for Edit; the card
      // displays only the summary display_* amounts for the scope.
      return summary.goals_filtered.map((g) => ({
        ...g, ...master.get(String(g.id)),
        display_amount: g.display_amount,
        display_amount_base: g.display_amount_base,
        display_progress_percent: g.display_progress_percent,
        display_remaining: g.display_remaining,
        filtered_contribution: g.filtered_contribution,
        filtered_contribution_base: g.filtered_contribution_base,
        filtered_contribution_count: g.filtered_contribution_count,
        calculation_scope: g.calculation_scope,
      }));
    }
    return data.goals.filter((g) => goalMatchesFinanceFilter(g, financeFilter, hierarchyIndex));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary, data.goals, hierarchyIndex, filterQuery]);
  const debtRows = useMemo(() => {
    if (Array.isArray(summary?.debts_filtered)) {
      const master = new Map(data.debts.map((d) => [String(d.id), d]));
      // Master amount/paid/remaining stay on the row for Edit and the
      // pay/apply actions; the card displays only display_* amounts.
      return summary.debts_filtered.map((d) => {
        const masterRow = master.get(String(d.id)) || {};
        return {
          ...d, ...masterRow,
          remaining: masterRow.remaining ?? masterRow.remaining_amount
            ?? d.overall_remaining_amount,
          display_received: d.display_received,
          display_paid: d.display_paid,
          display_net: d.display_net,
          display_amount: d.display_amount,
          display_paid_amount: d.display_paid_amount,
          display_remaining: d.display_remaining,
          display_progress_percent: d.display_progress_percent,
          filtered_movement: d.filtered_movement,
          calculation_scope: d.calculation_scope,
          increase_history: masterRow.increase_history || [],
          initial_amount: masterRow.initial_amount,
          initial_applied: masterRow.initial_applied,
          applied_amount: masterRow.applied_amount,
          record_only_amount: masterRow.record_only_amount,
          unapplied_amount: masterRow.unapplied_amount,
        };
      });
    }
    return data.debts.filter((d) => debtMatchesFinanceFilter(d, financeFilter, hierarchyIndex));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary, data.debts, hierarchyIndex, filterQuery]);
  // Debts tab (v13.11.0): local search/direction/status filter over
  // the top-filtered rows, grouped into the two direction panels.
  // Totals follow the visible rows and the calculation scope:
  // overall remaining when unfiltered, filtered movement only while
  // any Finance top filter is active (overall never leaks in).
  const debtToday = today();
  const visibleDebtRows = useMemo(() => filterDebts(debtRows, {
    query: debtQuery, direction: debtDirectionFilter,
    status: debtStatusFilter, today: debtToday,
  }), [debtRows, debtQuery, debtDirectionFilter, debtStatusFilter, debtToday]);
  const debtGroups = useMemo(
    () => groupDebts(visibleDebtRows, debtToday),
    [visibleDebtRows, debtToday],
  );
  const debtSummary = useMemo(
    () => summarizeDebts(visibleDebtRows, base, debtToday),
    [visibleDebtRows, base, debtToday],
  );
  const debtMovementSummary = useMemo(
    () => summarizeDebtMovements(visibleDebtRows),
    [visibleDebtRows],
  );
  const debtLocalFilterActive = Boolean(debtQuery.trim())
    || debtDirectionFilter !== 'all' || debtStatusFilter !== 'all';
  const openDebtForm = (direction) => setEditing({
    kind: 'debts', item: null, presetDirection: direction,
  });
  // Transfers also appear in the Transactions list (Transfer → Internal
  // Transfer) so they can be edited from there; they stay excluded from
  // income/expense totals and keep their own from/to record.
  const transactionRows = useMemo(() => [
    ...data.transactions.map((t) => ({ ...t, __transfer: false })),
    ...filteredTransfers.map((t) => ({ ...t, __transfer: true })),
  ].sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))),
  [data.transactions, filteredTransfers]);
  useEffect(() => {
    if (!highlightKey) return;
    // Reveal the saved row if it sits beyond the Show-more cap
    // (cap only ever grows here, never shrinks back).
    const idx = transactionRows.findIndex((r) => rowKeyOf(
      r.__transfer ? 'transfers' : 'transactions', r.id) === highlightKey);
    if (idx >= txLimit) setTxLimit(idx + 1);
    const el = document.querySelector(`[data-row-key="${highlightKey}"]`);
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.bottom > window.innerHeight) {
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
    }
  }, [highlightKey, data.transactions, data.transfers, data.debts, tab, txLimit]);
  const receivedTotal = summary ? firstDefined(summary.received, summary.by_direction?.receive, summary.direction?.receive) : undefined;
  const paidTotal = summary ? firstDefined(summary.paid, summary.by_direction?.payment, summary.direction?.payment) : undefined;

  return (
    <div className="finance-page" data-quiet={filterActive ? undefined : true}>
      <div className="page-head row">
        <div><h2>Finance</h2><p>Accounts, cash flow, budgets, goals and debts — totals converted to {base}, accounts keep their own currency.</p></div>
      </div>
      <div className="finance-rail">
      <FinanceFilterBar
        month={month} setMonth={setMonth}
        hierarchy={data.hierarchy} accounts={data.accounts}
        typeIds={typeIds} setTypeIds={setTypeIds}
        subtypeIds={subtypeIds} setSubtypeIds={setSubtypeIds}
        categoryIds={categoryIds} setCategoryIds={setCategoryIds}
        accountIds={accountIds} setAccountIds={setAccountIds}
        activeFilterCount={activeFilterCount} clearFilters={clearFilters}
        openSheet={setFilterSheet}
      />
      {filterSheet && (
        <FilterSheet
          kind={filterSheet} hierarchy={data.hierarchy} accounts={data.accounts}
          typeIds={typeIds} setTypeIds={setTypeIds}
          subtypeIds={subtypeIds} setSubtypeIds={setSubtypeIds}
          categoryIds={categoryIds} setCategoryIds={setCategoryIds}
          accountIds={accountIds} setAccountIds={setAccountIds}
          onClose={() => setFilterSheet(null)}
        />
      )}
      <ErrorBox message={error} onRetry={load} />
      {notice && <div className="alert alert-ok" role="status"><span>{notice}</span><button type="button" className="btn btn-ghost btn-sm" onClick={() => setNotice('')}>Dismiss</button></div>}
      {fxMissing.length > 0 && (
        <div className="alert alert-info fx-warning" role="alert" style={{ marginBottom: 16 }}>
          <span>
            <strong>Exchange rate missing for {fxMissing.join(', ')}.</strong>{' '}
            Those {filterActive ? 'filtered amounts' : 'amounts'} cannot be converted into {base} yet and are excluded from {base} totals. Add a dated rate in{' '}
            <button type="button" className="link-btn" onClick={() => go && go('settings', 'exchange-rates')}>Settings → Exchange rates</button>{' '}
            (1 {base} = ? {fxMissing[0]}), dated on or before the transactions it should convert.
          </span>
        </div>
      )}

      {summary && (
        <div className="kpi-grid kpi-cards finance-totals flow-tiles" style={{ marginBottom: 16 }}>
          <Stat accent="income" label={`Income · ${periodLabel}${filterActive ? ' · Filtered' : ''}`} value={fmtMoney(summary.income, base)} tone="pos"
            sub={filterActive ? 'Filtered transactions only — transfers are never income' : 'All transactions — transfers are never income'} />
          <Stat accent="expense" label={`Expenses · ${periodLabel}${filterActive ? ' · Filtered' : ''}`} value={fmtMoney(summary.expense, base)} tone="neg"
            sub={filterActive ? 'Filtered transactions only — transfers are never expenses' : 'All transactions — transfers are never expenses'} />
          <Stat accent="trading" label={`Net · ${periodLabel}${filterActive ? ' · Filtered' : ''}`} value={fmtMoney(summary.net, base)} tone={toneOf(summary.net)}
            sub="Income minus expenses" share={leftOf(summary.income, summary.expense)} />
          {savingTotal !== undefined && (
            <Stat label={`Saving movement · ${periodLabel}${filterActive ? ' · Filtered' : ''}`} value={fmtMoney(savingTotal, base)}
              sub="Set aside — not an expense" />
          )}
          {debtTotal !== undefined && (
            <Stat label={`Debt movement · ${periodLabel}${filterActive ? ' · Filtered' : ''}`} value={fmtMoney(debtTotal, base)}
              sub={debtSplitLabel(summary, base) || 'Received + paid movement, shown positive — separate from income'} />
          )}
          {totalBalanceBase !== null && (
            <Stat accent="saving" className="is-total" label={`Total balance · ${balanceScopeLabel}`} value={fmtMoney(totalBalanceBase, base)} tone={toneOf(totalBalanceBase)}
              sub={filterActive
                ? `Sum of the listed accounts' filtered net movements — opening and overall balances excluded${fxMissing.length ? ` · excludes unconverted ${fxMissing.join(', ')}` : ''}`
                : `Overall balance of all accounts — opening balances included${fxMissing.length ? ` · excludes unconverted ${fxMissing.join(', ')}` : ''}`} />
          )}
          {receivedTotal !== undefined && paidTotal !== undefined && (
            <Stat label={`Received (+) / Paid (−) · ${periodLabel}${filterActive ? ' · Filtered' : ''}`}
              value={`${fmtSignedMoney(receivedTotal, base, 'receive')} / ${fmtSignedMoney(paidTotal, base, 'payment')}`}
              sub={filterActive
                ? 'Filtered transactions + filtered transfer sides — Received minus Paid is the filtered total'
                : 'All transactions + transfer sides, opening excluded'} />
          )}
          {summary.transfers_count !== undefined && (
            <Stat label={`Transfers · ${periodLabel}${filterActive ? ' · Filtered' : ''}`} value={countLabel(summary.transfers_count, 'transfer')}
              sub={`Received ${fmtMoney(summary.transfer_receive || 0, base)} · Paid ${fmtMoney(summary.transfer_payment || 0, base)} · Net ${fmtMoney(summary.transfer_net || 0, base)} — never income or expenses`} />
          )}
          <ShowMore />
        </div>
      )}

      </div>

      <Scrollable innerClassName="tabs" role="tablist" label="Finance sections">
        {TABS.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={`tab-btn${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>{label}</button>)}
      </Scrollable>

      {tab === 'analytics' ? (
        <FinanceAnalytics base={base} filterQuery={filterQuery}
          periodLabel={periodLabel} periodMonth={month}
          activeFilterCount={activeFilterCount} />
      ) : loading ? <Loading /> : (
          <>
            {tab === 'types' && (
              <TypesTab summary={summary} hierarchy={data.hierarchy} base={base}
                periodLabel={periodLabel} activeFilterCount={activeFilterCount}
                go={go} onChanged={() => load(true)} />
            )}

            {tab === 'accounts' && (
              <section className="section-box page-section-box" aria-label="Accounts, wallets and cash">
                <SectionHead title="Accounts, wallets & cash"
                  sub={filterActive
                    ? `Showing ${countLabel(visibleAccounts.length, accountIds.length ? 'selected account' : 'account')}. Each main amount is the filtered net movement from the filtered transactions + transfers only — opening and overall balances are excluded while filters are active.`
                    : `No filters: each main amount is the overall balance, with the opening balance included as an entry. Foreign-currency balances also show their ${base} value.`}
                  action={addBtn('accounts', 'Add account')} />
                {visibleAccounts.length ? (
                  <div className="grid grid-3 acct-list">
                    {visibleAccounts.map((a) => {
                      const display = summaryAccountById.get(String(a.id));
                      const movement = display?.filtered_movement;
                      const mainAmount = firstDefined(
                        display?.display_amount, movement?.net,
                        filterActive ? 0 : (a.balance ?? a.opening_balance),
                      );
                      const mainBase = display?.display_amount_base;
                      const fxExcluded = (display?.fx_excluded_count || 0) > 0
                        || (a.currency !== base && mainBase == null);
                      return (
                        <div className="card object-card" key={a.id}>
                          <div className="row"><strong>{userText(a.name)}</strong><span className="badge">{a.type ? a.type.charAt(0).toUpperCase() + a.type.slice(1) : 'Account'}</span><span className="badge">{a.currency}</span><span className="spacer" />{rowActions('accounts', a)}</div><RowMore />
                          <p className="stat-label" style={{ marginTop: 12 }}>
                            {filterActive
                              ? `Filtered net movement · ${periodLabel}`
                              : 'Overall balance — opening balance included'}
                          </p>
                          <p className={`stat-value ${toneOf(mainAmount)}`}>{fmtMoney(mainAmount, a.currency)}</p>
                          {a.currency !== base && (mainBase != null && !fxExcluded
                            ? <p className="muted small acct-approx">≈ {fmtMoney(mainBase, base)}{filterActive ? ' from the filtered entries' : ' at the latest rate'}</p>
                            : <p><span className="badge badge-pending fx-warning">{`No ${a.currency} exchange rate for some entries — excluded from ${base} totals, add a rate in Settings`}</span></p>)}
                          {movement && (
                            <p className="muted small">
                              {filterActive ? 'Filtered entries' : 'All entries'} · {periodLabel}:{' '}
                              <span className="pos">+{fmtMoney(movement.receive, a.currency)}</span>{' / '}
                              <span className="neg">−{fmtMoney(movement.payment, a.currency)}</span>{' · Net '}
                              <strong className={toneOf(movement.net)}>{fmtMoney(movement.net, a.currency)}</strong>
                              {` · ${countLabel(movement.count, 'entry', 'entries')}`}
                              {a.currency !== base && movement.net_base != null && ` · ≈ Net ${fmtMoney(movement.net_base, base)}`}
                            </p>
                          )}
                          {filterActive
                            ? <p className="muted small">Opening balance excluded while filters are active.</p>
                            : <p className="muted small">Opening balance entry included: {fmtMoney(display?.opening_balance_included ?? a.opening_balance, a.currency)}</p>}
                        </div>
                      );
                    })}
                  </div>
                ) : <div className="card"><Empty
                  title={data.accounts.length ? 'No accounts match these filters' : 'No accounts yet'}
                  hint={data.accounts.length
                    ? 'Clear the Account filter to see every account again.'
                    : 'Add a bank account, cash, or a crypto wallet to get started.'} /></div>}
                {!filterActive && tradingAccounts.some((a) => a.counts_in_total || !a.archived) && (
                  <>
                    <h3 style={{ marginTop: 24 }}>Trading accounts</h3>
                    <p className="muted small" style={{ marginBottom: 12 }}>
                      Balance without open trades. Move money with a transfer; everything else is managed in Trading → Accounts.
                    </p>
                    <div className="grid grid-3 acct-list">
                      {tradingAccounts.filter((a) => a.counts_in_total || !a.archived).map((a) => (
                        <div className="card object-card" key={a.id}>
                          <div className="row"><strong>{userText(a.name)}</strong><span className="badge">Trading</span><span className="badge">{a.currency}</span></div>
                          <p className={`stat-value ${toneOf(a.balance)}`} style={{ marginTop: 12 }}>{fmtMoney(a.balance, a.currency)}</p>
                          {a.currency !== base && (a.balance_base != null
                            ? <p className="muted small acct-approx">≈ {fmtMoney(a.balance_base, base)} at the latest rate</p>
                            : <p><span className="badge badge-pending fx-warning">{`No ${a.currency} exchange rate for some entries — excluded from ${base} totals, add a rate in Settings`}</span></p>)}
                          <p className="muted small acct-note">{a.counts_in_total ? 'In your total balance' : 'Not in your total balance'}</p>
                        </div>
                      ))}
                    </div>
                  </>
                )}
                {(summary?.total_balance_by_currency || totalBalanceBase !== null) && (
                  <div className="card" style={{ marginTop: 16 }}>
                    <h3>Total balance — {balanceScopeLabel.toLowerCase()}</h3>
                    <p className="muted small">
                      {filterActive
                        ? `Sum of the listed accounts' filtered net movements only. Opening and overall balances are not included while any filter is active.`
                        : tradingAccounts.some((a) => a.counts_in_total)
                          ? 'Overall balance of all accounts and trading accounts, opening balances included.'
                          : 'Overall balance of all accounts, opening balances included.'}
                    </p>
                    {totalBalanceBase !== null && (
                      <div className="list-item"><span><strong>{balanceScopeLabel}, in {base}</strong></span>
                        <strong className={toneOf(totalBalanceBase)}>{fmtMoney(totalBalanceBase, base)}</strong></div>
                    )}
                    {Object.entries(summary?.total_balance_by_currency || {}).map(([c, v]) => {
                      const converted = !filterActive && c !== base
                        ? convertToBase(v, c, base, rates, today()) : null;
                      return (
                        <div className="list-item" key={c}>
                          <span>{c}{filterActive ? ' filtered net' : ''}{fxMissing.includes(c) && <span className="badge badge-pending fx-warning" style={{ marginInlineStart: 8 }}>rate missing — excluded from {base} total</span>}</span>
                          <strong>{fmtMoney(v, c)}{converted !== null && <span className="muted small"> · ≈ {fmtMoney(converted, base)}</span>}</strong>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {tab === 'transactions' && (
              <section className="section-box page-section-box" aria-label="Transactions">
                <SectionHead title={`Transactions — ${periodLabel}`}
                  sub={`${countLabel(transactionRows.length, 'entry', 'entries')}${activeFilterCount ? ' matching your filters' : ' in total — no filters selected'}${summary ? ` · Received ${fmtMoney(summary.received || 0, base)} · Paid ${fmtMoney(summary.paid || 0, base)} · Net movement ${fmtMoney(summary.net_movement || 0, base)}${activeFilterCount ? ' (filtered only, opening excluded)' : ' (opening excluded)'}` : ''}. Saving and Debt movements are listed here but reported separately from income and expenses.`}
                  action={(
                    <span className="row" style={{ flexWrap: 'wrap' }}>
                      <button className="btn btn-ghost btn-sm" onClick={() => setShowImport(true)}>
                        <Icon name="upload" size={16} />Import statement
                      </button>
                      <button className="btn btn-danger btn-sm" onClick={() => setShowDeleteAll(true)}>
                        <Icon name="trash" size={16} />Delete all transactions
                      </button>
                      {addBtn('transactions', 'Add transaction')}
                    </span>
                  )} />
                {transactionRows.length ? (
                  <>
                  <Scrollable innerClassName="table-wrap card-table-wrap" label="Transactions table"><table className="tx-table card-table">
                    <thead><tr><th>Date</th><th>Description</th><th>Type / Subtype / Category</th><th>Account</th><th>Direction</th><th className="amount-cell">Amount</th><th /></tr></thead>
                    <tbody>{transactionRows.slice(0, txLimit).map((t) => {
                      const d = describeTransaction(t, data.hierarchy);
                      if (t.__transfer) {
                        const fromCur = t.from_currency || data.accounts.find((a) => String(a.id) === String(t.from_account_id))?.currency || base;
                        const toCur = t.to_currency || data.accounts.find((a) => String(a.id) === String(t.to_account_id))?.currency || base;
                        return (
                          <tr key={`transfer-${t.id}`} data-row-key={`transfers-${t.id}`} className={highlightKey === `transfers-${t.id}` ? 'row-just-saved' : undefined}>
                            <td className="date-cell" data-label="Date">{fmtDate(t.date)}</td>
                            <td data-label="Description"><strong>{descriptionText(t) || 'Internal transfer'}</strong>
                              {t.notes && <div className="muted small" data-no-translate>{t.notes}</div>}</td>
                            <td data-label="Type / Subtype / Category"><span className="badge">Transfer</span>
                              <div className="small" style={{ marginTop: 4 }}>Internal Transfer{t.category_name || t.category_id ? ` · ${presetText(t.category_name || categoryName(t.category_id))}` : ''}</div></td>
                            <td data-label="Account">{userText(t.from_account_name || accountName(t.from_account_id))} → {userText(t.to_account_name || accountName(t.to_account_id))}</td>
                            <td data-label="Direction"><span className="badge">Transfer</span></td>
                            <td className="amount-cell" data-label="Amount" style={{ color: typeColor('transfer') }}><strong>{fmtMoney(t.amount, fromCur)}</strong>
                              {t.to_amount != null && <div className="small">→ {fmtMoney(t.to_amount, toCur)}</div>}
                              {Number(t.fee) > 0 && <div className="muted small">Fee {fmtMoney(t.fee, fromCur)}</div>}</td>
                            <td className="actions-cell" data-label=""><RowMore />{rowActions('transactions', t)}</td>
                          </tr>
                        );
                      }
                      return (
                        <tr key={t.id} data-row-key={`transactions-${t.id}`} className={highlightKey === `transactions-${t.id}` ? 'row-just-saved' : undefined}>
                          <td className="date-cell" data-label="Date">{fmtDate(t.date)}</td>
                          <td data-label="Description">
                            <strong>{descriptionText(t) || '—'}</strong>
                            {t.notes && <div className="muted small" data-no-translate>{t.notes}</div>}
                            {(t.goal_name || t.debt_name) && (
                              <div className="muted small">{t.goal_name ? `Goal: ${userText(t.goal_name)}` : `Debt: ${userText(t.debt_name)}`}</div>
                            )}
                          </td>
                          <td data-label="Type / Subtype / Category">
                            <span className="badge" style={{ borderColor: typeColor(d.type), color: typeColor(d.type) }}>{presetText(d.typeName)}</span>
                            <div className="small" style={{ marginTop: 4 }}>
                              {[d.subtypeName, d.categoryName].filter(Boolean).map(presetText).join(' · ') || '—'}
                            </div>
                          </td>
                          <td data-label="Account">{userText(t.account_name || accountName(t.account_id))}</td>
                          <td data-label="Direction"><span className={`badge ${d.direction === 'receive' ? 'badge-receive' : 'badge-payment'}`}>{directionLabel(d.direction)}</span></td>
                          {/* Amount in its TYPE colour (v13.20.3), sign kept. */}
                          <td className="amount-cell" data-label="Amount" style={{ color: typeColor(d.type || d.typeName) }}>
                            <strong>{fmtSignedMoney(t.amount, t.currency || base, d.direction)}</strong>
                            {(t.currency || base) !== base && (() => {
                              const converted = convertedToBase({
                                amount: t.amount, currency: t.currency, base,
                                provided: firstDefined(t.amount_base, t.base_amount, t.converted_amount),
                                fxMissing: t.fx_missing, missingCurrencies: fxMissing,
                                rates, date: t.date,
                              });
                              return converted !== null
                                ? <div className="small">≈ {fmtSignedMoney(converted, base, d.direction)}</div>
                                : <div><span className="badge badge-pending fx-warning">no rate for {t.currency} — excluded from {base} totals</span></div>;
                            })()}
                          </td>
                          <td className="actions-cell" data-label=""><RowMore />{rowActions('transactions', t)}</td>
                        </tr>
                      );
                    })}
                    </tbody></table></Scrollable>
                  {transactionRows.length > txLimit && (
                    <div className="row" style={{ justifyContent: 'center', marginTop: 16 }}>
                      <button className="btn btn-ghost" onClick={() => setTxLimit((v) => v + 100)}>
                        Show more ({Math.min(txLimit, transactionRows.length)} of {countLabel(transactionRows.length, 'transaction')} shown)
                      </button>
                    </div>
                  )}
                  </>
                ) : <div className="card"><Empty title={activeFilterCount ? "No transactions match these filters" : "No transactions yet"} hint={activeFilterCount ? "Try removing a filter, or clear all filters to see everything." : "Record income, an expense, saving or a debt movement to get started."} /></div>}
              </section>
            )}

            {tab === 'transfers' && (
              <section className="section-box page-section-box" aria-label="Transfers">
                <SectionHead title={`Transfers — ${periodLabel}`}
                  sub={`${countLabel(filteredTransfers.length, 'transfer')}${activeFilterCount ? ' matching your filters' : ' in total — no filters selected'}${summary ? ` · Received ${fmtMoney(summary.transfer_receive || 0, base)} · Paid ${fmtMoney(summary.transfer_payment || 0, base)} · Net ${fmtMoney(summary.transfer_net || 0, base)}${accountIds.length ? ' (selected account sides only)' : ''}` : ''}. Move money between your own accounts (Transfer → Internal Transfer); with an Account filter, a transfer shows when either side is selected. Transfers are never counted as income or expenses.`}
                  action={addBtn('transfers', 'New transfer')} />
                {filteredTransfers.length ? (
                  <Scrollable innerClassName="table-wrap card-table-wrap" label="Transfers table"><table className="transfer-table card-table">
                    <thead><tr><th>Date</th><th>From</th><th>To</th><th>Category</th><th className="amount-cell">Amount</th><th className="amount-cell">Fee</th><th>Description</th><th /></tr></thead>
                    <tbody>{filteredTransfers.map((t) => (
                      <tr key={t.id} data-row-key={`transfers-${t.id}`} className={highlightKey === `transfers-${t.id}` ? 'row-just-saved' : undefined}><td className="date-cell" data-label="Date">{fmtDate(t.date)}</td><td data-label="From">{userText(t.from_account_name || accountName(t.from_account_id))}</td><td data-label="To">{userText(t.to_account_name || accountName(t.to_account_id))}</td>
                        <td data-label="Category">{presetText(t.category_name || (t.category_id ? categoryName(t.category_id) : '—'))}</td>
                        <td className="amount-cell" data-label="Amount" style={{ color: typeColor('transfer') }}><strong>{fmtMoney(t.amount, t.from_currency || t.currency || data.accounts.find((a) => String(a.id) === String(t.from_account_id))?.currency || base)}</strong>
                          {t.to_amount != null && (
                            <div className="muted small">→ {fmtMoney(t.to_amount, t.to_currency || data.accounts.find((a) => String(a.id) === String(t.to_account_id))?.currency || base)}
                              {t.exchange_rate != null && <div>{`rate ${fmtRate(t.exchange_rate)}`}</div>}</div>
                          )}</td>
                        <td className="amount-cell" data-label="Fee">{fmtMoney(t.fee || 0, t.from_currency || t.currency || base)}</td><td data-label="Description">{userText(t.description) || '—'}</td>
                        <td className="actions-cell" data-label=""><RowMore />{rowActions('transfers', t)}</td></tr>))}
                    </tbody></table></Scrollable>
                ) : <div className="card"><Empty title={activeFilterCount ? "No transfers match these filters" : "No transfers yet"} hint={activeFilterCount ? "Transfers belong to Transfer → Internal Transfer — include them in the Type/Subtype filter, or check the period, category and account filters." : "Transfers between your accounts will appear here."} /></div>}
              </section>
            )}

            {tab === 'budgets' && (
              <section className="section-box page-section-box" aria-label="Budgets">
                <SectionHead title={`Budgets — ${periodLabel}${filterActive ? ' · Filtered' : ''}`}
                  sub={filterActive
                    ? `Budgets whose period/scope matches your filters (unscoped budgets always show). Filtered actual, filtered progress and filtered remaining come from the filtered transactions only; planned is the budget setting. Trading PnL is excluded while filters are active.`
                    : 'No filters: overall actual and progress for each budget period; planned is the budget setting.'}
                  action={go && (!modules || modules.budget !== false)
                    ? <button className="btn btn-gold btn-sm" onClick={() => go('budgets')}>Open Budgets</button> : null} />
                {budgetRows.length ? (
                  <div className="grid grid-2">
                    {budgetRows.map((b, i) => {
                      const pct = b.display_progress_percent != null
                        ? Number(b.display_progress_percent)
                        : (b.planned > 0 ? (b.actual / b.planned) * 100 : 0);
                      const remaining = b.displayRemaining != null
                        ? Number(b.displayRemaining) : (b.planned - b.actual);
                      return (
                        <div className="card budget-card" key={b.id || `${b.label}-${i}`}>
                          <div className="row"><strong>{b.label}</strong>
                            {b.kind && <span className="badge">{String(b.kind).replace(/_/g, ' ')}</span>}
                            {b.displayStatus && <span className={`status-chip ${statusChipClass(b.displayStatus)}`}>{filterActive ? 'Filtered: ' : ''}{humanLabel(b.displayStatus)}</span>}
                          </div>
                          <p className="stat-label" style={{ marginTop: 12 }}>
                            {filterActive ? 'Filtered actual' : 'Overall actual'}
                          </p>
                          <p>
                            <strong className={b.actual > b.planned && b.planned > 0 ? 'neg' : ''}>{fmtMoney(b.actual, base)}</strong>
                            <span className="muted"> of {fmtMoney(b.planned, b.planned_base != null ? base : (b.currency || base))} planned</span>
                          </p>
                          <Progress value={b.actual} max={b.planned} />
                          <p className="muted small" style={{ marginTop: 8 }}>
                            {b.planned > 0 ? `${Math.round(clampPercent(pct))}% ${filterActive ? 'filtered progress' : 'used'} · ` : ''}
                            {remaining < 0
                              ? `${filterActive ? 'Filtered over by' : 'Over by'} ${fmtMoney(Math.abs(remaining), base)}`
                              : `${fmtMoney(Math.max(0, remaining), base)} ${filterActive ? 'filtered remaining vs planned' : 'remaining'}`}
                          </p>
                          <p className="muted small">
                            {b.start_date && b.end_date
                              ? `Budget period ${fmtDate(b.start_date)} – ${fmtDate(b.end_date)} · `
                              : ''}
                            {b.trading_excluded
                              ? 'Trading PnL excluded while Finance filters are active — filtered actual from transactions only'
                              : filterActive
                                ? 'Actual from filtered transactions only'
                                : 'Actual from all transactions in the budget period'}
                            {b.account_id ? ` · Account: ${userText(accountName(b.account_id))}` : ''}
                            {b.category_id ? ` · Category: ${presetText(b.category_name || categoryName(b.category_id))}` : ''}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="card"><Empty
                    title={activeFilterCount ? 'No budgets match these filters' : 'No budgets yet'}
                    hint={activeFilterCount
                      ? 'No budget period overlaps the selected period with a matching account/category/type scope. Clear a filter to see more budgets.'
                      : 'Create expense, income, saving or category budgets in the Budgets view and track actual progress against them here.'} /></div>
                )}
                {go && (!modules || modules.budget !== false) && (
                  <p className="muted small" style={{ marginTop: 16 }}>
                    Creating and editing budgets happens in the{' '}
                    <button type="button" className="link-btn" onClick={() => go('budgets')}>Budgets view</button>.
                  </p>
                )}
              </section>
            )}

            {tab === 'goals' && (
              <section className="section-box page-section-box" aria-label="Savings goals">
                <SectionHead title={`Savings goals — ${periodLabel}${filterActive ? ' · Filtered' : ''}`}
                  sub={filterActive
                    ? 'Each main amount is the filtered contribution from linked Saving transactions matching the top filter only, with filtered progress/remaining against the target. Overall saved-so-far is not shown while filters are active.'
                    : 'No filters: overall saved-so-far, target, progress and remaining.'}
                  action={addBtn('goals', 'Add goal')} />
                {goalRows.length ? (
                  <div className="grid grid-2">{goalRows.map((g) => {
                    const displayAmount = firstDefined(
                      g.display_amount,
                      filterActive ? g.filtered_contribution : g.current_amount, 0,
                    );
                    const progress = g.display_progress_percent != null
                      ? Number(g.display_progress_percent)
                      : (g.target_amount > 0
                        ? (Number(displayAmount) / Number(g.target_amount)) * 100 : 0);
                    return (
                    <div className="card object-card" key={g.id}>
                      <div className="row"><strong>{userText(g.name)}</strong><span className="spacer" />{rowActions('goals', g)}</div>
                      <p className="stat-label" style={{ marginTop: 12 }}>
                        {filterActive ? `Filtered contribution · ${periodLabel}` : 'Saved so far — overall'}
                      </p>
                      <p><strong className={toneOf(displayAmount)}>{fmtMoney(displayAmount, g.currency)}</strong><span className="muted"> of {fmtMoney(g.target_amount, g.currency)} target</span></p>
                      <Progress value={displayAmount} max={g.target_amount} />
                      <p className="muted small" style={{ marginTop: 8 }}>
                        {g.target_amount > 0 ? `${clampPercent(progress).toFixed(0)}% ${filterActive ? 'filtered progress' : 'saved overall'}` : ''}
                        {g.display_remaining != null
                          ? ` · ${fmtMoney(Math.max(0, Number(g.display_remaining)), g.currency)} ${filterActive ? 'filtered remaining to target' : 'remaining'}`
                          : ''}
                        {g.target_date ? ` · target ${fmtDate(g.target_date)}` : ''}
                      </p>
                      {filterActive && (
                        <p className="muted small">
                          {countLabel(g.filtered_contribution_count || 0, 'saving transaction')} matching the filters
                          {g.currency !== base && g.display_amount_base != null
                            && ` · ≈ ${fmtMoney(g.display_amount_base, base)}`}
                          {' · Overall saved-so-far excluded while filters are active.'}
                        </p>
                      )}
                    </div>);
                  })}
                  </div>
                ) : <div className="card"><Empty
                  title={data.goals.length ? 'No goals match these filters' : 'No savings goals yet'}
                  hint={data.goals.length
                    ? 'Goals belong to the Saving type — include Saving in the Type filter (or a Saving subtype) to see them.'
                    : 'Set a target and track your progress toward it. Link Saving transactions to a goal when you record them.'} /></div>}
              </section>
            )}

            {tab === 'debts' && (
              <section className="section-box page-section-box" aria-label="Debts">
                <SectionHead title={`Debts — ${periodLabel}${filterActive ? ' · Filtered' : ''}`}
                  sub={filterActive
                    ? 'Only filtered received / paid / net from linked Debt transactions matching the top filter are shown. Overall amount, paid and remaining are excluded while filters are active.'
                    : 'Money you borrowed and money you lent, grouped by direction with the remaining amount for each. Borrowing adds money to your account; lending takes money out.'} />
                {/* v13.11.0: two prominent add actions, direction
                    preselected in the form. */}
                <div className="debt-add-actions" role="group" aria-label="Add a debt">
                  <button type="button" className="debt-add-action" onClick={() => openDebtForm('owed_by_me')}>
                    <span className="debt-add-icon"><Icon name="plus" size={20} /></span>
                    <span className="debt-add-text">
                      <strong>Add debt I owe</strong>
                      <small>I received money — I must repay it</small>
                    </span>
                  </button>
                  <button type="button" className="debt-add-action" onClick={() => openDebtForm('owed_to_me')}>
                    <span className="debt-add-icon"><Icon name="plus" size={20} /></span>
                    <span className="debt-add-text">
                      <strong>Add debt owed to me</strong>
                      <small>I lent money — they must repay me</small>
                    </span>
                  </button>
                </div>
                {/* Totals summary, both directions. Overall remaining
                    when unfiltered; filtered movement only while a
                    Finance top filter is active. */}
                <div className="card debt-summary kpi-cards debt-summary-figures" aria-label="Debt totals">
                  {filterActive ? (<>
                    <div className="debt-summary-item">
                      <p className="stat-label">Debt I Owe · filtered net · {periodLabel}</p>
                      <p className="stat-value kpi-value-wrap debt-amount">{fmtMoney(Math.abs(debtMovementSummary.owed_by_me.net), base)}</p>
                      <p className="muted small debt-net-caption">{debtNetCaption(debtMovementSummary.owed_by_me.net, 'Net received — still to repay', 'Net paid — repaid more than received')} · Received {fmtMoney(debtMovementSummary.owed_by_me.received, base)} · Paid {fmtMoney(debtMovementSummary.owed_by_me.paid, base)} · {countLabel(debtMovementSummary.owed_by_me.count, 'debt')}</p>
                    </div>
                    <div className="debt-summary-item">
                      <p className="stat-label">Debt Owed To Me · filtered net · {periodLabel}</p>
                      <p className="stat-value kpi-value-wrap debt-amount">{fmtMoney(Math.abs(debtMovementSummary.owed_to_me.net), base)}</p>
                      <p className="muted small debt-net-caption">{debtNetCaption(debtMovementSummary.owed_to_me.net, 'Net received back', 'Net lent out')} · Received {fmtMoney(debtMovementSummary.owed_to_me.received, base)} · Paid {fmtMoney(debtMovementSummary.owed_to_me.paid, base)} · {countLabel(debtMovementSummary.owed_to_me.count, 'debt')}</p>
                    </div>
                    <div className="debt-summary-item">
                      <p className="stat-label">All debts · filtered net</p>
                      <p className="stat-value kpi-value-wrap debt-amount">{fmtMoney(Math.abs(debtMovementSummary.net), base)}</p>
                      <p className="muted small debt-net-caption">{debtNetCaption(debtMovementSummary.net, 'Net received across all debts', 'Net paid across all debts')} · Overall remaining excluded while filters are active</p>
                    </div>
                  </>) : (<>
                    <div className="debt-summary-item">
                      <p className="stat-label">Remaining — Debt I Owe</p>
                      <p className="stat-value kpi-value-wrap debt-amount">{fmtMoney(Math.abs(debtSummary.owed_by_me.remainingBase), base)}</p>
                      <p className="muted small">
                        {countLabel(debtSummary.owed_by_me.openCount, 'open debt')}
                        {debtSummary.owed_by_me.overdueCount ? ` · ${countLabel(debtSummary.owed_by_me.overdueCount, 'overdue debt')}` : ''}
                        {debtSummary.owed_by_me.settledCount ? ` · ${debtSummary.owed_by_me.settledCount} settled` : ''}
                        {` · Paid ${fmtMoney(debtSummary.owed_by_me.paidBase, base)} of ${fmtMoney(debtSummary.owed_by_me.amountBase, base)}`}
                      </p>
                      <DebtCurrencyDetail totals={debtSummary.owed_by_me} base={base} />
                    </div>
                    <div className="debt-summary-item">
                      <p className="stat-label">Remaining — Debt Owed To Me</p>
                      <p className="stat-value kpi-value-wrap debt-amount">{fmtMoney(Math.abs(debtSummary.owed_to_me.remainingBase), base)}</p>
                      <p className="muted small">
                        {countLabel(debtSummary.owed_to_me.openCount, 'open debt')}
                        {debtSummary.owed_to_me.overdueCount ? ` · ${countLabel(debtSummary.owed_to_me.overdueCount, 'overdue debt')}` : ''}
                        {debtSummary.owed_to_me.settledCount ? ` · ${debtSummary.owed_to_me.settledCount} settled` : ''}
                        {` · Received ${fmtMoney(debtSummary.owed_to_me.paidBase, base)} of ${fmtMoney(debtSummary.owed_to_me.amountBase, base)}`}
                      </p>
                      <DebtCurrencyDetail totals={debtSummary.owed_to_me} base={base} />
                    </div>
                    <div className="debt-summary-item">
                      <p className="stat-label">Net debt position</p>
                      <p className={`stat-value kpi-value-wrap debt-amount ${toneOf(debtSummary.netRemainingBase)}`}>{fmtMoney(Math.abs(debtSummary.netRemainingBase), base)}</p>
                      <p className="muted small debt-net-caption">
                        {debtSummary.netRemainingBase > 0
                          ? 'Owed to you, after what you owe'
                          : debtSummary.netRemainingBase < 0
                            ? 'You owe, after what is owed to you'
                            : 'Both directions balance out'}
                        {debtSummary.fxMissingCurrencies.length
                          ? ` · Excludes ${debtSummary.fxMissingCurrencies.join(', ')} (no exchange rate yet)`
                          : ''}
                      </p>
                    </div>
                  </>)}
                </div>
                {/* Local search / direction / status filter */}
                <div className="card debt-toolbar" role="search" aria-label="Search and filter debts">
                  <label className="debt-search">
                    <span className="filter-label">Search debts</span>
                    <input type="search" value={debtQuery} placeholder="Person, title, notes, account…"
                      aria-label="Search debts by person, title, notes or account"
                      onChange={(e) => setDebtQuery(e.target.value)} />
                  </label>
                  <div className="debt-toolbar-group">
                    <span className="filter-label">Direction</span>
                    <div className="segmented debt-direction-filter" role="group" aria-label="Filter by debt direction">
                      {[['all', 'All'], ['owed_by_me', 'I owe'], ['owed_to_me', 'Owed to me']].map(([id, label]) => (
                        <button key={id} type="button" aria-pressed={debtDirectionFilter === id}
                          className={debtDirectionFilter === id ? 'active' : ''}
                          onClick={() => setDebtDirectionFilter(id)}>{label}</button>
                      ))}
                    </div>
                  </div>
                  <label className="debt-status-filter">
                    <span className="filter-label">Status</span>
                    <select value={debtStatusFilter} aria-label="Filter by debt status"
                      onChange={(e) => setDebtStatusFilter(e.target.value)}>
                      <option value="all">All statuses</option>
                      <option value="open">Open</option>
                      <option value="partially_paid">Partially paid</option>
                      <option value="overdue">Overdue</option>
                      <option value="settled">Settled</option>
                    </select>
                  </label>
                  <p className="muted small debt-toolbar-count" role="status">
                    Showing {countLabel(visibleDebtRows.length, 'debt')}
                    {visibleDebtRows.length !== debtRows.length ? ` of ${debtRows.length}` : ''}
                    {debtLocalFilterActive && (
                      <button type="button" className="link-btn" style={{ marginInlineStart: 8 }}
                        onClick={() => { setDebtQuery(''); setDebtDirectionFilter('all'); setDebtStatusFilter('all'); }}>
                        Clear search &amp; filters
                      </button>
                    )}
                  </p>
                </div>
                {visibleDebtRows.length ? debtGroups
                  .filter((group) => debtDirectionFilter === 'all' || group.direction === debtDirectionFilter)
                  .map((group) => {
                    const owedToMe = group.direction === 'owed_to_me';
                    const groupTotals = debtSummary[group.direction];
                    const groupMovement = debtMovementSummary[group.direction];
                    return (
                      <section className="card debt-group" key={group.direction}
                        aria-label={group.label}>
                        <div className="debt-group-head">
                          <div>
                            <h3>{group.label}</h3>
                            <p className="muted small">
                              {countLabel(group.rows.length, 'debt')}
                              {filterActive
                                ? ` · Filtered net ${groupMovement.net < 0 ? 'paid' : 'received'} ${fmtMoney(Math.abs(groupMovement.net), base)}`
                                : ` · Remaining ${fmtMoney(Math.abs(groupTotals.remainingBase), base)}`}
                            </p>
                          </div>
                          <button type="button" className="btn btn-secondary btn-sm"
                            onClick={() => openDebtForm(group.direction)}>
                            <Icon name="plus" size={16} />{owedToMe ? 'Add debt owed to me' : 'Add debt I owe'}
                          </button>
                        </div>
                        {group.rows.length ? (
                          <div className="grid grid-2">{group.rows.map((d) => {
                            const remainingRaw = debtRemaining(d);
                            const remaining = Math.max(0, remainingRaw);
                            const movement = d.filtered_movement || {};
                            const status = debtStatus(d, debtToday);
                            const settledPct = Number(d.amount) > 0
                              ? Math.min(100, Math.max(0, (Number(d.paid_amount || 0) / Number(d.amount)) * 100))
                              : 0;
                            return (
                              <div className={`card debt-card${highlightKey === `debts-${d.id}` ? ' row-just-saved' : ''}`}
                                key={d.id} data-row-key={`debts-${d.id}`}>
                                <div className="debt-card-head">
                                  <div className="debt-card-title">
                                    <strong>{userText(d.name)}</strong>
                                    {d.counterparty && d.counterparty !== d.name && (
                                      <div className="muted small">{owedToMe ? 'Owed by' : 'Owed to'} {userText(d.counterparty)}</div>
                                    )}
                                  </div>
                                  <span className="spacer" />
                                  <span className={`badge debt-status-${status.key}`}>{status.label}</span>
                                  <span className={`badge ${owedToMe ? 'badge-receive' : 'badge-payment'}`}>
                                    {owedToMe ? 'Debt Owed To Me' : 'Debt I Owe'}
                                  </span>
                                </div>
                                {filterActive ? (
                                  <>
                                    <div className="debt-figures kpi-cards">
                                      <div className="debt-figure"><div className="stat-label">Filtered received</div><strong>{fmtMoney(d.display_received ?? movement.received ?? 0, d.currency)}</strong></div>
                                      <div className="debt-figure"><div className="stat-label">Filtered paid</div><strong>{fmtMoney(d.display_paid ?? movement.paid ?? 0, d.currency)}</strong></div>
                                      <div className="debt-figure"><div className="stat-label">Filtered net {(d.display_net ?? movement.net ?? 0) < 0 ? 'paid' : 'received'}</div><strong className="debt-amount kpi-value-wrap">{fmtMoney(Math.abs(d.display_net ?? movement.net ?? 0), d.currency)}</strong></div>
                                    </div>
                                    <p className="muted small">
                                      {countLabel(movement.count || 0, 'debt transaction')} matching the filters · {periodLabel}.
                                      Overall amount/remaining excluded while filters are active.
                                    </p>
                                  </>
                                ) : (
                                  <>
                                    <div className="debt-figures kpi-cards">
                                      <div className="debt-figure"><div className="stat-label">Amount — overall</div><strong>{fmtMoney(d.display_amount ?? d.amount, d.currency)}</strong></div>
                                      <div className="debt-figure"><div className="stat-label">{owedToMe ? 'Received — overall' : 'Paid — overall'}</div><strong>{fmtMoney(d.display_paid_amount ?? d.paid_amount ?? 0, d.currency)}</strong></div>
                                      <div className="debt-figure"><div className="stat-label">Remaining — overall</div><strong>{fmtMoney(d.display_remaining ?? remaining, d.currency)}</strong></div>
                                    </div>
                                    <Progress value={d.display_paid_amount ?? d.paid_amount ?? 0} max={d.display_amount ?? d.amount}
                                      tone={status.key === 'settled' ? 'complete' : undefined}
                                      label={`${owedToMe ? 'Received' : 'Paid'} progress for ${userText(d.name)}`} />
                                    <p className="muted small">
                                      {status.key === 'settled'
                                        ? 'Settled in full.'
                                        : owedToMe
                                          ? `${Math.round(settledPct)}% received · ${fmtMoney(remaining, d.currency)} still owed to you`
                                          : `${Math.round(settledPct)}% paid · ${fmtMoney(remaining, d.currency)} still to repay`}
                                      {d.currency !== base && d.remaining_amount_base != null
                                        ? ` · ≈ ${fmtMoney(Math.max(0, d.remaining_amount_base), base)} remaining`
                                        : d.currency !== base && remaining > 0
                                          ? ` · No ${d.currency} exchange rate yet — excluded from ${base} totals`
                                          : ''}
                                    </p>
                                  </>
                                )}
                                <p className="debt-meta">
                                  {!filterActive && (d.increase_history || []).length ? (<>
                                    {Number(d.applied_amount) > 0 && <>Applied to account: <strong>{fmtMoney(d.applied_amount, d.currency)}</strong>. </>}
                                    {Number(d.record_only_amount) > 0 && <>Record only: <strong>{fmtMoney(d.record_only_amount, d.currency)}</strong> (no balance change). </>}
                                    {Number(d.unapplied_amount) > 0 && <>Not applied yet: <strong>{fmtMoney(d.unapplied_amount, d.currency)}</strong>. </>}
                                  </>) : d.applied_to_account
                                    ? <>{owedToMe ? 'Lent from' : 'Received into'} <strong>{userText(d.account_name || accountName(d.account_id))}</strong>{d.start_date ? ` on ${fmtDate(d.start_date)}` : ''}.</>
                                    : d.record_only
                                      ? 'Record only — no account balance was changed.'
                                      : 'Not applied to an account yet — the balance has not changed.'}
                                  {d.due_date ? <> Due <strong className={status.key === 'overdue' ? 'neg' : undefined}>{fmtDate(d.due_date)}</strong>{status.key === 'overdue' ? ' (overdue)' : ''}.</> : ''}
                                  {!filterActive && remainingRaw < 0 ? ` Overpaid by ${fmtMoney(Math.abs(remainingRaw), d.currency)}.` : ''}
                                  {d.notes ? ` ${userText(d.notes)}` : ''}
                                </p>
                                {!filterActive && (d.increase_history || []).length > 0 && (
                                  <div className="debt-history" aria-label={`History for ${userText(d.name)}`}>
                                    <p className="stat-label">History</p>
                                    <ul className="debt-history-list">
                                      <li className="debt-history-row">
                                        <span className="debt-history-main">
                                          <strong>Initial{d.start_date ? ` — ${fmtDate(d.start_date)}` : ''}</strong>
                                          <small>{d.initial_applied
                                            ? `${owedToMe ? 'Lent from' : 'Received into'} ${userText(d.account_name || accountName(d.account_id))}`
                                            : 'Record only / not applied to an account'}</small>
                                        </span>
                                        <strong className="debt-history-amount">{fmtMoney(d.initial_amount ?? d.amount, d.currency)}</strong>
                                      </li>
                                      {d.increase_history.map((entry) => (
                                        <li className="debt-history-row" key={entry.id}>
                                          <span className="debt-history-main">
                                            <strong>{debtIncreaseLabel(d.direction)}{entry.date ? ` — ${fmtDate(entry.date)}` : ''}</strong>
                                            <small>
                                              {entry.applied
                                                ? `${owedToMe ? 'Taken from' : 'Added to'} ${userText(entry.account_name || accountName(entry.account_id))}`
                                                : 'Record only — no balance change'}
                                              {entry.notes ? ` · ${userText(entry.notes)}` : ''}
                                            </small>
                                          </span>
                                          <strong className="debt-history-amount">+{fmtMoney(entry.amount, d.currency)}</strong>
                                          <span className="debt-history-actions">
                                            <button type="button" className="btn btn-ghost btn-sm"
                                              aria-label={`Edit ${debtIncreaseLabel(d.direction).toLowerCase()} entry of ${fmtMoney(entry.amount, d.currency)} for ${userText(d.name)}`}
                                              onClick={() => setDebtAction({ mode: 'increase-edit', debt: d, entry })}>Edit</button>
                                            <button type="button" className="btn btn-ghost btn-sm"
                                              aria-label={`Delete ${debtIncreaseLabel(d.direction).toLowerCase()} entry of ${fmtMoney(entry.amount, d.currency)} for ${userText(d.name)}`}
                                              onClick={() => setDeletingIncrease({ debt: d, entry })}>Delete</button>
                                          </span>
                                        </li>
                                      ))}
                                    </ul>
                                  </div>
                                )}
                                <div className="debt-actions">
                                  <button type="button" className="btn btn-gold debt-primary debt-add-more"
                                    aria-label={`Add more to ${userText(d.name)} — ${owedToMe ? 'lent more' : 'borrowed more'}`}
                                    onClick={() => setDebtAction({ mode: 'increase', debt: d })}>
                                    <Icon name="plus" size={16} />Add more — {owedToMe ? 'lent more' : 'borrowed more'}
                                  </button>
                                  {Number(d.unapplied_amount ?? (d.applied_to_account ? 0 : d.amount)) > moneyTolerance(d.currency) && (
                                    <button className="btn" onClick={() => setDebtAction({ mode: 'apply', debt: d })}>
                                      Apply to account
                                    </button>
                                  )}
                                  {remaining > 0 && (
                                    <button className="btn"
                                      onClick={() => setDebtAction({ mode: 'pay', debt: d })}>
                                      {owedToMe ? 'Record received' : 'Record payment'}
                                    </button>
                                  )}
                                  <button className="btn btn-ghost" onClick={() => setEditing({ kind: 'debts', item: d })}>Edit</button>
                                  <button className="btn btn-ghost" onClick={() => setDeleting({ kind: 'debts', item: d })}>Delete</button>
                                </div>
                              </div>
                            );
                          })}</div>
                        ) : (
                          <div className="debt-group-empty">
                            <p className="muted small">
                              {owedToMe
                                ? 'No money lent out matches. Add a debt owed to you and it will be tracked here.'
                                : 'No money borrowed matches. Add a debt you owe and it will be tracked here.'}
                            </p>
                            <button type="button" className="btn btn-ghost btn-sm"
                              onClick={() => openDebtForm(group.direction)}>
                              <Icon name="plus" size={16} />{owedToMe ? 'Add debt owed to me' : 'Add debt I owe'}
                            </button>
                          </div>
                        )}
                      </section>
                    );
                  }) : <div className="card"><Empty
                  title={debtLocalFilterActive && debtRows.length
                    ? 'No debts match your search'
                    : data.debts.length ? 'No debts match these filters' : 'No debts recorded'}
                  hint={debtLocalFilterActive && debtRows.length
                    ? 'Try a different person or title, or clear the search and status filter to see every debt again.'
                    : data.debts.length
                      ? 'Debts belong to the Debt type and their account — check the Type, Subtype and Account filters.'
                      : 'Use “Add debt I owe” when you receive money you must repay, or “Add debt owed to me” when you lend money. The remaining amount is tracked here until it is settled.'} /></div>}
              </section>
            )}

            {tab === 'calendar' && (
              <CalendarView calendar={calendar} summary={summary} month={calendarMonth}
                base={base} periodMonth={month} periodLabel={periodLabel}
                activeFilterCount={activeFilterCount} />
            )}
          </>
        )}

      {editing && (
        <FinanceForm kind={editing.kind} item={editing.item} presetDirection={editing.presetDirection}
          data={data} tradingAccounts={tradingAccounts} month={calendarMonth} base={base} rates={rates}
          onClose={() => setEditing(null)} onSaved={(stayOpen, saved) => { if (!stayOpen) setEditing(null); setNotice(stayOpen ? 'Transaction saved. Add the next one.' : 'Saved.'); if (saved) setHighlightKey(rowKeyOf(saved.endpoint, saved.id)); load(true); }} />
      )}
      {debtAction && (
        <DebtActionModal mode={debtAction.mode} debt={debtAction.debt} entry={debtAction.entry} accounts={data.accounts}
          onClose={() => setDebtAction(null)}
          onSaved={(msg) => {
            setDebtAction(null); setNotice(msg);
            setHighlightKey(rowKeyOf('debts', debtAction.debt.id));
            load(true);
          }} />
      )}
      {showImport && (
        <StatementImport accounts={data.accounts} hierarchy={data.hierarchy}
          onClose={() => setShowImport(false)}
          onImported={(count) => {
            setNotice(`Imported ${count} transaction${count === 1 ? '' : 's'} from bank statement.`);
            load(true);
          }} />
      )}
      {showDeleteAll && (
        <DeleteAllTransactions accounts={data.accounts} go={go}
          onClose={() => setShowDeleteAll(false)}
          onRefresh={() => load(true)}
          onDone={(message) => { setShowDeleteAll(false); setNotice(message); load(true); }} />
      )}
      {deletingIncrease && (
        <ConfirmDelete
          name={`${debtIncreaseLabel(deletingIncrease.debt.direction).toLowerCase()} entry of ${fmtMoney(deletingIncrease.entry.amount, deletingIncrease.debt.currency)}`}
          note={`The debt total will go from ${fmtMoney(deletingIncrease.debt.amount, deletingIncrease.debt.currency)} to ${fmtMoney(Number(deletingIncrease.debt.amount) - Number(deletingIncrease.entry.amount), deletingIncrease.debt.currency)} and the remaining amount will fall by the same ${fmtMoney(deletingIncrease.entry.amount, deletingIncrease.debt.currency)}. ${deletingIncrease.entry.applied ? 'The account movement will also be removed, so the balance goes back.' : 'It was record only, so no account balance changes.'} ${deletingIncrease.debt.direction === 'owed_to_me' ? 'Received' : 'Paid'} so far stays ${fmtMoney(deletingIncrease.debt.paid_amount || 0, deletingIncrease.debt.currency)}.`}
          onCancel={() => setDeletingIncrease(null)}
          onConfirm={async () => {
            const { debt, entry } = deletingIncrease;
            await api(`/debts/${debt.id}/increases/${encodeURIComponent(entry.id)}`, { method: 'DELETE' });
            setDeletingIncrease(null);
            setNotice(`History entry deleted. Total is now ${fmtMoney(Number(debt.amount) - Number(entry.amount), debt.currency)}.`);
            setHighlightKey(rowKeyOf('debts', debt.id));
            load(true);
          }} />
      )}
      {deleting && (
        <ConfirmDelete name={userText(deleting.item.name) || descriptionText(deleting.item) || 'this item'}
          note={deleting.kind === 'debts'
            ? 'The money movements created for this debt (the amount received or lent, every “Add more” increase applied to an account, and its repayments) will also be removed, so account balances go back. Transactions you recorded yourself stay.'
            : ''}
          onCancel={() => setDeleting(null)} onConfirm={doDelete} />
      )}
    </div>
  );
}

/** Per-currency remaining under a direction total, shown only when
 * it adds information: more than one currency, or a currency with
 * no exchange rate that is excluded from the base total. */
function DebtCurrencyDetail({ totals, base }) {
  const entries = Object.entries(totals?.byCurrency || {})
    .filter(([, v]) => v.remaining > 0);
  const fxMissing = totals?.fxMissingCurrencies || [];
  if (entries.length <= 1 && !fxMissing.length) return null;
  return (
    <p className="muted small debt-currency-detail">
      Remaining by currency: {entries.map(([currency, v]) => (
        `${fmtMoney(v.remaining, currency)}${fxMissing.includes(currency) ? ` (no rate — excluded from ${base} total)` : ''}`
      )).join(' · ')}
    </p>
  );
}

function FinanceFilterBar({
  month, setMonth, hierarchy, accounts,
  typeIds, setTypeIds, subtypeIds, setSubtypeIds,
  categoryIds, setCategoryIds, accountIds, setAccountIds,
  activeFilterCount, clearFilters, openSheet,
}) {
  const typeName = (id) => hierarchy.types.find((t) => String(t.id) === String(id))?.name || '';
  const subtypeLabel = (id) => {
    const sub = hierarchy.subtypes.find((st) => String(st.id) === String(id));
    if (!sub) return 'Subtype';
    const parent = hierarchy.types.find((t) => String(t.id) === String(sub.type_id));
    return parent ? `${presetText(parent.name)} · ${presetText(sub.name)}` : presetText(sub.name);
  };
  const categoryLabel = (id) => {
    const cat = (hierarchy.categories || []).find((c) => String(c.id) === String(id));
    if (!cat) return 'Category';
    return presetText(cat.label || cat.name);
  };
  const accountLabel = (id) => accounts.find((a) => String(a.id) === String(id))?.name || '';
  const groups = [
    ['type', 'Type', typeIds, 'All types'],
    ['subtype', 'Subtype', subtypeIds, 'All subtypes'],
    ['category', 'Category', categoryIds, 'All categories'],
    ['account', 'Account', accountIds, 'All accounts'],
  ];
  const chip = (key, id, label, remove) => (
    <button key={`${key}-${id}`} type="button" className="filter-chip"
      onClick={remove} aria-label={`Remove ${key} filter ${label}`}>
      {label}<span aria-hidden="true">×</span>
    </button>
  );
  return (
    <div className="card filter-bar" role="region" aria-label="Finance filters">
      <div className="filter-bar-row">
        <div className="filter-group">
          <span className="filter-label">Period</span>
          <div className="filter-period">
            <MonthPicker value={month} placeholder="All time" ariaLabel="Choose a month"
              onChange={(v) => setMonth(v || '')} />
          </div>
        </div>
        {groups.map(([kind, label, ids, allLabel]) => (
          <div className="filter-group" key={kind}>
            <span className="filter-label">{label}</span>
            <button type="button" className={`filter-btn filter-select ${ids.length ? 'active' : ''}`}
              onClick={() => openSheet(kind)} aria-haspopup="dialog">
              {ids.length ? `${ids.length} selected` : allLabel}<Icon name="chevronDown" size={16} />
            </button>
          </div>
        ))}
        {activeFilterCount > 0 && (
          <button type="button" className="btn btn-ghost filter-clear" onClick={clearFilters}>
            Clear all filters
          </button>
        )}
      </div>
      {activeFilterCount === 0 ? (
        <p className="filter-summary is-idle">No filters: overall amounts, opening balances included.</p>
      ) : (
        <div className="filter-chips" aria-label="Active filters">
          <span className="filter-summary">{activeFilterCount} filter{activeFilterCount === 1 ? '' : 's'} active — all Finance amounts are filtered-only (opening/overall excluded):</span>
          {month && chip('period', month, monthLabel(month), () => setMonth(''))}
          {typeIds.map((id) => chip('type', id, presetText(typeName(id)) || 'Type',
            () => setTypeIds(typeIds.filter((x) => String(x) !== String(id)))))}
          {subtypeIds.map((id) => chip('subtype', id, subtypeLabel(id),
            () => setSubtypeIds(subtypeIds.filter((x) => String(x) !== String(id)))))}
          {categoryIds.map((id) => chip('category', id, categoryLabel(id),
            () => setCategoryIds(categoryIds.filter((x) => String(x) !== String(id)))))}
          {accountIds.map((id) => chip('account', id, userText(accountLabel(id)) || 'Account',
            () => setAccountIds(accountIds.filter((x) => String(x) !== String(id)))))}
        </div>
      )}
    </div>
  );
}

function FilterSheet({
  kind, hierarchy, accounts,
  typeIds, setTypeIds, subtypeIds, setSubtypeIds,
  categoryIds, setCategoryIds, accountIds, setAccountIds, onClose,
}) {
  const [search, setSearch] = useState('');
  const toggleIn = (ids, setIds) => (id) => {
    const on = ids.map(String).includes(String(id));
    setIds(on ? ids.filter((x) => String(x) !== String(id)) : [...ids, id]);
  };
  const toggleType = (id) => {
    const on = typeIds.map(String).includes(String(id));
    const next = on ? typeIds.filter((x) => String(x) !== String(id)) : [...typeIds, id];
    setTypeIds(next);
    if (next.length) {
      // Keep subtype choices consistent with the chosen types.
      const allowed = new Set(hierarchy.subtypes
        .filter((st) => next.map(String).includes(String(st.type_id))).map((st) => String(st.id)));
      setSubtypeIds(subtypeIds.filter((x) => allowed.has(String(x))));
    }
  };
  const toggleSubtype = toggleIn(subtypeIds, setSubtypeIds);
  const toggleCategory = toggleIn(categoryIds, setCategoryIds);
  const toggleAccount = toggleIn(accountIds, setAccountIds);
  const visibleTypes = hierarchy.types.filter((t) => !t.archived || typeIds.map(String).includes(String(t.id)));
  const subtypeGroups = visibleTypes
    .filter((t) => !typeIds.length || typeIds.map(String).includes(String(t.id)))
    .map((t) => ({
      type: t,
      subs: hierarchy.subtypes.filter((st) => String(st.type_id) === String(t.id)
        && (!st.archived || subtypeIds.map(String).includes(String(st.id)))),
    }))
    .filter((g) => g.subs.length);
  const needle = search.trim().toLowerCase();
  const categoryGroups = groupCategories(
    (hierarchy.categories || []).filter((c) => !c.archived
      || categoryIds.map(String).includes(String(c.id))),
    hierarchy,
  ).map((group) => ({
    ...group,
    options: group.options.filter((c) => !needle
      || `${group.label} ${c.name}`.toLowerCase().includes(needle)),
  })).filter((g) => g.options.length);
  const visibleAccounts = accounts.filter((a) => !a.archived
    || accountIds.map(String).includes(String(a.id)));
  const config = {
    type: {
      title: 'Filter by type', count: typeIds.length, allLabel: 'All types',
      hint: 'Choose one or more types. Nothing selected means all types are shown in every tab. Transfers appear only when Transfer is selected (or no type is selected).',
      clear: () => { setTypeIds([]); setSubtypeIds([]); },
    },
    subtype: {
      title: 'Filter by subtype', count: subtypeIds.length, allLabel: 'All subtypes',
      hint: `Choose one or more subtypes. Nothing selected means all subtypes are shown. Transfers appear only when Internal Transfer is selected (or no subtype is selected).${typeIds.length ? ' Showing subtypes of your selected types.' : ''}`,
      clear: () => setSubtypeIds([]),
    },
    category: {
      title: 'Filter by category', count: categoryIds.length, allLabel: 'All categories',
      hint: 'Choose one or more categories. Nothing selected means all categories are shown. A selected category also matches its sub-categories. Category combines with the other filters (all must match).',
      clear: () => setCategoryIds([]),
    },
    account: {
      title: 'Filter by account', count: accountIds.length, allLabel: 'All accounts',
      hint: 'Choose one or more accounts. Nothing selected means all accounts are shown. A transfer shows when either its From or its To account is selected, and only the selected side counts. While any filter is active, account amounts are filtered net movements — opening and overall balances are excluded.',
      clear: () => setAccountIds([]),
    },
  }[kind];
  const option = (id, on, onToggle, content) => (
    <label key={id} className={`filter-option ${on ? 'active' : ''}`}>
      <input type="checkbox" checked={on} onChange={() => onToggle(id)} />
      {content}
    </label>
  );
  return (
    <Modal title={config.title} onClose={onClose}>
      <p className="muted small" style={{ marginTop: 0 }}>{config.hint}</p>
      {kind === 'category' && (
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)}
          placeholder="Search categories" aria-label="Search categories"
          style={{ width: '100%', marginBottom: 12 }} />
      )}
      <div className="filter-options">
        {kind === 'type' && visibleTypes.map((t) => option(
          t.id, typeIds.map(String).includes(String(t.id)), toggleType,
          <>
            <span className="filter-dot" style={{ background: typeColor(t) }} />
            <span>{presetText(t.name)}{t.archived ? ' (archived)' : ''}</span>
          </>,
        ))}
        {kind === 'subtype' && subtypeGroups.map(({ type, subs }) => (
          <div key={type.id} className="filter-group-block">
            <div className="filter-group-title">
              <span className="filter-dot" style={{ background: typeColor(type) }} />{presetText(type.name)}
            </div>
            {subs.map((st) => option(
              st.id, subtypeIds.map(String).includes(String(st.id)), toggleSubtype,
              <span>{presetText(type.name)} · {presetText(st.name)}{st.archived ? ' (archived)' : ''}</span>,
            ))}
          </div>
        ))}
        {kind === 'subtype' && !subtypeGroups.length && (
          <p className="muted small">No subtypes for the selected types yet — add them in Settings → Types &amp; Subtypes.</p>
        )}
        {kind === 'category' && categoryGroups.map((group) => (
          <div key={group.label} className="filter-group-block">
            <div className="filter-group-title">{presetText(group.label)}</div>
            {group.options.map((c) => option(
              c.id, categoryIds.map(String).includes(String(c.id)), toggleCategory,
              <span>{presetText(group.label)} · {presetText(c.name)}{c.archived ? ' (archived)' : ''}</span>,
            ))}
          </div>
        ))}
        {kind === 'category' && !categoryGroups.length && (
          <p className="muted small">{needle
            ? 'No categories match your search.'
            : 'No categories yet — add them in Settings → Types & Subtypes.'}</p>
        )}
        {kind === 'account' && visibleAccounts.map((a) => option(
          a.id, accountIds.map(String).includes(String(a.id)), toggleAccount,
          <>
            <span>{userText(a.name)}{a.archived ? ' (archived)' : ''}</span>
            <span className="badge">{a.currency}</span>
            {a.type && <span className="muted small">{a.type.charAt(0).toUpperCase() + a.type.slice(1)}</span>}
          </>,
        ))}
        {kind === 'account' && !visibleAccounts.length && (
          <p className="muted small">No accounts yet — add one in the Accounts tab.</p>
        )}
      </div>
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={config.clear}>
          {config.allLabel}
        </button>
        <button type="button" className="btn btn-gold" onClick={onClose}>
          {config.count ? `Show ${config.count} selected` : 'Done'}
        </button>
      </div>
    </Modal>
  );
}

/**
 * Types tab: filtered counts/totals per type and subtype (transfers
 * included as Transfer → Internal Transfer when the filter includes
 * them), then the structure manager, which always lists every type
 * because it edits the structure itself.
 */
function TypesTab({ summary, hierarchy, base, periodLabel, activeFilterCount, go, onChanged }) {
  const byType = summary?.by_type || summary?.breakdowns?.by_type || [];
  const bySubtype = summary?.by_subtype || summary?.breakdowns?.by_subtype || [];
  const typeOrder = new Map(hierarchy.types.map((t, i) => [String(t.id), i]));
  const sortedTypes = [...byType].sort((a, b) => (
    (typeOrder.get(String(a.type_id)) ?? 100) - (typeOrder.get(String(b.type_id)) ?? 100)
    || Number(b.total || 0) - Number(a.total || 0)));
  const subtypeRows = [...bySubtype].sort((a, b) => (
    (typeOrder.get(String(a.type_id)) ?? 100) - (typeOrder.get(String(b.type_id)) ?? 100)
    || Number(b.total || 0) - Number(a.total || 0)));
  const typeName = (id) => hierarchy.types.find((t) => String(t.id) === String(id))?.name;
  const countText = (row) => {
    const parts = [];
    if (row.transactions_count) parts.push(countLabel(row.transactions_count, 'transaction'));
    if (row.transfers_count) parts.push(countLabel(row.transfers_count, 'transfer'));
    return parts.length ? parts.join(' · ') : countLabel(row.count || 0, 'entry', 'entries');
  };
  const table = (title, rows, labelOf) => (
    <div className="card" style={{ marginTop: 16 }}>
      <h3>{title}</h3>
      {rows.length ? (
        <Scrollable innerClassName="table-wrap card-table-wrap" label={title}><table className="breakdown-table card-table">
          <thead><tr>
            <th>Name</th><th>Count</th><th>Receive (+)</th><th>Payment (−)</th>
            <th>Net</th><th>Total movement</th>
          </tr></thead>
          <tbody>{rows.map((row, i) => (
            <tr key={`${row.type_id || ''}-${row.subtype_id || ''}-${row.name}-${i}`}>
              <td data-label="Name">
                <span className="filter-dot" style={{ background: row.color || '#00cdc6', display: 'inline-block', marginInlineEnd: 8 }} />
                <strong>{labelOf(row)}</strong>
              </td>
              <td data-label="Count">{countText(row)}</td>
              <td className="amount-cell pos" data-label="Receive (+)">{fmtMoney(row.receive || 0, base)}</td>
              <td className="amount-cell neg" data-label="Payment (−)">{fmtMoney(row.payment || 0, base)}</td>
              <td className={`amount-cell ${toneOf(row.net)}`} data-label="Net"><strong>{fmtMoney(row.net || 0, base)}</strong></td>
              <td className="amount-cell" data-label="Total movement">{fmtMoney(row.total || 0, base)}</td>
            </tr>
          ))}</tbody>
        </table></Scrollable>
      ) : (
        <Empty title="No entries match these filters"
          hint="Counts and totals here follow the top filter exactly — clear a filter to see more." />
      )}
    </div>
  );
  return (
    <section className="section-box page-section-box" aria-label="Types and subtypes">
      <SectionHead title={`Types & Subtypes — ${periodLabel}`}
        sub={activeFilterCount
          ? 'Filtered counts and totals from the filtered transactions only, plus filtered transfers under Transfer → Internal Transfer. Amounts in '
            + `${base}. The manager below still lists every type because it edits the structure.`
          : `Overall counts and totals from every transaction, plus transfers under Transfer → Internal Transfer. Amounts in ${base}.`}
        action={go ? <button className="btn btn-ghost btn-sm" onClick={() => go('settings', 'types')}>Open in Settings</button> : null} />
      {table(activeFilterCount ? 'By type — filtered' : 'By type — overall', sortedTypes, (row) => presetText(row.name))}
      {table(activeFilterCount ? 'By subtype — filtered' : 'By subtype — overall', subtypeRows, (row) => {
        const parent = typeName(row.type_id);
        return parent && !String(row.name).startsWith(parent)
          ? `${presetText(parent)} · ${presetText(row.name)}` : presetText(row.name);
      })}
      <SectionHead title="Manage types & subtypes"
        sub="The same manager as in Settings — changes here apply everywhere. It always shows the full structure, filtered or not." />
      <TypesManager onChanged={onChanged} />
    </section>
  );
}

function CalendarView({ calendar, summary, month, base, periodMonth, periodLabel, activeFilterCount }) {
  const [y, m] = month.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const startOffset = (first.getDay() + 6) % 7; // Monday first
  const daysInMonth = new Date(y, m, 0).getDate();
  const byDate = {};
  (calendar?.days || []).forEach((d) => { byDate[String(d.date).slice(0, 10)] = d; });
  const cells = [...Array(startOffset).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => i + 1)];
  const breakdown = normalizeBreakdown(calendar?.by_category);

  return (
    <section className="section-box page-section-box" aria-label="Financial calendar and cash-flow analysis">
      <SectionHead title={`Financial calendar — ${monthLabel(month)}`}
        sub={periodMonth
          ? `Only transactions and transfers matching your filters in ${periodLabel}; every amount is filtered-only and opening/overall balances are excluded. Day net movement includes transfer sides; transfers never count as income or expenses.`
          : activeFilterCount
            ? `All time is selected, so the calendar shows the current month (${monthLabel(month)}) as its navigation month — pick a period above to view another month. Only entries matching your other filters appear, and every amount is filtered-only.`
            : `No filters: the calendar shows the current month (${monthLabel(month)}) as its navigation month — pick a period above to view another month. Day amounts are that month's entries; opening balances are not part of a calendar day.`} />
      <div className="card">
        <div className="cal-grid">
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div className="cal-head" key={d}>{d}</div>)}
          {cells.map((day, i) => {
            if (!day) return <div className="cal-day blank" key={`b${i}`} />;
            const key = `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
            const d = byDate[key];
            const count = Array.isArray(d?.transactions) ? d.transactions.length : d?.transactions;
            const transferCount = d?.transfers_count
              ?? (Array.isArray(d?.transfers) ? d.transfers.length : 0);
            const saving = firstDefined(d?.saving, d?.savings);
            const debt = d?.debt;
            const netMovement = firstDefined(d?.net_movement, d?.net);
            const hasAny = d && (Number(d.income) || Number(d.expense) || Number(saving)
              || Number(debt) || transferCount || Number(netMovement));
            return (
              <div className={`cal-day ${key === today() ? 'today' : ''}`} key={key}>
                <div className="d">{day.toLocaleString(getNumberLocale())}</div>
                {hasAny ? (
                  <>
                    {Number(d.income) > 0 && <span className="amt pos">+{fmtMoney(d.income, base)}</span>}
                    {Number(d.expense) > 0 && <span className="amt neg">−{fmtMoney(d.expense, base)}</span>}
                    {Number(saving) !== 0 && saving != null && <span className="amt accent">Saving {fmtMoney(saving, base)}</span>}
                    {Number(debt) !== 0 && debt != null && <span className="amt gold">Debt {fmtMoney(Math.abs(Number(debt)), base)}</span>}
                    {transferCount > 0 && (
                      <span className="amt muted">
                        Transfer {fmtMoney(d.transfer_net || 0, base)}
                        {` (${countLabel(transferCount, 'transfer')})`}
                      </span>
                    )}
                    <span className={`amt ${toneOf(netMovement)}`} title="Net movement: received minus paid, including transfer sides"><strong className="u-full">{fmtMoney(netMovement, base)}</strong><strong className="u-short" aria-hidden="true">{shortAmount(netMovement)}</strong></span>
                    {count ? <span className="amt muted">{countLabel(count, 'txn')}</span> : null}
                  </>
                ) : <span className="muted">·</span>}
              </div>
            );
          })}
        </div>
      </div>

      <SectionHead title={`Cash-flow analysis — ${periodLabel}`}
        sub={activeFilterCount
          ? 'Filtered income vs expenses from the filtered transactions only, with saving, debt and transfer movements shown separately. Opening and overall balances are excluded.'
          : 'Overall income vs expenses for every month containing entries, with saving, debt and transfer movements shown separately.'} />
      <CashFlowChart rows={normalizeDebtRows(summary?.cashflow_filtered || [])} base={base} />
      {breakdown.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <h3>By category — {monthLabel(month)} (filtered)</h3>
          <p className="muted small">Transactions and transfer categories in this calendar month matching the top filter only.</p>
          {breakdown.map((c) => {
            const raw = c.raw || {};
            const path = [presetText(raw.type_name || c.type), presetText(raw.subtype_name), raw.direction ? directionLabel(raw.direction) : null]
              .filter(Boolean).join(' · ');
            return (
              <div className="list-item" key={`${c.name}-${path}`}>
                <span>{presetText(c.name)}{path ? <span className="muted small"> · {path}</span> : null}</span>
                <strong>{fmtMoney(c.value, base)}</strong>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function DirectionToggle({ value, onChange }) {
  return (
    <div className="segmented direction-toggle" role="group" aria-label="Direction">
      {DIRECTIONS.map((d) => (
        <button key={d.id} type="button" title={d.hint}
          className={value === d.id ? `active dir-${d.id}` : ''}
          aria-pressed={value === d.id} onClick={() => onChange(d.id)}>
          {d.sign} {d.label}
        </button>
      ))}
    </div>
  );
}

function FinanceForm({ kind, item, presetDirection, data, tradingAccounts, month, base, rates = [], onClose, onSaved }) {
  const isEdit = Boolean(item?.id);
  const hierarchy = data.hierarchy || { types: [], subtypes: [], categories: data.categories };
  // All types incl. Transfer: choosing Transfer switches this same form to
  // the from/to transfer fields and saves a real internal transfer.
  const txTypes = hierarchy.types;
  const editingTransfer = kind === 'transactions' && Boolean(sideKey(item, 'from'));

  const [form, setForm] = useState(() => {
    const described = kind === 'transactions' && item ? describeTransaction(item, hierarchy) : null;
    const defaultType = (editingTransfer ? txTypes.find((t) => typeKeyOf(t) === 'transfer') : null)
      || described?.type
      || txTypes.find((t) => typeKeyOf(t) === 'expenses' && !t.archived)
      || txTypes.find((t) => !t.archived) || txTypes[0];
    const defaultSubtype = described?.subtype
      || subtypesOf(hierarchy, defaultType?.id).find((s) => !s.archived)
      || subtypesOf(hierarchy, defaultType?.id)[0];
    return {
      name: item?.name || '', counterparty: item?.counterparty || '',
      type: item?.type || (kind === 'accounts' ? 'bank' : 'expense'),
      type_id: defaultType?.id ?? '',
      subtype_id: defaultSubtype?.id ?? '',
      direction: normalizeDirection(item?.direction) || described?.direction
        || defaultDirection(defaultType, defaultSubtype),
      goal_id: item?.goal_id || '',
      debt_id: item?.debt_id || '',
      // A transfer row carries from_currency (no currency of its own);
      // converting it to a transaction must not silently re-denominate
      // the amount into the base currency.
      currency: item?.currency || item?.from_currency || base, opening_balance: item?.opening_balance ?? 0,
      account_id: item?.account_id || item?.from_account_id || '', category_id: item?.category_id || '',
      amount: item?.amount ?? '', date: (item?.date || item?.start_date || today()).slice(0, 10),
      description: item?.description || '', notes: item?.notes || '',
      from_account_id: sideKey(item, 'from')
        || (typeKeyOf(defaultType) === 'transfer' ? (item?.account_id || '') : ''),
      to_account_id: sideKey(item, 'to'),
      fee: item?.fee ?? 0, month: item?.month || month, planned_amount: item?.planned_amount ?? '',
      to_amount: item?.to_amount ?? '', exchange_rate: item?.exchange_rate ?? '',
      target_amount: item?.target_amount ?? '', current_amount: item?.current_amount ?? 0,
      target_date: (item?.target_date || '').slice(0, 10),
      // v13.11.0: the two add actions preselect the direction; the
      // toggle in the form can still change it before saving.
      debt_direction: kind === 'debts'
        ? normalizeDebtDirection(item?.direction || presetDirection)
        : 'owed_by_me',
      paid_amount: item?.paid_amount ?? 0, due_date: (item?.due_date || '').slice(0, 10),
      debt_apply: item ? Boolean(item.applied_to_account) : true,
      debt_record_only: Boolean(item?.record_only),
    };
  });
  const [error, setError] = useState('');
  const [savedMsg, setSavedMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [toAmountTouched, setToAmountTouched] = useState(Boolean(item?.to_amount));
  // Category chosen under a type the user switched away from, keyed by
  // type key, so switching back restores it (see changeTxType).
  const [savedCategories, setSavedCategories] = useState({});
  // Merge-on-create (v13.11.1): 'separate' or an existing debt id.
  const [mergeChoice, setMergeChoice] = useState('separate');
  const set = (k) => (e) => setForm({ ...form, [k]: e?.target ? e.target.value : e });
  const mergeCandidates = kind === 'debts' && !isEdit
    ? findDebtMergeCandidates(data.debts || [], {
      name: form.name, counterparty: form.counterparty,
      direction: form.debt_direction, currency: form.currency,
    }) : [];
  const selectedMerge = mergeCandidates
    .find((d) => String(d.id) === String(mergeChoice)) || null;
  const selectedType = hierarchy.types.find((t) => String(t.id) === String(form.type_id));
  const selectedSubtype = hierarchy.subtypes.find((s) => String(s.id) === String(form.subtype_id));
  const selectedTypeKey = typeKeyOf(selectedType);
  const transferMode = kind === 'transfers' || (kind === 'transactions' && selectedTypeKey === 'transfer');

  // Cross-currency transfers: suggest the received amount from the dated
  // exchange rates in Settings (via base) or, for a transfer of the last
  // days, the live Market rate (v14.12.0), until the user types their own.
  const sideAccount = (key) => (tradingIdOf(key)
    ? tradingAccounts.find((a) => String(a.id) === tradingIdOf(key))
    : data.accounts.find((a) => String(a.id) === String(key)));
  const fromAccount = sideAccount(form.from_account_id);
  const toAccount = sideAccount(form.to_account_id);
  const fromCurrency = fromAccount?.currency || base;
  const toCurrency = toAccount?.currency || base;
  const crossCurrency = transferMode && fromCurrency !== toCurrency;
  const market = useMarketSnapshot(crossCurrency);
  const ownRates = rates.filter((r) => !r.live);
  const suggested = transferRate({
    snapshot: market.snapshot, from: fromCurrency, to: toCurrency,
    date: form.date, today: today(),
    dated: crossCurrency ? crossRate(fromCurrency, toCurrency, base, ownRates, form.date) : null,
    nearest: crossCurrency ? crossRate(fromCurrency, toCurrency, base, ownRates, null) : null,
  });
  const suggestedRate = crossCurrency ? suggested.rate : null;
  useEffect(() => {
    if (!crossCurrency || toAmountTouched) return;
    const amt = parseNumber(form.amount);
    if (!Number.isFinite(amt) || amt <= 0 || !suggestedRate) return;
    const toAmt = amt * suggestedRate;
    const shownRate = Number(suggestedRate.toPrecision(8)); // not 20 digits
    setForm((f) => (parseNumber(f.to_amount) === toAmt && parseNumber(f.exchange_rate) === shownRate
      ? f : { ...f, to_amount: plainNumber(roundMoney(toAmt, toCurrency)), exchange_rate: plainNumber(shownRate) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crossCurrency, toAmountTouched, form.amount, suggestedRate]);
  const titles = { accounts: 'account', transactions: 'transaction', transfers: 'transfer', budgets: 'budget', goals: 'goal', debts: 'debt' };

  function changeTxType(typeId) {
    const type = hierarchy.types.find((t) => String(t.id) === String(typeId));
    const sub = subtypesOf(hierarchy, typeId).find((s) => !s.archived) || subtypesOf(hierarchy, typeId)[0];
    const toTransfer = typeKeyOf(type) === 'transfer';
    // Keep the category when it belongs to the new type; otherwise
    // remember it under the old type so switching back (Expenses ->
    // Transfer -> Expenses) restores it instead of losing it. A
    // category from another type is never carried onto a converted
    // record — the user picks a matching one (or none) for the new type.
    const compatible = (categoryId) => Boolean(categoryId)
      && categoriesOf(hierarchy, type, sub)
        .some((c) => String(c.id) === String(categoryId));
    let categoryId = '';
    if (compatible(form.category_id)) categoryId = form.category_id;
    else if (compatible(savedCategories[typeKeyOf(type)])) {
      categoryId = savedCategories[typeKeyOf(type)];
    }
    if (form.category_id && String(categoryId) !== String(form.category_id)) {
      setSavedCategories((prev) => ({ ...prev, [selectedTypeKey]: form.category_id }));
    }
    const nextAccountId = form.account_id || (tradingIdOf(form.from_account_id) ? '' : form.from_account_id);
    setForm({
      ...form, type_id: typeId, subtype_id: sub?.id ?? '', category_id: categoryId,
      direction: defaultDirection(type, sub),
      goal_id: typeKeyOf(type) === 'saving' ? form.goal_id : '',
      debt_id: typeKeyOf(type) === 'debt' ? form.debt_id : '',
      from_account_id: toTransfer ? (form.from_account_id || form.account_id) : form.from_account_id,
      account_id: toTransfer ? form.account_id : nextAccountId,
      currency: toTransfer ? form.currency
        : (data.accounts.find((a) => String(a.id) === String(nextAccountId))?.currency
          || form.currency),
    });
  }
  function changeSubtype(subtypeId) {
    const sub = hierarchy.subtypes.find((s) => String(s.id) === String(subtypeId));
    const cat = data.categories.find((c) => String(c.id) === String(form.category_id));
    setForm({
      ...form, subtype_id: subtypeId,
      category_id: cat && cat.subtype_id != null && String(cat.subtype_id) !== String(subtypeId) ? '' : form.category_id,
      direction: defaultDirection(selectedType, sub),
    });
  }

  function transferPayload() {
    return {
      from_account_id: Number(form.from_account_id) || form.from_account_id,
      to_account_id: Number(form.to_account_id) || form.to_account_id,
      category_id: form.category_id ? Number(form.category_id) || form.category_id : null,
      amount: parseNumber(form.amount), fee: parseNumber(form.fee, 0), date: form.date,
      description: form.description, notes: form.notes,
      ...(crossCurrency ? {
        to_amount: form.to_amount === '' ? null : parseNumber(form.to_amount),
        exchange_rate: form.exchange_rate === '' ? null : parseNumber(form.exchange_rate),
      } : { to_amount: null, exchange_rate: null }),
    };
  }
  function payload() {
    switch (kind) {
      case 'accounts': return { name: form.name, type: form.type, currency: form.currency, opening_balance: parseNumber(form.opening_balance, 0) };
      case 'transactions': if (transferMode) return transferPayload(); return {
        account_id: Number(form.account_id) || form.account_id,
        type_id: idOrNull(form.type_id),
        subtype_id: idOrNull(form.subtype_id),
        category_id: form.category_id ? Number(form.category_id) || form.category_id : null,
        type: legacyTypeOf(selectedTypeKey) || 'expense',
        direction: form.direction,
        goal_id: selectedTypeKey === 'saving' && form.goal_id ? Number(form.goal_id) || form.goal_id : null,
        debt_id: selectedTypeKey === 'debt' && form.debt_id ? Number(form.debt_id) || form.debt_id : null,
        amount: parseNumber(form.amount), currency: form.currency, date: form.date,
        description: form.description, notes: form.notes,
      };
      case 'transfers': return transferPayload();
      case 'budgets': return { category_id: Number(form.category_id) || form.category_id, month: form.month, planned_amount: parseNumber(form.planned_amount), currency: form.currency };
      case 'goals': return { name: form.name, target_amount: parseNumber(form.target_amount), current_amount: parseNumber(form.current_amount, 0), currency: form.currency, target_date: form.target_date || null };
      case 'debts': return {
        name: form.name, counterparty: form.counterparty || '',
        direction: form.debt_direction, amount: parseNumber(form.amount),
        paid_amount: parseNumber(form.paid_amount, 0), currency: form.currency,
        account_id: form.account_id ? Number(form.account_id) || form.account_id : null,
        date: form.date || null,
        apply_to_account: Boolean(form.debt_apply) && !form.debt_record_only,
        record_only: Boolean(form.debt_record_only) || !form.debt_apply,
        due_date: form.due_date || null, notes: form.notes,
        // Merge into the existing debt instead of a second card.
        merge_into_debt_id: selectedMerge ? selectedMerge.id : null,
      };
      default: return {};
    }
  }

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    setError('');
    if (['transactions', 'transfers', 'debts'].includes(kind)) {
      const amountError = positiveAmountError(form.amount,
        kind === 'debts' ? 'debt amount' : 'amount');
      if (amountError) { setError(amountError); return; }
    }
    if (kind === 'transactions' && !transferMode && !form.account_id) {
      setError('Choose the account this transaction belongs to.'); return;
    }
    if (transferMode && (!form.from_account_id || !form.to_account_id)) {
      setError('Choose both the account the money leaves and the account it goes to.'); return;
    }
    if (transferMode && form.fee !== '' && !(parseNumber(form.fee, 0) >= 0)) {
      setError('Enter the fee as zero or a positive amount — do not type a minus sign.'); return;
    }
    if (kind === 'goals') {
      const targetError = positiveAmountError(form.target_amount, 'target amount');
      if (targetError) { setError(targetError); return; }
    }
    if (kind === 'debts' && form.debt_apply && !form.debt_record_only && !form.account_id) {
      setError('Choose the account the money went into or came out of — or choose “Record only”.'); return;
    }
    if (['transactions', 'transfers'].includes(kind) && !form.date) { setError('Enter the date as dd/mmm/yyyy (e.g. 01/Jul/2025).'); return; }
    setBusy(true);
    try {
      if (transferMode && String(form.from_account_id) === String(form.to_account_id)) throw new Error('Choose two different accounts for a transfer.');
      if (crossCurrency && !(parseNumber(form.to_amount) > 0)) throw new Error(`Enter the amount received in ${toCurrency} for this cross-currency transfer.`);
      // Editing keeps the original record's endpoint. Changing the
      // Type across the transaction/transfer boundary is a conversion
      // (create the new record, delete the original — convert_to says
      // which way), never an update of the other table with this id:
      // PUT /transfers/<transaction-id> was the "Not found. (not_found)"
      // bug when a transaction was edited into a Transfer.
      const converting = isEdit && kind === 'transactions'
        && transferMode !== editingTransfer;
      const endpoint = isEdit
        ? (editingTransfer ? 'transfers' : kind)
        : (transferMode ? 'transfers' : kind);
      const body = converting
        ? { ...payload(), convert_to: transferMode ? 'transfer' : 'transaction' }
        : payload();
      const res = await api(isEdit ? `/${endpoint}/${item.id}` : `/${endpoint}`, { method: isEdit ? 'PUT' : 'POST', body });
      // Identity of the saved row (conversion creates a new record in
      // the other table) so the list can highlight it in place.
      const savedEndpoint = converting ? (transferMode ? 'transfers' : 'transactions') : endpoint;
      const saved = { endpoint: savedEndpoint, id: res?.id ?? res?.transaction?.id ?? res?.transfer?.id ?? (converting ? null : item?.id) };
      const stayOpen = e.nativeEvent?.submitter?.value === 'another';
      if (kind === 'transactions' && !isEdit && stayOpen) {
        // Stay open for the next entry — clear amount/description/notes
        // (and transfer to_amount/fee), keep date and account(s)/type.
        setForm((prev) => ({ ...prev, amount: '', to_amount: '', exchange_rate: '', fee: 0, description: '', notes: '' }));
        setToAmountTouched(false);
        setSavedMsg(transferMode ? 'Transfer saved. Add the next one.' : 'Transaction saved. Add the next one.');
        onSaved(true, saved);
      } else {
        onSaved(false, saved);
      }
    } catch (err) { setError(describeError(err)); } finally { setBusy(false); }
  }

  const accountOptions = data.accounts.map((a) => <option key={a.id} value={a.id}>{userText(a.name)} ({a.currency})</option>);
  // v14.25.0: a transfer can also go to or come from a trading account.
  const shownTrading = tradingAccounts.filter((a) => !a.archived
    || [form.from_account_id, form.to_account_id].includes(tradingKey(a.id)));
  const sideOptions = shownTrading.length ? (<>
    <optgroup label="Accounts">{accountOptions}</optgroup>
    <optgroup label="Trading accounts">
      {shownTrading.map((a) => <option key={a.id} value={tradingKey(a.id)}>{userText(a.name)} ({a.currency})</option>)}
    </optgroup>
  </>) : accountOptions;
  const categorySelect = (list, placeholder, required = false) => (
    <CategorySelect value={form.category_id} categories={list}
      types={hierarchy.types} subtypes={hierarchy.subtypes}
      placeholder={placeholder} required={required}
      onChange={(v) => setForm({ ...form, category_id: v })} />
  );
  const typeByKey = (key) => hierarchy.types.find((t) => typeKeyOf(t) === key);
  const txCategories = categoriesOf(hierarchy, selectedType, selectedSubtype);
  const transferCategories = categoriesOf(hierarchy, typeByKey('transfer'), null);
  const expenseCategories = categoriesOf(hierarchy, typeByKey('expenses'), null);

  const transferFields = (<>
            <Field label="From account"><select required value={form.from_account_id} onChange={set('from_account_id')}><option value="">Choose account</option>{sideOptions}</select></Field>
            <Field label="To account"><select required value={form.to_account_id} onChange={set('to_account_id')}><option value="">Choose account</option>{sideOptions}</select></Field>
            <Field label={`Amount sent (${fromCurrency})`}><NumericInput required min="0" value={form.amount} onChange={set('amount')} /></Field>
            {crossCurrency && <>
              <Field label={`Amount received (${toCurrency})`}>
                <NumericInput required min="0" value={form.to_amount}
                  onChange={(e) => {
                    setToAmountTouched(true);
                    const toAmt = parseNumber(e); const amt = parseNumber(form.amount);
                    setForm({ ...form, to_amount: e,
                      exchange_rate: amt > 0 && toAmt > 0 ? plainNumber((toAmt / amt).toPrecision(8)) : form.exchange_rate });
                  }} />
                <span className="muted small">
                  {!suggestedRate
                    ? (market.loading ? 'Loading the exchange rate…'
                      : `No ${fromCurrency}/${toCurrency} rate for this date — type the exact ${toCurrency} amount that arrived.`)
                    : suggested.source === 'market'
                      ? `Live rate from Market: 1 ${fromCurrency} = ${fmtRate(suggestedRate)} ${toCurrency}. Edit it if the bank gave you a different amount.`
                      : `Suggested from your Settings exchange rates: 1 ${fromCurrency} = ${fmtRate(suggestedRate)} ${toCurrency}. Edit it if the bank gave you a different amount.`}
                  {suggested.source === 'market' && suggested.at
                    && <span className="auto-rate-source" data-no-translate>{formatMarketDateTime(suggested.at)}</span>}
                </span>
              </Field>
              <Field label={`Exchange rate (1 ${fromCurrency} = ? ${toCurrency})`}>
                <NumericInput min="0" value={form.exchange_rate}
                  onChange={(e) => {
                    setToAmountTouched(true);
                    const r = parseNumber(e); const amt = parseNumber(form.amount);
                    setForm({ ...form, exchange_rate: e,
                      to_amount: amt > 0 && r > 0 ? plainNumber(roundMoney(amt * r, toCurrency)) : form.to_amount });
                  }} />
                {parseNumber(form.amount) > 0 && parseNumber(form.to_amount) > 0 && (
                  <span className="muted small">
                    {fmtMoney(form.amount, fromCurrency)} → {fmtMoney(form.to_amount, toCurrency)}
                  </span>
                )}
              </Field>
            </>}
            <Field label={`Fee (${fromCurrency})`}><NumericInput min="0" value={form.fee} onChange={set('fee')} /></Field>
            <Field label="Date"><DateInput required value={form.date} onChange={(v) => setForm({ ...form, date: v })} /></Field>
            <Field label="Transfer category">
{categorySelect(transferCategories, 'No category')}
            </Field>
            <Field label="Description" span><input value={form.description} onChange={set('description')} placeholder="e.g. Monthly savings" /></Field>
            <Field label="Notes" span><textarea value={form.notes} onChange={set('notes')} /></Field>
            {!transferCategories.some((c) => !c.archived) && (
              <p className="muted small field-span">No transfer categories yet — create them in Settings → Types &amp; Subtypes → Transfer → Internal Transfer.</p>
            )}
          </>);

  return (
    <Modal title={kind === 'debts'
      ? (isEdit ? 'Edit debt'
        : form.debt_direction === 'owed_to_me' ? 'Add debt owed to me' : 'Add debt I owe')
      : `${isEdit ? 'Edit' : 'Add'} ${titles[kind]}`}
      onClose={onClose} wide={kind === 'transactions'} dismissible={!busy}>
      <form onSubmit={submit}>
        <ErrorBox message={error} />
        {savedMsg && <div className="alert alert-ok" role="status">{savedMsg}</div>}
        <div className="form-grid">
          {['accounts', 'goals'].includes(kind) && (
            <Field label="Name"><input required value={form.name} onChange={set('name')} /></Field>
          )}
          {kind === 'debts' && (
            <Field label="Person / title">
              <input required value={form.name} onChange={set('name')}
                placeholder={form.debt_direction === 'owed_to_me'
                  ? 'e.g. Nazari, or “Car loan to Nazari”'
                  : 'e.g. Nazari, or “Car loan from Nazari”'} />
            </Field>
          )}
          {kind === 'accounts' && <>
            <Field label="Type"><select value={form.type} onChange={set('type')}>{ACCOUNT_TYPES.map((t) => <option key={t} value={t}>{t[0].toUpperCase() + t.slice(1)}</option>)}</select></Field>
            <Field label="Currency"><CurrencySelect value={form.currency} onChange={(v) => setForm({ ...form, currency: v })} /></Field>
            <Field label="Opening balance"><NumericInput signed value={form.opening_balance} onChange={set('opening_balance')} /></Field>
          </>}
          {kind === 'transactions' && <>
            <Field label="Type">
              <select required value={form.type_id} onChange={(e) => changeTxType(e.target.value)}>
                {txTypes.filter((t) => !t.archived || String(t.id) === String(form.type_id))
                  .map((t) => <option key={t.id} value={t.id}>{presetText(t.name)}</option>)}
              </select>
            </Field>
            <Field label="Subtype">
              <select value={form.subtype_id} onChange={(e) => changeSubtype(e.target.value)}>
                {subtypesOf(hierarchy, form.type_id)
                  .filter((s) => !s.archived || String(s.id) === String(form.subtype_id))
                  .map((s) => <option key={s.id} value={s.id}>{presetText(s.name)}</option>)}
                {!subtypesOf(hierarchy, form.type_id).length && <option value="">No subtypes — add them in Settings → Types &amp; Subtypes</option>}
              </select>
            </Field>
            {transferMode ? transferFields : <>
            <Field label="Category">
{categorySelect(txCategories, 'No category')}
            </Field>
            <Field label="Direction">
              <DirectionToggle value={form.direction} onChange={(d) => setForm({ ...form, direction: d })} />
              <span className="muted small">
                {form.direction === 'receive' ? 'Money comes into the account (+).' : 'Money leaves the account (−).'}
                {' '}Defaults from the subtype — change it if this one is different.
              </span>
            </Field>
            <Field label="Amount"><NumericInput required min="0" value={form.amount} onChange={set('amount')} /></Field>
            <Field label="Account"><select required value={form.account_id} onChange={(e) => {
              const acc = data.accounts.find((a) => String(a.id) === String(e.target.value));
              setForm({ ...form, account_id: e.target.value, currency: acc?.currency || form.currency });
            }}><option value="">Choose account</option>{accountOptions}</select></Field>
            {selectedTypeKey === 'saving' && (
              <Field label="Savings goal (optional)">
                <select value={form.goal_id} onChange={set('goal_id')}>
                  <option value="">No goal</option>
                  {data.goals.map((g) => <option key={g.id} value={g.id}>{userText(g.name)}</option>)}
                </select>
                {!data.goals.length && <span className="muted small">No goals yet — add one under Goals to link saving to it.</span>}
              </Field>
            )}
            {selectedTypeKey === 'debt' && (
              <Field label="Debt (optional)">
                <select value={form.debt_id} onChange={set('debt_id')}>
                  <option value="">No debt</option>
                  {data.debts.map((d) => (
                    <option key={d.id} value={d.id}>
                      {userText(d.name)} ({d.direction === 'owed_to_me' ? 'Debt Owed To Me' : 'Debt I Owe'})
                    </option>
                  ))}
                </select>
                {!data.debts.length && <span className="muted small">No debts yet — add one under Debts to link this movement to it.</span>}
              </Field>
            )}
            <Field label="Currency"><CurrencySelect value={form.currency} onChange={(v) => setForm({ ...form, currency: v })} /></Field>
            <Field label="Date"><DateInput required value={form.date} onChange={(v) => setForm({ ...form, date: v })} /></Field>
            <Field label="Description" span><input value={form.description} onChange={set('description')} placeholder="e.g. Groceries, salary, rent" /></Field>
            <Field label="Notes" span><textarea value={form.notes} onChange={set('notes')} /></Field>
            {!data.accounts.length && <p className="muted small field-span">Add an account first, then record transactions against it.</p>}
            </>}
          </>}
          {kind === 'transfers' && transferFields}
          {kind === 'budgets' && <>
            <Field label="Expense category">{categorySelect(expenseCategories, 'Choose expense category', true)}</Field>
            <Field label="Month"><MonthPicker required value={form.month} onChange={(v) => set('month')(v)} ariaLabel="Month" /></Field>
            <Field label="Planned amount"><NumericInput required min="0" value={form.planned_amount} onChange={set('planned_amount')} /></Field>
            <Field label="Currency"><CurrencySelect value={form.currency} onChange={(v) => setForm({ ...form, currency: v })} /></Field>
          </>}
          {kind === 'goals' && <>
            <Field label="Target amount"><NumericInput required min="0" value={form.target_amount} onChange={set('target_amount')} /></Field>
            <Field label="Saved so far"><NumericInput min="0" value={form.current_amount} onChange={set('current_amount')} /></Field>
            <Field label="Currency"><CurrencySelect value={form.currency} onChange={(v) => setForm({ ...form, currency: v })} /></Field>
            <Field label="Target date"><DateInput value={form.target_date} onChange={(v) => setForm({ ...form, target_date: v })} ariaLabel="Target date" /></Field>
          </>}
          {kind === 'debts' && <>
            <div className="field field-span">
              <span>Direction</span>
              <div className="direction-choice" role="group" aria-label="Debt direction">
                <button type="button" className={form.debt_direction === 'owed_by_me' ? 'active' : ''}
                  onClick={() => setForm({ ...form, debt_direction: 'owed_by_me' })}>
                  Debt I Owe<small>I received money</small>
                </button>
                <button type="button" className={form.debt_direction === 'owed_to_me' ? 'active' : ''}
                  onClick={() => setForm({ ...form, debt_direction: 'owed_to_me' })}>
                  Debt Owed To Me<small>I lent money</small>
                </button>
              </div>
            </div>
            <Field label={form.debt_direction === 'owed_to_me' ? 'Owed by (optional)' : 'Owed to (optional)'}>
              <input value={form.counterparty} onChange={set('counterparty')}
                placeholder={form.debt_direction === 'owed_to_me'
                  ? 'Person who must repay you, if different from the title'
                  : 'Person or bank you must repay, if different from the title'} />
            </Field>
            <Field label="Amount"><NumericInput required min="0" value={form.amount} onChange={set('amount')} /></Field>
            <Field label="Currency"><CurrencySelect value={form.currency} onChange={(v) => setForm({ ...form, currency: v })} /></Field>
            <Field label={form.debt_direction === 'owed_to_me' ? 'Money came out of' : 'Money went into'}>
              <select value={form.account_id} onChange={(e) => {
                const acc = data.accounts.find((a) => String(a.id) === e.target.value);
                setForm({ ...form, account_id: e.target.value, currency: !isEdit && acc ? acc.currency : form.currency });
              }}>
                <option value="">Choose account</option>{accountOptions}
              </select>
            </Field>
            <Field label={form.debt_direction === 'owed_to_me' ? 'Date lent' : 'Date borrowed'}>
              <DateInput value={form.date} onChange={(v) => setForm({ ...form, date: v })} />
            </Field>
            {mergeCandidates.length > 0 && (
              <div className="field field-span debt-merge-panel" role="group"
                aria-label="Existing debt for this person">
                <span>Existing debt for this person</span>
                <p className="muted small" style={{ margin: '4px 0 10px', lineHeight: 1.55 }}>
                  {mergeCandidates.length === 1
                    ? 'There is already a debt for this person in the same direction and currency. Add this amount to it, or keep a separate debt?'
                    : 'There are already debts for this person in the same direction and currency. Add this amount to one of them, or keep a separate debt?'}
                </p>
                <div className="debt-merge-options">
                  {mergeCandidates.map((candidate) => {
                    const candidateRemaining = Math.max(0, debtRemaining(candidate));
                    const addAmount = parseNumber(form.amount, 0);
                    const checked = String(mergeChoice) === String(candidate.id);
                    return (
                      <label key={candidate.id}
                        className={`debt-merge-option${checked ? ' active' : ''}`}>
                        <input type="radio" name="debt-merge-choice"
                          checked={checked}
                          onChange={() => setMergeChoice(String(candidate.id))} />
                        <span>
                          <strong>Merge into existing — {userText(candidate.name)}</strong>
                          <small>
                            Remaining {fmtMoney(candidateRemaining, candidate.currency)}
                            {addAmount > 0
                              ? ` · total ${fmtMoney(candidate.amount, candidate.currency)} → ${fmtMoney(Number(candidate.amount) + addAmount, candidate.currency)}, remaining → ${fmtMoney(candidateRemaining + addAmount, candidate.currency)}`
                              : ' · enter the amount to see the new total'}
                            {candidate.due_date ? ` · due ${fmtDate(candidate.due_date)}` : ''}
                          </small>
                        </span>
                      </label>
                    );
                  })}
                  <label className={`debt-merge-option${mergeChoice === 'separate' ? ' active' : ''}`}>
                    <input type="radio" name="debt-merge-choice"
                      checked={mergeChoice === 'separate'}
                      onChange={() => setMergeChoice('separate')} />
                    <span>
                      <strong>Create separate debt</strong>
                      <small>A new debt card for this person, tracked on its own.</small>
                    </span>
                  </label>
                </div>
                {selectedMerge && (
                  <p className="muted small" style={{ marginTop: 8, lineHeight: 1.55 }}>
                    Merging adds a “{debtIncreaseLabel(form.debt_direction)}” history entry to
                    {' '}{userText(selectedMerge.name)}. {form.debt_direction === 'owed_to_me' ? 'Received' : 'Paid'} so far
                    stays {fmtMoney(selectedMerge.paid_amount || 0, selectedMerge.currency)}.
                    {form.due_date ? ' The due date below will replace its due date.' : ' Its due date stays as it is.'}
                  </p>
                )}
              </div>
            )}
            <div className="field field-span">
              <span>Account effect</span>
              <div className="direction-choice debt-apply-choice" role="group" aria-label="Apply to account or record only">
                <button type="button" aria-pressed={Boolean(form.debt_apply) && !form.debt_record_only}
                  className={form.debt_apply && !form.debt_record_only ? 'active' : ''}
                  onClick={() => setForm({ ...form, debt_apply: true, debt_record_only: false })}>
                  Apply to account
                  <small>{form.debt_direction === 'owed_to_me'
                    ? 'Take the money out of the account'
                    : 'Add the money to the account'}</small>
                </button>
                <button type="button" aria-pressed={Boolean(form.debt_record_only) || !form.debt_apply}
                  className={form.debt_record_only || !form.debt_apply ? 'active' : ''}
                  onClick={() => setForm({ ...form, debt_apply: false, debt_record_only: true })}>
                  Record only
                  <small>Track the debt — no account balance changes</small>
                </button>
              </div>
              <p className="muted small" style={{ marginTop: 8, lineHeight: 1.55 }}>
                “Record only” is for old debts already included in your balance.
                You can apply a record-only debt to an account later from its card.
              </p>
            </div>
            <div className="alert alert-info debt-effect field-span" role="status">
              {(() => {
                const acc = data.accounts.find((a) => String(a.id) === String(form.account_id));
                const amt = fmtMoney(parseNumber(form.amount, 0), form.currency);
                const who = userText(form.name) || 'this person';
                const mergedRemaining = selectedMerge
                  ? fmtMoney(Math.max(0, debtRemaining(selectedMerge)) + parseNumber(form.amount, 0), form.currency)
                  : null;
                if (!form.debt_apply || form.debt_record_only) {
                  return selectedMerge
                    ? <>Record only: no account balance will change. {userText(selectedMerge.name)} remaining becomes {mergedRemaining}.</>
                    : <>Record only: no account balance will change. Remaining will be {amt}.</>;
                }
                if (selectedMerge) {
                  return form.debt_direction === 'owed_to_me'
                    ? <>{amt} will be taken from <strong>{userText(acc?.name) || 'the chosen account'}</strong> on {fmtDate(form.date)}. {userText(selectedMerge.name)} remaining becomes {mergedRemaining}.</>
                    : <>{amt} will be added to <strong>{userText(acc?.name) || 'the chosen account'}</strong> on {fmtDate(form.date)}. {userText(selectedMerge.name)} remaining becomes {mergedRemaining}.</>;
                }
                return form.debt_direction === 'owed_to_me'
                  ? <>{amt} will be taken from <strong>{userText(acc?.name) || 'the chosen account'}</strong> on {fmtDate(form.date)}. {who} will owe you {amt}.</>
                  : <>{amt} will be added to <strong>{userText(acc?.name) || 'the chosen account'}</strong> on {fmtDate(form.date)}. You will still owe {amt}.</>;
              })()}
            </div>
            {isEdit && (
              <Field label={form.debt_direction === 'owed_to_me'
                ? 'Already received (before, no movement)'
                : 'Already paid (before, no movement)'}>
                <NumericInput min="0" value={form.paid_amount} onChange={set('paid_amount')} />
              </Field>
            )}
            <Field label="Due date"><DateInput value={form.due_date} onChange={(v) => setForm({ ...form, due_date: v })} ariaLabel="Due date" /></Field>
            <Field label="Notes" span><textarea value={form.notes} onChange={set('notes')} /></Field>
          </>}
        </div>
        <div className="form-actions">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
          {kind === 'transactions' && !isEdit ? (<>
            <button type="submit" name="save-action" value="close" className="btn btn-gold" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
            <button type="submit" name="save-action" value="another" className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save and add another'}</button>
          </>) : (
            <button className="btn btn-gold" disabled={busy}>{busy ? 'Saving…' : isEdit ? 'Save changes'
              : kind === 'debts'
                ? (selectedMerge ? 'Add to existing debt'
                  : form.debt_direction === 'owed_to_me' ? 'Add debt owed to me' : 'Add debt I owe')
                : 'Add'}</button>
          )}
        </div>
      </form>
    </Modal>
  );
}

/** Record a repayment, apply an existing debt to an account, or
 * "Add more" — borrowed more / lent more on an existing debt
 * (v13.11.1), including editing one history entry. */
function DebtActionModal({ mode, debt, entry = null, accounts, onClose, onSaved }) {
  const owedToMe = debt.direction === 'owed_to_me' || debt.direction === 'receivable';
  const remaining = Math.max(0, Number(debt.remaining ?? (Number(debt.amount) - Number(debt.paid_amount || 0))) || 0);
  const paid = Number(debt.paid_amount || 0);
  const isIncrease = mode === 'increase' || mode === 'increase-edit';
  const [form, setForm] = useState({
    account_id: entry?.account_id || debt.account_id || '',
    amount: mode === 'increase-edit' ? entry.amount
      : mode === 'increase' ? '' : remaining || '',
    date: mode === 'apply' ? (debt.start_date || today()).slice(0, 10)
      : mode === 'increase-edit' ? (entry.date || today()).slice(0, 10) : today(),
    notes: entry?.notes || '',
    apply: mode === 'increase-edit' ? Boolean(entry.applied) : true,
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e?.target ? e.target.value : e });
  const account = accounts.find((a) => String(a.id) === String(form.account_id));
  // Apply-to-account applies only the not-yet-applied initial portion.
  const amount = mode === 'apply'
    ? Number(debt.unapplied_amount ?? debt.amount)
    : parseNumber(form.amount, 0);
  const newTotal = mode === 'increase'
    ? Number(debt.amount) + amount
    : mode === 'increase-edit'
      ? Number(debt.amount) - Number(entry.amount) + amount
      : Number(debt.amount);
  const newRemaining = Math.max(0, newTotal - paid);

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    setError('');
    if (isIncrease) {
      const amountError = positiveAmountError(form.amount, 'increase amount');
      if (amountError) { setError(amountError); return; }
      if (form.apply && !form.account_id) {
        setError('Choose the account the money went into or came out of — or choose “Record only”.');
        return;
      }
      if (mode === 'increase-edit' && newTotal < paid - moneyTolerance(debt.currency)) {
        setError(`That would make the total less than the ${owedToMe ? 'received' : 'paid'} amount (${fmtMoney(paid, debt.currency)}). Remove a repayment first.`);
        return;
      }
    } else if (!form.account_id) { setError('Choose an account first.'); return; }
    if (mode === 'pay') { const e2 = positiveAmountError(form.amount, 'amount'); if (e2) { setError(e2); return; } }
    if (mode === 'pay' && amount > remaining + moneyTolerance(debt.currency)) {
      setError(`That is more than the remaining ${fmtMoney(remaining, debt.currency)}.`); return;
    }
    setBusy(true);
    try {
      if (mode === 'apply') {
        const res = await api(`/debts/${debt.id}/apply-to-account`, {
          method: 'POST',
          body: { account_id: Number(form.account_id) || form.account_id, date: form.date || null },
        });
        const appliedNow = Number(res?.applied_amount_now ?? amount);
        onSaved(res?.adopted_existing
          ? `Linked to the movement you already recorded — nothing was counted twice. Remaining is still ${fmtMoney(remaining, debt.currency)}.`
          : res?.already_applied
            ? `Already applied to an account — nothing was counted twice. Remaining is still ${fmtMoney(remaining, debt.currency)}.`
            : owedToMe
              ? `${fmtMoney(appliedNow, debt.currency)} taken from ${userText(account?.name) || 'the account'}. ${userText(debt.name)} owes you ${fmtMoney(remaining, debt.currency)}.`
              : `${fmtMoney(appliedNow, debt.currency)} added to ${userText(account?.name) || 'the account'}. You still owe ${fmtMoney(remaining, debt.currency)}.`);
      } else if (mode === 'increase') {
        const res = await api(`/debts/${debt.id}/increases`, {
          method: 'POST',
          body: {
            amount, date: form.date || null, notes: form.notes,
            account_id: form.account_id ? Number(form.account_id) || form.account_id : null,
            apply_to_account: Boolean(form.apply),
            record_only: !form.apply,
          },
        });
        const total = Number(res?.amount ?? newTotal);
        const rem = Number(res?.remaining_amount ?? newRemaining);
        onSaved(form.apply
          ? owedToMe
            ? `Lent ${fmtMoney(amount, debt.currency)} more to ${userText(debt.name)} from ${userText(account?.name) || 'the account'}. Total ${fmtMoney(total, debt.currency)}, remaining ${fmtMoney(rem, debt.currency)}.`
            : `Borrowed ${fmtMoney(amount, debt.currency)} more from ${userText(debt.name)} into ${userText(account?.name) || 'the account'}. Total ${fmtMoney(total, debt.currency)}, remaining ${fmtMoney(rem, debt.currency)}.`
          : `Added ${fmtMoney(amount, debt.currency)} record only — no balance changed. Total ${fmtMoney(total, debt.currency)}, remaining ${fmtMoney(rem, debt.currency)}.`);
      } else if (mode === 'increase-edit') {
        const res = await api(`/debts/${debt.id}/increases/${encodeURIComponent(entry.id)}`, {
          method: 'PUT',
          body: {
            amount, date: form.date || null, notes: form.notes,
            account_id: form.account_id ? Number(form.account_id) || form.account_id : null,
            apply_to_account: Boolean(form.apply),
            record_only: !form.apply,
          },
        });
        const total = Number(res?.amount ?? newTotal);
        const rem = Number(res?.remaining_amount ?? newRemaining);
        onSaved(`History entry saved. Total ${fmtMoney(total, debt.currency)}, remaining ${fmtMoney(rem, debt.currency)}; ${owedToMe ? 'received' : 'paid'} stays ${fmtMoney(paid, debt.currency)}.`);
      } else {
        await api(`/debts/${debt.id}/payments`, {
          method: 'POST',
          body: {
            account_id: Number(form.account_id) || form.account_id,
            amount, date: form.date || null, notes: form.notes,
          },
        });
        onSaved(owedToMe
          ? `${fmtMoney(amount, debt.currency)} received into ${userText(account?.name) || 'the account'}. Remaining: ${fmtMoney(Math.max(0, remaining - amount), debt.currency)}.`
          : `${fmtMoney(amount, debt.currency)} paid from ${userText(account?.name) || 'the account'}. Remaining: ${fmtMoney(Math.max(0, remaining - amount), debt.currency)}.`);
      }
    } catch (err) { setError(describeError(err)); } finally { setBusy(false); }
  }

  async function keepRecordOnly() {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await api(`/debts/${debt.id}`, { method: 'PUT', body: { record_only: true } });
      onSaved('Kept as record only — no account balance changed.');
    } catch (err) { setError(describeError(err)); } finally { setBusy(false); }
  }

  const title = mode === 'apply'
    ? `Apply debt to account — ${userText(debt.name)}`
    : mode === 'increase'
      ? `Add more — ${owedToMe ? 'lent more to' : 'borrowed more from'} ${userText(debt.name)}`
      : mode === 'increase-edit'
        ? `Edit history entry — ${userText(debt.name)}`
        : owedToMe ? `Record received — ${userText(debt.name)}` : `Record payment — ${userText(debt.name)}`;

  return (
    <Modal title={title} onClose={onClose} dismissible={!busy}>
      <form onSubmit={submit}>
        <ErrorBox message={error} />
        <div className="form-grid">
          {(mode === 'pay' || isIncrease) && (
            <Field label={isIncrease
              ? `${owedToMe ? 'Lent more' : 'Borrowed more'} (${debt.currency})`
              : `Amount (${debt.currency})`}>
              <NumericInput required min="0" value={form.amount} onChange={set('amount')} />
            </Field>
          )}
          {isIncrease && (
            <div className="field field-span">
              <span>Account effect</span>
              <div className="direction-choice debt-apply-choice" role="group" aria-label="Apply to account or record only">
                <button type="button" aria-pressed={Boolean(form.apply)}
                  className={form.apply ? 'active' : ''}
                  onClick={() => setForm({ ...form, apply: true })}>
                  Apply to account
                  <small>{owedToMe
                    ? 'Take the money out of the account'
                    : 'Add the money to the account'}</small>
                </button>
                <button type="button" aria-pressed={!form.apply}
                  className={!form.apply ? 'active' : ''}
                  onClick={() => setForm({ ...form, apply: false })}>
                  Record only
                  <small>Track the debt — no account balance changes</small>
                </button>
              </div>
            </div>
          )}
          {(!isIncrease || form.apply) && (
            <Field label={mode === 'apply' || isIncrease
              ? (owedToMe ? 'Money came out of' : 'Money went into')
              : (owedToMe ? 'Received into' : 'Paid from')}>
              <select required value={form.account_id} onChange={set('account_id')}>
                <option value="">Choose account</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{userText(a.name)} ({a.currency})</option>)}
              </select>
            </Field>
          )}
          <Field label={isIncrease
            ? (owedToMe ? 'Date lent more' : 'Date borrowed more') : 'Date'}>
            <DateInput value={form.date} onChange={(v) => setForm({ ...form, date: v })} />
          </Field>
          {(mode === 'pay' || isIncrease) && (
            <Field label="Notes" span><input value={form.notes} onChange={set('notes')} placeholder="Optional" /></Field>
          )}
          <div className="alert alert-info debt-effect field-span" role="status">
            {mode === 'apply'
              ? owedToMe
                ? <>{fmtMoney(amount, debt.currency)} will be taken from <strong>{userText(account?.name) || 'the chosen account'}</strong> on {fmtDate(form.date)}. The remaining amount stays {fmtMoney(remaining, debt.currency)}.</>
                : <>{fmtMoney(amount, debt.currency)} will be added to <strong>{userText(account?.name) || 'the chosen account'}</strong> on {fmtDate(form.date)}. You will still owe {fmtMoney(remaining, debt.currency)}.</>
              : isIncrease
                ? (<>
                  Total {fmtMoney(debt.amount, debt.currency)} → <strong>{fmtMoney(newTotal, debt.currency)}</strong>.
                  {' '}Remaining {fmtMoney(remaining, debt.currency)} → <strong>{fmtMoney(newRemaining, debt.currency)}</strong>.
                  {' '}{owedToMe ? 'Received' : 'Paid'} so far stays {fmtMoney(paid, debt.currency)}.
                  {' '}{form.apply
                    ? owedToMe
                      ? `${fmtMoney(amount, debt.currency)} will be taken from ${userText(account?.name) || 'the chosen account'} on ${fmtDate(form.date)}.`
                      : `${fmtMoney(amount, debt.currency)} will be added to ${userText(account?.name) || 'the chosen account'} on ${fmtDate(form.date)}.`
                    : 'Record only — no account balance will change.'}
                </>)
                : owedToMe
                  ? <>{fmtMoney(amount, debt.currency)} will be added to <strong>{userText(account?.name) || 'the chosen account'}</strong>. Remaining becomes {fmtMoney(Math.max(0, remaining - amount), debt.currency)}.</>
                  : <>{fmtMoney(amount, debt.currency)} will be taken from <strong>{userText(account?.name) || 'the chosen account'}</strong>. Remaining becomes {fmtMoney(Math.max(0, remaining - amount), debt.currency)}.</>}
          </div>
          {!accounts.length && mode !== 'increase' && (
            <p className="muted small field-span">Create an account first under Finance → Accounts, then come back here.</p>
          )}
          {!accounts.length && isIncrease && (
            <p className="muted small field-span">No accounts yet — choose “Record only”, or create an account first under Finance → Accounts.</p>
          )}
        </div>
        <div className="form-actions">
          {mode === 'apply' && (
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={keepRecordOnly}>
              Keep record only
            </button>
          )}
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="btn btn-gold" disabled={busy || (!accounts.length && !isIncrease)}>
            {busy ? 'Saving…'
              : mode === 'apply' ? 'Apply to account'
                : mode === 'increase' ? `Add more — ${owedToMe ? 'lent more' : 'borrowed more'}`
                  : mode === 'increase-edit' ? 'Save history entry'
                    : owedToMe ? 'Record received' : 'Record payment'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
