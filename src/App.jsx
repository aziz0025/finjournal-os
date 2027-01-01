/* FinJournal OS v13.18.1. */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Depths from './components/Depths.jsx';
import {
  api, describeError, getToken, sendHeartbeat, setCacheUser, setToken,
} from './api.js';
import { APP_VERSION, sectionErrorCopy } from './utils.js';
import { isStaff } from './roles.js';
import { Empty, Icon, Loading, Modal } from './components/ui.jsx';
import { createLazyView } from './components/lazyView.jsx';
import Auth from './views/Auth.jsx';
import BrandLogo from './components/BrandLogo.jsx';
import { useLanguage } from './components/LanguageSelector.jsx';
import {
  applyProfileLanguage, getStoredLanguage,
} from './lib/i18n.js';
/* v13.16.0 Home-first (preserved in v13.17.9): Dashboard is bundled eagerly so Home renders
 * immediately with no lazy chunk to fetch (or to go stale after a
 * deploy — the Dashboard crash). Every other page loads through the
 * retryable loader and is preloaded in the background after idle. */
import Dashboard from './views/Dashboard.jsx';
import LaunchScreen from './components/LaunchScreen.jsx';
import { LockScreen, LockSetup } from './components/AppLock.jsx';
import { RELOCK_MS, afterSignIn, readLock, wasAsked } from './lib/appLock.js';
import { preloadCharts } from './components/lazyCharts.jsx';
import { finishCtraderLink } from './lib/ctraderLink.js';
import { LAUNCH_FADE_MS, launchWindow, prepareLaunch } from './lib/launch.js';
import {
  hashFor, normalizeLaunchHash, parseHash, routeFromLocation,
} from './routing.js';
import { isChunkLoadError, retryDelayMs } from './lib/recovery.js';
import {
  applyPendingUpdate, checkForAppUpdate, recoverFromStaleBuild,
} from './lib/serviceWorker.js';
import {
  prefetchView, resetPrefetchState, rewarmMainData,
  scheduleBackgroundPrefetch,
} from './lib/prefetch.js';

const VIEW_LOADERS = {
  finance: createLazyView(() => import('./views/Finance.jsx')),
  budgets: createLazyView(() => import('./views/Budgets.jsx')),
  planning: createLazyView(() => import('./views/Planning.jsx')),
  work: createLazyView(() => import('./views/WorkHours.jsx')),
  shopping: createLazyView(() => import('./views/Shopping.jsx')),
  trading: createLazyView(() => import('./views/Trading.jsx')),
  market: createLazyView(() => import('./views/Market.jsx')),
  clock: createLazyView(() => import('./views/MarketClock.jsx')),
  ai: createLazyView(() => import('./views/AiAssistant.jsx')),
  reports: createLazyView(() => import('./views/Reports.jsx')),
  guide: createLazyView(() => import('./views/Guide.jsx')),
  settings: createLazyView(() => import('./views/Settings.jsx')),
  admin: createLazyView(() => import('./views/Admin.jsx')),
};
const Finance = VIEW_LOADERS.finance.Component;
const Budgets = VIEW_LOADERS.budgets.Component;
const Planning = VIEW_LOADERS.planning.Component;
const WorkHours = VIEW_LOADERS.work.Component;
const Shopping = VIEW_LOADERS.shopping.Component;
const Trading = VIEW_LOADERS.trading.Component;
const Market = VIEW_LOADERS.market.Component;
const MarketClock = VIEW_LOADERS.clock.Component;
const AiAssistant = VIEW_LOADERS.ai.Component;
const Reports = VIEW_LOADERS.reports.Component;
const Guide = VIEW_LOADERS.guide.Component;
const Settings = VIEW_LOADERS.settings.Component;
const Admin = VIEW_LOADERS.admin.Component;

/** A page chunk that still fails after retries = stale build:
 *  recover automatically (one guarded cache-busting reload). */
const onChunkError = () => { recoverFromStaleBuild(); };

// `short` is the phone bottom-nav label. Items share the bar equally and
// labels truncate with a title, so the bar never widens the page; with
// many modules enabled it scrolls horizontally inside itself.
const NAV = [
  { id: 'dashboard', label: 'Dashboard', short: 'Home', icon: 'dashboard' , group: 'Overview' },
  { id: 'finance', label: 'Finance', short: 'Finance', icon: 'finance', module: 'finance' , group: 'Money' },
  { id: 'budgets', label: 'Budgets', short: 'Budgets', icon: 'budget', module: 'budget' , group: 'Money' },
  { id: 'planning', label: 'Planning', short: 'Planning', icon: 'planning', module: 'planning' , group: 'Money' },
  { id: 'work', label: 'Work Hours', short: 'Work', icon: 'work', module: 'work' , group: 'Money' },
  { id: 'shopping', label: 'Shopping', short: 'Shopping', icon: 'shopping', module: 'shopping' , group: 'Money' },
  { id: 'trading', label: 'Trading', short: 'Trading', icon: 'trading', module: 'trading' , group: 'Trading' },
  { id: 'market', label: 'Market', short: 'Market', icon: 'market', group: 'Trading' },
  { id: 'clock', label: 'Market Clock', short: 'Clock', icon: 'clock' , group: 'Trading' },
  { id: 'ai', label: 'AI Assistant', short: 'AI', icon: 'ai', module: 'ai' , group: 'Insights' },
  { id: 'reports', label: 'Reports', short: 'Reports', icon: 'reports', module: 'reports' , group: 'Insights' },
  { id: 'guide', label: 'Guide', short: 'Guide', icon: 'guide' , group: 'System' },
  { id: 'settings', label: 'Settings', short: 'Settings', icon: 'settings' , group: 'System' },
  { id: 'admin', label: 'Admin', short: 'Admin', icon: 'admin', adminOnly: true , group: 'System' },
];

const AREAS = { Trading: 'trading', Insights: 'insights', System: 'system' };
const areaOf = (group) => AREAS[group] || 'money';

/** Per-section error boundary (v10.3, auto-recovery v13.16.0): a
 *  render crash in one section (or a failed lazy chunk after an
 *  update) must never take down the whole app — navigation stays
 *  alive. The section first retries BY ITSELF (remount with backoff,
 *  twice); a chunk-load failure triggers the one-shot stale-build
 *  recovery reload. Only if it still fails does the user see the
 *  friendly card, whose retry now genuinely remounts a reset loader
 *  (React.lazy's cached rejection was the old dead end). */
class ViewErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false, attempt: 0, autoRetries: 0 };
    this.timer = null;
  }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error) {
    // Keep a console trace for debugging; never surface raw errors.
    console.error(`[FinJournal OS] ${this.props.section || 'section'} crashed:`, error);
    if (isChunkLoadError(error)) {
      // Auto-recover from the stale build; if the guard is exhausted
      // or recovery is deferred (user typing), show the friendly
      // card instead of an endless recovering placeholder.
      recoverFromStaleBuild().then((started) => {
        if (!started) this.setState({ autoRetries: 2 });
      }).catch(() => this.setState({ autoRetries: 2 }));
      return;
    }
    if (this.state.autoRetries < 2) {
      const delay = retryDelayMs(this.state.autoRetries);
      this.timer = setTimeout(() => {
        this.setState((st) => ({
          failed: false, attempt: st.attempt + 1,
          autoRetries: st.autoRetries + 1,
        }));
      }, delay);
    }
  }
  componentWillUnmount() { if (this.timer) clearTimeout(this.timer); }
  retry = () => this.setState((st) => ({
    failed: false, attempt: st.attempt + 1, autoRetries: 0,
  }));
  render() {
    if (!this.state.failed) {
      return <React.Fragment key={this.state.attempt}>{this.props.children}</React.Fragment>;
    }
    if (this.state.autoRetries < 2) {
      // Auto-retry in flight: quiet placeholder, no error card flash.
      return <Loading label={`Recovering ${this.props.section || 'this section'}…`} />;
    }
    const copy = sectionErrorCopy(this.props.section);
    return (
      <div className="card">
        <div className="empty">
          <p className="empty-title">{copy.title}</p>
          <p className="muted">{copy.body}</p>
          <div className="row" style={{ justifyContent: 'center', marginTop: 16 }}>
            <button className="btn btn-gold" onClick={this.retry}>{copy.retryLabel}</button>
            <button className="btn btn-ghost" onClick={() => window.location.reload()}>{copy.reloadLabel}</button>
          </div>
        </div>
      </div>
    );
  }
}

export default function App() {
  // Re-render the tree on language change so locale dates/numbers
  // repaint; the DOM translator handles the words. Form state is
  // preserved (same component instances).
  useLanguage();
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(Boolean(getToken()));
  const [checkError, setCheckError] = useState('');
  const [checkAttempt, setCheckAttempt] = useState(0);
  // v14.2.0 start screen: 'on' (the light rises while Home and the
  // main pages load) → 'leaving' (fades over the finished Home) →
  // 'done'. Without a session there is nothing to load: the start
  // screen fades over the sign-in page at once.
  const [launch, setLaunch] = useState(() => (getToken() ? 'on' : 'leaving'));
  // v14.19.0 lock: 'start' (app just opened, nothing is drawn behind
  // it), 'back' (returned after a while, open forms stay) or ''.
  const [locked, setLocked] = useState('');
  const [invite, setInvite] = useState(false);
  const [launchProgress, setLaunchProgress] = useState(0);
  const launchStart = React.useRef(0); // 0 = the moment the page opened
  // Launch rule (v13.17.9): a fresh launch/reopen/refresh always
  // starts on Home — main.jsx already normalized the initial hash
  // to #/dashboard via replaceState before render, and this initial
  // state repeats that normalization so the restored/deep-linked
  // section can never render first, even if App mounts on its own.
  // After launch, location.hash is the source of truth within the
  // session: navigation, hashchange and back/forward work normally.
  const [route, setRoute] = useState(() => normalizeLaunchHash());
  const view = route.view;
  const [sheet, setSheet] = useState(null); // 'add' | 'more' | null (phone sheets)

  const go = useCallback((nextView, nextSub = '') => {
    const hash = hashFor(nextView, nextSub);
    if (window.location.hash !== hash) window.location.hash = hash;
    else setRoute(parseHash(hash));
  }, []);
  useEffect(() => {
    // In-session only: follow every later hash change (nav clicks,
    // Guide jump links, manual hash edits, browser back/forward).
    // The launch hash was already normalized to #/dashboard before
    // render; nothing here resets a route the user chose in-session.
    const onHash = () => setRoute(routeFromLocation());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // v15.0.0: every part of the app wears one feather of the bird. On
  // the root element, so dialogs (drawn outside the shell) follow too.
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.area = areaOf(NAV.find((n) => n.id === view)?.group);
    root.dataset.view = view;
  }, [view]);

  const logout = useCallback(() => {
    setToken(null); setUser(null); setLocked(''); // also clears the shared page cache
    resetPrefetchState();
    window.history.replaceState(null, '', hashFor('dashboard'));
    setRoute({ view: 'dashboard', sub: '' });
  }, []);

  useEffect(() => {
    if (!getToken()) { setChecking(false); return; }
    let cancelled = false;
    setChecking(true); setCheckError('');
    if (checkAttempt) launchStart.current = performance.now();
    setLaunch('on');
    api('/auth/me')
      .then((res) => {
        if (cancelled) return;
        const me = res?.user || res;
        setLocked(readLock(me?.id) ? 'start' : '');
        setUser(me);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err.status === 401) {
          // Genuine expired session: clean sign-out to the login screen.
          setToken(null); setUser(null);
        } else {
          // Backend unreachable / offline / timeout: keep the token and offer a
          // retry instead of silently signing the user out.
          setCheckError(describeError(err));
        }
      })
      .finally(() => { if (!cancelled) setChecking(false); });
    return () => { cancelled = true; };
  }, [checkAttempt]);
  useEffect(() => {
    const fn = () => {
      setUser(null); setLocked(''); resetPrefetchState();
      window.history.replaceState(null, '', hashFor('dashboard'));
      setRoute({ view: 'dashboard', sub: '' });
    };
    window.addEventListener('finjournal:unauthorized', fn);
    return () => window.removeEventListener('finjournal:unauthorized', fn);
  }, []);

  // Back from cTrader's permission page: its code lasts one minute, so
  // finish at once, also behind the lock screen.
  useEffect(() => {
    if (!user?.id) return;
    finishCtraderLink(api, describeError).then((done) => { if (done) go('settings', 'ctrader'); });
  }, [user?.id, go]);

  // Back after RELOCK_MS or more: ask again.
  useEffect(() => {
    if (!user?.id) return undefined;
    let left = 0;
    const fn = () => {
      if (document.hidden) { left = Date.now(); return; }
      if (left && Date.now() - left >= RELOCK_MS && readLock(user.id)) setLocked((l) => l || 'back');
      left = 0;
    };
    document.addEventListener('visibilitychange', fn);
    return () => document.removeEventListener('visibilitychange', fn);
  }, [user?.id]);
  // Offered once per person and device.
  useEffect(() => {
    if (launch === 'done' && user?.id && !readLock(user.id) && !wasAsked(user.id)) setInvite(true);
  }, [launch, user?.id]);

  const modules = useMemo(() => ({
    finance: user?.modules?.finance !== false,
    budget: user?.modules?.budget !== false,
    planning: user?.modules?.planning !== false,
    work: user?.modules?.work !== false,
    shopping: user?.modules?.shopping !== false,
    trading: user?.modules?.trading !== false,
    ai: user?.modules?.ai !== false,
    reports: user?.modules?.reports !== false,
  }), [user]);
  // If modules object exists, respect explicit false; absent module keys default to enabled
  // only when the whole object is missing (older backend). Explicit object: missing key = off
  // for the original modules. The v4 modules (budget/planning/work) and shopping
  // (v13.4.0) default to enabled
  // unless explicitly false, so accounts created before v4 still see them; an admin
  // disabling one sends an explicit false, which is always respected.
  const effectiveModules = useMemo(() => {
    if (!user?.modules) return modules;
    return {
      finance: Boolean(user.modules.finance),
      budget: user.modules.budget !== false,
      planning: user.modules.planning !== false,
      work: user.modules.work !== false,
      shopping: user.modules.shopping !== false,
      trading: Boolean(user.modules.trading),
      ai: Boolean(user.modules.ai),
      reports: Boolean(user.modules.reports),
    };
  }, [user, modules]);

  const nav = NAV.filter((n) =>
    (!n.module || effectiveModules[n.module]) && (!n.adminOnly || isStaff(user?.role)));

  // v15.1.0: the address of the file server, for those the database
  // gives it to. Kept in memory only; asked again when the app returns,
  // so a changed permission shows without a new sign-in.
  const [files, setFiles] = useState({ userId: null, url: '' });
  useEffect(() => {
    if (!user?.id) { setFiles({ userId: null, url: '' }); return undefined; }
    let live = true;
    const ask = () => {
      if (document.hidden) return;
      api('/files/link').then((res) => { if (live) setFiles({ userId: user.id, url: res?.url || '' }); })
        .catch(() => { /* no connection or no schema yet: as it was */ });
    };
    ask();
    window.addEventListener('fj:files-changed', ask);
    document.addEventListener('visibilitychange', ask);
    return () => {
      live = false;
      window.removeEventListener('fj:files-changed', ask);
      document.removeEventListener('visibilitychange', ask);
    };
  }, [user?.id]);
  const filesUrl = user && files.userId === user.id ? files.url : '';
  const filesLink = (props, children) => (
    <a key="files" href={filesUrl} target="_blank" rel="noopener noreferrer" data-area="system" {...props}>{children}</a>
  );

  // v13.16.0: bind the shared page cache to this user (a different
  // user clears it), then — Home already painted — preload the other
  // main pages + their data (Guide included) when the browser is
  // idle, so first navigation anywhere is instant.
  useEffect(() => {
    if (!user) return undefined;
    setCacheUser(user.id || user.email);
    return scheduleBackgroundPrefetch({
      modules: effectiveModules, loaders: VIEW_LOADERS, apiFn: api,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, user?.email]);
  // v14.2.0: load behind the start screen (after setCacheUser above,
  // so everything lands in this user's cache), then let it go.
  useEffect(() => {
    if (checking || launch !== 'on') return undefined;
    if (!user) { setLaunch('leaving'); return undefined; } // sign-in or connection card
    let cancelled = false;
    const timers = [];
    const wait = (ms) => new Promise((resolve) => { timers.push(setTimeout(resolve, ms)); });
    const { least, most } = launchWindow(performance.now(), {
      startedAt: launchStart.current,
      calm: Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches),
    });
    const ready = prepareLaunch({
      modules: effectiveModules, loaders: VIEW_LOADERS, apiFn: api, preloadCharts,
      onProgress: setLaunchProgress, isCancelled: () => cancelled,
    });
    Promise.race([Promise.all([ready, wait(least)]), wait(most)])
      .then(() => { if (!cancelled) setLaunch('leaving'); });
    return () => { cancelled = true; timers.forEach(clearTimeout); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checking, launch, user?.id]);
  useEffect(() => {
    if (launch !== 'leaving') return undefined;
    const timer = setTimeout(() => setLaunch('done'), LAUNCH_FADE_MS);
    return () => clearTimeout(timer);
  }, [launch]);
  // A mutation invalidated the cache: quietly re-warm main data.
  useEffect(() => {
    if (!user) return undefined;
    let cancel = null;
    const fn = () => {
      cancel?.();
      cancel = rewarmMainData({ modules: effectiveModules, apiFn: api });
    };
    window.addEventListener('finjournal:cache-invalidated', fn);
    return () => {
      window.removeEventListener('finjournal:cache-invalidated', fn);
      cancel?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, effectiveModules]);
  // Safe update: check the deployed version on start/focus/online;
  // a deferred update (user was typing) applies on navigation.
  useEffect(() => {
    checkForAppUpdate();
    const onFocus = () => checkForAppUpdate();
    const onOnline = () => checkForAppUpdate();
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
    };
  }, []);
  useEffect(() => { applyPendingUpdate(); }, [view]);
  // Nav intent (hover/focus/touch) prefetches that page + its data
  // immediately, ahead of the idle background preparation.
  const navIntent = useCallback((id) => ({
    onMouseEnter: () => prefetchView(id, { modules: effectiveModules, loaders: VIEW_LOADERS, apiFn: api }),
    onFocus: () => prefetchView(id, { modules: effectiveModules, loaders: VIEW_LOADERS, apiFn: api }),
    onTouchStart: () => prefetchView(id, { modules: effectiveModules, loaders: VIEW_LOADERS, apiFn: api }),
  }), [effectiveModules]);

  // Presence heartbeat for the admin "online now" list: on navigation and
  // every 60s while signed in. Failures are silent (sendHeartbeat swallows).
  useEffect(() => {
    if (!user) return undefined;
    sendHeartbeat(view);
    const id = setInterval(() => {
      if (!document.hidden) sendHeartbeat(view);
    }, 60000);
    return () => clearInterval(id);
  }, [user, view]);

  // Each view starts at the top — switching pages from the bottom of a
  // long page must not land mid-page on the next one. Sub-tab changes
  // (same view) keep the scroll position.
  const prevViewRef = React.useRef(view);
  useEffect(() => {
    if (prevViewRef.current !== view) window.scrollTo(0, 0);
    prevViewRef.current = view;
  }, [view]);

  useEffect(() => {
    if (user && !nav.some((n) => n.id === view)) {
      // Module disabled / not admin: replace (not push) so Back does
      // not bounce straight back into the forbidden section.
      window.history.replaceState(null, '', hashFor('dashboard'));
      setRoute({ view: 'dashboard', sub: '' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, view, effectiveModules]);

  // Per-user language (profiles.language) wins on session restore;
  // an explicit sign-in-screen choice wins on a fresh sign-in and
  // is saved back to the profile.
  useEffect(() => { if (user?.language) applyProfileLanguage(user); },
    [user?.language]);
  const handleLogin = async (u) => {
    afterSignIn(u?.id); setLocked('');
    setUser(u);
    const device = getStoredLanguage();
    if (device && u?.language && device !== u.language) {
      try {
        const updated = await api('/auth/me/settings', {
          method: 'PATCH', body: { language: device },
        });
        setUser((prev) => ({ ...prev, ...(updated?.user || updated || {}), language: device }));
      } catch { /* device language still applies this session */ }
    } else if (u?.language) {
      applyProfileLanguage(u);
    }
  };

  if (checking || launch === 'on') {
    return <><LaunchScreen key="launch" progress={launchProgress} startedAt={launchStart.current} /></>;
  }
  if (!user && checkError) {
    return (
      <div className="auth-wrap"><Depths />
        <div className="auth-card">
          <div className="brand"><BrandLogo /><div><h1>FinJournal OS</h1><p>Private · Supabase Edition</p></div></div>
          <h2>Cannot reach FinJournal OS</h2>
          <p className="muted" style={{ lineHeight: 1.6 }}>{checkError}</p>
          <p className="muted small" style={{ lineHeight: 1.6, marginTop: 12 }}>
            You are still signed in on this device. Once the connection is back,
            choose “Try again” — no need to enter your password.
          </p>
          <div className="stack" style={{ marginTop: 20 }}>
            <button className="btn btn-gold" onClick={() => setCheckAttempt((n) => n + 1)}>Try again</button>
            <button className="btn btn-ghost" onClick={() => { setCheckError(''); logout(); }}>Sign out instead</button>
          </div>
          <p className="auth-version">FinJournal OS {APP_VERSION}</p>
        </div>
      </div>
    );
  }
  const farewell = launch === 'leaving'
    && <LaunchScreen key="launch" progress={1} startedAt={launchStart.current} leaving />;
  if (!user) return <>{farewell}<Auth onLogin={handleLogin} /></>; // launch already normalized to Home; sign-in lands on Dashboard
  const lockScreen = locked && (
    <LockScreen userId={user.id} back={locked === 'back'} delay={locked === 'back' ? 0 : LAUNCH_FADE_MS}
      onUnlock={() => setLocked('')} onPassword={logout} />
  );
  if (locked === 'start') return <>{farewell}{lockScreen}</>;

  return (
    <>
    {farewell}
    {lockScreen}
    {invite && <LockSetup user={user} invite onClose={() => setInvite(false)} onPassword={logout} />}
    <div className="shell">
      <a className="skip-link" href="#main-content"
        onClick={(e) => { e.preventDefault(); document.getElementById('main-content')?.focus(); }}>
        Skip to main content
      </a>
      <aside className="sidebar sidebar-shell">
        <div className="brand"><BrandLogo /><div><h1>FinJournal OS</h1><p>Private · Supabase Edition</p></div></div>
        <nav className="nav sidebar-nav-scroll" aria-label="Main">
          {nav.map((n, i) => (
            <React.Fragment key={n.id}>
              {n.group && n.group !== nav[i - 1]?.group && (
                <p className="nav-group-label" aria-hidden="true">{n.group}</p>
              )}
              {n.id === 'guide' && filesUrl && filesLink({ title: 'Files' }, <>
                <Icon name="file" /><span className="nav-full">Files</span><span className="nav-short" aria-hidden="true">Files</span>
              </>)}
              <button type="button" data-area={areaOf(n.group)} className={view === n.id ? 'active' : ''} onClick={() => go(n.id)}
                {...navIntent(n.id)}
                aria-current={view === n.id ? 'page' : undefined} title={n.label}>
                <Icon name={n.icon} /><span className="nav-full">{n.label}</span><span className="nav-short" aria-hidden="true">{n.short || n.label}</span>
              </button>
            </React.Fragment>
          ))}
        </nav>
        <div className="sidebar-foot sidebar-foot-sticky">
          <div className="user-chip" data-no-translate><span className="user-avatar" aria-hidden="true">{(user.full_name || user.email || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?'}</span><span className="user-chip-text"><strong title={user.full_name || user.email}>{user.full_name || user.email}</strong><span title={user.email}>{user.email}</span></span></div>
          <nav className="nav" aria-label="Account"><button type="button" className="sidebar-signout" title="Sign out" aria-label="Sign out" onClick={logout}><Icon name="logout" /><span>Sign out</span></button></nav>
          <p className="app-version sidebar-version">FinJournal OS {APP_VERSION}</p>
        </div>
      </aside>

      <main className="main" id="main-content" tabIndex={-1}>
        <ViewErrorBoundary key={view} section={NAV.find((n) => n.id === view)?.label || 'This section'}>
        {view === 'dashboard' && <Dashboard user={user} modules={effectiveModules} go={go} />}
        {view === 'finance' && effectiveModules.finance && <Finance user={user} modules={effectiveModules} go={go} sub={route.sub} onSubChange={(sub) => go('finance', sub)} onChunkError={onChunkError} />}
        {view === 'budgets' && effectiveModules.budget && <Budgets user={user} modules={effectiveModules} go={go} onChunkError={onChunkError} />}
        {view === 'planning' && effectiveModules.planning && <Planning user={user} modules={effectiveModules} go={go} onChunkError={onChunkError} />}
        {view === 'work' && effectiveModules.work && <WorkHours user={user} modules={effectiveModules} go={go} onChunkError={onChunkError} />}
        {view === 'shopping' && effectiveModules.shopping && <Shopping user={user} modules={effectiveModules} go={go} onChunkError={onChunkError} />}
        {view === 'trading' && effectiveModules.trading && <Trading user={user} go={go} sub={route.sub} onSubChange={(sub) => go('trading', sub)} onChunkError={onChunkError} />}
        {view === 'market' && <Market user={user} onChunkError={onChunkError} />}
        {view === 'clock' && <MarketClock user={user} onChunkError={onChunkError} />}
        {view === 'ai' && effectiveModules.ai && <AiAssistant onChunkError={onChunkError} />}
        {view === 'reports' && effectiveModules.reports && <Reports user={user} modules={effectiveModules} onChunkError={onChunkError} />}
        {view === 'guide' && <Guide go={go} onChunkError={onChunkError} />}
        {view === 'settings' && <Settings user={user} modules={effectiveModules} go={go} sub={route.sub} onSubChange={(sub) => go('settings', sub)} onLogout={logout} onUserChange={(u) => setUser((prev) => ({ ...prev, ...u }))} onChunkError={onChunkError} />}
        {view === 'admin' && isStaff(user.role) && <Admin currentUser={user} go={go} sub={route.sub} onSubChange={(sub) => go('admin', sub)} onChunkError={onChunkError} />}
        </ViewErrorBoundary>
      </main>

      {(() => {
        // Phone bar: four primary tabs, a raised centre quick-add button
        // and a More sheet for everything else — no sideways scrolling,
        // every target is a full thumb-sized button.
        const primaryIds = ['dashboard', 'finance', 'trading', 'reports'];
        const primary = primaryIds.map((id) => nav.find((n) => n.id === id)).filter(Boolean);
        const rest = nav.filter((n) => !primaryIds.includes(n.id));
        const left = primary.slice(0, 2);
        const right = primary.slice(2);
        const slot = (n, key) => (n ? tab(n) : (
          <span key={key} className="bottom-nav-slot" aria-hidden="true" />
        ));
        const tab = (n) => (
          <button key={n.id} data-area={areaOf(n.group)} className={view === n.id ? 'active' : ''} onClick={() => go(n.id)}
            {...navIntent(n.id)}
            aria-current={view === n.id ? 'page' : undefined}>
            <Icon name={n.icon} size={18} /><span>{n.short || n.label}</span>
          </button>
        );
        const quickAdd = (targetView, action, targetSub = '') => {
          setSheet(null);
          try { sessionStorage.setItem('fj-quick-add', action); } catch { /* ignore */ }
          if (view === targetView) {
            if (targetSub && route.sub !== targetSub) go(targetView, targetSub);
            window.dispatchEvent(new CustomEvent('fj:quick-add', { detail: action }));
          } else go(targetView, targetSub);
        };
        const addActions = [
          effectiveModules.finance && { label: 'Transaction', hint: 'Income, expense, saving, debt', icon: 'finance', run: () => quickAdd('finance', 'transaction', 'transactions') },
          effectiveModules.trading && { label: 'Trade', hint: 'Log a manual Forex trade', icon: 'trading', run: () => quickAdd('trading', 'trade', 'journal') },
          effectiveModules.budget && { label: 'Budget', hint: 'Plan a spending limit', icon: 'budget', run: () => quickAdd('budgets', 'budget') },
          effectiveModules.planning && { label: 'Plan', hint: 'Plan ahead, track actuals', icon: 'planning', run: () => quickAdd('planning', 'plan') },
          effectiveModules.work && { label: 'Work entry', hint: 'Shift, holiday or absence', icon: 'work', run: () => quickAdd('work', 'work') },
          effectiveModules.shopping && { label: 'Shopping list', hint: 'Checklist with quantity, unit and type', icon: 'shopping', run: () => quickAdd('shopping', 'shopping') },
        ].filter(Boolean);
        return (
          <>
            <nav className="bottom-nav bottom-nav-slots" aria-label="Mobile">
              {[0, 1].map((i) => slot(left[i], `left-${i}`))}
              <button className="nav-add" onClick={() => setSheet('add')} aria-label="Quick add" aria-haspopup="dialog">
                <span className="nav-add-circle"><Icon name="plus" size={18} /></span><span>Add</span>
              </button>
              {[0, 1].map((i) => slot(right[i], `right-${i}`))}
              <button className={rest.some((n) => n.id === view) ? 'active' : ''} onClick={() => setSheet('more')} aria-label="More sections" aria-haspopup="dialog">
                <Icon name="more" size={18} /><span>More</span>
              </button>
            </nav>
            {sheet === 'add' && (
              <Modal title="Quick add" onClose={() => setSheet(null)}>
                {addActions.length === 0 ? (
                  <div className="quick-add-empty">
                    <Empty icon="info" title="No quick actions available"
                      hint="The modules that can be added from here are switched off for your account. An administrator can enable them in Admin → Users." />
                  </div>
                ) : (
                <div className="sheet-actions">
                  {addActions.map((a) => (
                    <button key={a.label} className="sheet-action" onClick={a.run}>
                      <span className="qa-icon"><Icon name={a.icon} size={18} /></span>
                      <span>{a.label}<small>{a.hint}</small></span>
                    </button>
                  ))}
                </div>
                )}
              </Modal>
            )}
            {sheet === 'more' && (
              <Modal title="More" onClose={() => setSheet(null)}>
                <div className="more-list">
                  {rest.map((n) => (
                    <React.Fragment key={n.id}>
                  {n.id === 'guide' && filesUrl && filesLink({ className: 'more-item', onClick: () => setSheet(null) }, <>
                    <span className="qa-icon"><Icon name="file" size={18} /></span>Files
                  </>)}
                    <button data-area={areaOf(n.group)} className={`more-item ${view === n.id ? 'active' : ''}`}
                      {...navIntent(n.id)}
                      onClick={() => { setSheet(null); go(n.id); }} aria-current={view === n.id ? 'page' : undefined}>
                      <span className="qa-icon"><Icon name={n.icon} size={18} /></span>{n.label}
                    </button>
                    </React.Fragment>
                  ))}
                  <button className="more-item more-item-wide" onClick={() => { setSheet(null); logout(); }}>
                    <span className="qa-icon"><Icon name="logout" size={18} /></span>Sign out
                  </button>
                  <p className="app-version more-version" style={{ textAlign: 'center' }}>FinJournal OS {APP_VERSION}</p>
                </div>
              </Modal>
            )}
          </>
        );
      })()}
    </div>
    </>
  );
}
