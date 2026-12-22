/* FinJournal OS v13.17.5 — service worker registration, safe update
 * and stale-build auto-recovery (browser only; every function is a
 * safe no-op outside a browser).
 *
 * Safe-update contract with public/sw.js:
 *  - The worker caches ONLY same-origin hashed code assets
 *    (cache-first; they are content-addressed) and serves the app
 *    document network-first, so a new deploy is picked up on the
 *    next load and a stale index.html is never served while online.
 *  - API/Supabase/financial data is never cached by the worker.
 *  - A new worker activates immediately (skipWaiting + claim) and
 *    deletes old versioned caches; the page then reloads itself
 *    once — deferred while the user is typing — so code and worker
 *    are never mixed-version for long.
 *  - version.json (network, no-store) is the deploy marker: if it
 *    names a newer version than the running build, the running
 *    build is stale and the same one-shot recovery reload runs.
 *  - v13.17.4: the stylesheet stamps --fj-css-version. The iPad
 *    report behind that release showed the 13.17.4 footer (fresh
 *    JS) with the old consolidated-panel CSS still in effect, so
 *    a JS/CSS version mismatch is now detected on every launch/
 *    focus/online check and runs the same guarded recovery
 *    (caches cleared, cache-busting reload; the Supabase session
 *    and all data live outside Cache Storage and are untouched).
 *    A new worker taking control (controllerchange) likewise
 *    reloads once, deferred while typing, instead of leaving a
 *    mixed-version page on screen until a manual refresh.
 */

import { APP_VERSION } from '../utils.js';
import {
  RECOVERY_GUARD_KEY, cleanedRecoveryUrl, isStaleBuild,
  isUserEditing, recoveryDecision, recoveryUrl,
} from './recovery.js';

const basePath = () => window.location.pathname.replace(/[^/]*$/, '');

let registrationPromise = null;
let pendingUpdateVersion = null;
let updateListeners = new Set();

export function onPendingUpdate(fn) {
  updateListeners.add(fn);
  return () => updateListeners.delete(fn);
}
function announcePendingUpdate(version) {
  pendingUpdateVersion = version || pendingUpdateVersion || 'new';
  updateListeners.forEach((fn) => { try { fn(pendingUpdateVersion); } catch { /* ignore */ } });
}
export const getPendingUpdate = () => pendingUpdateVersion;

/** Register sw.js once (all pages, not only Market). */
export function registerServiceWorker() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return Promise.resolve(null);
  }
  if (!registrationPromise) {
    // A newer worker claimed this page: never keep running the
    // mixed-version page (old CSS/chunks under a new worker).
    // Reload once through the guarded recovery; the very first
    // claim (no previous controller) needs no reload.
    let hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) { hadController = true; return; }
      recoverFromStaleBuild(APP_VERSION);
    });
    registrationPromise = navigator.serviceWorker
      .register(`${basePath()}sw.js`, { updateViaCache: 'none' })
      .then((registration) => {
        registration.addEventListener('updatefound', () => {
          const worker = registration.installing;
          if (!worker) return;
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed'
              && navigator.serviceWorker.controller) {
              // A newer worker is ready while an old one controls
              // this page: safe update is pending.
              announcePendingUpdate();
            }
          });
        });
        // Ask for a newer sw.js now instead of waiting for the
        // browser's own (up to 24h on some tablets) check.
        registration.update().catch(() => {});
        return registration;
      })
      .catch(() => null);
  }
  return registrationPromise;
}

/** Ask the browser to check for a newer sw.js now. */
export async function checkForServiceWorkerUpdate() {
  const registration = await registerServiceWorker();
  try { await registration?.update(); } catch { /* offline: ignore */ }
  return registration;
}

/** Version stamped into the loaded stylesheet (--fj-css-version). */
export function loadedCssVersion(doc = typeof document !== 'undefined' ? document : null) {
  try {
    if (!doc?.documentElement || typeof getComputedStyle !== 'function') return null;
    const value = getComputedStyle(doc.documentElement)
      .getPropertyValue('--fj-css-version').trim().replace(/^["']|["']$/g, '');
    return value || null;
  } catch { return null; }
}

/** True when the loaded CSS is not the running build's CSS. */
export function isCssStale(cssVersion, appVersion = APP_VERSION) {
  return Boolean(cssVersion) && String(cssVersion) !== String(appVersion);
}

/** Deployed version from version.json (always network, no-store). */
export async function fetchDeployedVersion() {
  try {
    const res = await fetch(`${basePath()}version.json?ts=${Date.now()}`, {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.version ? String(data.version) : null;
  } catch { return null; }
}

/** Clear every Cache Storage bucket (stale code/assets only). */
export async function clearAppCaches() {
  try {
    if (!('caches' in window)) return;
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
  } catch { /* best effort */ }
  try {
    const registration = await registerServiceWorker();
    registration?.active?.postMessage({ type: 'CLEAR_CACHES' });
    registration?.waiting?.postMessage({ type: 'SKIP_WAITING' });
  } catch { /* best effort */ }
}

/**
 * One-shot automatic recovery reload for a stale build / failed
 * chunk. Returns true when a reload was started. Guarded per target
 * version so it can never loop; deferred (returns false and marks
 * the update pending) while the user is editing.
 */
export async function recoverFromStaleBuild(targetVersion, { force = false } = {}) {
  if (typeof window === 'undefined') return false;
  const target = String(targetVersion || pendingUpdateVersion || 'new');
  if (!force && isUserEditing()) {
    announcePendingUpdate(target);
    return false;
  }
  let guard = null;
  try { guard = sessionStorage.getItem(RECOVERY_GUARD_KEY); } catch { /* ignore */ }
  const decision = recoveryDecision(guard, target);
  if (!decision.allowed) {
    announcePendingUpdate(target);
    return false;
  }
  try { sessionStorage.setItem(RECOVERY_GUARD_KEY, decision.nextGuardValue); } catch { /* ignore */ }
  await clearAppCaches();
  await checkForServiceWorkerUpdate();
  window.location.replace(recoveryUrl(window.location.href, target));
  return true;
}

/**
 * Startup/focus/online check: if the deployed version is newer than
 * this running build, recover automatically (deferred while typing).
 * Also cleans recovery query params after a successful update.
 */
export async function checkForAppUpdate() {
  if (typeof window === 'undefined') return null;
  const cleaned = cleanedRecoveryUrl(window.location.href);
  if (cleaned) {
    try { window.history.replaceState(null, '', cleaned); } catch { /* ignore */ }
  }
  // Fresh JS on stale CSS (the v13.17.4 iPad report: new footer,
  // old consolidated panels) — or the reverse. Recover once,
  // guarded, deferred while typing; auth/data are not in caches.
  // A stylesheet with no stamp at all predates v13.17.4, so it is
  // stale by definition once this build is running.
  const cssVersion = loadedCssVersion();
  if (!cssVersion || isCssStale(cssVersion)) {
    announcePendingUpdate(APP_VERSION);
    await recoverFromStaleBuild(APP_VERSION);
    return APP_VERSION;
  }
  checkForServiceWorkerUpdate();
  const deployed = await fetchDeployedVersion();
  if (deployed && isStaleBuild(APP_VERSION, deployed)) {
    announcePendingUpdate(deployed);
    await recoverFromStaleBuild(deployed);
    return deployed;
  }
  return null;
}

/** Apply a deferred update when it is safe (navigation / blur). */
export async function applyPendingUpdate() {
  if (!pendingUpdateVersion || isUserEditing()) return false;
  const target = pendingUpdateVersion;
  pendingUpdateVersion = null;
  return recoverFromStaleBuild(target);
}
