import { useEffect, useState } from 'react';
import { fetchMarketPrices } from '../api.js';

const REFRESH_MS = 60_000; // the server shares one Market snapshot

/** The Market snapshot for live exchange rates, renewed every minute
    while `enabled` and the page is visible: { snapshot, loading }. */
export function useMarketSnapshot(enabled) {
  const [market, setMarket] = useState({ snapshot: null, loading: true });
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    let timer = 0;
    const run = async () => {
      if (document.visibilityState !== 'hidden') {
        try {
          const snapshot = await fetchMarketPrices({ action: 'snapshot' });
          if (!cancelled) setMarket({ snapshot, loading: false });
        } catch { // keep the last rate; Settings is the fallback
          if (!cancelled) setMarket((m) => ({ ...m, loading: false }));
        }
      }
      if (!cancelled) timer = window.setTimeout(run, REFRESH_MS);
    };
    run();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [enabled]);
  return market;
}
