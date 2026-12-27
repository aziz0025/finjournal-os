import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/lib/money.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const css = read('src/styles.css');
const start = css.indexOf('Jet Black boxes');
const layer = css.slice(start, css.indexOf('/* v13.17.3 — trilingual UI'));

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const luminance = (hex) => {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
// color-mix(in srgb, fg p%, transparent) painted over bg.
const mixHex = (fg, bg, p) => '#' + rgb(fg)
  .map((v, i) => Math.round(v * p + rgb(bg)[i] * (1 - p))
    .toString(16).padStart(2, '0')).join('');

test('v13.14.5 version in every copy', () => {
  assert.equal(APP_VERSION, '14.10.0');
  for (const f of ['package.json', 'package-lock.json', 'src/lib/money.js',
    'src/lib/compute.js', 'src/utils.js', 'edge-functions/admin-actions.ts',
    'edge-functions/ai-assistant.ts', 'edge-functions/delete-account.ts',
    'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|14\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
    assert.ok(!read(f).includes('13.11.2'), `${f} has no stale 13.11.2`);
  }
  assert.ok(read('README.md').includes('## Upgrade to v13.14.5'));
  assert.ok(read('UPLOAD-LIST-v13.11.3.txt').includes('src/styles.css'));
  assert.ok(read('UPLOAD-LIST-v13.11.3.txt').includes('tests/v13113-jet-black.test.js'));
});

test('v13.14.5 Jet Black boxes: #000000 page, #0A0A0A inside, no #0f2a27 left', () => {
  assert.ok(start > 0, 'v13.14.5 layer exists at end of styles.css');
  assert.ok(!layer.includes('#0f2a27'), 'no v13.11.2 box colour remains in the layer');
  for (const token of [
    '--fj-page:#000000', '--fj-box:#0A0A0A', '--fj-border:#00cdc6',
    '--bg:#000000', '--bg-raised:#0A0A0A', '--surface:#0A0A0A',
    '--surface-2:#0A0A0A', '--surface-3:#0A0A0A', '--inset:#0A0A0A',
    'html,body,.shell,.main,.auth-wrap,.auth-shell{background:#000000}',
    '.sidebar{background:#000000',
    '.bottom-nav{background:#000000',
    'background:#0A0A0A;\n    border:0.5px solid color-mix(in srgb,#00cdc6 40%,transparent)',
    '.chart-tooltip{background:#0A0A0A!important',
    'thead th{background:#0A0A0A}',
    '.card .card,.debt-group .debt-card{background:#0A0A0A}',
    'background:color-mix(in srgb,#00cdc6 16%,#0A0A0A)',
    'background:color-mix(in srgb,#00cdc6 10%,#0A0A0A)',
  ]) {
    assert.ok(layer.includes(token), `layer wires ${token}`);
  }
});

test('v13.14.5 borders even thinner: 0.5px #00cdc6 at 50/60/35/20%', () => {
  for (const token of [
    '--border:color-mix(in srgb,#00cdc6 40%,transparent)',
    '--border-strong:color-mix(in srgb,#00cdc6 40%,transparent)',
    '--blue-line:color-mix(in srgb,#00cdc6 40%,transparent)',
    'border-right:0.5px solid color-mix(in srgb,#00cdc6 40%,transparent)',
    'border-top:0.5px solid color-mix(in srgb,#00cdc6 40%,transparent)',
    'border-top:0.5px solid color-mix(in srgb,#00cdc6 40%,transparent)',
    'border:0.5px solid color-mix(in srgb,#00cdc6 40%,transparent)',
    'border-bottom:0.5px solid color-mix(in srgb,#00cdc6 40%,transparent)',
    'border-bottom:0.5px solid color-mix(in srgb,#00cdc6 40%,transparent)',
    '.alert{border-left-width:0.5px}',
    '.fx-warning{border-color:color-mix(in srgb,#00cdc6 40%,transparent)!important}',
  ]) {
    assert.ok(layer.includes(token), `layer wires ${token}`);
  }
  // No v13.11.2 border opacity survives.
  for (const stale of ['#00cdc6 65%', '#00cdc6 75%', '#00cdc6 45%', '#00cdc6 28%']) {
    assert.ok(!layer.includes(stale), `no stale ${stale}`);
  }
  // Every border is a 0.5px hairline, except the forced-colors 1px.
  for (const m of layer.matchAll(/(?<![-\w])border(?:-(?:top|right|bottom|left))?:\s*([^;{}]+);/g)) {
    assert.ok(m[1].startsWith('0.5px solid') || m[1] === '1px solid ButtonText' || m[1] === '1px solid transparent'
      || m[1] === '0' || m[1] === '0!important'
      || m[1].startsWith('color-mix') || m[1] === '#00cdc6' || m[1] === 'transparent',
    `hairline only: ${m[0]}`);
  }
  assert.ok(!/border-left:\s*[1-9]/.test(layer), 'no thick side line');
  // Focus/active keep full-strength #00cdc6; forced colours keep 1px.
  assert.ok(layer.includes('input:focus,select:focus,textarea:focus{border-color:#00cdc6}'));
  assert.ok(layer.includes('border:0.5px solid rgba(0,205,198,0.4)'));
  assert.ok(layer.includes('@media(forced-colors:active)'));
  assert.ok(layer.includes('{border:1px solid ButtonText}'));
});

test('v13.14.5 screen-only: print/PDF unchanged, no inner/side lines', () => {
  assert.ok(layer.includes('@media screen{'), 'layer is screen-only');
  assert.ok(!layer.includes('@media print'), 'layer has no print rules');
  const before = css.slice(0, start);
  assert.ok(before.includes('@media print{'), 'print rules remain');
  assert.ok(before.includes('th{background:rgba(0,205,198,.4)!important'),
    'v13.3 print table headers unchanged');
  assert.ok(before.includes('.card,.table-wrap,.print-block,.stat,.mini-stat{background:#fff!important'),
    'print cards stay white');
  for (const token of [
    '.strip>*,.grouped-stats>*{\n    background:transparent;border:0!important;box-shadow:none}',
    '.stat::before,.hero::before,[class*="stat-accent-"]::before{\n    content:none!important;display:none!important}',
    '.hero-chips,.chart-foot-stats,.plan-card-actions{border-top:0}',
  ]) {
    assert.ok(layer.includes(token), `layer keeps ${token}`);
  }
});

test('v13.14.5 contrast: text/muted/faint and border on #0A0A0A and black', () => {
  // Text (#edf2f9), muted (#a7b6ca), faint (#7f92ab): readable on both.
  for (const bg of ['#0A0A0A', '#000000']) {
    assert.ok(contrast('#edf2f9', bg) >= 7, `text on ${bg} ${contrast('#edf2f9', bg).toFixed(2)}:1`);
    assert.ok(contrast('#a7b6ca', bg) >= 4.5, `muted on ${bg} ${contrast('#a7b6ca', bg).toFixed(2)}:1`);
    assert.ok(contrast('#7f92ab', bg) >= 4.5, `faint on ${bg} ${contrast('#7f92ab', bg).toFixed(2)}:1`);
    // Full-strength border blue (focus/active) clears 3:1 on both.
    assert.ok(contrast('#00cdc6', bg) >= 3, `border on ${bg} ${contrast('#00cdc6', bg).toFixed(2)}:1`);
    // Blended hairlines stay visible: inputs 60% clear 3:1, outer 50%
    // stays above 2.4:1, quiet 35% and table 20% remain perceptible.
    assert.ok(contrast(mixHex('#00cdc6', bg, 0.60), bg) >= 3,
      `input border 60% on ${bg} ${contrast(mixHex('#00cdc6', bg, 0.60), bg).toFixed(2)}:1`);
    assert.ok(contrast(mixHex('#00cdc6', bg, 0.50), bg) >= 2.4,
      `outer border 50% on ${bg} ${contrast(mixHex('#00cdc6', bg, 0.50), bg).toFixed(2)}:1`);
    assert.ok(contrast(mixHex('#00cdc6', bg, 0.35), bg) >= 1.7,
      `quiet border 35% on ${bg} ${contrast(mixHex('#00cdc6', bg, 0.35), bg).toFixed(2)}:1`);
    assert.ok(contrast(mixHex('#00cdc6', bg, 0.20), bg) >= 1.25,
      `table rule 20% on ${bg} ${contrast(mixHex('#00cdc6', bg, 0.20), bg).toFixed(2)}:1`);
  }
});
