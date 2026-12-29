/* FinJournal OS v14.24.0 — an open Trading page follows cTrader. It asks
   the database every 10 seconds what changed and keeps the server looking
   (one run of the Edge Function reads every 10 seconds for ~100 seconds).
   Nothing runs while the page is closed or hidden. */
import { useEffect, useRef } from 'react';
import { api, clearApiCache } from '../api.js';

const EVERY_MS = 10_000;
const FULL_MS = 60_000; // balances and analytics, while results float
const WATCH_MS = 60_000; // at most one start a minute
let watchedAt = 0;
const seen = { sig: null, open: '', full: Date.now() };

/** What the page has to do with this answer: 'load', 'float' or nothing. */
export function nextStep(before, status, now = Date.now()) {
  const sig = String(status.sig ?? status.last_sync_at ?? '');
  const open = JSON.stringify(status.open ?? {});
  if (before.sig !== null && sig !== before.sig) return { step: 'load', sig, open, full: now };
  if (before.sig === null || open === before.open) return { step: '', sig, open, full: before.full };
  return now - before.full >= FULL_MS
    ? { step: 'load', sig, open, full: now } : { step: 'float', sig, open, full: before.full };
}

/** Whether the server has to be asked to look; the schedule handles errors. */
export function wantsWatch(link, last, now = Date.now()) {
  return Boolean(link) && !(link.watching ?? link.busy) && now - last >= WATCH_MS
    && !['reconnect', 'app', 'unreachable'].includes(link.last_error);
}

const cents = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** New floating results in the rows that are already on the page. */
export function floatTrades(rows, open) {
  let changed = false;
  const next = rows.map((t) => {
    const pnl = open[t.id];
    if (pnl == null || t.status !== 'open' || cents(pnl) === t.open_profit_loss) return t;
    changed = true;
    const rate = t.open_profit_loss ? t.open_profit_loss_base / t.open_profit_loss : 0;
    return { ...t, open_profit_loss: cents(pnl), ...(rate ? { open_profit_loss_base: cents(pnl * rate) } : {}) };
  });
  return changed ? next : rows;
}
/** The same for the accounts these trades belong to. */
export function floatAccounts(accounts, rows, open) {
  const delta = new Map();
  for (const t of rows) {
    const pnl = open[t.id];
    if (pnl == null || t.status !== 'open') continue;
    const id = String(t.trading_account_id);
    delta.set(id, (delta.get(id) || 0) + cents(pnl) - (t.open_profit_loss || 0));
  }
  return accounts.map((a) => {
    const d = cents(delta.get(String(a.id)));
    return d ? { ...a, open_pnl: cents((a.open_pnl || 0) + d), equity: cents((a.equity || 0) + d) } : a;
  });
}

export function useCtraderLive(onNew, onFloat) {
  const callback = useRef({});
  callback.current = { onNew, onFloat };
  useEffect(() => {
    let timer = null;
    let off = false;
    let asking = false;
    const ask = async () => {
      if (asking || off) return;
      asking = true;
      window.clearTimeout(timer);
      let again = true;
      try {
        if (!document.hidden) {
          const status = await api('/ctrader/status');
          again = Boolean(status); // not connected: ask no more
          if (status && !off) {
            const { step, ...now } = nextStep(seen, status);
            Object.assign(seen, now);
            if (step) clearApiCache();
            if (step === 'load') callback.current.onNew();
            if (step === 'float') callback.current.onFloat(status.open);
            if (wantsWatch(status.link, watchedAt)) {
              watchedAt = Date.now();
              api('/ctrader/watch', { method: 'POST' }).catch(() => {}); // tried again in a minute
            }
          }
        }
      } catch (e) { again = e?.code !== 'not_configured'; } // else offline for a moment
      asking = false;
      if (!off && again) timer = window.setTimeout(ask, EVERY_MS);
    };
    // Back on the page (iPad, phone): look at once.
    const back = () => { if (!document.hidden && timer) ask(); };
    document.addEventListener('visibilitychange', back);
    ask();
    return () => { off = true; window.clearTimeout(timer); document.removeEventListener('visibilitychange', back); };
  }, []);
}
