/**
 * Hash routing (v10.1; launch rule v13.17.9).
 *
 * Every fresh app launch, reopen or refresh starts on Home
 * (Dashboard), whatever hash the browser restored — including an
 * explicit deep link such as #/reports or #/finance/transactions
 * opened as a fresh launch. normalizeLaunchHash() runs before the
 * first render and rewrites that initial hash to #/dashboard with
 * history.replaceState (no extra history entry, no flash of the
 * restored section, path and query string preserved).
 *
 * After launch, within the same session, the URL hash is the
 * single source of truth for which section (and sub-tab / settings
 * group) is open, so in-session navigation, hash changes and
 * browser back/forward all work normally:
 *   #/dashboard  #/finance/transactions  #/trading/journal
 *   #/settings/types  #/admin/audit
 * Pure helpers — unit-tested in tests/v13161-launch-home.test.js.
 */

export const VIEW_IDS = [
  'dashboard', 'finance', 'budgets', 'planning', 'work', 'shopping', 'trading',
  'market', 'clock', 'ai', 'reports', 'guide', 'settings', 'admin',
];

/** Valid sub-sections per view (tabs / collapsible groups). */
export const SUB_SECTIONS = {
  finance: ['accounts', 'transactions', 'transfers', 'types', 'budgets', 'goals', 'debts', 'calendar', 'analytics'],
  trading: ['accounts', 'analytics', 'journal', 'tools'],
  settings: ['profile', 'app-lock', 'ctrader', 'exchange-rates', 'types', 'symbols', 'email', 'my-backup', 'modules', 'about', 'danger'],
  admin: ['overview', 'ai-usage', 'files', 'email', 'backups', 'audit', 'users'],
};

export const DEFAULT_SUB = { trading: 'accounts', finance: 'accounts' };

/** The one hash every fresh launch is normalized to (Home). */
export const LAUNCH_HASH = '#/dashboard';

/** The route every fresh launch starts on: Home, no sub-section. */
export function launchRoute() {
  return { view: 'dashboard', sub: '' };
}

/**
 * Normalize a fresh launch to Home before first render (v13.17.9).
 * Rewrites any restored/deep-linked initial hash to #/dashboard via
 * history.replaceState — replace, not push, so the restored entry
 * does not linger in history — and returns the launch route. A
 * hash-only replaceState URL keeps the current path and query
 * string (for example stale-build recovery params) untouched.
 * Safe outside a browser and if replaceState is unavailable: the
 * returned route is Home either way, so nothing else can render
 * first. Call once at startup only; in-session hash changes are
 * handled by routeFromLocation()/parseHash and are never reset.
 * `win` is injectable for tests.
 */
export function normalizeLaunchHash(
  win = typeof window !== 'undefined' ? window : null,
) {
  try {
    if (win?.location && win?.history?.replaceState
        && win.location.hash !== LAUNCH_HASH) {
      win.history.replaceState(null, '', LAUNCH_HASH);
    }
  } catch { /* route below is Home regardless */ }
  return launchRoute();
}

export function isValidRoute(view, sub) {
  if (!VIEW_IDS.includes(view)) return false;
  if (!sub) return true;
  const subs = SUB_SECTIONS[view];
  return !subs || subs.includes(sub);
}

/** '#/trading/journal' -> {view:'trading', sub:'journal'}; junk -> dashboard. */
export function parseHash(hash) {
  const raw = String(hash || '').replace(/^#\/?/, '').split(/[?#]/)[0];
  const [view, sub] = raw.split('/').filter(Boolean).map((s) => {
    try { return decodeURIComponent(s).toLowerCase(); } catch { return s.toLowerCase(); }
  });
  if (!VIEW_IDS.includes(view)) return { view: 'dashboard', sub: '' };
  const validSub = sub && isValidRoute(view, sub) ? sub : '';
  return { view, sub: validSub };
}

export function hashFor(view, sub = '') {
  const v = VIEW_IDS.includes(view) ? view : 'dashboard';
  const s = sub && SUB_SECTIONS[v]?.includes(sub) ? sub : '';
  return s ? `#/${v}/${s}` : `#/${v}`;
}

/**
 * Current route from the address bar (browser only). In-session
 * use only (hashchange / back / forward after launch); the launch
 * route itself always comes from normalizeLaunchHash().
 */
export function routeFromLocation() {
  if (typeof window === 'undefined') return { view: 'dashboard', sub: '' };
  return parseHash(window.location.hash);
}
