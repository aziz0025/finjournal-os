/**
 * Hash routing (v10.1). The URL hash is the single source of truth for
 * which section (and sub-tab / settings group) is open, so refresh,
 * browser back/forward and deep links all land in the right place:
 *   #/dashboard  #/finance/transactions  #/trading/journal
 *   #/settings/types  #/admin/audit
 * Pure helpers — unit-tested in tests/v101.test.mjs.
 */

export const VIEW_IDS = [
  'dashboard', 'finance', 'budgets', 'planning', 'work', 'shopping', 'trading',
  'market', 'clock', 'ai', 'reports', 'guide', 'settings', 'admin',
];

/** Valid sub-sections per view (tabs / collapsible groups). */
export const SUB_SECTIONS = {
  finance: ['accounts', 'transactions', 'transfers', 'types', 'budgets', 'goals', 'debts', 'calendar', 'analytics'],
  trading: ['accounts', 'analytics', 'journal', 'tools'],
  settings: ['profile', 'exchange-rates', 'types', 'symbols', 'email', 'my-backup', 'modules', 'about', 'danger'],
  admin: ['overview', 'email', 'backups', 'audit', 'users'],
};

export const DEFAULT_SUB = { trading: 'accounts', finance: 'accounts' };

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

/** Current route from the address bar (browser only). */
export function routeFromLocation() {
  if (typeof window === 'undefined') return { view: 'dashboard', sub: '' };
  return parseHash(window.location.hash);
}
