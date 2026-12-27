/* v14.14.0 — chart screenshots and files in the Trade planner. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

test('planner and trade form upload their files with the same code', () => {
  const tools = read('components/TradingTools.jsx');
  assert.match(tools, /<AttachmentsPanel tradeId=\{planFilesFor\}/);
  assert.match(tools, /uploadQueue\(saved\.id, planFiles, setPlanFiles\)/);
  assert.match(read('views/Trading.jsx'), /uploadQueue\(id, queue, setQueue\)/);
  // The attachments code stays out of the first download of the tools.
  assert.doesNotMatch(tools, /import \{[^}]*\} from '\.\/Attachments\.jsx'/);
});

test('a failed upload never offers to save the order a second time', () => {
  const tools = read('components/TradingTools.jsx');
  const start = tools.indexOf('{planFilesFor ? (');
  assert.ok(start > 0);
  const [whenFailed] = tools.slice(start).split(') : (<>');
  assert.match(whenFailed, /finishPlanFiles/);
  assert.doesNotMatch(whenFailed, /savePlanned/);
});

test('a pasted text with a picture stays a text paste', () => {
  assert.match(read('components/Attachments.jsx'), /clipboardData\.getData\('text\/plain'\)\) return;/);
});
