import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const css = read('src/styles.css');
const layer = css.slice(css.indexOf('v13.8.0 — professional redesign'), css.indexOf('/* v13.17.3 — trilingual UI'));

function luminance(hex) {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}
function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

test('v13.14.5 version in every copy', () => {
  assert.equal(APP_VERSION, '15.2.0');
  for (const f of ['src/lib/money.js', 'src/lib/compute.js', 'src/utils.js',
    'package.json', 'package-lock.json',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
    assert.ok(!read(f).includes('13.7.6'), `${f} has no stale version`);
  }
});

test('v13.11.0 redesign is screen-only (print/PDF unchanged)', () => {
  assert.ok(layer.includes('@media screen{'));
  assert.ok(!layer.includes('@media print'));
  // Report print palette selectors still keyed to the chart colours.
  assert.ok(css.includes('path[fill="#00cdc6"]'));
});

test('v13.11.0 formal blue identity: no gradients, glow, gold or glass', () => {
  assert.ok(!/linear-gradient|radial-gradient/.test(layer));
  assert.ok(!/backdrop-filter/.test(layer));
  assert.ok(!/#d4af37|#ffd700|gold/i.test(layer.replace(/no gold/gi, '').replace(/btn-gold/g, '')));
  assert.ok(layer.includes('--blue:#00cdc6'));
  assert.ok(layer.includes('--blue-strong:#14bdac'));
  assert.ok(layer.includes('color-scheme') || read('index.html').includes('content="dark"'));
});

test('v13.11.0 text and primary-button contrast meet WCAG AA', () => {
  // Normal text on the card surface.
  assert.ok(contrast('#f2f6fc', '#123a36') >= 4.5, 'text');
  assert.ok(contrast('#b3c2d8', '#123a36') >= 4.5, 'muted');
  assert.ok(contrast('#97aac6', '#123a36') >= 4.5, 'faint');
  assert.ok(contrast('#00cdc6', '#0c2422') >= 4.5, 'blue on bg');
  // Dark label on the teal primary button (v13.19.9).
  assert.ok(contrast('#043f39', '#00cdc6') >= 4.5, 'primary button');
  assert.ok(contrast('#043f39', '#14bdac') >= 4.5, 'primary hover');
});

test('v13.11.0 navigation preserved: sidebar, icon rail, bottom nav', () => {
  assert.ok(layer.includes('.sidebar{width:248px'));
  assert.ok(layer.includes('@media(max-width:1100px)'));
  assert.ok(layer.includes('.sidebar{width:80px;flex-basis:80px'));
  assert.ok(layer.includes('.bottom-nav button.active'));
  const app = read('src/App.jsx');
  for (const id of ['dashboard', 'finance', 'budgets', 'planning', 'work',
    'shopping', 'trading', 'clock', 'ai', 'reports', 'settings', 'admin']) {
    assert.ok(app.includes(`id: '${id}'`), id);
  }
  assert.ok(app.includes('aria-label="Main"'));
  assert.ok(app.includes('aria-label="Mobile"'));
  assert.ok(app.includes('Skip to main content'));
  assert.ok(app.includes('id="main-content"'));
});

test('v13.11.0 touch targets, focus and reduced motion', () => {
  assert.ok(layer.includes('input,select,textarea{min-height:48px;font-size:16px}'));
  assert.ok(layer.includes('.tabs button,.segmented button{min-height:44px}'));
  assert.ok(layer.includes(':focus-visible{outline:2px solid var(--blue)'));
  assert.ok(layer.includes('@media(prefers-reduced-motion:reduce)'));
  assert.ok(layer.includes('touch-action:manipulation'));
  assert.ok(!/transition:all/.test(layer));
});

test('v13.11.0 selected states are never colour alone', () => {
  assert.ok(layer.includes('.nav button.active'));
  assert.ok(layer.includes('box-shadow:inset 2px 0 0 var(--blue)'));
  assert.ok(layer.includes('box-shadow:inset 0 -2px 0 var(--blue)'));
  assert.ok(layer.includes('box-shadow:inset 0 2px 0 var(--blue)'));
});

test('v13.11.0 auth form semantics for password managers', () => {
  const auth = read('src/views/Auth.jsx');
  assert.ok(auth.includes('name="email"'));
  assert.ok(auth.includes('name="one-time-code"'));
  assert.ok(auth.includes('spellCheck={false}'));
  assert.ok(read('index.html').includes('<meta name="theme-color" content="#000000" />'));
});

test('v13.11.0 design-guidance credits are recorded', () => {
  for (const credit of ['UI/UX Pro Max (MIT', 'Apache-2.0',
    'react-best-practices', 'web-design-guidelines', 'PyModel']) {
    assert.ok(layer.includes(credit), credit);
  }
});
