/* FinJournal OS v14.21.0 — the cTrader robot writes on the server, so an
   open Trading page asks now and then whether something new arrived. */
import { useEffect, useRef } from 'react';
import { api, clearApiCache } from '../api.js';

const EVERY_MS = 30_000;
let seen = Date.now();

export function useCtraderLive(onNew) {
  const callback = useRef(onNew);
  callback.current = onNew;
  useEffect(() => {
    let timer = null;
    let off = false;
    const ask = async () => {
      let again = true;
      try {
        if (!document.hidden) {
          const status = await api('/ctrader/status');
          again = Boolean(status); // no robot: ask no more
          const at = Date.parse(status?.last_sync_at || '') || 0;
          if (!off && at > seen) { seen = at; clearApiCache(); callback.current(); }
        }
      } catch { again = false; }
      if (!off && again) timer = window.setTimeout(ask, EVERY_MS);
    };
    ask();
    return () => { off = true; window.clearTimeout(timer); };
  }, []);
}
