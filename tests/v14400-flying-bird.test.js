/* v14.4.0 — the bird of the logo flies through the start. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('it leaves over the opened page, and is gone after that', () => {
  const [, seconds] = css.match(/\.launch-leaving \.bird\{animation:bird-away ([\d.]+)s/);
  assert.equal(Number(seconds) * 1000, LAUNCH_FADE_MS);
  assert.match(css, /\.launch-leaving\{pointer-events:none\}/);
});

test('reduced motion: the bird sits still', () => {
  const rule = html.slice(html.indexOf('prefers-reduced-motion: no-preference'), html.indexOf('@keyframes bird-x'));
  assert.equal((rule.match(/animation:/g) || []).length, 4);
  assert.equal((html.match(/animation: bird-/g) || []).length, 4);
});
