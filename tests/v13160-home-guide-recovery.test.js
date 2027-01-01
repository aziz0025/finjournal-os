import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/lib/money.js';
import {
  createQueryCache, isCacheableGet, mutationInvalidatesCache,
  userIdFromToken, CACHE_FRESH_MS, CACHE_STALE_MS,
} from '../src/lib/queryCache.js';
import {
  cleanedRecoveryUrl, compareVersions, isChunkLoadError,
  isStaleBuild, isUserEditing, recoveryDecision, recoveryUrl,
} from '../src/lib/recovery.js';
import {
  selectFinanceHomeAnalytics, selectTradingHomeAnalytics,
} from '../src/lib/homeAnalytics.js';
import { GUIDE_SECTIONS, searchGuide } from '../src/lib/guideContent.js';
import { prefetchEndpointsFor, PREFETCH_ORDER } from '../src/lib/prefetch.js';
import { parseHash, hashFor } from '../src/lib/routing.js';
import {
  equityChartRows, normalizeBreakdown, normalizeDebtRows,
} from '../src/utils.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('v13.16.0 features at current version, README, upload list, SQL', () => {
  assert.equal(APP_VERSION, '15.0.2');
  for (const f of ['package.json', 'package-lock.json', 'src/lib/money.js',
    'src/lib/compute.js', 'src/utils.js', 'src/lib/queryCache.js',
    'src/lib/recovery.js', 'src/lib/homeAnalytics.js',
    'src/lib/guideContent.js', 'src/lib/prefetch.js',
    'src/lib/serviceWorker.js', 'src/components/lazyView.jsx',
    'src/views/Guide.jsx', 'src/views/Dashboard.jsx', 'src/App.jsx',
    'src/main.jsx', 'src/api.js', 'src/styles.css', 'public/sw.js',
    'public/version.json', 'index.html', '.env.example',
    'edge-functions/market-prices.ts', 'setup.sql', 'upgrade.sql']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
  }
  // The v13.16.0 delta files themselves stay stamped 13.16.0.
  for (const f of ['upgrade-v13.16.0.sql',
    'supabase/migrations/0020_v13_16_0_home_guide_recovery.sql',
    'UPLOAD-LIST-v13.16.0.txt']) {
    assert.ok(read(f).includes('13.16.0'), f);
  }
  assert.equal(JSON.parse(read('public/version.json')).version, '15.0.2');
  assert.ok(read('README.md').includes(
    '## Upgrade to v13.16.0 (Home analytics, Guide, instant navigation, auto-recovery)'));
  const upload = read('UPLOAD-LIST-v13.16.0.txt');
  for (const f of ['src/App.jsx', 'src/views/Dashboard.jsx',
    'src/views/Guide.jsx', 'src/lib/guideContent.js',
    'src/lib/queryCache.js', 'src/lib/recovery.js',
    'src/lib/serviceWorker.js', 'src/lib/prefetch.js',
    'src/lib/homeAnalytics.js', 'src/components/lazyView.jsx',
    'public/sw.js', 'public/version.json', 'index.html',
    'upgrade-v13.16.0.sql', 'setup.sql', 'upgrade.sql',
    'supabase/migrations/0020_v13_16_0_home_guide_recovery.sql',
    'tests/v13160-home-guide-recovery.test.js']) {
    assert.ok(upload.includes(f), `upload list has ${f}`);
  }
  // SQL delta is a version stamp only: no table/policy/data change.
  const sql = read('upgrade-v13.16.0.sql');
  assert.ok(sql.includes("'schema_version','13.16.0'"));
  assert.ok(!/create table|alter table|drop |delete from|create policy/i.test(sql));
  // Strict M5 / 1:3 gate preserved.
});

test('root cause guards: Home eager, retryable lazy, auto-recovery wired', () => {
  const app = read('src/App.jsx');
  assert.ok(app.includes("import Dashboard from './views/Dashboard.jsx'"));
  assert.ok(!app.includes("lazy(() => import('./views/Dashboard.jsx'))"));
  assert.ok(!app.includes('= lazy(') && !app.includes('<Suspense'));
  assert.ok(app.includes('createLazyView'));
  assert.ok(app.includes('recoverFromStaleBuild'));
  assert.ok(app.includes('scheduleBackgroundPrefetch'));
  assert.ok(app.includes('navIntent'));
  assert.ok(app.includes("id: 'guide'"));
  const lazyView = read('src/components/lazyView.jsx');
  assert.ok(lazyView.includes('modulePromise = null; // never cache a rejection'));
  const main = read('src/main.jsx');
  assert.ok(main.includes('registerServiceWorker()'));
  assert.ok(main.includes('vite:preloadError'));
  const index = read('index.html');
  assert.ok(index.includes('fj-boot-recovery'));
  assert.ok(index.includes('childElementCount === 0'));
  const trading = read('src/views/Trading.jsx');
  assert.ok(!trading.includes('Suspense') && !trading.includes('lazy('));
});

test('chunk-load error detection vs render errors', () => {
  assert.ok(isChunkLoadError(new Error(
    'Failed to fetch dynamically imported module: https://x/assets/Dashboard-abc.js')));
  assert.ok(isChunkLoadError(new Error('Loading chunk 42 failed')));
  assert.ok(isChunkLoadError(Object.assign(new Error('x'), { name: 'ChunkLoadError' })));
  assert.ok(!isChunkLoadError(new Error("Cannot read properties of null (reading 'map')")));
  assert.ok(!isChunkLoadError(null));
});

test('version compare, stale detection, recovery guard, URLs', () => {
  assert.equal(compareVersions('13.16.0', '13.15.3'), 1);
  assert.equal(compareVersions('13.15.3', '13.16.0'), -1);
  assert.equal(compareVersions('13.16.0', '13.16.0'), 0);
  assert.ok(isStaleBuild('13.15.3', '13.16.0'));
  assert.ok(!isStaleBuild('13.16.0', '13.16.0'));
  assert.ok(!isStaleBuild('13.16.0', null));
  assert.deepEqual(recoveryDecision(null, '13.16.0'),
    { allowed: true, attempts: 0, nextGuardValue: '13.16.0:1' });
  assert.equal(recoveryDecision('13.16.0:1', '13.16.0').allowed, true);
  assert.equal(recoveryDecision('13.16.0:2', '13.16.0').allowed, false);
  assert.equal(recoveryDecision('13.15.3:2', '13.16.0').allowed, true);
  const url = recoveryUrl('https://u.github.io/finjournal-os/#/finance/transactions',
    '13.16.0', 123);
  assert.ok(url.includes('fjv=13.16.0') && url.includes('fjr=123'));
  assert.ok(url.endsWith('#/finance/transactions'));
  assert.equal(cleanedRecoveryUrl(url),
    'https://u.github.io/finjournal-os/#/finance/transactions');
  assert.equal(cleanedRecoveryUrl('https://x/#/guide'), null);
});

test('update deferred while typing or a dialog is open', () => {
  const doc = (tag, dialog) => ({
    activeElement: tag ? { tagName: tag } : null,
    querySelector: () => (dialog ? {} : null),
  });
  assert.ok(isUserEditing(doc('INPUT', false)));
  assert.ok(isUserEditing(doc('TEXTAREA', false)));
  assert.ok(isUserEditing(doc('BUTTON', true)));
  assert.ok(!isUserEditing(doc('BUTTON', false)));
  assert.ok(!isUserEditing(null));
});

test('query cache: user isolation, TTL/SWR states, clone, dedupe', async () => {
  let now = 1_000_000;
  const cache = createQueryCache({ now: () => now });
  // No user bound: nothing cached/served.
  assert.equal(cache.lookup('/accounts').state, 'miss');
  cache.setUser('user-a');
  cache.store('/accounts', [{ id: 1, name: 'A' }]);
  const hit = cache.lookup('/accounts');
  assert.equal(hit.state, 'fresh');
  hit.value[0].name = 'mutated';
  assert.equal(cache.peek('/accounts')[0].name, 'A'); // clone isolation
  now += CACHE_FRESH_MS + 1;
  assert.equal(cache.lookup('/accounts').state, 'stale');
  now += CACHE_STALE_MS;
  assert.equal(cache.lookup('/accounts').state, 'miss');
  // Switching user clears everything (no cross-user leak).
  cache.store('/accounts', [{ id: 2 }]);
  cache.setUser('user-b');
  assert.equal(cache.lookup('/accounts').state, 'miss');
  assert.equal(cache.size, 0);
  // Sign-out clears.
  cache.store('/accounts', [{ id: 3 }]);
  cache.setUser(null);
  assert.equal(cache.size, 0);
  // In-flight dedupe + generation guard.
  cache.setUser('user-a');
  let calls = 0;
  const producer = async () => { calls += 1; return { n: calls }; };
  const [a, b] = await Promise.all([
    cache.fetchThrough('/debts', producer),
    cache.fetchThrough('/debts', producer),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(a, b);
  cache.clear();
  assert.equal(cache.lookup('/debts').state, 'miss');
});

test('cache policy: exactness-critical reads never cached', () => {
  assert.ok(isCacheableGet('/finance/summary?month=2026-12'));
  assert.ok(isCacheableGet('/trades/analytics'));
  assert.ok(isCacheableGet('/finance/analytics?range=12'));
  assert.ok(!isCacheableGet('/transactions/bulk-delete-preview?x=1'));
  assert.ok(!isCacheableGet('/trades/1/attachments'));
  assert.ok(!isCacheableGet('/admin/users'));
  assert.ok(!isCacheableGet('/auth/me'));
  assert.ok(!isCacheableGet('/market/prices'));
  assert.ok(!isCacheableGet('/my-backups'));
  assert.ok(!isCacheableGet('/ai/chat'));
  assert.ok(mutationInvalidatesCache('/transactions', 'POST'));
  assert.ok(mutationInvalidatesCache('/debts/1/payments', 'POST'));
  assert.ok(!mutationInvalidatesCache('/auth/heartbeat', 'POST'));
  assert.ok(!mutationInvalidatesCache('/market/evaluate', 'POST'));
  assert.ok(!mutationInvalidatesCache('/accounts', 'GET'));
  const api = read('src/api.js');
  assert.ok(api.includes("emitCacheEvent('finjournal:cache-invalidated'"));
  assert.ok(api.includes('queryCache.setUser(null)'));
  const stmt = read('src/components/StatementImport.jsx');
  assert.ok(stmt.includes('{ cache: false }'));
});

test('user id from JWT sub claim only', () => {
  const payload = Buffer.from(JSON.stringify({ sub: 'user-123' }))
    .toString('base64url');
  assert.equal(userIdFromToken(`h.${payload}.s`), 'user-123');
  assert.equal(userIdFromToken('not-a-jwt'), null);
  assert.equal(userIdFromToken(null), null);
});

test('service worker: safe cache contract, data never cached', () => {
  const sw = read('public/sw.js');
  assert.ok(sw.includes("SW_VERSION = '15.0.2'"));
  assert.ok(sw.includes('finjournal-assets-v'));
  assert.ok(sw.includes('skipWaiting'));
  assert.ok(sw.includes('clients.claim'));
  assert.ok(sw.includes("cache: 'no-store'")); // document/version fresh
  assert.ok(sw.includes('url.origin !== self.location.origin'));
  assert.ok(sw.includes("request.method !== 'GET'"));
  assert.ok(sw.includes('CLEAR_CACHES'));
  assert.ok(!sw.includes('notificationclick')); // push removed v13.18.1
  // No caching of API paths.
  assert.ok(!sw.includes('supabase.co'));
});

test('prefetch: main pages + Guide, enabled modules only', () => {
  const modules = {
    finance: true, trading: true, budget: true, planning: true,
    work: true, shopping: true, reports: true, ai: true,
  };
  assert.ok(PREFETCH_ORDER.includes('guide'));
  assert.ok(prefetchEndpointsFor('dashboard', modules, '2026-12')
    .includes('/finance/analytics?range=12'));
  assert.ok(prefetchEndpointsFor('dashboard', modules, '2026-12')
    .includes('/trades/analytics'));
  assert.ok(prefetchEndpointsFor('finance', modules)
    .includes('/transactions?limit=all'));
  assert.deepEqual(prefetchEndpointsFor('guide', modules), []);
  assert.deepEqual(prefetchEndpointsFor('finance', { finance: false }), []);
  assert.deepEqual(prefetchEndpointsFor('market', modules), []);
});

test('Home Finance analytics selection is exact, null-safe', () => {
  const sel = selectFinanceHomeAnalytics({
    base_currency: 'EUR',
    totals: {
      income: 12000, expense: 9000, net: 3000, saving: 1500,
      debt_paid: -200, debt_received: 500, transfers_count: 4,
      transfer_net: 0, balance_base: 8000,
    },
    category_spending: [
      { name: 'Rent', amount: -6000 }, { name: 'Food', amount: 2400 },
      null, { name: 'Zero', amount: 0 },
    ],
    balance_trend: [
      { date: '2026-01-31', balance_base: 5000 },
      { date: '2026-12-31', balance_base: 8000 }, null,
    ],
    fx_missing_currencies: ['USD'],
  });
  assert.equal(sel.net, 3000);
  assert.equal(sel.debtMovement, 700); // positive movement
  assert.equal(sel.spending[0].name, 'Rent');
  assert.equal(sel.spending[0].amount, 6000);
  assert.equal(sel.balanceTrend.length, 2);
  assert.deepEqual(sel.fxMissing, ['USD']);
  assert.equal(selectFinanceHomeAnalytics(null), null);
  assert.equal(selectFinanceHomeAnalytics({}).income, null);
});

test('Home Trading analytics selection is exact, null-safe', () => {
  const sel = selectTradingHomeAnalytics({
    base_currency: 'EUR', closed_trades: 40, open_trades: 2,
    wins: 24, losses: 16, win_rate: 60, profit_factor: 1.8,
    max_drawdown: 320, average_risk_reward: 2.4, expectancy: 25,
    average_win: 120, average_loss: -70, gross_profit: 2880,
    gross_loss: -1120, current_streak: 3, longest_win_streak: 6,
    longest_loss_streak: 4,
    best_trade: { instrument: 'XAUUSD', profit_loss_base: 450 },
    worst_trade: { instrument: 'EURUSD', profit_loss_base: -210 },
    by_strategy: [
      { name: 'Breakout', net_pnl: 900, trades: 15, win_rate: 66 },
      { name: 'SMC', net_pnl: -100, trades: 5, win_rate: 40 }, null,
    ],
    by_instrument: [{ name: 'XAUUSD', net_pnl: 1200, trades: 25 }],
    by_session: [{ name: 'London', net_pnl: 700, trades: 18 }],
    monthly_pnl: [
      { month: '2026-11', net_pnl: 300, trades: 8 },
      { month: '2026-12', net_pnl: 500, trades: 10 },
    ],
  });
  assert.equal(sel.averageRiskReward, 2.4);
  assert.equal(sel.expectancy, 25);
  assert.equal(sel.bestTrade.instrument, 'XAUUSD');
  assert.equal(sel.byStrategy[0].name, 'Breakout');
  assert.equal(sel.latestMonth.month, '2026-12');
  assert.equal(selectTradingHomeAnalytics(null), null);
  assert.equal(selectTradingHomeAnalytics({}).winRate, null);
  const dash = read('src/views/Dashboard.jsx');
  assert.ok(dash.includes('Finance analytics — last 12 months'));
  assert.ok(dash.includes('Trading Journal analytics'));
  assert.ok(dash.includes("api('/finance/analytics?range=12')"));
  assert.ok(dash.includes('peekCached'));
});

test('Dashboard null-data hardening (crash candidates)', () => {
  assert.deepEqual(normalizeBreakdown([null, { name: 'Food', amount: 5 }])
    .map((r) => r.name), ['Food']);
  assert.deepEqual(normalizeDebtRows([null, { debt: -50 }])[0].debt, 50);
  assert.deepEqual(normalizeDebtRows(null), []);
  assert.equal(equityChartRows([null, { date: '2026-12-01', equity: 10 }])
    .length, 1);
  assert.deepEqual(equityChartRows('junk'), []);
});

test('Guide covers every section precisely, searchable, linked', () => {
  const ids = GUIDE_SECTIONS.map((s) => s.id);
  for (const id of ['start', 'home', 'finance', 'budgets', 'planning',
    'work', 'shopping', 'trading', 'market', 'clock', 'ai', 'reports',
    'settings', 'admin', 'money-rules', 'backup-privacy', 'updates']) {
    assert.ok(ids.includes(id), `guide covers ${id}`);
  }
  for (const s of GUIDE_SECTIONS) {
    assert.ok(s.title && s.summary, s.id);
    assert.ok(s.steps.length >= 2, `${s.id} steps`);
    assert.ok(s.rules.length >= 1, `${s.id} rules`);
    assert.ok(s.link?.view, `${s.id} link`);
  }
  const all = GUIDE_SECTIONS.map((s) => [
    s.title, s.summary, ...s.steps, ...s.rules].join(' ')).join(' ');
  for (const phrase of ['XAUUSD', 'USOIL', 'never converted 1:1',
    'positive movement', 'Internal Transfer', 'Owner', 'Admin',
    'Manager', 'Support', 'dd/mmm/yyyy', '6-digit',
    'no price', 'never signs in to a broker', 'read-only', 'My backup',
    'Exchange rates', 'delete-all', 'Market details']) {
    assert.ok(all.includes(phrase), `guide mentions ${phrase}`);
  }
  assert.ok(searchGuide('debt').length >= 2);
  assert.equal(searchGuide('').length, GUIDE_SECTIONS.length);
  assert.equal(searchGuide('zzzz-no-match').length, 0);
  assert.deepEqual(parseHash('#/guide'), { view: 'guide', sub: '' });
  assert.equal(hashFor('guide'), '#/guide');
  const guide = read('src/views/Guide.jsx');
  assert.ok(guide.includes('guide-toc'));
  assert.ok(guide.includes('Search the guide'));
  const css = read('src/styles.css');
  assert.ok(css.includes('.guide-cols'));
  assert.ok(css.includes('@media(max-width:640px)'));
});

test('skeleton first only: delayed skeleton, instant cached nav', () => {
  const ui = read('src/components/ui.jsx');
  assert.ok(ui.includes('SKELETON_DELAY_MS = 180'));
  assert.ok(ui.includes('useDelayedSkeleton'));
  const app = read('src/App.jsx');
  assert.ok(app.includes('rewarmMainData'));
  assert.ok(app.includes('checkForAppUpdate'));
  assert.ok(app.includes('applyPendingUpdate'));
});
