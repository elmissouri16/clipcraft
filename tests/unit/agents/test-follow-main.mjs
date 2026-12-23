// Agent edits of the Main track keep captions, titles, overlays and music with their pictures
// (followMain in src/state/store.js), report what moved, and are no longer refused on captioned videos.
// Usage: node tests/unit/agents/test-follow-main.mjs
import assert from 'node:assert/strict';
import { emptyProject, historyReducer, videoLayout, exportDuration, clipLen } from '../../../src/state/store.js';
import { createToolRunner } from '../../../src/features/agent/tools.js';
import { validateAgentProject } from '../../../src/features/agent/validation.js';
import { projectRevision } from '../../../src/features/agent/context.js';

const cue = (id, start, duration, text) => ({ id, start, duration, text, caption: true, layer: 0,
  words: text.split(' ').map((word, i, all) => ({ text: word, start: i * duration / all.length, end: (i + 1) * duration / all.length })) });
function editor(extra = {}) {
  const base = emptyProject();
  const project = { ...base, fps: 30,
    media: [{ id: 'm1', name: 'cam.mp4', path: '/a', type: 'video', duration: 60, width: 1920, height: 1080, hasAudio: true },
      { id: 'm2', name: 'b.mp4', path: '/b', type: 'video', duration: 60, width: 1920, height: 1080, hasAudio: true },
      { id: 'mus', name: 'song.mp3', path: '/c', type: 'audio', duration: 120, hasAudio: true }],
    videoClips: [{ id: 'v1', mediaId: 'm1', in: 0, out: 10 }, { id: 'v2', mediaId: 'm1', in: 10, out: 20 }, { id: 'v3', mediaId: 'm2', in: 0, out: 10 }],
    textClips: [cue('c1', 2, 2, 'one'), cue('c2', 12, 2, 'two'), cue('c3', 22, 7, 'three four')], ...extra };
  let state = historyReducer({ past: [], present: project, future: [] }, { type: 'load', project });
  const dispatch = (action) => { state = historyReducer(state, action); };
  const runner = createToolRunner({ getProject: () => state.present, dispatch, settle: async () => {}, api: {} });
  return { get p() { return state.present; }, dispatch, run: (name, args) => runner.run(name, args),
    text: (id) => state.present.textClips.find((c) => c.id === id), undo: () => dispatch({ type: 'undo' }) };
}
const at = (e, id) => e.text(id) && Math.round(e.text(id).start * 1000) / 1000;

{ // deleting the first shot of a fully captioned video
  const e = editor(), r = await e.run('delete_clip', { clip_id: 'v1' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(at(e, 'c1'), undefined, 'the caption of the deleted shot goes with it');
  assert.deepEqual([at(e, 'c2'), at(e, 'c3')], [2, 12], 'later captions stay on their words');
  assert.deepEqual([r.followed_main.moved, r.followed_main.removed_clip_ids], [2, ['c1']], 'the result says what followed');
  assert.ok(validateAgentProject(e.p).ok);
}
{ // trims: right edge, left edge, and a cue cut in half
  const e = editor(), r = await e.run('trim_clip', { clip_id: 'v1', start_sec: 0, end_sec: 5 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([at(e, 'c1'), at(e, 'c2'), at(e, 'c3')], [2, 7, 17]);
  const l = editor(); assert.equal((await l.run('trim_clip', { clip_id: 'v1', start_sec: 4 })).ok, true);
  assert.equal(at(l, 'c1'), undefined, 'a caption spoken before the new start is gone');
  assert.deepEqual([at(l, 'c2'), at(l, 'c3')], [8, 18]);
  const h = editor(); assert.equal((await h.run('trim_clip', { clip_id: 'v3', end_sec: 25.5 })).ok, true);
  assert.equal(h.text('c3').text, 'three', 'a half-cut caption keeps only the words still heard');
  assert.ok(Math.abs(h.text('c3').duration - 3.5) < 1e-6 && validateAgentProject(h.p).ok);
}
{ // reordering, inserting, duplicating
  const e = editor(); assert.equal((await e.run('move_clip', { clip_id: 'v3', to_index: 0 })).ok, true);
  assert.deepEqual([at(e, 'c3'), at(e, 'c1'), at(e, 'c2')], [2, 12, 22]);
  const i = editor(); assert.equal((await i.run('add_media', { media_id: 'm2', as: 'main', main_index: 0, source_in_sec: 20, source_out_sec: 25 })).ok, true);
  assert.deepEqual([at(i, 'c1'), at(i, 'c2'), at(i, 'c3')], [7, 17, 27]);
  const d = editor(); assert.equal((await d.run('clip_tools', { clip_id: 'v1', action: 'duplicate' })).ok, true);
  assert.deepEqual([at(d, 'c1'), at(d, 'c2'), at(d, 'c3')], [2, 22, 32]);
  const o = editor(); assert.equal((await o.run('clip_tools', { clip_id: 'v1', action: 'to_overlay', start_sec: 0 })).ok, true);
  assert.deepEqual([at(o, 'c1'), at(o, 'c2'), at(o, 'c3')], [2, 2, 12], 'captions of a lifted shot stay with it');
}
{ // a music bed over the whole video, a title and an overlay in the deleted shot
  const e = editor({ audioClips: [{ id: 'bed', mediaId: 'mus', start: 0, in: 0, out: 30 }],
    textClips: [cue('c2', 12, 2, 'two'), { id: 'title', start: 1, duration: 2, text: 'Intro', layer: 0 }],
    overlayClips: [{ id: 'late', mediaId: 'm2', start: 22, in: 30, out: 33, layer: 0 }] });
  const r = await e.run('delete_clip', { clip_id: 'v1' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const bed = e.p.audioClips.find((c) => c.id === 'bed');
  assert.deepEqual([bed.start, clipLen(bed), exportDuration(e.p)], [0, 20, 20], 'the music bed ends with the shorter video');
  assert.equal(e.p.overlayClips[0].start, 12);
  assert.deepEqual([r.followed_main.shortened_clip_ids, r.followed_main.check_clip_ids], [['bed'], ['title']], 'a title of the deleted shot is reported, not silently dropped');
  const last = editor({ overlayClips: [{ id: 'late', mediaId: 'm2', start: 22, in: 30, out: 33, layer: 0 }] });
  const gone = await last.run('delete_clip', { clip_id: 'v3' });
  assert.equal(gone.ok, true, JSON.stringify(gone));
  assert.deepEqual(gone.followed_main.removed_clip_ids.sort(), ['c3', 'late'], 'content of a deleted last shot goes with it');
}
{ // one Undo step, locked layers stay, and manual edits keep the Ripple switch
  const e = editor(), before = e.p; await e.run('delete_clip', { clip_id: 'v1' }); e.undo();
  assert.deepEqual(e.p.textClips, before.textClips);
  const m = editor({ followMain: false }); m.dispatch({ type: 'delete', track: 'video', id: 'v1' });
  assert.deepEqual([at(m, 'c1'), at(m, 'c2')], [2, 12], 'with the project switch off, a manual delete follows the layer’s own setting');
  const step = editor(); const r = await step.run('edit_timeline', { expected_revision: projectRevision(step.p), dry_run: false, steps: [{ tool: 'delete_clip', args: { clip_id: 'v1' } }, { tool: 'delete_clip', args: { clip_id: 'v3' } }] });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 600));
  assert.deepEqual([at(step, 'c2'), step.p.textClips.length], [2, 1], 'a batch follows step by step');
  assert.equal(videoLayout(step.p.videoClips).at(-1).end, 10);
}
{ // unmute restores a clip silenced with volume 0
  const e = editor(); await e.run('set_volume', { clip_id: 'v1', volume: 0 });
  const r = await e.run('clip_tools', { clip_id: 'v1', action: 'unmute' });
  assert.deepEqual([r.ok, e.p.videoClips[0].volume, !!e.p.videoClips[0].muted], [true, 1, false]);
}
console.log('agent Main edits: captions, titles, overlays and music follow their pictures');
