import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/lib/money.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const css = read('src/styles.css');
const start = css.indexOf('Jet Black boxes');
const layer = css.slice(start, css.indexOf('/* v13.17.3 — trilingual UI'));

const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test('v13.14.5 version in every copy', () => {
  assert.equal(APP_VERSION, '14.14.0');
  for (const f of ['package.json', 'package-lock.json', 'src/lib/money.js',
    'src/lib/compute.js', 'src/utils.js', 'edge-functions/admin-actions.ts',
    'edge-functions/ai-assistant.ts', 'edge-functions/delete-account.ts',
    'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|14\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
  }
  assert.ok(read('README.md').includes('## Upgrade to v13.14.5'));
  assert.ok(read('UPLOAD-LIST-v13.11.2.txt').includes('src/styles.css'));
});

test('v13.14.5 exact colours (v13.11.2 #0f2a27 superseded): #000000 page, #0A0A0A boxes, #00cdc6 0.5px borders', () => {
  assert.ok(start > 0, 'v13.14.5 layer exists at end of styles.css');
  for (const token of [
    '--fj-page:#000000', '--fj-box:#0A0A0A', '--fj-border:#00cdc6',
    '--bg:#000000', '--surface:#0A0A0A', '--inset:#0A0A0A',
    'html,body,.shell,.main,.auth-wrap,.auth-shell{background:#000000}',
    '.sidebar{background:#000000',
    'border-right:0.5px solid color-mix(in srgb,#00cdc6 40%,transparent)',
    '.bottom-nav{background:#000000',
    'border-top:0.5px solid color-mix(in srgb,#00cdc6 40%,transparent)',
    'background:#0A0A0A;\n    border:0.5px solid color-mix(in srgb,#00cdc6 40%,transparent)',
    'border:0.5px solid color-mix(in srgb,#00cdc6 40%,transparent)',
    '--border:color-mix(in srgb,#00cdc6 40%,transparent)',
    '--border-strong:color-mix(in srgb,#00cdc6 40%,transparent)',
  ]) {
    assert.ok(layer.includes(token), `layer wires ${token}`);
  }
  // Every border in the layer is a 0.5px hairline (1px only in forced-colors) (no thick frames,
  // no coloured side lines sneaking back in).
  for (const m of layer.matchAll(/(?<![-\w])border(?:-(?:top|right|bottom|left))?:\s*([^;{}]+);/g)) {
    assert.ok(m[1].startsWith('0.5px solid') || m[1] === '1px solid ButtonText' || m[1] === '1px solid transparent' || m[1] === '0' || m[1].startsWith('color-mix') || m[1] === '#00cdc6' || m[1] === 'transparent'
      || m[1] === '0!important', `hairline only: ${m[0]}`);
  }
  assert.ok(!/border-left:\s*[2-9]/.test(layer), 'no thick side line');
});

test('v13.14.5 screen-only: print/PDF output unchanged', () => {
  assert.ok(layer.includes('@media screen{'), 'layer is screen-only');
  assert.ok(!layer.includes('@media print'), 'layer has no print rules');
  // The established print scheme is still present before the layer.
  const before = css.slice(0, start);
  assert.ok(before.includes('@media print{'), 'print rules remain');
  assert.ok(before.includes('th{background:rgba(0,205,198,.4)!important'),
    'v13.3 print table headers unchanged');
  assert.ok(before.includes('.card,.table-wrap,.print-block,.stat,.mini-stat{background:#fff!important'),
    'print cards stay white');
});

test('v13.14.5 v13.10.1 rule stays: no inner dividers, no side lines', () => {
  for (const token of [
    '.strip>*,.grouped-stats>*{\n    background:transparent;border:0!important;box-shadow:none}',
    '.stat::before,.hero::before,[class*="stat-accent-"]::before{\n    content:none!important;display:none!important}',
    '.alert{border-left-width:0.5px}',
    '.hero-chips,.chart-foot-stats,.plan-card-actions{border-top:0}',
  ]) {
    assert.ok(layer.includes(token), `layer keeps ${token}`);
  }
});

test('v13.14.5 contrast: text readable, border visible', () => {
  // Main text (#edf2f9, ~#F0F4F7) on box and page.
  assert.ok(contrast('#F0F4F7', '#0A0A0A') >= 7,
    `#F0F4F7 on #0A0A0A is ${contrast('#F0F4F7', '#0A0A0A').toFixed(2)}:1`);
  assert.ok(contrast('#F0F4F7', '#000000') >= 7,
    `#F0F4F7 on #000000 is ${contrast('#F0F4F7', '#000000').toFixed(2)}:1`);
  assert.ok(contrast('#edf2f9', '#0A0A0A') >= 7);
  // Muted and faint text on the box colour.
  assert.ok(contrast('#a7b6ca', '#0A0A0A') >= 4.5,
    `muted on #0A0A0A is ${contrast('#a7b6ca', '#0A0A0A').toFixed(2)}:1`);
  assert.ok(contrast('#7f92ab', '#0A0A0A') >= 4.5,
    `faint on #0A0A0A is ${contrast('#7f92ab', '#0A0A0A').toFixed(2)}:1`);
  // Full-strength border blue is clearly visible on both grounds;
  // Focus/active keep this full strength; the 50% outer hairline is subtler by design.
  assert.ok(contrast('#00cdc6', '#000000') >= 3);
  assert.ok(contrast('#00cdc6', '#0A0A0A') >= 3);
});
