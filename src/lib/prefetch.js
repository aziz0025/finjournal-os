/* FinJournal OS v13.18.2 — background preload/prefetch.
 *
 * After sign-in, Home renders first and immediately. Only then, when
 * the browser is idle, the other main pages' code chunks and their
 * first-load data are prepared in the background (priority order:
 * Finance, Trading, Reports, then the rest, Guide included), so the
 * first tap on any of them is instant — no skeleton, no waiting.
 * Hovering/focusing/touching a nav item prefetches that page at once.
 *
 * Prefetch is best-effort and polite: it waits for idle time, runs
 * sequentially, respects Data Saver / very slow connections, only
 * fetches modules enabled for this user, and swallows every error
 * (the real page load will surface a genuine problem itself).
 * Data lands in the shared user-isolated query cache (api.js).
 */

import { currentMonth } from '../utils.js';

/** First-load GET endpoints per view (mirrors each view's load()). */
export function prefetchEndpointsFor(view, modules = {}, month = currentMonth()) {
  switch (view) {
    case 'dashboard':
      return [
        modules.finance && `/finance/summary?month=${month}`,
        modules.finance && '/exchange-rates',
        modules.finance && '/finance/analytics?range=12',
        modules.trading && '/trades/analytics',
        modules.budget && `/budgets/overview?month=${month}`,
        modules.planning && `/planning/overview?month=${month}`,
        modules.work && `/work/summary?month=${month}`,
        modules.shopping && '/shopping/overview',
      ].filter(Boolean);
    case 'finance':
      return modules.finance ? [
        '/accounts', '/categories?include_archived=true',
        '/transactions?limit=all', '/transfers?limit=all',
        '/goals', '/debts', '/finance/summary', '/exchange-rates',
        `/finance/calendar?month=${month}`,
        '/finance/types?include_archived=true',
        '/finance/subtypes?include_archived=true',
        '/finance/analytics?range=12',
      ] : [];
    case 'budgets':
      return modules.budget ? [`/budgets/overview?month=${month}`, `/budgets?month=${month}`] : [];
    case 'planning':
      return modules.planning ? [`/planning/overview?month=${month}`, `/planning/plans?month=${month}`] : [];
    case 'work':
      return modules.work ? [
        `/work/entries?month=${month}`, `/work/summary?month=${month}`, '/work/settings',
      ] : [];
    case 'shopping':
      return modules.shopping ? ['/shopping/lists', '/shopping/overview'] : [];
    case 'trading':
      return modules.trading ? [
        '/trades?limit=all', '/trades/analytics', '/trading-accounts',
        '/trading/symbols',
      ] : [];
    case 'reports':
      return modules.reports ? [
        `/reports?scope=${modules.finance && modules.trading ? 'combined' : modules.finance ? 'finance' : 'trading'}&period=month&month=${month}`,
      ] : [];
    case 'settings':
      return ['/exchange-rates'];
    default:
      // Market (live), Clock (computed), AI, Admin (staff/fresh) and
      // Guide (static content in its chunk) need no data prefetch.
      return [];
  }
}

/** Priority order for background preparation after Home. */
export const PREFETCH_ORDER = [
  'finance', 'trading', 'reports', 'budgets', 'planning', 'work',
  'shopping', 'guide', 'market', 'clock', 'settings', 'ai', 'admin',
];

export function connectionAllowsPrefetch() {
  try {
    const conn = navigator.connection;
    if (!conn) return true;
    if (conn.saveData) return false;
    if (['slow-2g', '2g'].includes(conn.effectiveType)) return false;
    return true;
  } catch { return true; }
}

export function whenIdle(fn, timeout = 4000) {
  if (typeof window === 'undefined') return () => {};
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(fn, { timeout });
    return () => window.cancelIdleCallback?.(id);
  }
  const id = setTimeout(fn, 600);
  return () => clearTimeout(id);
}

const prefetchedViews = new Set();

/** Prefetch one view's chunk + data now (nav intent). Best-effort. */
export async function prefetchView(view, { modules = {}, loaders = {}, apiFn } = {}) {
  try { await loaders[view]?.preload?.(); } catch { /* ignore */ }
  const endpoints = prefetchEndpointsFor(view, modules);
  if (!endpoints.length || !apiFn) return;
  await Promise.allSettled(endpoints.map((path) => apiFn(path)));
}

/**
 * Idle background preparation of every main page. `loaders` maps
 * view id -> { preload } from createLazyView. Returns a cancel fn.
 * Runs once per sign-in; after a mutation the app re-warms data via
 * rewarmMainData() instead of re-running chunk preloads.
 */
/** v13.18.2: background preparation waits this long after sign-in
 * (Home critical + secondary data settle first), then for idle. */
export const PREFETCH_INITIAL_DELAY_MS = 8000;

export function scheduleBackgroundPrefetch({ modules = {}, loaders = {}, views = PREFETCH_ORDER, apiFn, delayMs = PREFETCH_INITIAL_DELAY_MS } = {}) {
  if (typeof window === 'undefined' || !connectionAllowsPrefetch()) return () => {};
  let cancelled = false;
  let cancelIdle = () => {};
  const timer = setTimeout(() => {
    if (cancelled) return;
    cancelIdle = whenIdle(async () => {
    for (const view of views) {
      if (cancelled) return;
      if (prefetchedViews.has(view)) continue;
      prefetchedViews.add(view);
      // Sequential on purpose: never compete with the page in use.
      // eslint-disable-next-line no-await-in-loop
      await prefetchView(view, { modules, loaders, apiFn });
      }
    }, 8000);
  }, delayMs);
  return () => { cancelled = true; clearTimeout(timer); cancelIdle(); };
}

/** After a mutation invalidated the cache, quietly re-warm main data. */
export function rewarmMainData({ modules = {}, apiFn } = {}) {
  if (typeof window === 'undefined' || !apiFn
    || !connectionAllowsPrefetch()) return () => {};
  return whenIdle(async () => {
    for (const view of ['dashboard', 'finance', 'trading', 'reports']) {
      const endpoints = prefetchEndpointsFor(view, modules);
      // eslint-disable-next-line no-await-in-loop
      await Promise.allSettled(endpoints.map((path) => apiFn(path)));
    }
  }, 6000);
}

/** Sign-out: forget which views were prepared for the previous user. */
export function resetPrefetchState() {
  prefetchedViews.clear();
}
