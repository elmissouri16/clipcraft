// One line per native agent request in <userData>/logs/agent-runs.jsonl, so agents are compared on
// numbers (docs/design/agent-adapters.md): provider, model, web research, tool calls and failures
// per tool, completion check failures, duration, tokens and outcome. Counts only: no prompt, tool
// arguments or error text (they can quote the user's project).
const fs = require('node:fs');
const path = require('node:path');

const MAX_BYTES = 2 * 1024 * 1024;
const TOKEN_FIELDS = ['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningOutputTokens'];
const BUILD_TOOLS = new Set(['propose_chapter_rough_cuts', 'apply_chapter_rough_cut', 'preview_beat_revision', 'apply_beat_revision',
  'add_video_clip', 'add_media', 'add_stock', 'add_scene', 'cut_range', 'keep_ranges', 'trim_clip', 'split_at', 'delete_clip',
  'move_clip', 'clip_tools', 'remove_silences', 'remove_retakes', 'remove_fillers', 'add_text', 'add_captions', 'add_graphic']);
const VERIFY_TOOLS = new Set(['review_section', 'review_chapter_join', 'critique_edit', 'complete_edit', 'export_video']);

function subtractUsage(end, start) {
  const delta = Object.fromEntries(TOKEN_FIELDS.map(key => [key, (end[key] ?? 0) - (start[key] ?? 0)]));
  return { ...delta, uncachedInputTokens: delta.inputTokens - delta.cachedInputTokens };
}

function phaseUsage(total, baseline, build, verify) {
  const cut = build?.usage && subtractUsage(build.usage, baseline);
  const checked = verify?.usage && subtractUsage(verify.usage, baseline);
  const milestones = { build: build?.tool ?? null, verify: verify?.tool ?? null };
  const all = subtractUsage(total, {});
  if (!cut || !checked || cut.inputTokens <= 0 || cut.inputTokens >= checked.inputTokens || checked.inputTokens >= all.inputTokens) {
    return { milestones, phases: { unattributed: all } };
  }
  const phases = { finding_footage: cut, building_cut: subtractUsage(checked, cut), verifying_edit: subtractUsage(all, checked) };
  return { milestones, phases: Object.values(phases).some(counts => Object.values(counts).some(value => value < 0))
    ? { unattributed: all } : phases };
}

function summarizeTokenPhases(reports) {
  const requests = reports.flatMap(report => report.tokenPhases ? [report.tokenPhases] : []);
  if (!requests.length) return null;
  const phases = {};
  for (const request of requests) for (const [phase, usage] of Object.entries(request.phases)) {
    phases[phase] ||= subtractUsage({}, {});
    for (const key of Object.keys(phases[phase])) phases[phase][key] += usage[key];
  }
  return { phases, requests };
}

function createRunReport({ dir, provider, model, webResearch, subagents = false, subagentConcurrency, measureTokenPhases = false, now = Date.now }) {
  const started = now(), tools = {};
  const analysis = { batches: 0, assigned: 0, completed: 0, failed: 0, canceled: 0, visualOnlyBatches: 0, missingSpeechTasks: 0 };
  let calls = 0, failed = 0;
  let baseline = {}, build, verify;
  return {
    call(name, isError) {
      calls++; if (isError) failed++;
      const t = tools[name] || (tools[name] = { calls: 0, failed: 0 });
      t.calls++; if (isError) t.failed++;
    },
    analysis(tasks, mode, speech) {
      analysis.batches++;analysis.assigned += tasks.length;
      for (const task of tasks) if (['completed', 'failed', 'canceled'].includes(task.status)) analysis[task.status]++;
      if (mode === 'visual_only') analysis.visualOnlyBatches++;
      analysis.missingSpeechTasks += speech.filter(s => !['complete', 'no_audio'].includes(s.status)).length;
    },
    // Use the provider's most recent cumulative report immediately before each milestone tool runs.
    usageCheckpoint(usage, tool, args) {
      if (!tool) baseline = usage || {};
      else if (!build && BUILD_TOOLS.has(tool) && !args?.dry_run) build = { tool, usage };
      else if (build && !verify && VERIFY_TOOLS.has(tool)) verify = { tool, usage };
    },
    // outcome: 'completed' | 'failed' | 'canceled'
    finish({ outcome, tokenUsage } = {}) {
      const line = { at: new Date(started).toISOString(), provider, model: model || '', webResearch: !!webResearch, subagents: !!subagents,
        ...(Number.isInteger(subagentConcurrency) ? { subagentConcurrency } : {}), analysis, outcome,
        durationSec: Math.round((now() - started) / 100) / 10, calls, failed, completeEditFailed: tools.complete_edit?.failed || 0, tools,
        ...(tokenUsage ? { tokenUsage, ...(measureTokenPhases ? { tokenPhases: phaseUsage(tokenUsage, baseline, build, verify) } : {}) } : {}) };
      try {
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, 'agent-runs.jsonl');
        // Keep the newest half when the file grows past its cap.
        if (fs.existsSync(file) && fs.statSync(file).size > MAX_BYTES) {
          const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
          fs.writeFileSync(file, lines.slice(Math.floor(lines.length / 2)).join('\n') + '\n');
        }
        fs.appendFileSync(file, JSON.stringify(line) + '\n');
      } catch { /* A report must never fail a request. */ }
      return line;
    },
  };
}

module.exports = { createRunReport, summarizeTokenPhases };
