import React, { useCallback, useEffect, useRef, useState } from 'react';
import { floatAccounts, floatTrades, useCtraderLive } from '../lib/useCtraderLive.js';
import { api, apiBlob, asList, describeError } from '../api.js';
import {
  browserTimezone, countLabel, fmtDate, fmtDateTime, fmtMoney, fmtNum, fxExcludedCount,
  currentMonth, fxMissingOf, numOrNull, parseNumber, pnlCurrency, pnlCurrencyLabel,
  tradeFxMissing, tradePnlBase,
} from '../utils.js';
import { SESSION_NAMES, sessionForDateTime, toWallInput, wallTimeToDate } from '../sessions.js';
import {
  autoPnl, autoRiskAmount, fetchSymbols, findSymbol, rewardRiskRatio,
  selectableSymbols, symbolSpecLabel,
} from '../symbols.js';
import {
  CLOSE_REASONS, ORDER_TYPE_GROUPS, RESULT_FILTERS, TRADE_STATUSES, accountLabel,
  closeReasonLabel, closeReasonOf, closeResultLabel,
  derivedResult, directionOfOrderType, matchesResultFilter, orderTypeLabel,
  orderTypeOf, resultLabel, resultOf, statusLabel, tradeStatusOf,
} from '../tradingMeta.js';
import { createLazyView } from '../components/lazyView.jsx';
import { ConfirmDelete, CurrencySelect, DateTimeInput, Empty, ErrorBox, Field, Icon, Loading, Modal, MonthPicker, NumericInput, Scrollable, SectionHead, toneOf, useQuickAdd, useNotice } from '../components/ui.jsx';
import { userText } from '../lib/userText.js';
import { netProfitLoss } from '../lib/compute.js';
import { ALL_TIME, convertAmount, periodRange, ratesContext, recordedRate } from '../lib/tradeFx.js';
import { formatMarketDateTime } from '../lib/market.js';
import { tradeRate } from '../lib/marketRates.js';
import { useMarketSnapshot } from '../lib/useMarketSnapshot.js';

// v9 performance: Accounts, Analytics (chart library), Tools and
// Attachments are separate lazy chunks. Opening Trading downloads none
// of them until the matching tab / dialog is actually used.
/* v13.17.9: retryable loader (never caches a rejected chunk import,
   unlike React.lazy) so a stale chunk after a deploy auto-recovers. */
const TradingAccounts = createLazyView(
  () => import('../components/TradingAccounts.jsx')).Component;
const TradingAnalytics = createLazyView(
  () => import('../components/TradingAnalytics.jsx')).Component;
const TradingTools = createLazyView(
  () => import('../components/TradingTools.jsx')).Component;
const TradeImport = createLazyView(
  () => import('../components/TradeImport.jsx')).Component;
const AttachmentsPanel = createLazyView(
  () => import('../components/Attachments.jsx'),
  { exportName: 'AttachmentsPanel' }).Component;
const AttachmentStrip = createLazyView(
  () => import('../components/Attachments.jsx'),
  { exportName: 'AttachmentStrip' }).Component;
const AttachmentLightbox = createLazyView(
  () => import('../components/Attachments.jsx'),
  { exportName: 'AttachmentLightbox' }).Component;

const SESSIONS = SESSION_NAMES;
const EMOTIONS = ['Calm', 'Confident', 'Fearful', 'Greedy', 'Frustrated', 'Impatient', 'Disciplined', 'Revenge trading', 'Neutral'];
/** Back-compat export; canonical helper lives in tradingMeta.js. */
/* Opening session, then the closing one only when it differs. */
const sessionRoute = (t) => [...new Set([t.session, t.close_session].filter(Boolean))].join(' → ');

export const tradeStatus = tradeStatusOf;

/**
 * Close-reason badge + result badge together, e.g. [Manual Close][Win]
 * (title reads "Manual Close · Win"). Close reason is how the trade
 * closed; result is Win/Loss/Break-even/Cancel — they are separate.
 */
function CloseResultBadges({ result, closeReason }) {
  if (!result && !closeReason) return null;
  const combined = [closeReasonLabel(closeReason), resultLabel(result)]
    .filter(Boolean).join(' · ');
  return (
    <span title={combined} aria-label={combined}
      style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
      {closeReason && (
        <span className={`badge badge-close badge-close-${closeReason}`}>
          {closeReasonLabel(closeReason)}
        </span>
      )}
      {result && <span className={`badge badge-result-${result}`}>{resultLabel(result)}</span>}
    </span>
  );
}

// Screenshots are owner-only API resources, so fetch them with the JWT
// and render via an object URL instead of a plain <img src>.
function AuthImage({ src, alt, className, onClick }) {
  const [url, setUrl] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let objectUrl = null; let cancelled = false;
    setFailed(false);
    // apiBlob: authenticated, timed out, and a 401 means session expiry.
    apiBlob(src, 'screenshot')
      .then(({ blob }) => { if (!cancelled) { objectUrl = URL.createObjectURL(blob); setUrl(objectUrl); } })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [src]);
  if (!url) return <span className="muted small">{failed ? 'Screenshot unavailable' : 'Loading screenshot…'}</span>;
  return <img className={className} src={url} alt={alt} loading="lazy" decoding="async" onClick={onClick} onError={() => setFailed(true)} />;
}


/** Status badge class: Closed takes its result's colour (win green,
 *  loss red, cancel/break-even grey); Manual Close is distinct. */
function statusBadgeClass(t, status) {
  if (status === 'cancelled') return 'badge badge-closed-cancel';
  if (status !== 'closed') return `badge badge-${status}`;
  if (closeReasonOf(t) === 'manual_close' && !resultOf(t)) return 'badge badge-closed-manual';
  const result = resultOf(t);
  if (result === 'win') return 'badge badge-closed-win';
  if (result === 'loss') return 'badge badge-closed-loss';
  if (result === 'cancel') return 'badge badge-closed-cancel';
  if (result === 'break_even') return 'badge badge-closed-break_even';
  if (closeReasonOf(t) === 'manual_close') return 'badge badge-closed-manual';
  return 'badge badge-archived';
}


/** v14.8.0: how an automatic amount became the trade's currency. */
function AutoRateNote({ symbol, amount, info, currency, loading, timeZone }) {
  const { rate, source, at } = info;
  if (!symbol?.currency || symbol.currency === currency || amount === null) return null;
  return (
    <span className="muted small auto-rate-note">
      {rate === null ? (loading ? 'Loading the exchange rate…'
        : `No exchange rate from ${symbol.currency} to ${currency} for this date: add one in Settings → Exchange rates, or type the amount yourself.`)
        : <span dir="ltr" data-no-translate>{`${fmtMoney(amount, symbol.currency)} → ${fmtMoney(convertAmount(amount, rate), currency)} (1 ${symbol.currency} = ${fmtNum(rate, 5)} ${currency})`}</span>}
      {source === 'recorded' && <span className="auto-rate-source">Rate recorded with this trade</span>}
      {source === 'market' && (
        <span className="auto-rate-source">Live rate from Market
          {at && <> · <span data-no-translate>{formatMarketDateTime(at, timeZone)}</span></>}
        </span>
      )}
    </span>
  );
}

/** v14.8.0: all time, one month or one year — the same choice for the
 *  journal and the analytics. A trade belongs to the day it closed
 *  (an open or pending one to the day it was opened). */
function PeriodFields({ period, years, onChange }) {
  return (
    <>
      <Field label="Period">
        <select value={period.mode} onChange={(e) => onChange({
          mode: e.target.value,
          month: period.month || currentMonth(),
          year: period.year || String(years[0]),
        })}>
          <option value="all">All time</option>
          <option value="month">Month</option>
          <option value="year">Year</option>
        </select>
      </Field>
      {period.mode === 'month' && (
        <Field label="Month"><MonthPicker required value={period.month} ariaLabel="Choose a month"
          onChange={(v) => v && onChange({ ...period, month: v })} /></Field>
      )}
      {period.mode === 'year' && (
        <Field label="Year">
          <select value={period.year} onChange={(e) => onChange({ ...period, year: e.target.value })}>
            {years.map((y) => <option key={y} value={String(y)} data-no-translate>{y}</option>)}
          </select>
        </Field>
      )}
    </>
  );
}

const EMPTY_FILTERS = { account: '', status: '', orderType: '', result: '' };

export default function Trading({ user, sub, onSubChange }) {
  const userBase = user?.base_currency || 'EUR';
  const [trades, setTrades] = useState([]);
  const [journalTrades, setJournalTrades] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [accountsError, setAccountsError] = useState('');
  const [rates, setRates] = useState(null);
  const [period, setPeriod] = useState(ALL_TIME);
  const periodRef = useRef(ALL_TIME);
  const [symbols, setSymbols] = useState([]);
  const [symbolsLoaded, setSymbolsLoaded] = useState(false);
  const [symbolsError, setSymbolsError] = useState('');
  const [analytics, setAnalytics] = useState(null);
  const [analyticsAccount, setAnalyticsAccount] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useNotice();
  const [editing, setEditing] = useState(null);
  const [moreFilters, setMoreFilters] = useState(false); // phone only
  const [importing, setImporting] = useState(false);
  useQuickAdd('trade', () => setEditing({ item: null }));
  const [deleting, setDeleting] = useState(null);
  const [transition, setTransition] = useState(null); // {trade, action: activate|close}
  const [confirming, setConfirming] = useState(null); // {trade, action: cancel|reopen}
  const [viewShot, setViewShot] = useState(null);
  const [gallery, setGallery] = useState(null); // {trade, items, index}
  const [filter, setFilter] = useState('');
  const [journalFilters, setJournalFilters] = useState(EMPTY_FILTERS);
  const [openCards, setOpenCards] = useState(() => new Set()); // trade cards showing their details
  const toggleCard = (id) => setOpenCards((prev) => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const [journalLimit, setJournalLimit] = useState(100);
  const TRADING_TABS = ['accounts', 'analytics', 'journal', 'tools'];
  const [tab, setTabState] = useState(TRADING_TABS.includes(sub) ? sub : 'accounts');
  // Hash sub-route (#/trading/journal) <-> tab, both directions.
  useEffect(() => { if (TRADING_TABS.includes(sub)) setTabState(sub); }, [sub]); // eslint-disable-line react-hooks/exhaustive-deps
  const setTab = (id) => { setTabState(id); onSubChange?.(id); };
  const analyticsAccountRef = useRef('');
  const journalFiltersRef = useRef(EMPTY_FILTERS);

  const fetchJournal = useCallback(async (filters) => {
    const params = new URLSearchParams({ limit: 'all' });
    if (filters.account) params.set('account_id', filters.account);
    if (filters.status) params.set('status', filters.status);
    if (filters.orderType) params.set('order_type', filters.orderType);
    if (filters.result) params.set('result', filters.result);
    const range = periodRange(periodRef.current);
    if (range) { params.set('start', range.start); params.set('end', range.end); }
    const asked = periodRef.current;
    const data = await api(`/trades?${params.toString()}`);
    if (periodRef.current === asked) setJournalTrades(asList(data));
  }, []);

  const analyticsPath = () => {
    const params = new URLSearchParams(periodRange(periodRef.current) || {});
    if (analyticsAccountRef.current) params.set('account_id', analyticsAccountRef.current);
    const query = params.toString();
    return `/trades/analytics${query ? `?${query}` : ''}`;
  };

  // silent refreshes (after saves/movements) must not unmount the tab
  // or an open modal behind a spinner.
  const load = useCallback(async (silent = false, opts = {}) => {
    if (!silent) setLoading(true);
    setError('');
    // A just-deleted account must never be refetched through a stale
    // journal/analytics filter (that was the stuck "Not found. Retry"
    // banner): drop the filter first, then load clean.
    if (opts.deletedAccountId != null) {
      const gone = String(opts.deletedAccountId);
      if (String(journalFiltersRef.current.account) === gone) {
        journalFiltersRef.current = { ...journalFiltersRef.current, account: '' };
        setJournalFilters(journalFiltersRef.current);
      }
      if (String(analyticsAccountRef.current) === gone) {
        analyticsAccountRef.current = '';
        setAnalyticsAccount('');
      }
      setAccountsError('');
    }
    const [t, a, acc, sym, fxRates] = await Promise.allSettled([
      api('/trades?limit=all'), api(analyticsPath()), api('/trading-accounts'),
      fetchSymbols(), api('/exchange-rates'),
    ]);
    if (sym.status === 'fulfilled') { setSymbols(sym.value); setSymbolsError(''); }
    else setSymbolsError(describeError(sym.reason));
    setSymbolsLoaded(true);
    if (fxRates.status === 'fulfilled') setRates(ratesContext(fxRates.value));
    if (t.status === 'fulfilled') setTrades(asList(t.value));
    if (a.status === 'fulfilled') setAnalytics(a.value);
    if (acc.status === 'fulfilled') { setAccounts(asList(acc.value)); setAccountsError(''); }
    else setAccountsError(describeError(acc.reason));
    let failed = [t, a].find((r) => r.status === 'rejected');
    // Stale account filter (deleted elsewhere / old session): a 404 on
    // the account-scoped analytics call clears the filter and retries
    // unscoped instead of leaving a permanent error banner.
    if (a.status === 'rejected' && a.reason?.status === 404 && analyticsAccountRef.current) {
      analyticsAccountRef.current = '';
      setAnalyticsAccount('');
      try {
        setAnalytics(await api(analyticsPath()));
        failed = [t].find((r) => r.status === 'rejected');
      } catch { /* keep original failure */ }
    }
    if (failed) setError(describeError(failed.reason));
    try { await fetchJournal(journalFiltersRef.current); }
    catch (e) {
      if (e?.status === 404 && journalFiltersRef.current.account) {
        journalFiltersRef.current = { ...journalFiltersRef.current, account: '' };
        setJournalFilters(journalFiltersRef.current);
        try { await fetchJournal(journalFiltersRef.current); } catch { /* shown below */ }
      } else if (!failed) setError(describeError(e));
    }
    if (!silent) setLoading(false);
  }, [fetchJournal]);
  useEffect(() => { load(); }, [load]);
  useCtraderLive(() => load(true), (open) => {
    setAccounts((list) => floatAccounts(list, trades, open));
    setTrades((rows) => floatTrades(rows, open));
    setJournalTrades((rows) => floatTrades(rows, open));
  });
  useEffect(() => { setJournalLimit(100); }, [filter, journalFilters]);

  async function changeJournalFilters(next) {
    journalFiltersRef.current = next;
    setJournalFilters(next);
    try { await fetchJournal(next); } catch (e) { setError(describeError(e)); }
  }
  async function changePeriod(next) {
    periodRef.current = next;
    setPeriod(next);
    setJournalLimit(100);
    try {
      const [stats] = await Promise.all([
        api(analyticsPath()), fetchJournal(journalFiltersRef.current),
      ]);
      // A slower answer for an earlier choice never replaces this one.
      if (periodRef.current === next) setAnalytics(stats);
      setError('');
    } catch (e) { setError(describeError(e)); }
  }
  async function changeAnalyticsAccount(value) {
    analyticsAccountRef.current = value;
    setAnalyticsAccount(value);
    try {
      setAnalytics(await api(analyticsPath()));
      setError('');
    } catch (e) {
      if (e?.status === 404 && value) {
        analyticsAccountRef.current = '';
        setAnalyticsAccount('');
        setError('');
        try { setAnalytics(await api(analyticsPath())); } catch { /* load() will surface */ }
      } else setError(describeError(e));
    }
  }

  async function openGallery(trade, attId) {
    let items = Array.isArray(trade.attachments) ? trade.attachments : [];
    try {
      const fresh = asList(await api(`/trades/${trade.id}/attachments`));
      if (fresh.length) items = fresh;
    } catch { /* fall back to the summary already in the list payload */ }
    if (!items.length) return;
    const index = Math.max(0, items.findIndex((a) => String(a.id) === String(attId)));
    setGallery({ trade, items, index });
  }

  const accountById = new Map(accounts.map((a) => [String(a.id), a]));
  const accountNameOf = (t) => {
    const acc = accountById.get(String(t.trading_account_id));
    if (acc) return userText(accountLabel(acc));
    if (t.trading_account) return userText(accountLabel(t.trading_account));
    return t.trading_account_id ? `Account ${t.trading_account_id}` : 'No account';
  };
  // Server filters first; the same checks client-side keep legacy rows
  // (planned status, missing order_type/result) correctly filtered too.
  const shownAll = journalTrades.filter((t) => {
    if (journalFilters.account
      && String(t.trading_account_id ?? '') !== String(journalFilters.account)) return false;
    if (journalFilters.status && tradeStatusOf(t) !== journalFilters.status) return false;
    if (journalFilters.orderType && orderTypeOf(t) !== journalFilters.orderType) return false;
    if (journalFilters.result && !matchesResultFilter(t, journalFilters.result)) return false;
    if (filter && !`${t.instrument} ${t.strategy} ${t.session} ${t.close_session || ''} ${tradeStatusOf(t)} ${orderTypeLabel(orderTypeOf(t))} ${resultLabel(resultOf(t))} ${closeReasonLabel(closeReasonOf(t))} ${closeResultLabel(t)} ${accountNameOf(t)}`
      .toLowerCase().includes(filter.toLowerCase())) return false;
    return true;
  });
  // Render cap: huge journals stay fast; the rest is one click away.
  const shown = shownAll.slice(0, journalLimit);
  const base = analytics?.base_currency || userBase;
  const fxMissing = fxMissingOf(analytics);
  const range = periodRange(period);
  const tradeDay = (t) => String(t.closed_at || t.opened_at || '').slice(0, 10);
  const analyticsTrades = trades.filter((t) => (!analyticsAccount
      || String(t.trading_account_id ?? '') === String(analyticsAccount))
    && (!range || (tradeDay(t) >= range.start && tradeDay(t) <= range.end)));
  const years = [...new Set([currentMonth().slice(0, 4), period.year,
    ...trades.map((t) => tradeDay(t).slice(0, 4))].filter(Boolean))].sort().reverse();
  const filtersActive = Boolean(filter || period.mode !== 'all' || journalFilters.account || journalFilters.status
    || journalFilters.orderType || journalFilters.result);

  // Shared by the desktop table and the narrow-screen trade cards.
  const pnlOfTrade = (t, status) => (status === 'open' ? t.open_profit_loss
    : status === 'closed' ? t.profit_loss : null);
  const tradeFiles = (t) => ((t.attachment_count ?? t.attachments?.length)
    ? <AttachmentStrip trade={t} onOpen={openGallery} />
    : t.screenshot_url
      ? <AuthImage className="thumb" src={t.screenshot_url} alt={`Screenshot for ${t.instrument} trade`} onClick={() => setViewShot(t)} />
      : <span className="muted small">—</span>);
  const tradeActions = (t, status) => (
    <>
      {status === 'pending' && (
        <>
          <button className="btn btn-ghost btn-sm" onClick={() => setTransition({ trade: t, action: 'activate' })}>Activate</button>
          <button className="btn btn-ghost btn-sm" onClick={() => setConfirming({ trade: t, action: 'cancel' })}>Cancel</button>
        </>
      )}
      {status === 'open' && (
        <button className="btn btn-ghost btn-sm" onClick={() => setTransition({ trade: t, action: 'close' })}>Close</button>
      )}
      {(status === 'closed' || status === 'cancelled') && (
        <button className="btn btn-ghost btn-sm" onClick={() => setConfirming({ trade: t, action: 'reopen' })}>Reopen</button>
      )}
      <button className="btn btn-ghost btn-sm" onClick={() => setEditing({ item: t })}>Edit</button>
      <button className="btn btn-ghost btn-sm" onClick={() => setDeleting(t)}>Delete</button>
    </>
  );

  return (
    <div>
      <div className="page-head row">
        <div><h2>Trading Journal</h2><p>Manual Forex journal with trading accounts, analytics and tools for position sizing, risk planning and trade checklists.</p></div>
        <span className="spacer" />
        <button className="btn btn-ghost" onClick={() => setImporting(true)}><Icon name="upload" size={16} />Import trades</button>
        <button className="btn btn-gold" onClick={() => setEditing({ item: null })}><Icon name="plus" size={16} />Log trade</button>
      </div>
      <ErrorBox message={error} onRetry={() => load()} />
      {notice && <div className="alert alert-ok" role="status"><span>{notice}</span><button type="button" className="btn btn-ghost btn-sm" onClick={() => setNotice('')}>Dismiss</button></div>}
      {fxMissing.length > 0 && (
        <div className="alert alert-info fx-warning" role="alert" style={{ marginBottom: 16 }}>
          <span><strong>Exchange rate missing for {fxMissing.join(', ')}.</strong>{' '}
            PnL in those currencies is shown in its own currency and excluded from {base} totals{fxExcludedCount(analytics) ? ` (${countLabel(fxExcludedCount(analytics), 'trade')} excluded)` : ''}
            {' '}— never converted 1:1. Add a dated rate in
            Settings → Exchange rates (1 {base} = ? {fxMissing[0]}).</span>
        </div>
      )}
      <Scrollable innerClassName="tabs trading-tabs" role="tablist" label="Trading sections">
        <button role="tab" aria-selected={tab === 'accounts'} className={tab === 'accounts' ? 'active' : ''} onClick={() => setTab('accounts')}>Accounts{accounts.length ? ` (${accounts.length})` : ''}</button>
        <button role="tab" aria-selected={tab === 'analytics'} className={tab === 'analytics' ? 'active' : ''} onClick={() => setTab('analytics')}>Analytics</button>
        <button role="tab" aria-selected={tab === 'journal'} className={tab === 'journal' ? 'active' : ''} onClick={() => setTab('journal')}>Trade journal{trades.length ? ` (${trades.length})` : ''}</button>
        <button role="tab" aria-selected={tab === 'tools'} className={tab === 'tools' ? 'active' : ''} onClick={() => setTab('tools')}>Tools</button>
      </Scrollable>

      {tab === 'tools' ? (
        <TradingTools key={user?.email || 'default'} user={user} analytics={analytics}
          trades={trades} accounts={accounts} symbols={symbols}
          baseCurrency={base} rates={rates} onPlannedSaved={() => load(true)} />
      ) : loading ? <Loading /> : tab === 'accounts' ? (
        <TradingAccounts accounts={accounts} accountsError={accountsError}
          baseCurrency={base} onChanged={(deletedAccountId) => load(true, { deletedAccountId })} onNotice={setNotice} />
      ) : tab === 'analytics' ? (
        <section className="section-box page-section-box" aria-label="Trading analytics">
          <div className="card journal-filters analytics-filter">
            <Field label="Trading account">
              <select value={analyticsAccount} onChange={(e) => changeAnalyticsAccount(e.target.value)}>
                <option value="">All accounts</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {userText(accountLabel(a))}{a.is_default ? ' (default account)' : ''}{a.archived ? ' (archived)' : ''}
                  </option>
                ))}
              </select>
            </Field>
            <PeriodFields period={period} years={years} onChange={changePeriod} />
            <p className="muted small">
              {analyticsAccount
                ? `Showing analytics for ${userText(accountLabel(accountById.get(String(analyticsAccount))))} only. Win rate excludes cancelled trades.`
                : 'Showing all accounts together. Win rate excludes cancelled trades.'}
            </p>
          </div>
          <TradingAnalytics analytics={analytics} trades={analyticsTrades} base={base} />
        </section>
      ) : (
        <section className="section-box page-section-box" aria-label="Trade journal">
          <SectionHead title="Trade journal" />
          <div className="card journal-filters">
            <Field label="Search">
              <input placeholder="Search" value={filter}
                onChange={(e) => setFilter(e.target.value)} />
            </Field>
            <PeriodFields period={period} years={years} onChange={changePeriod} />
            <button type="button" className="btn filters-more" aria-expanded={moreFilters}
              onClick={() => setMoreFilters((v) => !v)}>
              <Icon name={moreFilters ? 'chevronUp' : 'chevronDown'} size={16} />{moreFilters ? 'Fewer filters' : 'More filters'}
            </button>
            <Field label="Account">
              <select value={journalFilters.account}
                onChange={(e) => changeJournalFilters({ ...journalFilters, account: e.target.value })}>
                <option value="">All accounts</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {userText(accountLabel(a))}{a.archived ? ' (archived)' : ''}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Status">
              <select value={journalFilters.status}
                onChange={(e) => changeJournalFilters({ ...journalFilters, status: e.target.value })}>
                <option value="">All statuses</option>
                {TRADE_STATUSES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
              </select>
            </Field>
            <Field label="Order type">
              <select value={journalFilters.orderType}
                onChange={(e) => changeJournalFilters({ ...journalFilters, orderType: e.target.value })}>
                <option value="">All order types</option>
                {ORDER_TYPE_GROUPS.map(([group, options]) => (
                  <optgroup key={group} label={group}>
                    {options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                  </optgroup>
                ))}
              </select>
            </Field>
            <Field label="Result">
              <select value={journalFilters.result}
                onChange={(e) => changeJournalFilters({ ...journalFilters, result: e.target.value })}>
                <option value="">All results</option>
                {RESULT_FILTERS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
              </select>
            </Field>
            {filtersActive && (
              <div className="field"><span>&nbsp;</span>
                <button type="button" className="btn btn-ghost"
                  onClick={() => {
                    setFilter('');
                    journalFiltersRef.current = EMPTY_FILTERS;
                    setJournalFilters(EMPTY_FILTERS);
                    changePeriod(ALL_TIME);
                  }}>
                  Clear filters
                </button>
              </div>
            )}
          </div>
          {shownAll.length ? (
            <>
            <Scrollable className="journal-table-region" innerClassName="table-wrap" label="Trade journal table"><table className="journal-table">
              <thead><tr><th>Opened</th><th>Instrument</th><th>Entry → Exit</th><th>Lot</th><th>SL / TP</th><th>RR</th><th>PnL</th><th>Strategy / Session</th><th>Files</th><th>Actions</th></tr></thead>
              <tbody>{shown.map((t) => {
                const status = tradeStatusOf(t);
                const orderType = orderTypeOf(t);
                const result = resultOf(t);
                const closeReason = closeReasonOf(t);
                const pnl = pnlOfTrade(t, status);
                return (
                <tr key={t.id}>
                  <td className="journal-when">{fmtDateTime(t.opened_at)}{t.closed_at && <div className="muted small">closed {fmtDateTime(t.closed_at)}</div>}</td>
                  <td>
                    <strong>{t.instrument}</strong>
                    <span className="journal-badges">
                      <span className={`badge badge-order-${orderType}`}>{orderTypeLabel(orderType)}</span>
                      <span className={statusBadgeClass(t, status)}>{statusLabel(status)}</span>
                      <CloseResultBadges result={result} closeReason={closeReason} />
                    </span>
                    <div className="muted small journal-account">{accountNameOf(t)}</div>
                    {t.notes && <div className="muted small journal-notes" data-no-translate>{t.notes}</div>}
                  </td>
                  <td className="num-cell journal-entry">
                    <span className="journal-entry-line">{fmtNum(t.entry_price, 5)}</span>
                    <span className="journal-entry-line muted">{t.exit_price != null && status === 'closed'
                      ? `→ ${fmtNum(t.exit_price, 5)}`
                      : status === 'pending' ? '→ pending'
                        : status === 'cancelled' ? '→ cancelled' : '→ open'}</span>
                  </td>
                  <td className="num-cell">{t.lot_size ?? '—'}</td>
                  <td className="small num-cell">{t.stop_loss ?? '—'}<br />{t.take_profit ?? '—'}</td>
                  <td className="num-cell">{t.risk_reward == null ? '—' : `${Number(t.risk_reward).toFixed(2)}R`}
                    {(t.mae != null || t.mfe != null) && <div className="muted small">MAE {t.mae ?? '—'} · MFE {t.mfe ?? '—'}</div>}</td>
                  <td className={`num-cell ${toneOf(pnl)}`}>
                    <strong>{pnl == null ? '—' : fmtMoney(pnl, t.currency || base)}</strong>
                    {status === 'open' && pnl != null && <div className="muted small">floating</div>}
                    {status === 'closed' && Boolean(t.commission || t.swap) && (
                      <div className="muted small">{`costs ${fmtMoney((t.commission || 0) + (t.swap || 0), t.currency || base)}`}</div>
                    )}
                    {status === 'closed' && pnl != null && (t.currency || base) !== base && (
                      tradeFxMissing(t, base, fxMissing)
                        ? <div><span className="badge badge-pending fx-warning">FX rate missing — not in {base} totals</span></div>
                        : tradePnlBase(t, base, fxMissing) !== null
                          ? <div className="muted small">≈ {fmtMoney(tradePnlBase(t, base, fxMissing), base)}</div>
                          : null
                    )}
                  </td>
                  <td className="small journal-strategy">
                    <span className="journal-strategy-name" title={userText(t.strategy) || undefined}>{userText(t.strategy) || '—'}</span>
                    <div className="muted journal-session" title={sessionRoute(t) || undefined}>{sessionRoute(t)}</div>
                    {t.emotions && <div className="muted">{t.emotions}</div>}
                  </td>
                  <td>{tradeFiles(t)}</td>
                  <td><span className="journal-actions">{tradeActions(t, status)}</span></td>
                </tr>);
              })}
              </tbody></table></Scrollable>

            {/* Narrow screens: stacked trade cards — Entry/Exit and dates
                are never cut off by a wide table. */}
            <div className="journal-cards">
              {shown.map((t) => {
                const status = tradeStatusOf(t);
                const orderType = orderTypeOf(t);
                const pnl = pnlOfTrade(t, status);
                const field = (label, value, sub) => (
                  <div className="trade-card-field">
                    <span>{label}</span><strong>{value}</strong>
                    {sub && <small>{sub}</small>}
                  </div>
                );
                return (
                  <article className={`card trade-card${openCards.has(t.id) ? ' is-open' : ''}`} key={t.id}>
                    <button type="button" className="trade-card-toggle" aria-expanded={openCards.has(t.id)}
                      onClick={() => toggleCard(t.id)}>
                    <div className="trade-card-head">
                      <div>
                        <span className="trade-symbol">{t.instrument}</span>
                        <span className="journal-badges">
                          <span className={statusBadgeClass(t, status)}>{statusLabel(status)}</span>
                          <span className={`badge badge-order-${orderType}`}>{orderTypeLabel(orderType)}</span>
                          <CloseResultBadges result={resultOf(t)} closeReason={closeReasonOf(t)} />
                        </span>
                      </div>
                      <div className="trade-card-pnl">
                        <span className="stat-label">PnL</span>
                        <strong className={toneOf(pnl)}>
                          {pnl == null ? '—' : fmtMoney(pnl, t.currency || base)}
                        </strong>
                        {status === 'open' && pnl != null && <div className="muted small">floating</div>}
                        {status === 'closed' && pnl != null && (t.currency || base) !== base && (
                          tradeFxMissing(t, base, fxMissing)
                            ? <div><span className="badge badge-pending fx-warning">FX rate missing — not in {base} totals</span></div>
                            : tradePnlBase(t, base, fxMissing) !== null
                              ? <div className="muted small">≈ {fmtMoney(tradePnlBase(t, base, fxMissing), base)}</div>
                              : null
                        )}
                      </div>
                    </div>
                    <div className="trade-card-summary">
                      <span>{fmtDate(t.closed_at || t.opened_at)}</span>
                      <span dir="ltr" data-no-translate>{fmtNum(t.entry_price, 5)}{t.exit_price != null && status === 'closed' && <> → {fmtNum(t.exit_price, 5)}</>}</span>
                      <span className="trade-card-more"><span>Details</span><Icon name={openCards.has(t.id) ? 'chevronUp' : 'chevronDown'} size={16} /></span>
                    </div>
                    </button>
                    {openCards.has(t.id) && (<>
                    <div className="trade-card-grid">
                      {field('Entry', fmtNum(t.entry_price, 5))}
                      {field('Exit', t.exit_price != null && status === 'closed'
                        ? fmtNum(t.exit_price, 5)
                        : status === 'pending' ? 'Pending'
                          : status === 'cancelled' ? 'Cancelled' : 'Open')}
                      {field('Lot size', t.lot_size ?? '—')}
                      {status === 'closed' && Boolean(t.commission || t.swap) && (<>
                        {field('Gross profit / loss', fmtMoney(t.gross_profit_loss, t.currency || base))}
                        {field('Commission', fmtMoney(t.commission || 0, t.currency || base))}
                        {field('Swap', fmtMoney(t.swap || 0, t.currency || base))}
                      </>)}
                      {field('Stop loss / Take profit', `${t.stop_loss ?? '—'} / ${t.take_profit ?? '—'}`)}
                      {field('Risk : reward', t.risk_reward == null ? '—' : `${Number(t.risk_reward).toFixed(2)}R`,
                        (t.mae != null || t.mfe != null) ? `MAE ${t.mae ?? '—'} · MFE ${t.mfe ?? '—'}` : null)}
                      {field('Account', accountNameOf(t))}
                      {field('Opened', fmtDateTime(t.opened_at))}
                      {field('Closed', t.closed_at ? fmtDateTime(t.closed_at) : '—')}
                      {field('Strategy', t.strategy || '—',
                        sessionRoute(t) || null)}
                      {field('Emotions', t.emotions || '—')}
                    </div>
                    {t.notes && (
                      <div className="trade-card-notes">
                        <span className="stat-label">Notes</span>{userText(t.notes)}
                      </div>
                    )}
                    {(t.attachment_count ?? t.attachments?.length ?? t.screenshot_url) ? (
                      <div>{tradeFiles(t)}</div>
                    ) : null}
                    <div className="trade-card-actions">{tradeActions(t, status)}</div>
                    </>)}
                  </article>
                );
              })}
            </div>
            {shownAll.length > shown.length && (
              <div className="row" style={{ justifyContent: 'center', marginTop: 16 }}>
                <button className="btn btn-ghost" onClick={() => setJournalLimit((v) => v + 100)}>
                  Show more ({shown.length} of {countLabel(shownAll.length, 'trade')} shown)
                </button>
              </div>
            )}
            </>
          ) : <div className="card"><Empty title={trades.length ? 'No trades match your filters' : 'No trades logged yet'} hint="Log your first manual trade — account, order type, entry, exit, risk, strategy and how you felt." /></div>}
        </section>
      )}

      {editing && <TradeForm item={editing.item} accounts={accounts} symbols={symbols}
        symbolsError={symbolsError} symbolsLoaded={symbolsLoaded} rates={rates} timezone={user?.timezone || browserTimezone()} base={base}
        onClose={() => setEditing(null)}
        onSaved={async () => { await load(true); setEditing(null); setNotice('Trade saved.'); }}
        onAttachmentsChanged={() => load(true)} />}
      {transition && (
        <TransitionModal trade={transition.trade} action={transition.action} base={base}
          account={accountById.get(String(transition.trade.trading_account_id))}
          symbols={symbols} rates={rates} timezone={user?.timezone || browserTimezone()}
          onClose={() => setTransition(null)}
          onDone={() => {
            setTransition(null);
            setNotice(transition.action === 'activate' ? 'Trade activated — now open.' : 'Trade closed.');
            load(true);
          }} />
      )}
      {confirming && (
        <ConfirmAction
          title={confirming.action === 'cancel' ? 'Cancel pending order' : 'Reopen trade'}
          body={confirming.action === 'cancel'
            ? `Cancel the pending ${orderTypeLabel(orderTypeOf(confirming.trade))} order on ${confirming.trade.instrument}? It stays in your journal as Cancelled (result: Cancel) and can be reopened later.`
            : `Reopen this ${confirming.trade.instrument} trade? It becomes Open again${tradeStatusOf(confirming.trade) === 'closed' ? ' and its closed result and close reason are cleared until you close it again' : ''}.`}
          confirmLabel={confirming.action === 'cancel' ? 'Cancel order' : 'Reopen'}
          danger={confirming.action === 'cancel'}
          onCancel={() => setConfirming(null)}
          onConfirm={async () => {
            await api(`/trades/${confirming.trade.id}/transition`,
              { method: 'POST', body: { action: confirming.action } });
            setConfirming(null);
            setNotice(confirming.action === 'cancel' ? 'Pending order cancelled.' : 'Trade reopened.');
            load(true);
          }} />
      )}
      {deleting && <ConfirmDelete name={`${deleting.instrument} trade`} onCancel={() => setDeleting(null)}
        onConfirm={async () => {
          const target = deleting;
          const previousTrades = trades;
          const previousJournal = journalTrades;
          setTrades((list) => list.filter((t) => String(t.id) !== String(target.id)));
          setJournalTrades((list) => list.filter((t) => String(t.id) !== String(target.id)));
          try {
            await api(`/trades/${target.id}`, { method: 'DELETE' });
            await load(true); // refetch before claiming success
            setDeleting(null); setNotice('Trade deleted.');
          } catch (e) {
            setTrades(previousTrades); setJournalTrades(previousJournal);
            throw e;
          }
        }} />}
      {importing && (
        <TradeImport accounts={accounts} symbols={symbols} user={user}
          onClose={() => setImporting(false)} onImported={() => load(true)} />
      )}
      {gallery && (
        <AttachmentLightbox tradeId={gallery.trade.id} items={gallery.items} index={gallery.index}
          onIndex={(index) => setGallery((g) => ({ ...g, index }))}
          onClose={() => setGallery(null)}
          onDelete={async (att) => {
            await api(`/trades/${gallery.trade.id}/attachments/${att.id}`, { method: 'DELETE' });
            const items = gallery.items.filter((a) => a.id !== att.id);
            if (items.length) setGallery((g) => ({ ...g, items, index: Math.min(g.index, items.length - 1) }));
            else setGallery(null);
            load(true);
          }} />
      )}
      {viewShot && (
        <Modal title={`${viewShot.instrument} — chart screenshot`} wide onClose={() => setViewShot(null)}>
          <AuthImage className="screenshot" src={viewShot.screenshot_url} alt={`Screenshot for ${viewShot.instrument} trade`} />
          {viewShot.notes && <p className="muted" style={{ marginTop: 12 }}>{userText(viewShot.notes)}</p>}
        </Modal>
      )}
    </div>
  );
}

/** Generic confirm (ConfirmDelete is delete-only); stays open on error. */
function ConfirmAction({ title, body, confirmLabel, danger, onConfirm, onCancel }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function confirm() {
    if (busy) return;
    setBusy(true); setError('');
    try { await onConfirm(); }
    catch (e) { setError(describeError(e)); }
    finally { setBusy(false); }
  }
  return (
    <Modal title={title} onClose={onCancel} dismissible={!busy}>
      <p style={{ lineHeight: 1.6 }}>{body}</p>
      <ErrorBox message={error} />
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onCancel}>Back</button>
        <button type="button" className={`btn ${danger ? 'btn-danger' : 'btn-gold'}`}
          disabled={busy} onClick={confirm}>
          {busy ? 'Working…' : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

/** v14.26.0: commission is typed as a cost (2.10), swap as the broker
 *  shows it (− paid, + received); the result is the net amount. */
const costText = (value) => (value === null || value === undefined ? '' : String(Math.abs(value)));
const commissionValue = (text, before) => {
  const value = numOrNull(text);
  // A rebate that came from a file keeps its sign.
  return value === null ? null : Math.abs(value) * (Number(before) > 0 ? 1 : -1);
};
function CostFields({ form, setForm, before, currency }) {
  const commission = commissionValue(form.commission, before);
  const swap = numOrNull(form.swap);
  const net = netProfitLoss(numOrNull(form.profit_loss), commission, swap);
  return (
    <>
      <Field label={`Commission (${currency})`} hint="What the broker charged, e.g. 2.10. Leave it empty if your profit is already net.">
        <NumericInput min="0" value={form.commission} placeholder="0.00"
          onChange={(v) => setForm((f) => ({ ...f, commission: v }))} />
      </Field>
      <Field label={`Swap (${currency})`} hint="As the broker shows it: minus if you paid, plus if you received.">
        <NumericInput signed value={form.swap} placeholder="0.00"
          onChange={(v) => setForm((f) => ({ ...f, swap: v }))} />
      </Field>
      {net !== null && Boolean(commission || swap) && (
        <div className="field" role="status"><span>Net profit / loss</span>
          <p><strong className={toneOf(net)}>{fmtMoney(net, currency)}</strong>{' '}
            <span className="muted small">This amount counts everywhere in the app.</span></p>
        </div>
      )}
    </>
  );
}

/** Activate a pending order / close an open trade (transition endpoint). */
function TransitionModal({ trade, action, base, account, symbols = [], rates = null, timezone, onClose, onDone }) {
  const tz = timezone || browserTimezone();
  const now = toWallInput(new Date(), tz);
  const [form, setForm] = useState({
    opened_at: now, entry_price: trade.entry_price ?? '',
    closed_at: now, exit_price: '', profit_loss: '',
    commission: costText(trade.commission), swap: trade.swap ?? '',
    close_reason: 'manual_close',
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e?.target ? e.target.value : e });
  const [pnlTouched, setPnlTouched] = useState(false);
  // PnL is entered in the trading account's currency (where the money
  // lands), not the symbol's quote currency (v10.3: EUR account, XAUUSD).
  const ccy = pnlCurrency(trade, account, base);
  // Auto PnL suggestion from the trade's symbol (exit + lot + direction);
  // fills the field until the user types their own value.
  const symbol = findSymbol(symbols, { id: trade.symbol_id, name: trade.instrument });
  const rawPnl = action === 'close' ? autoPnl({
    symbol, entry: trade.entry_price, exit: form.exit_price,
    lots: trade.lot_size, direction: directionOfOrderType(orderTypeOf(trade)),
  }) : null;
  const market = useMarketSnapshot(
    action === 'close' && Boolean(symbol?.currency) && symbol.currency !== ccy);
  const pnlRate = tradeRate({
    symbol, target: ccy, price: parseNumber(form.exit_price),
    date: form.closed_at.slice(0, 10), today: now.slice(0, 10), fx: rates, snapshot: market.snapshot,
  });
  const suggestedPnl = convertAmount(rawPnl, pnlRate.rate);
  useEffect(() => {
    if (pnlTouched) return;
    const next = suggestedPnl === null ? '' : String(suggestedPnl);
    setForm((f) => (next === String(f.profit_loss) ? f : { ...f, profit_loss: next }));
  }, [suggestedPnl, pnlTouched]);
  const closeSession = form.closed_at ? sessionForDateTime(form.closed_at, tz) : null;
  const closeResult = derivedResult({
    status: 'closed',
    profit_loss: netProfitLoss(numOrNull(form.profit_loss),
      commissionValue(form.commission, trade.commission), numOrNull(form.swap)),
  });

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    try {
      const body = action === 'activate'
        ? {
          action,
          opened_at: form.opened_at ? wallTimeToDate(form.opened_at, tz)?.toISOString() ?? null : null,
          entry_price: numOrNull(form.entry_price),
        }
        : {
          action,
          closed_at: form.closed_at ? wallTimeToDate(form.closed_at, tz)?.toISOString() ?? null : null,
          exit_price: numOrNull(form.exit_price),
          profit_loss: numOrNull(form.profit_loss),
          commission: commissionValue(form.commission, trade.commission), swap: numOrNull(form.swap),
          close_reason: form.close_reason,
        };
      await api(`/trades/${trade.id}/transition`, { method: 'POST', body });
      onDone();
    } catch (err) { setError(describeError(err)); } finally { setBusy(false); }
  }

  return (
    <Modal title={action === 'activate'
      ? `Activate ${trade.instrument} order` : `Close ${trade.instrument} trade`}
      onClose={onClose} dismissible={!busy}>
      <form onSubmit={submit}>
        <ErrorBox message={error} />
        <p className="muted small" style={{ marginBottom: 16, lineHeight: 1.55 }}>
          {action === 'activate'
            ? `The pending ${orderTypeLabel(orderTypeOf(trade))} order becomes an open trade. Adjust the fill price/time if they differ from the trigger.`
            : 'Record the close. How it closed (Take Profit / Stop Loss / Manual Close) is separate from the result (Win / Loss / Break-even), which follows the profit/loss you enter.'}
        </p>
        <div className="form-grid">
          {action === 'activate' ? (
            <>
              <Field label="Opened at"><DateTimeInput value={form.opened_at} ariaLabel="Opened at" onChange={set('opened_at')} /></Field>
              <Field label="Entry (fill) price"><NumericInput value={form.entry_price} onChange={set('entry_price')} /></Field>
            </>
          ) : (
            <>
              <Field label="Closed at"><DateTimeInput value={form.closed_at} ariaLabel="Closed at" onChange={set('closed_at')} /></Field>
              <Field label="Exit price"><NumericInput value={form.exit_price} onChange={set('exit_price')} /></Field>
              <Field label={pnlCurrencyLabel(trade, account, base)}>
                <NumericInput signed value={form.profit_loss}
                  onChange={(v) => { setPnlTouched(true); setForm({ ...form, profit_loss: v }); }}
                  placeholder="e.g. 120 or -45" />
                {suggestedPnl !== null && (
                  <span className="muted small">
                    Auto from {symbol?.name || trade.instrument}: {fmtMoney(suggestedPnl, ccy)}
                    {pnlTouched && parseNumber(form.profit_loss) !== suggestedPnl && (
                      <> · <button type="button" className="link-btn"
                        onClick={() => { setPnlTouched(false); setForm({ ...form, profit_loss: String(suggestedPnl) }); }}>
                        Use auto PnL</button></>
                    )}
                  </span>
                )}
                <AutoRateNote symbol={symbol} amount={rawPnl} info={pnlRate} currency={ccy}
                  loading={market.loading} timeZone={tz} />
              </Field>
              <CostFields form={form} setForm={setForm} before={trade.commission} currency={ccy} />
              <Field label="How did it close?">
                <select value={form.close_reason} onChange={set('close_reason')}>
                  {CLOSE_REASONS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                </select>
              </Field>
              {closeSession && (
                <div className="field"><span>Close session (auto)</span>
                  <p>{closeSession.label}{closeSession.isOverlap ? ' · Overlap' : ''}
                    <span className="muted small"> · {tz}</span></p>
                </div>
              )}
              <div className="field"><span>Result</span>
                <p>{closeResult
                  ? <CloseResultBadges result={closeResult} closeReason={form.close_reason} />
                  : <span className="muted small">Enter profit/loss to see the result</span>}</p>
              </div>
            </>
          )}
        </div>
        <div className="form-actions">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="btn btn-gold" disabled={busy}>
            {busy ? 'Saving…' : action === 'activate' ? 'Activate order' : 'Close trade'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function TradeForm({ item, accounts, symbols = [], symbolsError = '', symbolsLoaded = false, rates = null, timezone, base, onClose, onSaved, onAttachmentsChanged }) {
  const tz = timezone || browserTimezone();
  const isEdit = Boolean(item?.id);
  const fromCtrader = item?.source === 'ctrader';
  // New trades NEVER preselect a real account — not even the default
  // (v11.1). Like the finance forms they start on "Choose account"
  // and the user picks explicitly; the default is only labelled in
  // the list. (The planner may preselect, labelled as such.)
  const explicitDefault = (accounts || []).find((a) => a.is_default && !a.archived);
  const preselected = item?.trading_account_id ?? '';
  const initialStatus = item ? tradeStatusOf(item) : 'closed';
  const initialDerived = derivedResult({
    status: initialStatus, profit_loss: item?.profit_loss ?? null,
  });
  const [form, setForm] = useState(() => ({
    trading_account_id: preselected === '' ? '' : String(preselected),
    instrument: item?.instrument || '',
    order_type: orderTypeOf(item),
    status: initialStatus,
    // A stored result that differs from the PnL-derived one is a manual
    // override; otherwise stay on Auto so edits keep following PnL.
    result_override: item?.result && ['win', 'loss', 'break_even'].includes(item.result)
      && item.result !== initialDerived ? item.result : 'auto',
    // Stored/derived close reason, else Manual Close as the visible
    // default for a closed trade (sent as null when not closed).
    close_reason: closeReasonOf(item) || 'manual_close',
    entry_price: item?.entry_price ?? '', exit_price: item?.exit_price ?? '',
    stop_loss: item?.stop_loss ?? '', take_profit: item?.take_profit ?? '',
    lot_size: item?.lot_size ?? '', risk_amount: item?.risk_amount ?? '',
    // New trades default to auto risk + auto session; a stored trade
    // keeps its saved flags (legacy rows without flags stay manual,
    // so their recorded risk/session are never silently rewritten).
    risk_auto: item ? Boolean(item.risk_auto) : true,
    session_auto: item ? Boolean(item.session_auto) : true,
    mae: item?.mae ?? item?.max_adverse_excursion ?? '',
    mfe: item?.mfe ?? item?.max_favorable_excursion ?? '',
    // The form edits the gross result; the costs have their own fields.
    profit_loss: item?.gross_profit_loss ?? item?.profit_loss ?? '',
    commission: costText(item?.commission), swap: item?.swap ?? '',
    open_profit_loss: item?.open_profit_loss ?? '',
    currency: item?.currency || base,
    strategy: item?.strategy || '', session: item?.session || 'London',
    // Open/close wall times are read in the user's Settings timezone —
    // the same timezone session detection uses — not the browser's.
    opened_at: toWallInput(item?.opened_at, tz) || toWallInput(new Date(), tz),
    closed_at: toWallInput(item?.closed_at, tz), notes: item?.notes || '', emotions: item?.emotions || '',
  }));
  // Instrument choice: a symbol id, 'custom' (free text), or '' while
  // the symbol list is still loading / before the default is picked.
  const [symbolChoice, setSymbolChoice] = useState(() => (
    item?.symbol_id != null ? String(item.symbol_id)
      : item?.instrument ? 'custom' : ''
  ));
  const [symbolSearch, setSymbolSearch] = useState('');
  const [pnlTouched, setPnlTouched] = useState(item?.profit_loss != null);
  // Attachment queue. New trade: files wait here and upload after the
  // trade is created. Existing trade: AttachmentsPanel uploads at once,
  // so anything left in the queue is a failed upload awaiting retry.
  const [queue, setQueue] = useState([]);
  const [savedId, setSavedId] = useState(item?.id ?? null);
  const [partial, setPartial] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e?.target ? e.target.value : e });
  const close = () => (partial || (savedId && !isEdit) ? onSaved() : onClose());
  const status = form.status;
  const direction = directionOfOrderType(form.order_type);
  const autoResult = derivedResult({
    status,
    profit_loss: netProfitLoss(numOrNull(form.profit_loss),
      commissionValue(form.commission, item?.commission), numOrNull(form.swap)),
  });
  const shownResult = status === 'cancelled' ? 'cancel'
    : status === 'closed'
      ? (form.result_override === 'auto' ? autoResult : form.result_override)
      : null;

  const selectedSymbol = symbolChoice && symbolChoice !== 'custom'
    ? findSymbol(symbols, { id: symbolChoice }) : null;
  const symbolOptions = selectableSymbols(symbols, symbolChoice)
    .filter((sym) => !symbolSearch
      || sym.name.includes(symbolSearch.trim().toUpperCase())
      || String(sym.id) === String(symbolChoice));

  // Once symbols arrive: link a legacy instrument name to its symbol,
  // or preselect the first active symbol for a brand-new trade.
  useEffect(() => {
    if (symbolChoice !== '') return;
    if (!symbols.length) {
      if (symbolsLoaded) setSymbolChoice('custom');
      return;
    }
    const match = findSymbol(symbols, { name: item?.instrument });
    const first = selectableSymbols(symbols)[0];
    const pick = match || (!item ? first : null);
    if (pick) {
      setSymbolChoice(String(pick.id));
      setForm((f) => ({
        ...f, instrument: pick.name,
        // Account currency wins over the symbol's quote currency.
        currency: item || f.trading_account_id ? f.currency : (pick.currency || f.currency),
      }));
    } else {
      setSymbolChoice('custom');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbols, symbolsLoaded]);

  function chooseSymbol(value) {
    setSymbolChoice(value);
    if (value === 'custom') return; // keep current text as the starting point
    const sym = findSymbol(symbols, { id: value });
    if (sym) {
      // Selecting a symbol fills the instrument; currency follows the
      // trading account when one is chosen (PnL lands there), else the
      // symbol's quote currency.
      setForm((f) => ({
        ...f, instrument: sym.name,
        currency: f.trading_account_id ? f.currency : (sym.currency || f.currency),
      }));
    }
  }

  /* Auto risk / RR / PnL — live from symbol + prices + lot. */
  const rawRisk = autoRiskAmount({
    symbol: selectedSymbol, entry: form.entry_price,
    stopLoss: form.stop_loss, lots: form.lot_size,
  });
  // Dated rate from Settings first, then (v14.11.0) the live Market rate.
  const market = useMarketSnapshot(
    Boolean(selectedSymbol?.currency) && selectedSymbol.currency !== form.currency);
  const rateBasis = {
    symbol: selectedSymbol, target: form.currency, fx: rates, snapshot: market.snapshot,
    today: toWallInput(new Date(), tz).slice(0, 10),
  };
  const riskRate = tradeRate({
    ...rateBasis, price: parseNumber(form.stop_loss), date: form.opened_at.slice(0, 10),
    // An edit keeps the rate the trade was saved with.
    recorded: item?.risk_auto && item.currency === form.currency
      && String(item.symbol_id) === String(selectedSymbol?.id)
      ? recordedRate(autoRiskAmount({
        symbol: selectedSymbol, entry: item.entry_price, stopLoss: item.stop_loss, lots: item.lot_size,
      }), item.risk_amount) : null,
  });
  const computedRisk = convertAmount(rawRisk, riskRate.rate);
  const effectiveRisk = form.risk_auto ? computedRisk : numOrNull(form.risk_amount);
  const rr = rewardRiskRatio({
    entry: form.entry_price, stopLoss: form.stop_loss,
    takeProfit: form.take_profit, direction,
  });
  const rawPnl = autoPnl({
    symbol: selectedSymbol, entry: form.entry_price, exit: form.exit_price,
    lots: form.lot_size, direction,
  });
  const pnlRate = tradeRate({
    ...rateBasis, price: parseNumber(form.exit_price),
    date: (form.closed_at || form.opened_at).slice(0, 10),
  });
  const suggestedPnl = convertAmount(rawPnl, pnlRate.rate);
  useEffect(() => {
    if (status !== 'closed' || pnlTouched) return;
    const next = suggestedPnl === null ? '' : String(suggestedPnl);
    setForm((f) => (next === String(f.profit_loss) ? f : { ...f, profit_loss: next }));
  }, [status, pnlTouched, suggestedPnl]);

  /* Auto session from opened_at in the user's timezone. */
  const autoSession = sessionForDateTime(form.opened_at, tz);
  const closeSession = form.closed_at ? sessionForDateTime(form.closed_at, tz) : null;
  const effectiveSession = form.session_auto ? autoSession.primary : form.session;
  const pricePlaceholder = selectedSymbol?.digits != null
    ? `0.${'0'.repeat(selectedSymbol.digits)}` : undefined;

  function chooseAccount(value) {
    const acc = (accounts || []).find((a) => String(a.id) === String(value));
    setForm((f) => ({
      ...f, trading_account_id: value,
      // The account's currency wins — PnL is recorded where it lands.
      currency: acc?.currency || selectedSymbol?.currency || f.currency,
    }));
  }

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const instrument = (selectedSymbol?.name || form.instrument || '').trim().toUpperCase();
    if (!form.trading_account_id) { setError('Choose a trading account for this trade.'); return; }
    if (!instrument) { setError('Choose an instrument, or pick “Custom symbol…” and type one.'); return; }
    setBusy(true); setError('');
    try {
      const body = {
        trading_account_id: form.trading_account_id === ''
          ? null : (Number.isNaN(Number(form.trading_account_id))
            ? form.trading_account_id : Number(form.trading_account_id)),
        symbol_id: selectedSymbol ? selectedSymbol.id : null,
        instrument,
        order_type: form.order_type,
        direction,
        status,
        // Auto -> null lets the server derive from PnL; cancelled -> cancel.
        result: status === 'cancelled' ? 'cancel'
          : status === 'closed' && form.result_override !== 'auto'
            ? form.result_override : null,
        close_reason: status === 'closed' ? form.close_reason : null,
        entry_price: numOrNull(form.entry_price),
        exit_price: status === 'closed' ? numOrNull(form.exit_price) : null,
        stop_loss: numOrNull(form.stop_loss), take_profit: numOrNull(form.take_profit),
        lot_size: numOrNull(form.lot_size),
        risk_amount: effectiveRisk,
        risk_auto: Boolean(form.risk_auto),
        mae: status === 'open' || status === 'closed' ? numOrNull(form.mae) : null,
        mfe: status === 'open' || status === 'closed' ? numOrNull(form.mfe) : null,
        profit_loss: status === 'closed' ? numOrNull(form.profit_loss) : null,
        // A cTrader result already contains both.
        ...(status === 'closed' && !fromCtrader ? {
          commission: commissionValue(form.commission, item?.commission), swap: numOrNull(form.swap),
        } : {}),
        open_profit_loss: status === 'open' ? numOrNull(form.open_profit_loss) : null,
        currency: form.currency,
        strategy: form.strategy,
        session: effectiveSession,
        session_auto: Boolean(form.session_auto),
        opened_at: form.opened_at ? wallTimeToDate(form.opened_at, tz)?.toISOString() ?? null : null,
        closed_at: status === 'closed' && form.closed_at
          ? wallTimeToDate(form.closed_at, tz)?.toISOString() ?? null : null,
        notes: form.notes, emotions: form.emotions,
      };
      const saved = await api(savedId ? `/trades/${savedId}` : '/trades',
        { method: savedId ? 'PUT' : 'POST', body });
      const id = saved?.id ?? savedId;
      if (id && id !== savedId) setSavedId(id);
      let failed = 0;
      if (id && queue.length) {
        // Loaded on demand so the attachments code stays out of the
        // journal's initial chunk.
        const { uploadQueue } = await import('../components/Attachments.jsx');
        failed = await uploadQueue(id, queue, setQueue);
      }
      if (failed > 0) {
        // Partial failure: the trade itself is saved. Stay open so the
        // failed files can be retried or removed; closing still keeps
        // the saved trade and refreshes the journal.
        setPartial(true);
        setError(`Trade saved, but ${failed} file${failed === 1 ? '' : 's'} could not be uploaded. `
          + 'Check the message under each file, then retry the upload or remove the file. '
          + 'You can also close this dialog — the trade stays saved without those files.');
        onAttachmentsChanged?.();
        return;
      }
      await onSaved();
    } catch (err) { setError(describeError(err)); } finally { setBusy(false); }
  }

  return (
    <Modal title={isEdit || savedId ? 'Edit trade' : 'Log trade'} wide onClose={close} dismissible={!busy}>
      <form onSubmit={submit}>
        <ErrorBox message={error} />
        <div className="form-grid">
          <Field label="Trading account">
            <select required value={form.trading_account_id} onChange={(e) => chooseAccount(e.target.value)}>
              <option value="">Choose account</option>
              {(accounts || []).map((a) => (
                <option key={a.id} value={a.id}>
                  {userText(accountLabel(a))}{a.is_default ? ' (default account)' : ''}{a.archived ? ' (archived)' : ''}
                </option>
              ))}
            </select>
            {!isEdit && (
              <span className="muted small">
                {explicitDefault
                  ? `No account is preselected. Your default account is ${userText(accountLabel(explicitDefault))} (labelled in the list) — choose it, or another account, explicitly.`
                  : 'No account is preselected, and no default account is set in Trading → Accounts — choose the account for this trade.'}
              </span>
            )}
          </Field>
          <div className="field">
            <span>Instrument</span>
            {symbols.length > 6 && (
              <input value={symbolSearch} onChange={(e) => setSymbolSearch(e.target.value)}
                placeholder="Search" aria-label="Search symbols" autoComplete="off" />
            )}
            <select value={symbolChoice} onChange={(e) => chooseSymbol(e.target.value)}
              aria-label="Instrument">
              {symbolChoice === '' && (
                <option value="">{symbolsLoaded ? 'Choose instrument…' : 'Loading symbols…'}</option>
              )}
              {symbolChoice && symbolChoice !== 'custom' && !selectedSymbol && (
                <option value={symbolChoice}>{form.instrument || 'Saved symbol'}</option>
              )}
              {symbolOptions.map((sym) => (
                <option key={sym.id} value={sym.id}>
                  {sym.name}{sym.archived ? ' (archived)' : ''}
                </option>
              ))}
              <option value="custom">Custom symbol…</option>
            </select>
            {(symbolChoice === 'custom' || !symbols.length) && (
              <input required value={form.instrument} onChange={set('instrument')}
                placeholder="EURUSD, XAUUSD, GBPJPY…" autoCapitalize="characters"
                autoComplete="off" aria-label="Custom symbol" />
            )}
            <span className="muted small">
              {selectedSymbol
                ? <>{symbolSpecLabel(selectedSymbol)} — manage symbols in Settings → Trading symbols.</>
                : symbolsError
                  ? <>Symbols could not be loaded ({symbolsError}) — type a custom symbol; auto risk needs a saved symbol.</>
                  : symbolChoice && symbolChoice !== 'custom'
                    ? 'This trade\'s saved symbol is no longer in your list — pick a symbol or Custom symbol… to relink it.'
                    : symbols.length
                      ? 'Custom symbol: auto risk/PnL need a saved symbol from Settings → Trading symbols.'
                    : 'No symbols yet — add them in Settings → Trading symbols for auto risk/PnL, or type a custom symbol.'}
            </span>
          </div>
          <Field label="Order type">
            <select value={form.order_type} onChange={set('order_type')}>
              {ORDER_TYPE_GROUPS.map(([group, options]) => (
                <optgroup key={group} label={group}>
                  {options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                </optgroup>
              ))}
            </select>
          </Field>
          <Field label="Status"><select value={form.status} onChange={set('status')}>{TRADE_STATUSES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}</select></Field>
          <Field label={status === 'pending' ? 'Trigger price' : 'Entry price'}>
            <NumericInput value={form.entry_price} onChange={set('entry_price')} placeholder={pricePlaceholder} />
          </Field>
          {status === 'closed' && (
            <Field label="Exit price">
              <NumericInput value={form.exit_price} onChange={set('exit_price')} placeholder={pricePlaceholder} />
            </Field>
          )}
          <Field label="Stop loss">
            <NumericInput value={form.stop_loss} onChange={set('stop_loss')} placeholder={pricePlaceholder} />
          </Field>
          <Field label="Take profit">
            <NumericInput value={form.take_profit} onChange={set('take_profit')} placeholder={pricePlaceholder} />
          </Field>
          <Field label="Lot size"><NumericInput min="0" value={form.lot_size} onChange={set('lot_size')} placeholder="e.g. 0.10" /></Field>
          <div className="field">
            <span>Risk amount ({form.currency})</span>
            <NumericInput
              value={form.risk_auto ? (computedRisk ?? '') : form.risk_amount}
              readOnly={form.risk_auto}
              onChange={set('risk_amount')}
              placeholder={form.risk_auto
                ? 'Auto — needs symbol, entry, stop loss & lot'
                : 'e.g. 50'} />
            <span className="auto-row">
              <label className="check-row">
                <input type="checkbox" checked={Boolean(form.risk_auto)}
                  onChange={(e) => setForm({
                    ...form, risk_auto: e.target.checked,
                    risk_amount: e.target.checked ? form.risk_amount
                      : (computedRisk ?? form.risk_amount),
                  })} />
                Auto
              </label>
              <span className="muted small">
                {form.risk_auto
                  ? (computedRisk !== null
                    ? `|entry − SL| ÷ pip × pip value × lots = ${fmtMoney(rawRisk, selectedSymbol?.currency || form.currency)}`
                    : 'Calculated from symbol, entry, stop loss and lot size.')
                  : 'Manual override — tick Auto to recalculate from the symbol.'}
              </span>
            </span>
            {form.risk_auto && <AutoRateNote symbol={selectedSymbol} amount={rawRisk} info={riskRate} currency={form.currency}
              loading={market.loading} timeZone={tz} />}
          </div>
          <div className="field">
            <span>Risk : reward (auto)</span>
            <input readOnly value={rr === null ? '' : `${rr.toFixed(2)}R`}
              placeholder="—" aria-label="Risk to reward" />
            {rr !== null && effectiveRisk !== null && rr > 0 && (
              <span className="muted small">
                Potential profit ≈ {fmtMoney(rr * effectiveRisk, form.currency)} for{' '}
                {fmtMoney(effectiveRisk, form.currency)} risk.
              </span>
            )}
            {rr !== null && rr <= 0 && (
              <span className="muted small">Take profit is on the wrong side of entry for a {direction} trade.</span>
            )}
          </div>
          {(status === 'open' || status === 'closed') && (
            <>
              <Field label="MAE (max adverse excursion)"><NumericInput signed value={form.mae} onChange={set('mae')} placeholder="0.00" /></Field>
              <Field label="MFE (max favourable excursion)"><NumericInput signed value={form.mfe} onChange={set('mfe')} placeholder="0.00" /></Field>
            </>
          )}
          {status === 'closed' && (
            <>
              <Field label={`Profit / loss (${form.currency})`}>
                <NumericInput signed value={form.profit_loss}
                  onChange={(v) => { setPnlTouched(true); setForm({ ...form, profit_loss: v }); }}
                  placeholder="e.g. 120 or -45" />
                {suggestedPnl !== null && (
                  <span className="muted small">
                    Auto from {selectedSymbol?.name}: {fmtMoney(suggestedPnl, form.currency)}
                    {pnlTouched && parseNumber(form.profit_loss) !== suggestedPnl && (
                      <> · <button type="button" className="link-btn"
                        onClick={() => { setPnlTouched(false); setForm({ ...form, profit_loss: String(suggestedPnl) }); }}>
                        Use auto PnL</button></>
                    )}
                  </span>
                )}
                <AutoRateNote symbol={selectedSymbol} amount={rawPnl} info={pnlRate} currency={form.currency}
                  loading={market.loading} timeZone={tz} />
              </Field>
              {!fromCtrader && <CostFields form={form} setForm={setForm} before={item?.commission} currency={form.currency} />}
              <Field label="How did it close?">
                <select value={form.close_reason} onChange={set('close_reason')}>
                  {CLOSE_REASONS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                </select>
                <span className="muted small">Separate from the result — a Manual Close can still be a Win.</span>
              </Field>
              <Field label="Result">
                <select value={form.result_override} onChange={set('result_override')}>
                  <option value="auto">Auto{autoResult ? ` (${resultLabel(autoResult)})` : ''}</option>
                  <option value="win">Win</option>
                  <option value="loss">Loss</option>
                  <option value="break_even">Break-even</option>
                </select>
                <span className="muted small">
                  {shownResult
                    ? <>Result: <CloseResultBadges result={shownResult} closeReason={form.close_reason} />
                      {form.result_override === 'auto' ? ' from profit/loss' : ' (manual override)'}</>
                    : 'Follows profit/loss unless you override it.'}
                </span>
              </Field>
            </>
          )}
          {status === 'open' && (
            <Field label="Floating profit / loss (optional)">
              <NumericInput signed value={form.open_profit_loss}
                onChange={set('open_profit_loss')} placeholder="e.g. 35 or -12" />
            </Field>
          )}
          {status === 'cancelled' && (
            <div className="field"><span>Result</span>
              <p><span className="badge badge-result-cancel">Cancel</span>{' '}
                <span className="muted small">Cancelled orders always count as Cancel.</span></p>
            </div>
          )}
          <Field label="Currency">
            <CurrencySelect value={form.currency} onChange={(v) => setForm({ ...form, currency: v })} />
            {selectedSymbol && (
              <span className="muted small">
                {form.trading_account_id
                  ? 'Filled from the trading account — change it if your PnL is recorded in another currency.'
                  : `Filled from ${selectedSymbol.name} — change it if your PnL is recorded in another currency.`}
              </span>
            )}
          </Field>
          <Field label="Strategy"><input value={form.strategy} onChange={set('strategy')} placeholder="Breakout, pullback, SMC…" /></Field>
          <Field label={status === 'pending' ? 'Planned at' : status === 'cancelled' ? 'Recorded at' : 'Opened at'}>
            <DateTimeInput value={form.opened_at} ariaLabel="Opened at" onChange={set('opened_at')} />
            <span className="muted small">Time in your timezone ({tz}).</span>
          </Field>
          <div className="field">
            <span>Session</span>
            {form.session_auto ? (
              <input readOnly value={autoSession.isOverlap
                ? `${autoSession.label} · Overlap` : autoSession.label}
                aria-label="Session (auto)" />
            ) : (
              <select value={form.session} onChange={set('session')} aria-label="Session">
                {SESSIONS.map((s) => <option key={s}>{s}</option>)}
              </select>
            )}
            <span className="auto-row">
              <label className="check-row">
                <input type="checkbox" checked={Boolean(form.session_auto)}
                  onChange={(e) => setForm({
                    ...form, session_auto: e.target.checked,
                    session: e.target.checked ? form.session : autoSession.primary,
                  })} />
                Auto
              </label>
              <span className="muted small">
                {form.session_auto
                  ? `Detected from opened time in ${tz}. Untick to choose manually.`
                  : 'Manual session — tick Auto to detect it from the opened time.'}
              </span>
            </span>
          </div>
          {status === 'closed' && (
            <Field label="Closed at">
              <DateTimeInput value={form.closed_at} ariaLabel="Closed at" onChange={set('closed_at')} />
              <span className="muted small">Time in your timezone ({tz}).</span>
            </Field>
          )}
          {status === 'closed' && (closeSession || item?.close_session) && (
            <div className="field">
              <span>Close session (auto)</span>
              <input readOnly aria-label="Close session"
                value={closeSession
                  ? (closeSession.isOverlap ? `${closeSession.label} · Overlap` : closeSession.label)
                  : item.close_session} />
              <span className="muted small">Detected from the closed time in {tz}.</span>
            </div>
          )}
          <Field label="Emotions" span>
            <input list="emotions-list" value={form.emotions} onChange={set('emotions')} placeholder="e.g. Calm, rushed, confident" />
            <datalist id="emotions-list">{EMOTIONS.map((e) => <option key={e} value={e} />)}</datalist>
          </Field>
          <Field label="Notes" span><textarea value={form.notes} onChange={set('notes')} placeholder="Setup and lessons" /></Field>
        </div>
        <div style={{ marginTop: 16 }}>
          <AttachmentsPanel tradeId={savedId} queue={queue} setQueue={setQueue}
            onChanged={onAttachmentsChanged} />
          {item?.screenshot_url && !(item.attachment_count ?? item.attachments?.length) && (
            <p className="muted small" style={{ marginTop: 8 }}>
              This trade also has an older single screenshot, still shown in the journal.
              New files added above are stored as attachments.
            </p>
          )}
        </div>
        <div className="form-actions">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={close}>
            {partial ? 'Close — trade is saved' : 'Cancel'}
          </button>
          <button className="btn btn-gold" disabled={busy}>
            {busy ? 'Saving…'
              : partial ? 'Save & retry uploads'
                : isEdit || savedId ? 'Save changes' : 'Log trade'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
