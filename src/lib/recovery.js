/* FinJournal OS v13.17.5 — stale-build / chunk-load recovery.
 *
 * Root cause this guards against (the Dashboard crash screenshot):
 * after a new version is deployed to GitHub Pages, a phone/tablet
 * can still hold the previous index.html / app chunk in its HTTP or
 * PWA cache. That old code then asks for a lazy page chunk such as
 * assets/Dashboard-<old-hash>.js, which no longer exists in the new
 * deploy, so the dynamic import fails with a 404 and the section
 * error boundary appears. The old "Try again" could never fix it:
 * React.lazy caches the rejected promise, so remounting re-threw the
 * same failure until the user manually reloaded.
 *
 * v13.16.0 recovery (preserved in v13.17.5), in order, no manual refresh:
 *  1. Page chunks load through a retryable loader (a transient
 *     network failure retries with backoff; the loader state resets,
 *     unlike React.lazy).
 *  2. A chunk-load failure that survives retries, a Vite
 *     `vite:preloadError`, or a version.json mismatch means the
 *     running build is stale: clear service-worker caches, ask the
 *     worker to update, and reload ONCE with a cache-busting query.
 *     That reload is a fresh launch, so the v13.17.5 launch rule
 *     then starts on Home (#/dashboard). A session guard prevents loops;
 *     if the new build is still propagating, the friendly boundary
 *     remains with a working retry instead of an infinite reload.
 *  3. While the user is typing in a form or a dialog is open, an
 *     update is deferred until they navigate or finish — never a
 *     surprise reload that loses input.
 */

const CHUNK_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /importing a module script failed/i,
  /loading chunk [\w-]+ failed/i,
  /chunkloaderror/i,
  /unable to preload css/i,
  /failed to load module script/i,
];

/** Is this error a stale/missing lazy-chunk failure (vs a render bug)? */
export function isChunkLoadError(error) {
  if (!error) return false;
  const text = `${error.name || ''} ${error.message || error}`;
  return CHUNK_ERROR_PATTERNS.some((re) => re.test(text));
}

/** Compare dotted versions: -1 / 0 / 1. Non-numeric parts count as 0. */
export function compareVersions(a, b) {
  const pa = String(a || '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b || '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
  }
  return 0;
}

/** A deployed version.json newer than the running build = stale app. */
export function isStaleBuild(runningVersion, deployedVersion) {
  if (!runningVersion || !deployedVersion) return false;
  return compareVersions(deployedVersion, runningVersion) > 0;
}

export const RECOVERY_GUARD_KEY = 'fj-recovery-target';
export const RECOVERY_MAX_ATTEMPTS = 2;

/**
 * Decide whether an automatic recovery reload may run for
 * `targetVersion`, given the session guard value
 * ("<version>:<attempts>"). At most RECOVERY_MAX_ATTEMPTS reloads
 * per target version per tab session — enough for a deploy that is
 * still propagating, never an infinite loop.
 */
export function recoveryDecision(guardValue, targetVersion) {
  const target = String(targetVersion || 'unknown');
  const [guardTarget, guardAttempts] = String(guardValue || '').split(':');
  const attempts = guardTarget === target
    ? (Number.parseInt(guardAttempts, 10) || 0) : 0;
  return {
    allowed: attempts < RECOVERY_MAX_ATTEMPTS,
    attempts,
    nextGuardValue: `${target}:${attempts + 1}`,
  };
}

/**
 * Cache-busting reload URL: same page, fresh document fetch (the
 * query defeats the HTTP/PWA cache for index.html), existing query
 * preserved. The hash is carried through the reload URL, then the
 * v13.17.5 launch rule normalizes it to #/dashboard before render.
 * `now` injectable for tests.
 */
export function recoveryUrl(href, targetVersion, now = Date.now()) {
  const url = new URL(href);
  url.searchParams.set('fjv', String(targetVersion || 'new'));
  url.searchParams.set('fjr', String(now));
  return url.toString();
}

/** Remove recovery params after a successful updated load. */
export function cleanedRecoveryUrl(href) {
  const url = new URL(href);
  if (!url.searchParams.has('fjv') && !url.searchParams.has('fjr')) return null;
  url.searchParams.delete('fjv');
  url.searchParams.delete('fjr');
  return url.toString();
}

/**
 * Never reload over the user's typing: defer while a text field is
 * focused or a modal dialog is open. `doc` injectable for tests.
 */
export function isUserEditing(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) return false;
  const el = doc.activeElement;
  if (el) {
    const tag = String(el.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select'
      || el.isContentEditable) return true;
  }
  return Boolean(doc.querySelector?.('[role="dialog"], .modal-backdrop'));
}

/** Backoff for chunk retries / boundary auto-retries (ms). */
export function retryDelayMs(attempt) {
  return [400, 1200, 3000][Math.min(attempt, 2)] || 3000;
}
