// The editor's own editing tools for extensions (context.editor.tools). These are the tools CraftAI
// and outside MCP agents use (src/features/agent/tools.js), run by the same validating runner: every
// write is simulated against the reducer first and refused if it would break the timeline.
// One run() is one edit: it opens an agent edit, runs its calls in order and closes it, so the user
// undoes the whole batch in one step. With atomic (the default) a failing call rolls the batch back.
import { externalTools, PROJECT_TOOLS } from '../agent/externalHost.js';
import { createToolRunner } from '../agent/tools.js';
import { makeAgentCtx } from '../agent/agentCtx.js';
import { validateToolCall } from '../../../shared/toolArguments.mjs';
import { sameDoc } from '../../state/projectFile.js';

// Not offered: project management, the agent's own bookkeeping, running other extensions (an
// extension composes those through commands and services), nested batches (run already supplies
// atomic edits and a per-run call limit), and Undo (a batch is its own Undo step).
const EXCLUDED = new Set([...PROJECT_TOOLS.map((tool) => tool.name), 'edit_timeline', 'complete_edit', 'load_tools', 'recall_context',
  'delegate_video_analysis', 'list_plugin_commands', 'run_plugin_command', 'undo', 'get_edit_plan', 'approve_edit_plan', 'update_chapter_checkpoint', 'propose_chapter_rough_cuts',
  'choose_chapter_rough_cut', 'apply_chapter_rough_cut', 'record_rough_cut_payoff', 'preview_beat_revision', 'apply_beat_revision', 'review_chapter_join']);
const EXTERNAL_WRITES = new Set(['export_subtitles', 'export_video', 'export_project_folder',
  'add_sound', 'add_stock', 'add_voiceover', 'add_narration', 'generate_image']);
export const EDITOR_TOOL_LIMITS = { calls: 64, resultBytes: 512 * 1024 };
const BUSY = 'The editor is busy with another edit (CraftAI, an outside agent or a drag). Retry in a moment.';

// app(): { screen(), project(), loadVersion(), dispatch, settle, pilotApp, craftBusy() } (App.jsx).
export function createExtensionEditorTools(app) {
  let queue = Promise.resolve();
  const declarations = () => externalTools('').tools.filter((tool) => !EXCLUDED.has(tool.name) && !tool.name.startsWith('mcp_'));
  const list = () => declarations().map(({ name, description, parameters }) => ({ name, description, parameters }));

  async function execute(input, check, extensionId, canWrite) {
    const host = app();
    if (!input || typeof input !== 'object' || !Array.isArray(input.calls) || !input.calls.length || input.calls.length > EDITOR_TOOL_LIMITS.calls) throw new Error(`Run 1 to ${EDITOR_TOOL_LIMITS.calls} editor tool calls at a time.`);
    const tools = declarations(), atomic = input.atomic !== false;
    const calls = Array.from(input.calls, (call, index) => {
      if (!call || typeof call !== 'object' || typeof call.name !== 'string' || (call.args !== undefined && (!call.args || typeof call.args !== 'object' || Array.isArray(call.args)))) return { error: `Editor tool call ${index + 1} needs a name and an args object.` };
      if (!tools.some((tool) => tool.name === call.name)) return { error: `Unknown editor tool "${call.name}". Use editor.tools.list() for the available tools.` };
      if (atomic && EXTERNAL_WRITES.has(call.name)) return { error: `${call.name} (call ${index + 1}) writes outside the timeline. Run it with {atomic: false}.` };
      const args = call.args || {}, error = validateToolCall({ name: call.name, args }, tools);
      return { name: call.name, args, error: error ? `${call.name} (call ${index + 1}): ${error}` : undefined };
    });
    const invalid = atomic && calls.find(call => call.error);
    if (invalid) throw new Error(invalid.error);
    if (host.screen() !== 'editor') throw new Error('No project is open.');
    if (host.craftBusy() || host.pilotApp.getAgentEdit?.()) throw new Error(BUSY);
    await check?.();
    const token = crypto.randomUUID(), before = host.project(), loadVersion = host.loadVersion();
    // The run's steps are the calling extension's edits in history and project events.
    host.dispatch({ type: 'beginAgentEdit', token, atomic, ...(typeof extensionId === 'string' && extensionId ? { source: { kind: 'extension', extensionId } } : {}) });
    await host.settle();
    if (host.pilotApp.getAgentEdit?.()?.token !== token) throw new Error(BUSY);
    let stopped = false, revoked = false, failure = null;
    const isCurrent = () => app().screen() === 'editor' && app().project().id === before.id && app().loadVersion() === loadVersion;
    const ctx = makeAgentCtx({ app: host.pilotApp, provider: '', getProject: () => app().project(), dispatch: host.dispatch, settle: host.settle, requestId: token, isCurrent, isStopped: () => stopped });
    const checkActive = async () => {
      try { await check?.(); }
      catch (error) { revoked = true; throw error; }
    };
    const authorizeWrite = () => {
      if (canWrite && !canWrite()) {
        revoked = true;
        throw new Error('Extension callback or job stopped');
      }
    };
    const runner = createToolRunner({ ...ctx, projectEditorial: false, requestId: token, isCanceled: () => stopped || revoked || !isCurrent(),
      ...(check ? { checkActive } : {}), authorizeWrite });
    const results = [];
    let completed = false;
    try {
      for (const [index, call] of calls.entries()) {
        let result;
        try { await checkActive(); result = call.error ? { error: call.error } : await runner.run(call.name, call.args); await host.settle(); }
        catch (error) { result = { error: error.message }; }
        if (!result || typeof result !== 'object') result = { error: 'The tool returned no result.' };
        if (JSON.stringify(result).length > EDITOR_TOOL_LIMITS.resultBytes) result = { error: 'The tool result is too large to return to an extension.' };
        results.push(result);
        // A user edit during the batch ends the agent edit: stop there and say so.
        if (!ctx.editActive()) { failure = { index, name: call.name, error: 'The project was changed by the user during this edit.', interrupted: true }; break; }
        if (result.error && (atomic || revoked)) { failure = { index, name: call.name, error: result.error }; break; }
      }
      if (atomic && !failure) { await checkActive(); authorizeWrite(); }
      completed = !failure;
    } finally {
      stopped = true;
      app().dispatch({ type: atomic && !completed ? 'abortAgentEdit' : 'endAgentEdit', token });
      await app().settle();
    }
    if (failure) throw new Error(`Editor tool ${failure.name} (call ${failure.index + 1}) failed: ${failure.error}${atomic && !failure.interrupted ? ' Nothing from this run was kept.' : ''}`);
    return { results, changed: isCurrent() && !sameDoc(before, app().project()) };
  }

  return {
    list,
    // One run at a time: edit boundaries never interleave.
    run(input, check, extensionId, canWrite) { const task = queue.then(() => execute(input, check, extensionId, canWrite)); queue = task.catch(() => {}); return task; },
  };
}
