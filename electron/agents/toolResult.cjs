// The one way an editor tool call reaches an agent (docs/design/external-agent-mcp.md): checked
// against the declared schema, run in the renderer, counted in the run report, and returned as JSON
// text plus labelled JPEG frames. Native agents (agent:runNative) and external MCP agents use it.
const { readImages } = require('./agentImages.cjs');

// A contact sheet replaces its cells as the one image sent for overview checks.
const SHEET_TOOLS = ['inspect_frames', 'get_storyboard', 'review_section', 'review_chapter_join', 'review_video_moment', 'propose_chapter_rough_cuts', 'preview_beat_revision', 'export_video', 'complete_edit', 'analyze_reference', 'add_graphic', 'edit_graphic', 'preview_3d_graphic', 'add_3d_graphic', 'edit_3d_graphic'];
function frameIds(name, result) {
  if (name === 'complete_edit' && result.review_images?.length) return result.review_images.map(image => image.id);
  if (SHEET_TOOLS.includes(name)) return result.sheet_ids?.length ? result.sheet_ids : result.sheet_id ? [result.sheet_id] : result.frames?.map((frame) => frame.id);
  return result.host_frames?.map((frame) => frame.id);
}

function compactVisionResult(tool, result) {
  if (!['inspect_frames', 'propose_chapter_rough_cuts', 'review_section'].includes(tool) || !result.frames?.length) return result;
  // Keep evidence handles, exact times, measurements and drawing dimensions.
  // The host has already checked the private frame metadata. The image label
  // still travels alongside the JPEG as a separate content block.
  const frames = result.frames.map(({ image_hash, fingerprint, revision, label, variant_title, ...frame }) => frame);
  const compact = { ...result, frames };
  if (result.sheet_cells) compact.sheet_cells = result.sheet_cells.map(({ cell, id }) => ({ cell, id }));
  return compact;
}

// opts: { tools, aliases (wire name -> ClipCraft name), validateToolCall, report, invoke(name, args) -> result,
// agentFrames, ownerId (frame owner: the renderer's webContents id), requestId(), provider, model, checkAbort() }
function createToolCaller({ tools, aliases, validateToolCall, report, invoke, agentFrames, ownerId, requestId, provider, model, compactVision = false, checkAbort = () => {} }) {
  return async (name, args) => {
    const error = validateToolCall({ name, args }, tools);
    if (error) { report?.call(aliases.get(name) || name, true); return { isError: true, content: [{ type: 'text', text: error }] }; }
    const tool = aliases.get(name) || name;
    const result = await invoke(tool, args);
    report?.call(tool, !!result?.error);
    checkAbort();
    const ids = frameIds(tool, result) || [];
    const images = agentFrames.images(ownerId, ids);
    const content = [{ type: 'text', text: JSON.stringify(compactVision ? compactVisionResult(tool, result) : result) }];
    for (const image of readImages(images)) content.push({ type: 'text', text: image.label }, { type: 'image', mimeType: 'image/jpeg', data: image.data });
    agentFrames.markPresented(ownerId, ids, typeof requestId === 'function' ? requestId() : requestId, provider, model);
    return { isError: !!result.error, content };
  };
}

module.exports = { createToolCaller, frameIds };
