/* v14.2.0 — the start of the app: 3 to 5 seconds, really loading. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  LAUNCH_MAX_MS, LAUNCH_MIN_MS, launchWindow, prepareLaunch,
} from '../src/lib/launch.js';

const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
const ON = { finance: true, trading: true, reports: true, budget: true };

test('the start lasts 3 to 5 seconds, counted from opening the app', () => {
  assert.equal(LAUNCH_MIN_MS, 3000);
  assert.equal(LAUNCH_MAX_MS, 5000);
  assert.deepEqual(launchWindow(1000), { least: 2000, most: 4000 });
  assert.deepEqual(launchWindow(9000), { least: 0, most: 0 });
  assert.deepEqual(launchWindow(9500, { startedAt: 9000 }), { least: 2500, most: 4500 });
});

test('reduced motion does not wait for a sunrise it does not show', () => {
  assert.deepEqual(launchWindow(1000, { calm: true }), { least: 0, most: 4000 });
});

test('Home is loaded first, each path once, then the main pages', async () => {
  const calls = []; const progress = [];
  const loader = (id) => ({ preload: async () => { calls.push(id); } });
  await prepareLaunch({
    modules: ON,
    loaders: { finance: loader('F'), trading: loader('T'), reports: loader('R') },
    apiFn: async (path) => { calls.push(path); },
    preloadCharts: async () => { calls.push('charts'); },
    onProgress: (v) => progress.push(v),
  });
  assert.equal(new Set(calls).size, calls.length, 'nothing is asked for twice');
  assert.ok(calls.indexOf('/budgets/overview?month=' + calls.find((c) => c.startsWith('/finance/summary?month=')).slice(-7)) < calls.indexOf('F'));
  assert.ok(calls.indexOf('F') < calls.indexOf('T') && calls.indexOf('T') < calls.indexOf('R'));
  assert.ok(progress.every((v, i) => i === 0 || v > progress[i - 1]));
  assert.equal(progress.at(-1), 1);
});

test('a failed step never holds the start back', async () => {
  let last = 0;
  await prepareLaunch({
    modules: ON, apiFn: async () => { throw new Error('offline'); },
    preloadCharts: () => { throw new Error('no chunk'); },
    onProgress: (v) => { last = v; },
  });
  assert.equal(last, 1);
});

test('disabled modules are not loaded', async () => {
  const calls = [];
  await prepareLaunch({ modules: { finance: true }, apiFn: async (p) => { calls.push(p); } });
  assert.ok(!calls.some((p) => p.startsWith('/trad') || p.startsWith('/reports')));
});

test('the start screen goes for good and only a signed-in start shows it', () => {
  assert.match(app, /getToken\(\) \? 'on' : 'done'/);
  assert.match(app, /setLaunch\('done'\), LAUNCH_FADE_MS/);
});
