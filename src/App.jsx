import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase, configMissing } from './lib/supabase.js';
import { db, loadUserData, friendlyError } from './lib/db.js';
import { APP_VERSION, EDITION } from './lib/money.js';
import { Icon, Loading, ErrorBox } from './components/ui.jsx';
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
  { key: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
  { key: 'finance', label: 'Finance', icon: 'finance', module: 'finance' },
  { key: 'budgets', label: 'Budgets', icon: 'budget', module: 'budgets' },
  { key: 'planning', label: 'Planning', icon: 'planning', module: 'planning' },
  { key: 'work', label: 'Work Hours', icon: 'work', module: 'work' },
  { key: 'trading', label: 'Trading', icon: 'trading', module: 'trading' },
  { key: 'clock', label: 'Market Clock', icon: 'clock' },
  { key: 'reports', label: 'Reports', icon: 'reports', module: 'reports' },
  { key: 'ai', label: 'AI Assistant', icon: 'ai', module: 'ai' },
  { key: 'settings', label: 'Settings', icon: 'settings' },
  { key: 'admin', label: 'Admin', icon: 'admin', adminOnly: true },
];

export default function App() {
  const [session, setSession] = useState(undefined); // undefined = loading
  const [profile, setProfile] = useState(undefined);
  const [data, setData] = useState(null);
  const [page, setPage] = useState('dashboard');
  const [error, setError] = useState('');
  const heartbeatRef = useRef(0);

  useEffect(() => {
    if (configMissing) return undefined;
    supabase.auth.getSession().then(({ data: d }) => setSession(d.session || null));
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => setSession(s || null));
    return () => sub.subscription.unsubscribe();
  }, []);

  const fetchProfile = useCallback(async (userId) => {
    const { data: row, error: e } = await supabase.from('profiles').select('*').eq('id', userId).single();
    if (e) throw new Error(friendlyError(e));
    return row;
  }, []);

  const refreshProfile = useCallback(async () => {
    if (!session?.user) return;
    try { setProfile(await fetchProfile(session.user.id)); } catch (err) { setError(friendlyError(err)); }
  }, [session, fetchProfile]);

  useEffect(() => {
    if (!session?.user) { setProfile(session === null ? null : undefined); setData(null); return; }
    let alive = true;
    setProfile(undefined); setError('');
    fetchProfile(session.user.id)
      .then((p) => { if (alive) setProfile(p); })
      .catch((err) => { if (alive) { setError(friendlyError(err)); setProfile(null); } });
    return () => { alive = false; };
  }, [session?.user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const reload = useCallback(async () => {
    if (!session?.user) return;
    setData(await loadUserData(session.user.id));
  }, [session?.user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (profile?.status !== 'approved') return;
    let alive = true;
    setError('');
    loadUserData(profile.id)
      .then((d) => { if (alive) setData(d); })
      .catch((err) => { if (alive) setError(friendlyError(err)); });
    return () => { alive = false; };
  }, [profile?.id, profile?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  // Heartbeat: last_seen_at + current_page, throttled to once a minute
  // (and on page change). Failures are silent — presence is best-effort.
  useEffect(() => {
    if (profile?.status !== 'approved') return undefined;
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
  }, [page, profile?.id, profile?.status]);

  const nav = useMemo(() => NAV.filter((item) => {
    if (!profile) return false;
    if (item.adminOnly) return profile.role === 'admin';
    if (item.module && profile.role !== 'admin' && !(profile.modules || {})[item.module]) return false;
    return true;
  }), [profile]);

  useEffect(() => {
    if (profile && nav.length && !nav.some((n) => n.key === page)) setPage('dashboard');
  }, [nav, page, profile]);

  if (configMissing) return <SetupScreen />;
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
          <button type="button" className="btn btn-ghost" onClick={() => supabase.auth.signOut()}>Sign out</button>
        </div>
      </div></div>
    );
  }
  if (profile.status !== 'approved') {
    return <GateScreen profile={profile} onRefresh={refreshProfile} onSignOut={() => supabase.auth.signOut()} />;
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
    profile, data, userId: profile.id, reload, refreshProfile,
    base: profile.base_currency || 'EUR', rates: data.exchange_rates || [],
  };
  const views = {
    dashboard: <Dashboard ctx={ctx} go={setPage} />,
    finance: <Finance ctx={ctx} />,
    budgets: <Budgets ctx={ctx} />,
    planning: <Planning ctx={ctx} />,
    work: <WorkHours ctx={ctx} />,
    trading: <Trading ctx={ctx} />,
    clock: <MarketClock />,
    reports: <Reports ctx={ctx} />,
    ai: <AiAssistant ctx={ctx} />,
    settings: <Settings ctx={ctx} />,
    admin: <Admin ctx={ctx} />,
  };

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">F</div>
          <div><h1>FinJournal OS</h1><p>{EDITION}</p></div>
        </div>
        <nav className="nav" aria-label="Main">
          {nav.map((item) => (
            <button key={item.key} type="button" className={page === item.key ? 'active' : ''}
              onClick={() => setPage(item.key)}>
              <Icon name={item.icon} size={18} /> {item.label}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="user-chip">
            <strong>{profile.name || profile.email}</strong>
            <span>{profile.email} · {profile.base_currency}</span>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => supabase.auth.signOut()}>
            <Icon name="logout" size={15} /> Sign out
          </button>
          <p className="app-version">Version {APP_VERSION} · {EDITION}</p>
        </div>
      </aside>
      <main className="main" key={page}>
        <ErrorBox message={error} />
        {views[page] || views.dashboard}
      </main>
      <nav className="bottom-nav" aria-label="Main">
        {nav.map((item) => (
          <button key={item.key} type="button" className={page === item.key ? 'active' : ''}
            onClick={() => setPage(item.key)}>
            <Icon name={item.icon} size={19} /><span>{item.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
