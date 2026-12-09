// The per-request agent report (electron/agents/runReport.cjs): counts per tool, completion check
// failures, outcome and tokens; no text; the file keeps its newest half past the cap; a write
// failure never throws.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createRunReport, summarizeTokenPhases } = require('../../../electron/agents/runReport.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-run-report-'));
try {
  let t = 1000;
  const report = createRunReport({ dir, provider: 'claude-agent-sdk', model: 'opus', webResearch: true, subagents: true, subagentConcurrency: 3, now: () => t });
  for (const [name, err] of [['add_text', false], ['set_animation', true], ['set_animation', true], ['complete_edit', true], ['complete_edit', false]]) report.call(name, err);
  report.analysis([{ status: 'completed', summary: 'Private project dialogue must not be logged.' }, { status: 'failed' }, { status: 'canceled' }], 'visual_only', [{ status: 'missing' }, { status: 'complete' }, { status: 'no_audio' }]);
  t = 13400;
  const line = report.finish({ outcome: 'completed', tokenUsage: { inputTokens: 10 } });
  assert.deepEqual({ calls: line.calls, failed: line.failed, completeEditFailed: line.completeEditFailed, durationSec: line.durationSec }, { calls: 5, failed: 3, completeEditFailed: 1, durationSec: 12.4 });
  assert.deepEqual(line.tools.set_animation, { calls: 2, failed: 2 });
  const saved = fs.readFileSync(path.join(dir, 'agent-runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(saved.length, 1); assert.equal(saved[0].provider, 'claude-agent-sdk'); assert.equal(saved[0].webResearch, true); assert.equal(saved[0].outcome, 'completed');
  assert.deepEqual(Object.keys(saved[0]).sort(), ['analysis', 'at', 'calls', 'completeEditFailed', 'durationSec', 'failed', 'model', 'outcome', 'provider', 'subagentConcurrency', 'subagents', 'tokenUsage', 'tools', 'webResearch'], 'counts only, no text fields');
  assert.equal(saved[0].subagents, true);assert.equal(saved[0].subagentConcurrency, 3);
  assert.deepEqual(saved[0].analysis, { batches: 1, assigned: 3, completed: 1, failed: 1, canceled: 1, visualOnlyBatches: 1, missingSpeechTasks: 1 });
  assert.ok(!JSON.stringify(saved[0]).includes('Private project dialogue'));
  const tokens = (inputTokens, cachedInputTokens, outputTokens = 0, reasoningOutputTokens = 0) =>
    ({ inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens });
  const measured = createRunReport({ dir, provider: 'codex-sdk', measureTokenPhases: true });
  measured.usageCheckpoint(tokens(100, 50, 10, 3)); // Retained thread before this request.
  measured.usageCheckpoint(tokens(105, 51, 11, 3), 'critique_edit');
  measured.usageCheckpoint(tokens(109, 53, 12, 3), 'remove_fillers', { dry_run: true });
  measured.usageCheckpoint(tokens(140, 80, 17, 6), 'propose_chapter_rough_cuts');
  measured.usageCheckpoint(tokens(175, 112, 22, 8), 'apply_chapter_rough_cut');
  measured.usageCheckpoint(tokens(200, 135, 30, 12), 'review_section');
  measured.usageCheckpoint(tokens(225, 156, 35, 16), 'complete_edit');
  const split = measured.finish({ outcome: 'completed', tokenUsage: tokens(160, 140, 30, 15) });
  assert.deepEqual(split.tokenPhases, {
    milestones: { build: 'propose_chapter_rough_cuts', verify: 'review_section' },
    phases: {
      finding_footage: { ...tokens(40, 30, 7, 3), uncachedInputTokens: 10 },
      building_cut: { ...tokens(60, 55, 13, 6), uncachedInputTokens: 5 },
      verifying_edit: { ...tokens(60, 55, 10, 6), uncachedInputTokens: 5 },
    },
  });
  const batched = createRunReport({ dir, provider: 'codex-sdk', measureTokenPhases: true });
  batched.usageCheckpoint(null);
  batched.usageCheckpoint(tokens(10, 2), 'add_video_clip');
  batched.usageCheckpoint(tokens(10, 2), 'complete_edit');
  const unresolved = batched.finish({ outcome: 'completed', tokenUsage: tokens(40, 30, 5, 2) });
  assert.deepEqual(unresolved.tokenPhases.phases, { unattributed: { ...tokens(40, 30, 5, 2), uncachedInputTokens: 10 } });
  const summary = summarizeTokenPhases([line, split, unresolved, split]);
  assert.equal(summary.requests.length, 3);
  assert.equal(summary.phases.finding_footage.inputTokens, 80);
  assert.equal(Object.values(summary.phases).reduce((sum, usage) => sum + usage.inputTokens, 0), 360);
  // Past the cap the file keeps its newest half.
  fs.writeFileSync(path.join(dir, 'agent-runs.jsonl'), Array.from({ length: 30000 }, (_, i) => JSON.stringify({ i, pad: 'x'.repeat(60) })).join('\n') + '\n');
  createRunReport({ dir, provider: 'codex-sdk' }).finish({ outcome: 'failed' });
  const after = fs.readFileSync(path.join(dir, 'agent-runs.jsonl'), 'utf8').trim().split('\n');
  assert.ok(after.length < 16000 && JSON.parse(after[0]).i === 15000 && JSON.parse(after.at(-1)).provider === 'codex-sdk');
  // An unwritable folder never throws.
  const blocked = path.join(dir, 'file-not-dir'); fs.writeFileSync(blocked, '');
  assert.doesNotThrow(() => createRunReport({ dir: blocked, provider: 'codex-sdk' }).finish({ outcome: 'canceled' }));
  console.log('RUN REPORT OK (per-tool counts, completion failures, no text, cap, never throws)');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
