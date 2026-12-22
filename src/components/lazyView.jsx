import React, { useEffect, useState } from 'react';
import { isChunkLoadError, retryDelayMs } from '../lib/recovery.js';
import { Loading } from './ui.jsx';

/* FinJournal OS v13.18.0 — retryable lazy page loader.
 *
 * Replaces React.lazy for pages: React.lazy caches a rejected import
 * forever, so after a deploy deleted the old hashed chunk, the error
 * boundary's "Try again" re-threw the same failure until a manual
 * reload. This loader instead:
 *  - retries a failed import with backoff (transient network),
 *  - resets its state so a later retry can genuinely succeed,
 *  - reports a surviving chunk-load failure via onChunkError so the
 *    app can auto-recover from the stale build (no manual refresh),
 *  - caches the loaded module, so preloaded/visited pages render
 *    instantly with no skeleton on return visits.
 */

export function createLazyView(loader, { exportName = 'default', label = 'Loading…' } = {}) {
  let modulePromise = null;
  let Loaded = null;

  const loadOnce = () => {
    if (Loaded) return Promise.resolve(Loaded);
    if (!modulePromise) {
      modulePromise = loader()
        .then((mod) => {
          Loaded = mod?.[exportName] || mod?.default || mod;
          return Loaded;
        })
        .catch((err) => {
          modulePromise = null; // never cache a rejection
          throw err;
        });
    }
    return modulePromise;
  };

  /** Background preload (idle / hover / focus). Never throws. */
  const preload = () => loadOnce().catch(() => null);
  const isLoaded = () => Boolean(Loaded);

  function LazyView(props) {
    const [Component, setComponent] = useState(() => Loaded);
    const [failure, setFailure] = useState(null);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
      if (Component) return undefined;
      let cancelled = false;
      loadOnce()
        .then((C) => { if (!cancelled) setComponent(() => C); })
        .catch((err) => {
          if (cancelled) return;
          if (attempt < 2) {
            // Transient failure: retry automatically with backoff.
            setTimeout(() => { if (!cancelled) setAttempt((n) => n + 1); },
              retryDelayMs(attempt));
          } else {
            setFailure(err);
            if (isChunkLoadError(err)) props.onChunkError?.(err);
          }
        });
      return () => { cancelled = true; };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [attempt]);

    if (Component) {
      const { onChunkError, ...rest } = props;
      return <Component {...rest} />;
    }
    if (failure) {
      // Throw to the section error boundary, which auto-retries /
      // auto-recovers; its retry remounts this loader with fresh state.
      throw failure;
    }
    return <Loading label={label} />;
  }

  return { Component: LazyView, preload, isLoaded };
}
