import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase, configMissing } from './lib/supabase.js';
import { loadUserData, friendlyError } from './lib/db.js';
import { APP_VERSION, EDITION } from './lib/money.js';
import { hashFor, parseHash, routeFromLocation } from './lib/routing.js';
import { isDemo, demoProfile, demoData } from './lib/demo.js';
import { Icon, Loading, ErrorBox, Modal } from './components/ui.jsx';
import Auth, { SetupScreen, GateScreen } from './views/Auth.jsx';
import Dashboard from './views/Dashboard.jsx';
import Finance from './views/Finance.jsx';
import { Budgets, Planning } from './views/BudgetsPlanning.jsx';
import { WorkHours, MarketClock } from './views/WorkClock.jsx';
import Trading from './views/Trading.jsx';
import Reports from './views/Reports.jsx';
import Settings from './views/Settings.jsx';
import { Admin, AiAssistant } from './views/AdminAi.jsx';

const NAV = [
  { key: 'dashboard', label: 'Dashboard', short: 'Home', icon: 'dashboard', group: 'Overview' },
  { key: 'finance', label: 'Finance', short: 'Finance', icon: 'finance', module: 'finance', group: 'Money' },
  { key: 'budgets', label: 'Budgets', short: 'Budgets', icon: 'budget', module: 'budgets', group: 'Money' },
  { key: 'planning', label: 'Planning', short: 'Planning', icon: 'planning', module: 'planning', group: 'Money' },
  { key: 'work', label: 'Work Hours', short: 'Work', icon: 'work', module: 'work', group: 'Money' },
  { key: 'trading', label: 'Trading', short: 'Trading', icon: 'trading', module: 'trading', group: 'Trading' },
  { key: 'clock', label: 'Market Clock', short: 'Clock', icon: 'clock', group: 'Trading' },
  { key: 'ai', label: 'AI Assistant', short: 'AI', icon: 'ai', module: 'ai', group: 'Insights' },
  { key: 'reports', label: 'Reports', short: 'Reports', icon: 'reports', module: 'reports', group: 'Insights' },
  { key: 'settings', label: 'Settings', short: 'Settings', icon: 'settings', group: 'System' },
  { key: 'admin', label: 'Admin', short: 'Admin', icon: 'admin', adminOnly: true, group: 'System' },
];

export default function App() {
  const demo = isDemo();
  const [session, setSession] = useState(demo ? { user: { id: 'demo-user' } } : undefined);
  const [profile, setProfile] = useState(demo ? demoProfile() : undefined);
  const [data, setData] = useState(demo ? demoData() : null);
  const [route, setRoute] = useState(routeFromLocation);
  const [sheet, setSheet] = useState(null);
  const [error, setError] = useState('');
  const heartbeatRef = useRef(0);
  const page = route.view;

  const go = useCallback((view, sub = '') => {
    const hash = hashFor(view, sub);
    if (window.location.hash !== hash) window.location.hash = hash;
    else setRoute(parseHash(hash));
    setSheet(null);
  }, []);
  useEffect(() => {
    if (!window.location.hash) window.history.replaceState(null, '', hashFor(route.view, route.sub));
    const onHash = () => setRoute(routeFromLocation());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (demo || configMissing) return undefined;
    supabase.auth.getSession().then(({ data: d }) => setSession(d.session || null));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s || null));
    return () => sub.subscription.unsubscribe();
  }, [demo]);

  const fetchProfile = useCallback(async (userId) => {
    const { data: row, error: e } = await supabase.from('profiles').select('*').eq('id', userId).single();
    if (e) throw new Error(friendlyError(e));
    return row;
  }, []);
  const refreshProfile = useCallback(async () => {
    if (demo || !session?.user) return;
    try { setProfile(await fetchProfile(session.user.id)); } catch (err) { setError(friendlyError(err)); }
  }, [demo, session, fetchProfile]);

  useEffect(() => {
    if (demo) return;
    if (!session?.user) { setProfile(session === null ? null : undefined); setData(null); return; }
    let alive = true;
    setProfile(undefined); setError('');
    fetchProfile(session.user.id)
      .then((p) => { if (alive) setProfile(p); })
      .catch((err) => { if (alive) { setError(friendlyError(err)); setProfile(null); } });
    return () => { alive = false; };
  }, [demo, session?.user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const reload = useCallback(async () => {
    if (demo) return; // demo writes stay in memory; nothing to reload
    if (!session?.user) return;
    setData(await loadUserData(session.user.id));
  }, [demo, session?.user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (demo || profile?.status !== 'approved') return;
    let alive = true;
    setError('');
    loadUserData(profile.id)
      .then((d) => { if (alive) setData(d); })
      .catch((err) => { if (alive) setError(friendlyError(err)); });
    return () => { alive = false; };
  }, [demo, profile?.id, profile?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (demo || profile?.status !== 'approved') return undefined;
    const beat = () => {
      const now = Date.now();
      if (now - heartbeatRef.current < 60000) return;
      heartbeatRef.current = now;
      supabase.from('profiles')
        .update({ last_seen_at: new Date().toISOString(), current_page: page })
        .eq('id', profile.id).then(() => {}, () => {});
    };
    heartbeatRef.current = 0;
    beat();
    const timer = setInterval(beat, 60000);
    return () => clearInterval(timer);
  }, [demo, page, profile?.id, profile?.status]);

  const nav = useMemo(() => NAV.filter((item) => {
    if (!profile) return false;
    if (item.adminOnly) return profile.role === 'admin';
    if (item.module && profile.role !== 'admin' && !(profile.modules || {})[item.module]) return false;
    return true;
  }), [profile]);

  useEffect(() => {
    if (profile && nav.length && !nav.some((n) => n.key === page)) go('dashboard');
  }, [nav, page, profile, go]);

  const signOut = () => {
    if (demo) { window.localStorage.removeItem('fj-demo'); window.location.search = ''; return; }
    supabase.auth.signOut();
  };

  if (!demo && configMissing) return <SetupScreen />;
  if (session === undefined || (session && profile === undefined)) {
    return <div className="auth-wrap"><Loading label="Loading FinJournal OS…" /></div>;
  }
  if (!session) return <Auth />;
  if (!profile) {
    return (
      <div className="auth-wrap"><div className="auth-card">
        <h2>Profile not found</h2>
        <p className="muted">Your account exists but its profile row is missing. The database setup may be incomplete — ask the administrator to check the profiles trigger.</p>
        <ErrorBox message={error} />
        <div className="stack" style={{ marginTop: 14 }}>
          <button type="button" className="btn btn-gold" onClick={refreshProfile}>Try again</button>
          <button type="button" className="btn btn-ghost" onClick={signOut}>Sign out</button>
        </div>
      </div></div>
    );
  }
  if (profile.status !== 'approved') {
    return <GateScreen profile={profile} onRefresh={refreshProfile} onSignOut={signOut} />;
  }
  if (!data) {
    return (
      <div className="auth-wrap"><div className="auth-card">
        {error ? <><ErrorBox message={error} />
          <button type="button" className="btn btn-gold" onClick={() => { setError(''); reload().catch((e) => setError(friendlyError(e))); }}>Retry</button></>
          : <Loading label="Loading your data…" />}
      </div></div>
    );
  }

  const ctx = {
    profile, data, userId: profile.id, reload, refreshProfile, demo, go,
    base: profile.base_currency || 'EUR', rates: data.exchange_rates || [],
    timezone: profile.timezone || 'Europe/Berlin',
  };
  const views = {
    dashboard: <Dashboard ctx={ctx} go={go} />,
    finance: <Finance ctx={ctx} sub={route.sub} onSubChange={(s) => go('finance', s)} />,
    budgets: <Budgets ctx={ctx} />,
    planning: <Planning ctx={ctx} />,
    work: <WorkHours ctx={ctx} />,
    trading: <Trading ctx={ctx} sub={route.sub} onSubChange={(s) => go('trading', s)} />,
    clock: <MarketClock ctx={ctx} />,
    reports: <Reports ctx={ctx} />,
    ai: <AiAssistant ctx={ctx} />,
    settings: <Settings ctx={ctx} sub={route.sub} onSubChange={(s) => go('settings', s)} />,
    admin: <Admin ctx={ctx} />,
  };
  const primaryIds = ['dashboard', 'finance', 'trading', 'reports'];
  const primary = primaryIds.map((id) => nav.find((n) => n.key === id)).filter(Boolean);
  const rest = nav.filter((n) => !primaryIds.includes(n.key));
  const initials = (profile.name || profile.email || '?').trim().split(/\s+/).slice(0, 2)
    .map((w) => w[0]?.toUpperCase()).join('') || '?';

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">FJ</div>
          <div><h1>FinJournal OS</h1><p>{EDITION}</p></div>
        </div>
        <nav className="nav" aria-label="Main">
          {nav.map((item, i) => (
            <React.Fragment key={item.key}>
              {item.group !== nav[i - 1]?.group && <p className="nav-group-label" aria-hidden="true">{item.group}</p>}
              <button type="button" className={page === item.key ? 'active' : ''}
                aria-current={page === item.key ? 'page' : undefined} onClick={() => go(item.key)}>
                <Icon name={item.icon} size={18} /><span>{item.label}</span>
              </button>
            </React.Fragment>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="user-chip">
            <span className="user-avatar" aria-hidden="true">{initials}</span>
            <span className="user-chip-text">
              <strong title={profile.name || profile.email}>{profile.name || profile.email}</strong>
              <span title={profile.email}>{profile.email} · {profile.base_currency}</span>
            </span>
          </div>
          <nav className="nav">
            <button type="button" onClick={signOut}><Icon name="logout" size={16} /><span>Sign out</span></button>
          </nav>
          <p className="app-version">FinJournal OS {APP_VERSION} · {EDITION}</p>
        </div>
      </aside>
      <main className="main" key={page}>
        {demo && <div className="demo-banner" role="status" style={{ marginBottom: 14, borderRadius: 8, border: '1px solid var(--blue-line)' }}>
          Demo mode — sample data only, nothing is saved or sent anywhere.
        </div>}
        {!!data.missing_tables?.length && (
          <div className="fx-warning-box" role="alert" style={{ marginBottom: 14 }}>
            Some v11.1 tables are not set up yet ({data.missing_tables.join(', ')}).
            Trading accounts, movements and symbols will work after the administrator
            runs the latest upgrade SQL. Everything else keeps working.
          </div>
        )}
        <ErrorBox message={error} />
        {views[page] || views.dashboard}
      </main>
      <nav className="bottom-nav" aria-label="Main">
        {primary.map((item) => (
          <button key={item.key} type="button" className={page === item.key ? 'active' : ''}
            aria-current={page === item.key ? 'page' : undefined} onClick={() => go(item.key)}>
            <Icon name={item.icon} size={21} /><span>{item.short}</span>
          </button>
        ))}
        <button type="button" className={rest.some((n) => n.key === page) ? 'active' : ''}
          aria-label="More sections" aria-haspopup="dialog" onClick={() => setSheet('more')}>
          <Icon name="more" size={21} /><span>More</span>
        </button>
      </nav>
      {sheet === 'more' && (
        <Modal title="More" onClose={() => setSheet(null)}>
          <div className="more-list">
            {rest.map((item) => (
              <button key={item.key} type="button" className={`more-item ${page === item.key ? 'active' : ''}`}
                onClick={() => go(item.key)} aria-current={page === item.key ? 'page' : undefined}>
                <span className="qa-icon"><Icon name={item.icon} size={19} /></span>{item.label}
              </button>
            ))}
            <button type="button" className="more-item more-item-wide" onClick={signOut}>
              <span className="qa-icon"><Icon name="logout" size={19} /></span>Sign out
            </button>
            <p className="app-version" style={{ textAlign: 'center' }}>FinJournal OS {APP_VERSION}</p>
          </div>
        </Modal>
      )}
    </div>
  );
}
