/* v14.4.0 — the bird of the logo flies through the start. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { APP_VERSION } from '../src/utils.js';
import { LAUNCH_FADE_MS } from '../src/lib/launch.js';

const bytes = (p) => readFileSync(new URL(`../${p}`, import.meta.url));
const read = (p) => bytes(p).toString('utf8');
const html = read('index.html');
const bird = read('src/components/FlyingBird.jsx');
const css = read('src/depths.css');

test('one wing beat: 16 square pictures, light enough for the start', () => {
  const webp = bytes('src/assets/bird-flight.webp');
  const at = webp.indexOf('VP8X');
  const width = 1 + webp.readUIntLE(at + 12, 3); const height = 1 + webp.readUIntLE(at + 15, 3);
  assert.equal(width, height * 16);
  assert.ok(webp.length < 300_000, String(webp.length));
  assert.match(html, /steps\(16\)/);
  assert.match(html, /\.bird-cell img \{[^}]*width: 1600%/);
});

test('the same bird is in the first paint and in the app', () => {
  const parts = (s) => s.match(/bird(?:-x|-y|-cell)?"/g);
  assert.deepEqual(parts(html.slice(html.indexOf('<body>'))), parts(bird));
  assert.match(html, /src="\.\/src\/assets\/bird-flight\.webp"/);
  assert.match(bird, /'--flown'/);
  assert.match(read('src/components/LaunchScreen.jsx'), /<FlyingBird since=\{startedAt\} \/>/);
});

test('it flies in the middle of the page and never comes from or goes to a corner', () => {
  const x = html.match(/@keyframes bird-x \{[\s\S]*?\n {6}\}/)[0];
  assert.match(x, /0%, 100% \{ transform: none; \}/);
  assert.match(x, /25% \{ transform: translateX\(min\(21vw, 210px\)\)/);
  assert.match(x, /75% \{ transform: translateX\(max\(-21vw, -210px\)\)/);
  assert.match(html, /@keyframes bird-turn \{[^\n]*scale: -1 1/);
  assert.doesNotMatch(css + html, /bird-away/);
});

test('the start screen is gone when its fade is over', () => {
  const [, seconds] = css.match(/launch-fade ([\d.]+)s/);
  assert.equal(Number(seconds) * 1000, LAUNCH_FADE_MS);
  assert.match(css, /\.launch-leaving\{pointer-events:none/);
});

test('reduced motion: the bird sits still', () => {
  const rest = html.slice(0, html.indexOf('prefers-reduced-motion: no-preference'));
  assert.doesNotMatch(rest, /animation: bird-/);
});

test('the built stylesheet still carries the exact version', () => {
  // Without quotes the build shortened 14.21.0 to 14.40; the app then
  // took itself for outdated and reloaded at every start.
  const { code } = transformSync(read('src/styles.css'), { loader: 'css', minify: true });
  const last = [...code.matchAll(/--fj-css-version:([^;}]+)/g)].at(-1)[1];
  assert.equal(last, `"${APP_VERSION}"`);
});
