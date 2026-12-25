import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/lib/money.js';
import {
  LAUNCH_HASH, hashFor, launchRoute, normalizeLaunchHash, parseHash,
} from '../src/lib/routing.js';
import * as appRouting from '../src/routing.js';
import { GUIDE_SECTIONS } from '../src/lib/guideContent.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

/** Fake window recording replaceState calls; hash updates like a browser. */
function fakeWindow(hash) {
  const calls = [];
  const win = {
    location: { hash },
    history: {
      replaceState(state, title, url) {
        calls.push([state, title, url]);
        win.location.hash = url;
      },
    },
  };
  return { win, calls };
}

test('v13.16.1 historical launch release: README, upload list, SQL preserved', () => {
  assert.ok(read('README.md').includes(
    '## Upgrade to v13.16.1 (every launch starts on Home)'));
  const upload = read('UPLOAD-LIST-v13.16.1.txt');
  for (const f of ['src/main.jsx', 'src/App.jsx', 'src/routing.js',
    'src/lib/routing.js', 'src/lib/guideContent.js', 'index.html',
    'public/sw.js', 'public/version.json', 'upgrade-v13.16.1.sql',
    'setup.sql', 'upgrade.sql',
    'supabase/migrations/0021_v13_16_1_launch_home.sql',
    'tests/v13161-launch-home.test.js', 'tests/schema.test.mjs']) {
    assert.ok(upload.includes(f), `upload list has ${f}`);
  }
  // Historical SQL delta is a version stamp only.
  const sql = read('upgrade-v13.16.1.sql');
  assert.equal(sql,
    read('supabase/migrations/0021_v13_16_1_launch_home.sql'));
  assert.ok(sql.includes("'schema_version','13.16.1'"));
  assert.ok(sql.includes("'app_version','13.16.1'"));
  assert.ok(!/create table|alter table|drop |delete from|create policy/i.test(sql));
  // Strict M5 / 1:3 gate preserved.
});

test('launch helper: every restored/deep-linked hash normalizes Home', () => {
  assert.equal(LAUNCH_HASH, '#/dashboard');
  assert.deepEqual(launchRoute(), { view: 'dashboard', sub: '' });
  for (const hash of ['#/reports', '#/finance/transactions',
    '#/trading/journal', '#/settings/types', '#/admin/audit',
    '#/guide', '#/market', '#/dashboard/extra', '#junk', '#', '']) {
    const { win, calls } = fakeWindow(hash);
    assert.deepEqual(normalizeLaunchHash(win),
      { view: 'dashboard', sub: '' }, hash);
    // Exactly one replaceState (never push), to the launch hash.
    assert.deepEqual(calls, [[null, '', '#/dashboard']], hash);
    assert.equal(win.location.hash, '#/dashboard', hash);
  }
  // Already Home: no history write at all.
  const home = fakeWindow('#/dashboard');
  assert.deepEqual(normalizeLaunchHash(home.win),
    { view: 'dashboard', sub: '' });
  assert.deepEqual(home.calls, []);
  // Idempotent: a second call (StrictMode double-invoke) is a no-op.
  const again = fakeWindow('#/reports');
  normalizeLaunchHash(again.win);
  normalizeLaunchHash(again.win);
  assert.equal(again.calls.length, 1);
});

test('launch helper: safe without a browser or replaceState', () => {
  assert.deepEqual(normalizeLaunchHash(null),
    { view: 'dashboard', sub: '' });
  assert.deepEqual(normalizeLaunchHash({}), { view: 'dashboard', sub: '' });
  assert.deepEqual(normalizeLaunchHash({ location: { hash: '#/reports' } }),
    { view: 'dashboard', sub: '' });
  const throwing = {
    location: { hash: '#/reports' },
    history: { replaceState() { throw new Error('blocked'); } },
  };
  assert.deepEqual(normalizeLaunchHash(throwing),
    { view: 'dashboard', sub: '' });
});

test('in-session routing unchanged after launch', () => {
  // parseHash/hashFor still resolve every section for navigation,
  // hashchange and back/forward within the session.
  assert.deepEqual(parseHash('#/reports'), { view: 'reports', sub: '' });
  assert.deepEqual(parseHash('#/finance/transactions'),
    { view: 'finance', sub: 'transactions' });
  assert.deepEqual(parseHash('#/trading/journal'),
    { view: 'trading', sub: 'journal' });
  assert.deepEqual(parseHash('#/guide'), { view: 'guide', sub: '' });
  assert.equal(hashFor('reports'), '#/reports');
  assert.equal(hashFor('finance', 'transactions'),
    '#/finance/transactions');
  assert.equal(hashFor('dashboard'), LAUNCH_HASH);
});

test('both routing copies identical and export the launch helper', () => {
  assert.equal(read('src/routing.js'), read('src/lib/routing.js'));
  assert.equal(appRouting.LAUNCH_HASH, '#/dashboard');
  const { win, calls } = fakeWindow('#/reports');
  assert.deepEqual(appRouting.normalizeLaunchHash(win),
    { view: 'dashboard', sub: '' });
  assert.deepEqual(calls, [[null, '', '#/dashboard']]);
});

test('wiring: normalized before render, hashchange kept for session', () => {
  const main = read('src/main.jsx');
  assert.ok(main.includes(
    "import { normalizeLaunchHash } from './routing.js';"));
  // Normalization runs before createRoot/render: no restored flash.
  assert.ok(main.indexOf('normalizeLaunchHash();')
    < main.indexOf('createRoot('), 'normalize before render');
  assert.ok(main.indexOf('normalizeLaunchHash();')
    < main.indexOf('registerServiceWorker();'), 'normalize first');
  // v13.16.0 preload/recovery wiring preserved.
  assert.ok(main.includes('registerServiceWorker()'));
  assert.ok(main.includes('checkForAppUpdate()'));
  assert.ok(main.includes('vite:preloadError'));

  const app = read('src/App.jsx');
  // Initial route is the launch route, never the restored hash.
  assert.ok(app.includes('useState(() => normalizeLaunchHash())'));
  assert.ok(!app.includes('useState(routeFromLocation)'));
  // In-session hashchange (nav, Guide links, back/forward) preserved.
  assert.ok(app.includes(
    'const onHash = () => setRoute(routeFromLocation());'));
  assert.ok(app.includes("window.addEventListener('hashchange', onHash)"));
  assert.ok(app.includes('window.location.hash = hash')); // go() pushes
  // Home eager + background preload + Guide preserved.
  assert.ok(app.includes("import Dashboard from './views/Dashboard.jsx'"));
  assert.ok(app.includes('scheduleBackgroundPrefetch'));
  assert.ok(app.includes("id: 'guide'"));
});

test('Guide documents the launch rule incl. fresh deep links', () => {
  const text = GUIDE_SECTIONS
    .flatMap((s) => [s.summary, ...s.steps, ...s.rules]).join('\n');
  assert.ok(text.includes(
    'Every fresh launch, reopen or refresh starts on Home'));
  assert.ok(text.includes('link straight to another section'));
  assert.ok(text.includes('Back/Forward, work normally'));
  // No stale promise that an update reload preserves the page.
  assert.ok(!text.includes('preserving the page you were on'));
});
