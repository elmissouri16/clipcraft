import assert from 'node:assert/strict';
import { FX_TRANSITIONS, fxTransition } from '../../../src/features/effects/catalog.js';
import { pixelPasses, clipHasPixelFx, drawOverlayPasses } from '../../../src/features/effects/apply.js';
import { runTransition } from '../../../src/features/effects/run.js';
import { clipCss } from '../../../src/features/effects/effects.js';
import { historyReducer, normalizeProject, videoLayout } from '../../../src/state/store.js';
const W=32,H=18;
const a=Uint8ClampedArray.from({length:W*H*4},(_,i)=>i%4===3?255:(i*17)%256);
const b=Uint8ClampedArray.from(a,(v,i)=>i%4===3?255:255-v);
for(const transition of FX_TRANSITIONS)for(const p of [0,1]){
 const out=new Uint8ClampedArray(a.length);runTransition(a,b,out,W,H,p,transition.expr);
 assert.deepEqual(out,p?b:a,transition.id+' endpoint '+p);
}
const dissolve=new Uint8ClampedArray(a.length);runTransition(a,b,dissolve,W,H,.5,fxTransition('dissolve').expr);
let fromA=0,fromB=0;
for(let i=0;i<dissolve.length;i+=4){const isA=dissolve[i]===a[i],isB=dissolve[i]===b[i];assert.ok(isA||isB,'Dissolve reveals pixels rather than averaging them');if(isA)fromA++;if(isB)fromB++;}
assert.ok(fromA>W*H*.2&&fromB>W*H*.2,'Dissolve contains both sources');
for(const fx of ['grain','pixel','blur','vignette','mirror','flipv'])for(const strength of [0,.5,1]){
 const c={id:'v',in:0,out:2,effects:[fx],fxStrength:{[fx]:strength}},p={effectClips:[]};
 const clip=pixelPasses(p,c,0,.5),track=pixelPasses({effectClips:[{fx,start:0,duration:2,strength}]},{...c,effects:[]},0,.5);
 assert.deepEqual(clip,track,fx+' shares clip/track rendering at '+strength);
 assert.equal(clipHasPixelFx(p,c,0,2),strength!==0);
 assert.equal(clipCss(c),'','shared classic effect is not duplicated by CSS');
}
console.log('Every transition endpoint is exact; classic effect strengths share clip/track rendering');

const incoming = { id: 'incoming', in: 1, out: 5, effects: ['fx_glowpulse'] };
const withHandles = { ...incoming, in: 0, out: 5.5, renderHandles: { before: 1, after: 0.5 } };
const look = { effectClips: [{ fx: 'grain', start: 1.25, duration: 4 }] };
const times = (clip, localTime) => pixelPasses(look, clip, 0, localTime).map(pass => pass.T);
assert.deepEqual(times(withHandles, 2.5), [1.5, 1.25], 'the clip uses its authored time while the Effects track stays on timeline time');
assert.deepEqual(times(withHandles, 0.5), [0], 'the preroll holds the start of the effect');
assert.deepEqual(times(withHandles, 5.125), [4, 3.875], 'the postroll holds the end of the effect');
assert.deepEqual(times({ ...withHandles, frozenEffectTime: 2 }, 2.5), [2, 1.25], 'a frozen effect keeps its sampled time');

const rain = (clip, time) => {
  const points = [];
  const ctx = { save() {}, restore() {}, beginPath() {}, stroke() {}, lineTo() {},
    moveTo(x, y) { points.push([x, y]); } };
  drawOverlayPasses(ctx, { videoClips: [{ ...clip, effects: ['fx_rain'] }] }, time, W, H);
  return points;
};
const authoredRain = rain(incoming, 1.5);
assert.ok(authoredRain.length > 0);
assert.deepEqual(rain(withHandles, 2.5), authoredRain, 'particle overlays use the same clock as the clip shader');

// Repeated cuts keep phase, even when the source plays at a different speed.
for (const [track, list] of [['video', 'videoClips'], ['overlay', 'overlayClips'], ['effect', 'effectClips']]) {
  const clip = track === 'effect'
    ? { id: 'fx', fx: 'fx_glowpulse', start: 0, duration: 2 }
    : { id: 'fx', mediaId: 'clip', in: 1, out: 5, speed: 2, ...(track === 'overlay' ? { start: 0 } : {}), effects: ['fx_glowpulse'] };
  const p = normalizeProject({ media: [{ id: 'clip', duration: 6, type: 'video' }], [list]: [clip] });
  const first = historyReducer({ past: [], present: p, future: [] }, { type: 'split', track, id: 'fx', t: 0.5, newId: 'part' });
  const second = historyReducer(first, { type: 'split', track, id: 'part', t: 1, newId: 'tail' });
  const reopened = normalizeProject(JSON.parse(JSON.stringify(second.present)));
  const tail = reopened[list].find(c => c.id === 'tail');
  assert.equal(tail.effectTimeOffset, 1);
  const pass = track === 'effect' ? pixelPasses(reopened, { in: 0, out: 2 }, 0, 1.5)
    : pixelPasses(reopened, tail, track === 'video' ? videoLayout(reopened.videoClips).at(-1).start : tail.start, 0.5);
  assert.equal(pass[0].T, 1.5, track + ' keeps the pre-cut effect phase');
}
