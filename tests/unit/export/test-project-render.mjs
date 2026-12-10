import assert from 'node:assert/strict';
import * as shared from '../../../shared/projectRender.mjs';
import * as store from '../../../src/state/store.js';
import { coverFrameTime, includeTimelineTail } from '../../../src/features/export/renderPlan.js';
import { pinOffsetAt } from '../../../src/features/timeline/track.js';
let checks=0;const check=(name,fn)=>{fn();checks++;console.log('PASS',name);};
for(const name of Object.keys(shared))check('store preserves the canonical '+name+' export',()=>assert.equal(store[name],shared[name]));
const project=()=>({...store.emptyProject(),videoClips:[{id:'a',in:0,out:4,speed:2},{id:'b',in:0,out:4,transition:{type:'fade',duration:3}}],overlayClips:[{id:'o',start:0,in:0,out:8,layer:1}],audioClips:[{id:'a0',start:0,in:0,out:8,layer:0},{id:'a1',start:0,in:0,out:8,layer:1}],textClips:[{id:'t',start:0,duration:20}],effectClips:[{id:'fx',start:0,duration:5}]});
check('export duration follows clamped main overlap rather than longer free tracks',()=>{const p=project();assert.equal(shared.exportDuration(p),5);assert.equal(store.projectDuration(p),20);assert.deepEqual(shared.videoLayout(p.videoClips).map(({start,end,trans})=>({start,end,trans})),[{start:0,end:2,trans:0},{start:1,end:5,trans:1}]);});
check('retained overlap and trailing gaps keep their exact clock',()=>{const p=project();p.videoClips[1].transition.timelineOverlap=1.5;p.videoClips.push(shared.newGap('tail',.25));assert.equal(shared.exportDuration(p),4.75);});
check('default rendering retains project identity without allocating a new model',()=>{const p=project();assert.equal(shared.renderable(p),p);});
check('disabled main pictures become equal-duration gaps with transitions retained',()=>{const p=project();p.videoClips[1].disabled=true;const before=structuredClone(p),render=shared.renderable(p);assert.deepEqual(p,before);assert.equal(render.videoClips[1].gap,true);assert.equal(render.videoClips[1].transition,p.videoClips[1].transition);assert.equal(shared.exportDuration(render),shared.exportDuration(p));});
check('hidden main preserves all overlaps while hidden free layers disappear',()=>{const p=project();p.layerState={'video:0':{hidden:true},'overlay:1':{hidden:true},'text:0':{hidden:true},'effect:0':{hidden:true},'audio:1':{hidden:true}};const out=shared.renderable(p);assert.ok(out.videoClips.every(c=>c.gap));assert.equal(shared.exportDuration(out),5);assert.deepEqual(out.overlayClips,[]);assert.deepEqual(out.textClips,[]);assert.deepEqual(out.effectClips,[]);assert.deepEqual(out.audioClips.map(c=>c.id),['a0']);});
check('solo and mute preserve pictures and filter only inaudible audio',()=>{const p=project();p.layerState={'audio:1':{solo:true},'overlay:1':{muted:true}};const out=shared.renderable(p);assert.ok(out.videoClips.every(c=>c.muted));assert.equal(out.overlayClips[0].muted,true);assert.deepEqual(out.audioClips.map(c=>c.id),['a1']);assert.equal(out.textClips[0],p.textClips[0]);});
check('muting main alone keeps main pictures and ordinary audio',()=>{const p=project();p.layerState={'video:0':{muted:true}};const out=shared.renderable(p);assert.ok(out.videoClips.every(c=>c.muted&&!c.gap));assert.equal(out.audioClips.length,2);});
check('per-clip audio mute is projected without layer flags or document mutation',()=>{const p=project();p.audioClips[0].muted=true;const before=structuredClone(p),r=shared.renderable(p);assert.deepEqual(r.audioClips.map(c=>c.id),['a1']);assert.deepEqual(p,before);assert.equal(r.videoClips,p.videoClips);assert.equal(r.audioClips[0],p.audioClips[1]);assert.equal(shared.exportDuration(r),shared.exportDuration(p));});
check('per-clip mute remains silent under solo and layer-state projection',()=>{const p=project();p.audioClips[1].muted=true;p.layerState={'audio:1':{solo:true}};assert.deepEqual(shared.renderable(p).audioClips,[]);});
check('a fade uses source handles without changing authored cut positions', () => {
  const p = project();
  p.media = [{ id: 'left', duration: 6, type: 'video' }, { id: 'right', duration: 6, type: 'video' }];
  p.videoClips = [
    { id: 'a', in: 0, out: 4, mediaId: 'left' },
    { id: 'b', in: 1, out: 5, mediaId: 'right', transition: { type: 'fade', duration: 2, placement: 'cut' } },
  ];
  const rendered = shared.renderable(p);
  assert.deepEqual(shared.videoLayout(p.videoClips).map(c => [c.start, c.end, c.trans]), [[0, 4, 0], [4, 8, 0]]);
  assert.deepEqual(shared.videoLayout(rendered.videoClips).map(c => [c.start, c.end, c.trans]), [[0, 5, 0], [3, 8, 2]]);
  assert.deepEqual(rendered.videoClips.map(c => [c.in, c.out]), [[0, 5], [0, 5]]);
  assert.equal(rendered.textClips, p.textClips);
  assert.equal(shared.renderable(rendered), rendered);
  const afterCut = store.cutRanges(p, [{ start: 1, end: 2 }]);
  assert.equal(afterCut.videoClips.at(-1).transition.placement, 'cut');
  assert.equal(shared.exportDuration(shared.renderable(afterCut)), 7);
  const afterRetime = store.retimeVideoClip({ ...p, overlayClips: [], textClips: [], audioClips: [], effectClips: [] }, 'a', 2).project;
  assert.equal(afterRetime.videoClips.at(-1).transition.placement, 'cut');
  assert.equal(shared.exportDuration(shared.renderable(afterRetime)), 6);
});
check('the optional tail extends only the export snapshot to the last visible clip', () => {
  const p = project();
  const rendered = shared.renderable(p);
  const extended = includeTimelineTail(rendered);
  assert.equal(shared.exportDuration(extended), 20);
  assert.equal(shared.exportDuration(p), 5);
  assert.equal(extended.videoClips.length, p.videoClips.length + 1);
  assert.equal(extended.videoClips.at(-1).gap, true);
  assert.equal(includeTimelineTail(extended), extended);
});
check('an editable bundle extends Main to the selected render end across custom tracks', () => {
  const p = { ...store.emptyProject(), videoClips: [shared.newGap('main', 1)],
    customTracks: [{ id: 'custom', kind: 'video' }], customClips: [{ id: 'export-tail', trackId: 'custom', start: 0, duration: 2 }],
    textClips: [{ id: 'title', start: 1, duration: 2 }, { id: 'off', start: 3, duration: 10, disabled: true }] };
  const bundle = includeTimelineTail(p, 3);
  assert.equal(shared.exportDuration(p), 2);
  assert.equal(shared.exportDuration(bundle), 3);
  assert.equal(bundle.videoClips.at(-1).out, 2);
  assert.notEqual(bundle.videoClips.at(-1).id, p.customClips[0].id);
  assert.equal(bundle.customClips, p.customClips);
  assert.equal(bundle.textClips, p.textClips);
  assert.equal(includeTimelineTail(bundle, 3), bundle);
});
check('visible particle effects can extend the optional tail on their own', () => {
  const rain = { id: 'rain', fx: 'fx_rain', start: 2, duration: 5 };
  const p = { ...store.emptyProject(), videoClips: [{ id: 'main', in: 0, out: 4 }], effectClips: [rain] };
  const rendered = shared.renderable(p);
  assert.equal(store.projectDuration(p), 7);
  assert.equal(shared.exportDuration(rendered), 4);
  assert.equal(shared.exportDuration(includeTimelineTail(rendered)), 7);
  for (const effect of [{ ...rain, disabled: true }, { ...rain, strength: 0 }, { ...rain, fx: 'grain' }]) {
    const edited = { ...p, effectClips: [effect] };
    assert.equal(store.projectDuration(edited), 4);
    const filtered = shared.renderable(edited);
    assert.equal(includeTimelineTail(filtered), filtered);
  }
  const hidden = { ...p, layerState: { 'effect:0': { hidden: true } } };
  assert.equal(store.projectDuration(hidden), 4);
  assert.equal(shared.exportDuration(includeTimelineTail(shared.renderable(hidden))), 4);
});
check('the incoming handle does not change a motion pin outside the fade', () => {
  const p = project();
  p.media = [{ id: 'm', duration: 8, type: 'video', width: p.width, height: p.height }];
  p.videoClips = [
    { id: 'a', in: 0, out: 4, mediaId: 'm' },
    { id: 'b', in: 1, out: 5, mediaId: 'm', pin: { to: 'tracked' },
      transition: { type: 'fade', duration: 2, placement: 'cut' } },
  ];
  p.overlayClips = [{ id: 'tracked', in: 0, out: 8, start: 0, mediaId: 'm',
    track: { points: [{ t: 0, x: 0, y: 0.5 }, { t: 8, x: 1, y: 0.5 }] } }];
  const rendered = shared.renderable(p);
  assert.equal(rendered.videoClips[1].renderHandles.before, 1);
  assert.deepEqual(pinOffsetAt(rendered, { track: 'video', clip: rendered.videoClips[1] }, 6),
    pinOffsetAt(p, { track: 'video', clip: p.videoClips[1] }, 6));
});
check('cover selection stays inside the video on the output frame grid', () => {
  assert.equal(coverFrameTime(4, 4, 24), 95 / 24);
  assert.equal(coverFrameTime(7, 4, 24), 95 / 24);
  assert.equal(coverFrameTime(3.71, 4, 24), 89 / 24);
  assert.equal(coverFrameTime(4.02, 4.02, 30), 120 / 30);
  assert.equal(coverFrameTime(0, 0.01, 24), 0);
});
console.log(JSON.stringify({ok:true,checks}));
