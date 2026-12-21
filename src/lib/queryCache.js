/* FinJournal OS v13.16.0 — shared in-memory query cache.
 *
 * One cache for the whole signed-in session so moving between pages
 * is instant: a page whose data was already loaded (or prefetched in
 * the background after idle) renders from here instead of showing a
 * skeleton and refetching on every visit.
 *
 * Safety rules (non-negotiable):
 *  - Memory only. Nothing is written to localStorage/sessionStorage,
 *    so no financial data survives sign-out, a reload, or a version
 *    update, and nothing can leak to the next person on this device.
 *  - User-isolated: every key is `${userId}:${path}` and the cache
 *    only serves the currently signed-in user. Switching user or
 *    signing out clears everything.
 *  - Any data-changing request invalidates the whole cache (then the
 *    app quietly re-warms the main pages in the background), so a
 *    figure the user just changed can never be shown stale.
 *  - Exactness-critical reads are never cached: statement-import
 *    duplicate checks, delete previews, backups, admin, auth, Market
 *    (live prices/signals) and AI are always fetched fresh.
 *  - Values are cloned in and out, so a view mutating its local copy
 *    can never corrupt the shared entry.
 */

export const CACHE_FRESH_MS = 20_000; // serve as-is
export const CACHE_STALE_MS = 10 * 60_000; // serve instantly + revalidate

/* GET roots that may be cached (the user's own journal data). */
const CACHEABLE_ROOTS = new Set([
  'accounts', 'categories', 'transactions', 'transfers', 'goals',
  'debts', 'finance', 'exchange-rates', 'trades', 'trading-accounts',
  'trading', 'budgets', 'planning', 'work', 'shopping', 'reports',
]);
/* Path fragments that must always be exact/fresh even under a
 * cacheable root. */
const NEVER_CACHE = [
  'bulk-delete-preview', // delete-all exact-count preview
  '/attachments', // trade screenshots list (fresh after upload)
  '/pdf', '/email', // report downloads/sends
];

/** Root segment of an api path: '/finance/summary?month=x' -> 'finance'. */
export function pathRoot(path) {
  return String(path || '').replace(/^\//, '').split(/[/?]/)[0] || '';
}

/** May this GET be served from / stored in the shared cache? */
export function isCacheableGet(path) {
  const clean = String(path || '');
  if (!CACHEABLE_ROOTS.has(pathRoot(clean))) return false;
  return !NEVER_CACHE.some((frag) => clean.includes(frag));
}

/* Mutations that do not change journal data and must not flush the
 * cache (presence heartbeat, live Market evaluation, AI chat, report
 * email). Everything else that writes invalidates. */
const NON_INVALIDATING = [
  '/auth/heartbeat', '/market/', '/ai/', '/reports/email',
];
export function mutationInvalidatesCache(path, method) {
  if (String(method || 'GET').toUpperCase() === 'GET') return false;
  const clean = String(path || '');
  return !NON_INVALIDATING.some((frag) => clean.startsWith(frag));
}

export function cloneValue(value) {
  if (value === null || typeof value !== 'object') return value;
  try {
    if (typeof structuredClone === 'function') return structuredClone(value);
  } catch { /* fall through to JSON */ }
  try { return JSON.parse(JSON.stringify(value)); } catch { return value; }
}

/**
 * The cache itself. `now` is injectable for tests.
 * Entry: { value, storedAt, generation }.
 */
export function createQueryCache({ now = () => Date.now() } = {}) {
  const entries = new Map();
  const inflight = new Map();
  let userId = null;
  let generation = 0;

  const keyFor = (path) => (userId ? `${userId}:${path}` : null);

  return {
    get userId() { return userId; },
    get size() { return entries.size; },

    /** Bind the cache to a signed-in user; a different user clears it. */
    setUser(nextUserId) {
      const next = nextUserId ? String(nextUserId) : null;
      if (next === userId) return false;
      userId = next;
      entries.clear();
      inflight.clear();
      generation += 1;
      return true;
    },

    /** Sign-out / session expiry / mutation: drop everything. */
    clear() {
      entries.clear();
      inflight.clear();
      generation += 1;
    },

    /**
     * Look up a path for the current user.
     * -> { state: 'fresh'|'stale'|'miss', value? }
     * Entries older than CACHE_STALE_MS are a miss (and dropped).
     */
    lookup(path) {
      const key = keyFor(path);
      if (!key) return { state: 'miss' };
      const entry = entries.get(key);
      if (!entry) return { state: 'miss' };
      const age = now() - entry.storedAt;
      if (age > CACHE_STALE_MS) {
        entries.delete(key);
        return { state: 'miss' };
      }
      return {
        state: age <= CACHE_FRESH_MS ? 'fresh' : 'stale',
        value: cloneValue(entry.value),
      };
    },

    /** Synchronous peek (Dashboard first paint); undefined when absent. */
    peek(path) {
      const hit = this.lookup(path);
      return hit.state === 'miss' ? undefined : hit.value;
    },

    store(path, value, expectedGeneration = generation) {
      const key = keyFor(path);
      if (!key || expectedGeneration !== generation) return false;
      entries.set(key, {
        value: cloneValue(value), storedAt: now(), generation,
      });
      return true;
    },

    get generation() { return generation; },

    /**
     * Dedupe concurrent identical GETs: the first caller runs
     * `producer`, everyone else shares its promise. The result is
     * stored only if no mutation/user-switch happened meanwhile.
     */
    fetchThrough(path, producer) {
      const key = keyFor(path);
      if (!key) return producer();
      const existing = inflight.get(key);
      if (existing) return existing.then(cloneValue);
      const startedGeneration = generation;
      const promise = (async () => {
        const value = await producer();
        this.store(path, value, startedGeneration);
        return value;
      })();
      inflight.set(key, promise);
      const settle = () => {
        if (inflight.get(key) === promise) inflight.delete(key);
      };
      promise.then(settle, settle);
      return promise.then(cloneValue);
    },
  };
}

/** The one shared instance for the app session. */
export const queryCache = createQueryCache();

/** Decode the `sub` (user id) claim of a JWT access token, if any.
 *  Used only to scope cache keys before /auth/me returns; the token
 *  itself is never stored in the cache or logged. */
export function userIdFromToken(token) {
  try {
    const part = String(token || '').split('.')[1];
    if (!part) return null;
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/')
      .padEnd(Math.ceil(part.length / 4) * 4, '='));
    const payload = JSON.parse(json);
    return payload?.sub ? String(payload.sub) : null;
  } catch { return null; }
}
