// Detach audio + link behaviour (Stage D): the ffmpeg extraction renders the clip's exact
// range to a cached audio file, and linked pairs stay in sync through the store — move,
// trim, split, speed and delete all propagate or unlink correctly.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { createRequire } from 'module';
import { LINK_FILE_SLACK, emptyProject, historyReducer, videoLayout } from "../../../src/state/store.js";

import { detachedAudioWindow, renderable } from '../../../shared/projectRender.mjs';
import { audioGain, sliceFades } from '../../../src/features/audio/fades.js';
const require = createRequire(import.meta.url);
const { detach } = require("../../../electron/media/detach.cjs");
const { ffmpegPath, probe } = require("../../../electron/media/ffmpeg.cjs");

const fails = [];
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) fails.push(msg); };
const run = (state, actions) => actions.reduce((s, a) => historyReducer(s, a), state);
const state = (p) => ({ past: [], present: p, future: [] });

// ---- Extraction: the clip's range [2, 5] of a 6 s tone file becomes a ~3 s audio file.
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fve-detach-'));
  const src = path.join(dir, 'clip.mp4');
  execFileSync(ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30:duration=6',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-shortest', '-pix_fmt', 'yuv420p', src]);
  const item = { path: src, duration: 6, hasAudio: true, type: 'video', channels: 1 };
  const out = await detach(item, { from: 2, to: 5, cacheDir: dir, ffmpegPath });
  ok(fs.existsSync(out) && out.endsWith('.wav'), 'extraction produced a wav file');
  const info = await probe(out);
  ok(info.type === 'audio' && Math.abs(info.duration - 3) < 0.15, `extracted duration ~3s (got ${info.duration})`);
  const channelRms = (file, at, channel) => {
    const samples = execFileSync(ffmpegPath, ['-v','error','-ss',String(at),'-i',file,'-t','1','-vn',
      '-af','pan=mono|c0=c'+channel,'-ar','48000','-f','f32le','-']);
    let power = 0;
    for (let i=0; i<samples.length; i+=4) power += samples.readFloatLE(i)**2;
    return Math.sqrt(power / (samples.length/4));
  };
  const originalLevel = channelRms(src,3,0);
  ok([0,1].every(channel => Math.abs(channelRms(out,1,channel)/originalLevel - 1) < .005),
    'both detached channels retain the mono source level');
  const again = await detach(item, { from: 2, to: 5, cacheDir: dir, ffmpegPath });
  ok(again === out, 'the same range is served from the cache');
  const other = await detach(item, { from: 0, to: 2, cacheDir: dir, ffmpegPath });
  ok(other !== out && fs.existsSync(other), 'a different range renders a different file');
  // A range that is not whole milliseconds renders at least the clip's length (it was rounded
  // down to 3.234 s before, and the pair check then refused the detach without a word).
  const odd = await probe(await detach(item, { from: 1, to: 4.2344, cacheDir: dir, ffmpegPath }));
  ok(odd.duration >= 3.2344 - 1e-6 && odd.duration < 3.2344 + 0.001, `a sub-millisecond range keeps its whole length (got ${odd.duration})`);
  // A sound stream that ends before the picture is padded with silence to the clip's length.
  const short = path.join(dir, 'short.mp4');
  execFileSync(ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=64x36:rate=30:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4.5', '-pix_fmt', 'yuv420p', short]);
  const padded = await probe(await detach({ path: short, duration: 6, hasAudio: true, type: 'video' }, { from: 2, to: 6, cacheDir: dir, ffmpegPath }));
  ok(padded.duration >= 4 - 1e-6 && padded.duration < 4.001, `an early-ending sound is padded to the clip's 4 s (got ${padded.duration})`);
  // The batch App's Detach builds from that file links (the window is the clip's whole length).
  const want = 3.2344, sOut = odd.duration < want - LINK_FILE_SLACK ? odd.duration : want;
  const p0 = { ...emptyProject(), media: [{ id: 'v', path: src, type: 'video', duration: 6, hasAudio: true }],
    videoClips: [{ id: 'c', mediaId: 'v', in: 1, out: 4.2344, speed: 1, volume: 1, muted: false, transition: null }] };
  const batch = { type: 'batch', actions: [{ type: 'addMedia', items: [{ id: 'd', path: '/c/d.wav', type: 'audio', duration: odd.duration, hasAudio: true, origin: 'detach' }] },
    { type: 'update', track: 'video', id: 'c', patch: { muted: true, linkId: 'L' } },
    { type: 'insertAudioClip', clip: { id: 's', mediaId: 'd', start: 0, in: 0, out: sOut, layer: 0, speed: 1, volume: 1, linkId: 'L', linkOff: 0, linkInOff: -1 } }] };
  const linked = historyReducer(state(p0), batch);
  ok(linked.present.audioClips.some((c) => c.id === 's' && c.linkId === 'L'), 'the detach batch for that range is accepted');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---- Link sync through the store. The pair as App's detach flow builds it:
// video v1 (in 1, out 5) muted + linkId L; audio a1 = extracted [1,5]: in 0, out 4,
// linkOff 0, linkInOff -1.
const media = [
  { id: 'm1', path: '/x/a.mp4', type: 'video', duration: 10, hasAudio: true },
  { id: 'm2', path: '/x/b.mp4', type: 'video', duration: 10, hasAudio: true },
  { id: 'w1', path: '/x/a (detached).wav', type: 'audio', duration: 4, hasAudio: true },
];
const pair = () => ({
  ...emptyProject(), followMain: false, media, // links are tested on their own, without the switch that moves every layer
  videoClips: [
    { id: 'v0', mediaId: 'm2', in: 0, out: 2, speed: 1, volume: 1, muted: false, filter: 'none', adjust: {}, effects: [], transition: null },
    { id: 'v1', mediaId: 'm1', in: 1, out: 5, speed: 1, volume: 1, muted: true, filter: 'none', adjust: {}, effects: [], transition: null, linkId: 'L' },
  ],
  audioClips: [{ id: 'a1', mediaId: 'w1', start: 2, in: 0, out: 4, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, linkId: 'L', linkOff: 0, linkInOff: -1 }],
});
const get = (p, list, id) => p[list].find((c) => c.id === id);

// Move: reorder v1 before v0 — its layout start goes 2 -> 0 and the audio follows.
{
  let s = run(state(pair()), [{ type: 'moveVideo', id: 'v1', toIndex: 0 }]);
  ok(videoLayout(s.present.videoClips).find((l) => l.clip.id === 'v1').start === 0, 'video moved to the front');
  ok(get(s.present, 'audioClips', 'a1').start === 0, 'linked audio followed the move');
}

// Trim the video's left edge (magnet off leaves a gap; the start moves): audio trims too.
{
  const p = pair();
  p.magnet = { ...p.magnet, video: false };
  let s = run(state(p), [{ type: 'trimClip', track: 'video', id: 'v1', edge: 'left', delta: 1 }]);
  const a = get(s.present, 'audioClips', 'a1');
  ok(Math.abs(a.start - 3) < 1e-9 && Math.abs(a.in - 1) < 1e-9 && Math.abs(a.out - 4) < 1e-9,
    `audio start/in followed the trim (start ${a.start}, in ${a.in})`);
}

// Trim the AUDIO's right edge: the picture follows (trim together, either direction).
{
  let s = run(state(pair()), [{ type: 'trimClip', track: 'audio', id: 'a1', edge: 'right', delta: 1 }]);
  const v = get(s.present, 'videoClips', 'v1');
  ok(Math.abs(v.out - 4) < 1e-9, `video out followed the audio trim (out ${v.out})`);
}

// Split the video at t=4: both halves split, left pair keeps L, right pair gets a new link.
{
  let s = run(state(pair()), [{ type: 'split', track: 'video', id: 'v1', t: 4, newId: 'v1r' }]);
  const p = s.present;
  const vr = get(p, 'videoClips', 'v1r');
  const auds = p.audioClips.filter((c) => c.linkId);
  ok(p.audioClips.length === 2, 'the audio was split with the video');
  ok(get(p, 'audioClips', 'a1').linkId === 'L' && get(p, 'videoClips', 'v1').linkId === 'L', 'left halves keep the link');
  ok(vr.linkId && vr.linkId !== 'L' && auds.some((c) => c.linkId === vr.linkId), 'right halves form their own linked pair');
  const ar = auds.find((c) => c.linkId === vr.linkId);
  ok(Math.abs(ar.start - 4) < 1e-9 && Math.abs((ar.in - vr.in) - (ar.linkInOff || 0)) < 1e-9,
    'right pair offsets are consistent');
}

// Speed: change the video to 2x — the audio takes the same speed and halved window span.
{
  let s = run(state(pair()), [{ type: 'update', track: 'video', id: 'v1', patch: { speed: 2 } }]);
  const a = get(s.present, 'audioClips', 'a1');
  ok(a.speed === 2 && Math.abs((a.out - a.in) / a.speed - 2) < 1e-9, 'audio speed and span follow the video');
}

// Delete the audio: the video survives, unlinked.
{
  let s = run(state(pair()), [{ type: 'delete', track: 'audio', id: 'a1' }]);
  const v = get(s.present, 'videoClips', 'v1');
  ok(v && !v.linkId, 'deleting one half unlinks the survivor');
}

// Unlink (App clears both sides): later moves no longer propagate.
{
  let s = run(state(pair()), [
    { type: 'updateMany', updates: [
      { track: 'video', id: 'v1', patch: { linkId: undefined, linkOff: undefined, linkInOff: undefined } },
      { track: 'audio', id: 'a1', patch: { linkId: undefined, linkOff: undefined, linkInOff: undefined } },
    ] },
    { type: 'moveVideo', id: 'v1', toIndex: 0 },
  ]);
  ok(get(s.present, 'audioClips', 'a1').start === 2, 'after unlink the audio stays put when the video moves');
}


// A cut-centered dissolve extends the sources on both sides of the authored cut.
// The cached WAV contains those handles; the editable pair keeps its ordinary
// length and only its first/last split piece can play the matching handle.
{
  const a = { id:'head', mediaId:'m1', in:1, out:3, speed:1 };
  const b = { id:'body', mediaId:'m1', in:1, out:3, speed:1, transition:{ type:'fade', duration:1, placement:'cut' } };
  const c = { ...b, id:'tail' };
  const p = { ...emptyProject(), media, videoClips:[a,b,c] };
  const w = detachedAudioWindow(p,'video',b);
  ok(w.from === .5 && w.to === 3.5 && w.fadeIn === 1 && w.fadeOut === 1, 'detach captures both source handles and transition ramps');
  const wav = { id:'detached', mediaId:'w1', start:2, in:.5, out:2.5, speed:1, linkId:'detach', linkOff:0, linkInOff:-.5,
    transitionFadeIn:1, transitionFadeInOffset:.5, transitionFadeOut:1, transitionFadeOutOffset:.5,
    detachedAudioHandles:{in:.5,out:2.5,fileEnd:3} };
  const linked = { ...p, videoClips:[a,{...b, muted:true, linkId:'detach'},c], audioClips:[wav] };
  const sound = renderable(linked).audioClips[0];
  ok(sound.start === 1.5 && sound.in === 0 && sound.out === 3 && audioGain(sound,.25,3) === .25 && audioGain(sound,2.75,3) === .25, 'both handle ramps play at the original timeline gain');
  const parts = run(state(linked),[{type:'split',track:'video',id:'body',t:3,newId:'next'}]);
  const pair = renderable(parts.present).audioClips;
  ok(pair.length === 2 && pair[0].start === 1.5 && pair[0].out === 1.5 && pair[1].start === 3 && pair[1].in === 1.5 && pair[1].out === 3,
    'splitting linked audio preserves just the two exterior handles without a gap or repeated audio');
  const editable = { ...linked, media: media.map(m => m.id === 'w1' ? { ...m, origin:'detach', duration:3 } : m) };
  const transition = value => ({ type:'update', track:'video', id:'body', patch:{transition:value} });
  const remove = transition(null);
  const cut = historyReducer(state(editable), remove), remaining = renderable(cut.present).audioClips[0];
  ok(remaining.start === 2 && remaining.in === .5 && remaining.out === 3 && !remaining.transitionFadeIn && remaining.transitionFadeOut === 1,
    'removing the incoming transition releases only its pre-roll and fade');
  const undo = historyReducer(cut, {type:'undo'}), redo = historyReducer(undo, {type:'redo'});
  ok(renderable(undo.present).audioClips[0].start === 1.5 && renderable(redo.present).audioClips[0].start === 2,
    'undo and redo restore the linked sound together with the transition');
  const shortened = historyReducer(state(editable), transition({...b.transition,duration:.4}));
  const shorter = renderable(shortened.present).audioClips[0];
  ok(Math.abs(shorter.start-1.8) < 1e-8 && Math.abs(shorter.in-.3) < 1e-8 && shorter.transitionFadeIn === .4 && shorter.out === 3,
    'shortening a dissolve reads only the required cached handle and retains the other transition');
  const restored = renderable(historyReducer(shortened,transition(b.transition)).present).audioClips[0];
  ok(restored.start === 1.5 && restored.in === 0 && restored.out === 3, 'lengthening a dissolve restores material available in the cached WAV');
  const free = { ...editable, audioClips:[{...wav,linkId:undefined}], videoClips:[a,b,c] };
  ok(renderable(historyReducer(state(free),remove).present).audioClips[0].start === 1.5,
    'after unlinking the WAV keeps its own envelope through picture transition changes');
  const external = { ...editable, media, audioClips:[{...wav}] };
  ok(historyReducer(state(external),remove).present.audioClips[0].transitionFadeIn === 1,
    'a separately recorded linked microphone retains its authored envelope');
  const locked = state({...editable,layerState:{'audio:0':{locked:true}}});
  ok(historyReducer(locked,remove) === locked, 'a locked detached sound blocks its coupled transition change');
  const allPre = {...wav, in:1, out:3, transitionFadeInOffset:1, detachedAudioHandles:{in:1,out:3,fileEnd:3}};
  const pre = { ...allPre, ...sliceFades(allPre,0,1,2), out:2 };
  const renderedPre = renderable({...p,audioClips:[pre]}).audioClips[0];
  ok(audioGain(renderedPre,.25,2) === .25, 'a split retains a fade that lies entirely in the pre-roll');
  const unlinked = {...linked, audioClips:[{...wav,linkId:undefined}], videoClips:[a,b,c]};
  ok(renderable(unlinked).audioClips[0].start === 1.5, 'unlinking the detached WAV keeps its existing audible lead-in');
  const moved = renderable({...unlinked,audioClips:[{...wav,start:.1}] }).audioClips[0];
  ok(moved.start === 0 && Math.abs(moved.in - .4) < 1e-9 && Math.abs(moved.transitionFadeInOffset - .4) < 1e-9, 'moving the WAV to the start clips its pre-roll at timeline zero and preserves the envelope');
}

console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
process.exit(fails.length ? 1 : 0);
