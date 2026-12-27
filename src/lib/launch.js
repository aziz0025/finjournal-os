/* FinJournal OS v14.2.0 — the start of the app.
 *
 * While the light rises, everything Home shows is really loaded,
 * then the code and data of the main pages. The start screen stays
 * at least LAUNCH_MIN_MS so the sunrise can finish and at most
 * LAUNCH_MAX_MS: on a slow connection the app opens anyway and the
 * rest arrives in the background, exactly as before. Only a fresh
 * start of the app shows it — never a change of page. */
import { connectionAllowsPrefetch, prefetchEndpointsFor } from './prefetch.js';

export const LAUNCH_MIN_MS = 3000;
export const LAUNCH_MAX_MS = 5000;
/** The dark fades and the bird flies away over the opened page. */
export const LAUNCH_FADE_MS = 1300;
/** Main pages prepared during the start, most used first. */
export const LAUNCH_VIEWS = ['finance', 'trading', 'reports'];

/** Loads Home, then the main pages. Best-effort: a failed step
 *  counts as finished — the page itself reports real problems. */
export async function prepareLaunch({
  modules = {}, loaders = {}, apiFn, preloadCharts,
  onProgress = () => {}, isCancelled = () => false,
}) {
  const quiet = (job) => Promise.resolve().then(job).catch(() => null);
  const views = connectionAllowsPrefetch()
    ? LAUNCH_VIEWS.filter((view) => modules[view]) : [];
  const home = prefetchEndpointsFor('dashboard', modules);
  const seen = new Set(home);
  const pages = views.map((view) => ({
    view,
    endpoints: prefetchEndpointsFor(view, modules)
      .filter((path) => !seen.has(path) && seen.add(path)),
  }));
  const total = home.length + 1
    + pages.reduce((sum, page) => sum + 1 + page.endpoints.length, 0);
  let done = 0;
  const step = (job) => quiet(job).then(() => {
    done += 1;
    if (!isCancelled()) onProgress(done / total);
  });
  await Promise.all([
    step(() => preloadCharts?.()),
    ...home.map((path) => step(() => apiFn(path))),
  ]);
  for (const page of pages) {
    if (isCancelled()) return;
    // One page at a time, so Home always comes first.
    // eslint-disable-next-line no-await-in-loop
    await Promise.all([
      step(() => loaders[page.view]?.preload?.()),
      ...page.endpoints.map((path) => step(() => apiFn(path))),
    ]);
  }
}

/** Milliseconds the start screen still has to stay / may stay. */
export function launchWindow(now, { startedAt = 0, calm = false } = {}) {
  const age = Math.max(0, now - startedAt);
  return {
    least: calm ? 0 : Math.max(0, LAUNCH_MIN_MS - age),
    most: Math.max(0, LAUNCH_MAX_MS - age),
  };
}
