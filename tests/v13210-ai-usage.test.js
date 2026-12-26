// v13.21.0: Claude-only assistant, Owner-only AI usage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { aiCreditStatus } from '../src/lib/aiUsage.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const sql = read('supabase/migrations/0035_v13_21_0_ai_usage.sql');

test('no offline assistant is left', () => {
  assert.ok(!existsSync(new URL('../src/lib/offlineAi.js', import.meta.url)));
  for (const f of ['src/api.js', 'src/lib/compute.js', 'src/views/AiAssistant.jsx',
    'edge-functions/ai-assistant.ts']) {
    assert.doesNotMatch(read(f), /offlineAnswer|buildOfflineAiReply|Offline summary|mode: "offline"/, f);
  }
});

test('credit left: entered balance minus measured cost', () => {
  const totals = { cost_usd: 0.02, priced_tokens: 100000 };
  const r = aiCreditStatus({ totals, credit: { amount_usd: 5, spent_usd: 0.02 } });
  assert.ok(Math.abs(r.remainingUsd - 4.98) < 1e-9);
  assert.ok(Math.abs(r.remainingTokens - 24900000) <= 1000);
  assert.ok(Math.abs(r.usedPercent - 0.4) < 1e-9);
  assert.equal(aiCreditStatus({ totals, credit: null }).remainingTokens, null);
  assert.equal(aiCreditStatus({ totals: { cost_usd: 0, priced_tokens: 0 },
    credit: { amount_usd: 5, spent_usd: 0 } }).remainingTokens, null);
  const over = aiCreditStatus({ totals, credit: { amount_usd: 1, spent_usd: 3 } });
  assert.equal(over.remainingUsd, 0);
  assert.equal(over.usedPercent, 100);
});

test('SQL 0035: verbatim, additive, Owner only', () => {
  assert.equal(read('upgrade-v13.21.0.sql'), sql);
  for (const f of ['setup.sql', 'upgrade.sql']) assert.ok(read(f).trimEnd().endsWith(sql.trimEnd()), f);
  const body = sql.replace(/^\s*--.*$/gm, '');
  assert.doesNotMatch(body, /drop |create policy|cascade/i);
  assert.match(body, /revoke all on public\.ai_usage, public\.ai_credit from public, anon, authenticated/);
  assert.equal((body.match(/role = 'owner' and status = 'approved'/g) || []).length, 2);
  assert.doesNotMatch(body, /question|answer|summary/i);
});
