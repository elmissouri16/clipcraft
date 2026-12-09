const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { clipLen, videoLayout } = require('../../shared/projectRender.mjs');
const { scene3dReviewFrames } = require('../../shared/scene3d.mjs');
const { planFrames } = require('../agents/agentFrames.cjs');
const { renderGraphicStills } = require('./render.cjs');

function draftRange(project, job, request) {
  const overlay = project.overlayClips?.find(clip => clip.id === request.clip_id);
  const video = videoLayout(project.videoClips).find(row => row.clip.id === request.clip_id);
  const clip = overlay || video?.clip;
  if (request.clip_id && !clip) throw Error('Choose a 3D graphic that is still on the timeline.');
  const start = overlay?.start ?? video?.start ?? request.start_sec ?? 0;
  if (!Number.isFinite(start) || start < 0 || start > 86400) throw Error('Choose a valid timeline start for the 3D draft.');
  const until = job.frames / job.fps;
  const end = clip && !request.resize ? Math.min(clip.out, until) : until;
  const from = clip?.in ?? 0;
  const first = Math.ceil(from * job.fps - 1e-7), last = Math.ceil(end * job.fps - 1e-7) - 1;
  if (last < first) throw Error('The 3D draft ends before the current trim point.');
  const chosen = scene3dReviewFrames(job.inputs.scene, job.frames, job.fps, request.sample_times_sec);
  const frames = request.sample_times_sec ? chosen : [...new Set([first,
    Math.max(first, Math.min(last, chosen[1] ?? Math.round((first + last) / 2))), last])];
  if (frames.some(frame => frame < first || frame > last)) throw Error('Sample times are in 3D source seconds and must be inside the visible clip.');
  return { clip, start, end, frames, overlay: !!overlay };
}

function composeDraft(project, range, media) {
  const { clip, start, end, overlay } = range;
  const draft = { id: randomUUID(), start, in: 0, speed: 1, ...clip, mediaId: media.id, out: end, graphicDraft: undefined };
  return {
    ...project, media: [...project.media, media],
    videoClips: project.videoClips.map(row => row.id === clip?.id && !overlay ? draft : row),
    overlayClips: clip ? (project.overlayClips || []).map(row => row.id === clip.id ? draft : row)
      : [...(project.overlayClips || []), draft],
  };
}

function framing(bounds, subjects) {
  return (bounds || []).filter(b => subjects.has(b.id)).flatMap(b => {
    const hidden = b.empty || !Number.isFinite(b.x0) || b.x1 <= 0 || b.x0 >= 1 || b.y1 <= 0 || b.y0 >= 1;
    if (hidden) return [{ object_id: b.id, issue: 'out_of_frame' }];
    if (b.behind || b.x0 < -.025 || b.x1 > 1.025 || b.y0 < -.025 || b.y1 > 1.025) return [{ object_id: b.id, issue: 'may_be_cropped' }];
    if ((b.x1 - b.x0) * (b.y1 - b.y0) < .004) return [{ object_id: b.id, issue: 'small_in_frame' }];
    return [];
  });
}

async function reviewScene3d({ job, request, project, root, capture, signal }) {
  if (!Array.isArray(project?.media) || !Array.isArray(project?.videoClips)) throw Error('A 3D draft needs the current project.');
  const range = draftRange(project, job, request);
  const visible = job.inputs.scene.objects.filter(obj => obj.visible);
  const candidates = visible.filter(obj => obj.body === 'dynamic' || obj.shape === 'model');
  const ids = request.subject_ids ?? (candidates.length ? candidates : visible).map(obj => obj.id).slice(0, 8);
  if (!Array.isArray(ids) || ids.length > 8 || ids.some(id => !visible.some(obj => obj.id === id))) {
    throw Error('Choose at most eight distinct, visible scene object IDs to check.');
  }
  const subjects = new Set(ids);
  if (subjects.size !== ids.length) throw Error('Choose distinct 3D subject IDs.');
  // Capture the application's actual timeline composition using disposable stills. The project
  // snapshot is isolated, so no generated media, timeline edits or undo entries are committed.
  const images = await renderGraphicStills(job, range.frames, signal, 768, true);
  const folder = await fs.mkdtemp(path.join(root, 'scene-review-'));
  try {
    const scale = Math.min(1, 768 / Math.max(job.width, job.height));
    const width = Math.max(1, Math.round(job.width * scale)), height = Math.max(1, Math.round(job.height * scale));
    const samples = [];
    for (const [index, frame] of range.frames.entries()) {
      signal?.throwIfAborted();
      const item = { id: randomUUID(), type: 'image', name: '3D draft', path: path.join(folder, `${index}.png`), width, height };
      await fs.writeFile(item.path, images[index].png);
      const composed = composeDraft(project, range, item);
      const time = frame / job.fps;
      const at = range.start + (time - (range.clip?.in ?? 0)) / (range.clip?.speed || 1);
      const [plan] = await planFrames(composed, 'timeline', undefined, [at]);
      const bytes = await capture({ ...plan, width, height, strict: true }, signal);
      samples.push({ bytes, time, at, width, height, warnings: framing(images[index].bounds, subjects) });
    }
    return samples;
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
}

module.exports = { reviewScene3d };
