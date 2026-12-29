/* FinJournal OS v14.22.0 — the way to cTrader's own permission page and
   back. cTrader returns to the app with ?code=…, valid for one minute.
   A code counts only if this device asked for it shortly before. */
const ASKED = 'fj-ctrader-asked';
const CODE = 'fj-ctrader-code';
const ASKED_MS = 20 * 60_000;

/** The address registered at openapi.ctrader.com. */
export const redirectUri = () => window.location.origin
  + window.location.pathname.replace(/index\.html$/, '');

export function openCtrader(config, from) {
  localStorage.setItem(ASKED, JSON.stringify({ from, at: Date.now() }));
  const url = new URL(config.url);
  url.searchParams.set('client_id', config.client_id);
  url.searchParams.set('redirect_uri', redirectUri());
  url.searchParams.set('scope', 'accounts'); // view only
  url.searchParams.set('product', 'web');
  window.location.assign(url.href);
}

/** At launch: keep the code, clean the address bar. */
export function takeCtraderCode() {
  try {
    const code = new URLSearchParams(window.location.search).get('code');
    const asked = JSON.parse(localStorage.getItem(ASKED) || 'null');
    if (!asked) return;
    if (Date.now() - asked.at > ASKED_MS) { localStorage.removeItem(ASKED); return; }
    if (!code) return;
    localStorage.removeItem(ASKED);
    sessionStorage.setItem(CODE, JSON.stringify({ code, from: asked.from }));
    window.history.replaceState(null, '', window.location.pathname + window.location.hash);
  } catch { /* private mode: nothing to finish */ }
}

let problem = '';
/** Why the last attempt failed, once. */
export function takeLinkProblem() { const p = problem; problem = ''; return p; }

/** After sign-in: true when there was a code to finish. */
export async function finishCtraderLink(api, describe) {
  let kept = null;
  try { kept = JSON.parse(sessionStorage.getItem(CODE) || 'null'); sessionStorage.removeItem(CODE); } catch { /* none */ }
  if (!kept) return false;
  try {
    await api('/ctrader/link', { method: 'POST', body: { ...kept, redirect_uri: redirectUri() } });
  } catch (e) { problem = describe(e); }
  return true;
}
