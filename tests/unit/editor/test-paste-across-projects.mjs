// The clip clipboard outlives a project load. A clip copied in one project and pasted into another
// brings its media item: the target's own item for the same file is used, or the item is added; a
// clip whose media cannot be resolved is not pasted (the timeline would show a block the export
// drops, shifting the main track). Usage: node tests/unit/editor/test-paste-across-projects.mjs
import assert from 'node:assert/strict';
import { emptyProject, historyReducer, videoLayout } from '../../../src/state/store.js';

const vid = (id, path, duration = 10) => ({ id, name: id, path, type: 'video', duration, width: 1280, height: 720, hasAudio: true, fps: 30 });
const A = { ...emptyProject(), id: 'A', media: [vid('mA', '/footage/a.mp4', 30)], videoClips: [{ id: 'ca', mediaId: 'mA', in: 0, out: 4, speed: 1, volume: 0.5 }] };
const clipboard = { track: 'video', clip: A.videoClips[0], media: A.media[0] }; // what copy() keeps
const B = () => ({ ...emptyProject(), id: 'B', media: [vid('m1', '/footage/b1.mp4'), vid('m2', '/footage/b2.mp4')],
  videoClips: [{ id: 'v1', mediaId: 'm1', in: 0, out: 5, speed: 1 }, { id: 'v2', mediaId: 'm2', in: 0, out: 5, speed: 1 }] });
const paste = (project, extra = {}) => historyReducer({ past: [], future: [], present: project }, { type: 'paste', track: 'video', clip: clipboard.clip, media: clipboard.media, mediaId: 'fresh', at: 0, newId: 'pasted', ...extra });
const pasted = (s) => s.present.videoClips.find((c) => c.id === 'pasted');
const resolves = (s) => s.present.videoClips.every((c) => c.gap || s.present.media.some((m) => m.id === c.mediaId));

// Another project without the file: the media item is added, the clip plays it, one Undo step for both.
let s = paste(B());
assert.ok(pasted(s));assert.equal(pasted(s).mediaId, 'mA');assert.equal(pasted(s).volume, 0.5);
assert.deepEqual(s.present.media.map((m) => m.id), ['m1', 'm2', 'mA']);assert.equal(s.present.media[2].path, '/footage/a.mp4');
assert.ok(resolves(s), 'every main-track clip names media of this project');
assert.deepEqual(videoLayout(s.present.videoClips).map((l) => l.clip.id), ['pasted', 'v1', 'v2']);
assert.equal(s.past.length, 1);
assert.equal(historyReducer(s, { type: 'undo' }).present.media.length, 2, 'Undo removes the added media too');

// The target already has the file under another id: that item is used, nothing is added.
s = paste({ ...B(), media: [...B().media, vid('mine', '/footage/a.mp4', 30)] });
assert.equal(pasted(s).mediaId, 'mine');assert.equal(s.present.media.length, 3);
// The target has an item with the copied id but for another file: the copy gets a fresh id.
s = paste({ ...B(), media: [...B().media, vid('mA', '/footage/other.mp4')] });
assert.equal(pasted(s).mediaId, 'fresh');assert.equal(s.present.media.find((m) => m.id === 'fresh').path, '/footage/a.mp4');
assert.equal(s.present.media.find((m) => m.id === 'mA').path, '/footage/other.mp4');assert.ok(resolves(s));
// Within the same project nothing changes in the media list.
s = historyReducer({ past: [], future: [], present: A }, { type: 'paste', track: 'video', clip: clipboard.clip, media: clipboard.media, at: 10, newId: 'pasted' });
assert.equal(s.present.media, A.media);assert.equal(pasted(s).mediaId, 'mA');
// Without its media item (an older clipboard, a caller that does not send it) an unknown media id is not pasted.
const before = { past: [], future: [], present: B() };
assert.equal(historyReducer(before, { type: 'paste', track: 'video', clip: clipboard.clip, at: 0, newId: 'pasted' }), before);
// Free tracks follow the same rule.
const overlay = historyReducer({ past: [], future: [], present: B() }, { type: 'paste', track: 'overlay', clip: { ...clipboard.clip, start: 0 }, media: clipboard.media, at: 2, newId: 'po' });
assert.equal(overlay.present.overlayClips[0].mediaId, 'mA');assert.equal(overlay.present.media.length, 3);
// A text clip (no media) pastes as before.
const text = historyReducer({ past: [], future: [], present: B() }, { type: 'paste', track: 'text', clip: { id: 't', text: 'Hi', start: 0, duration: 2 }, at: 1, newId: 'pt' });
assert.equal(text.present.textClips[0].start, 1);
console.log('paste across projects ok: the media item comes along (matched by path), unresolved media is refused');

// A detached pair contains three media dependencies after reversing its picture.
const source = vid('original', '/footage/original.mp4');
const reversed = { ...clipboard.clip, reversed: { mediaId:source.id,in:0,out:4 }, linkId:'original-link', muted:true };
const sound = { ...vid('sound', '/footage/detached.wav'), type:'audio' };
const linkedItems = [
  {track:'audio',start:1,clip:{id:'audio',start:1,in:0,out:4,mediaId:sound.id,linkId:reversed.linkId,linkOff:1,linkInOff:0},media:sound,newId:'cut-audio'},
  {...clipboard,start:0,clip:reversed,originalMedia:source,newId:'cut-picture'},
];
const target = {...B(), media:[...B().media, vid('original','/footage/unrelated.mp4'), {...source,id:'original-here'}]};
const grouped = {type:'pasteSelection',items:linkedItems,at:4};
const originalState = {present:target,past:[],future:[]};
const group = historyReducer(originalState,grouped), pic = group.present.videoClips[1], aud = group.present.audioClips[0];
assert.deepEqual([pic.id,pic.reversed.mediaId,aud.mediaId,aud.start],['cut-picture','original-here','sound',6]);
assert.ok(pic.linkId && pic.linkId===aud.linkId && pic.linkId!==reversed.linkId);
assert.equal(group.past.length,1);
assert.equal(historyReducer(group,{type:'removeMedia',id:'original-here'}),group);
const locked = {...originalState,present:{...target,layerState:{'audio:0':{locked:true}}}};
assert.equal(historyReducer(locked,grouped),locked);

// Discontiguous main clips and a timed title retain their relative positions.
const mainCopy = (id, start) => ({...clipboard,clip:{...clipboard.clip,id},start,newId:'copy-'+id});
const spaced = historyReducer(originalState,{type:'pasteSelection',at:0,items:[mainCopy('a',2),mainCopy('b',10),
  {track:'text',start:11,newId:'caption',clip:{id:'text',start:11,duration:1,text:'Later shot'}}]}).present;
assert.equal(videoLayout(spaced.videoClips).find(row=>row.clip.id==='copy-b').start,8);
assert.equal(spaced.textClips[0].start,9);

const outgoing = mainCopy('a', 0);
const cutFade = { type: 'fade', duration: 0.5, placement: 'cut' };
const incoming = mainCopy('b', 4);
incoming.clip.transition = cutFade;
incoming.previousMainId = outgoing.clip.id;
const pasteWithCut = (...items) => historyReducer(originalState, { type: 'pasteSelection', at: 0, items }).present;
const pastedCut = pasteWithCut(incoming, outgoing);
assert.equal(pastedCut.videoClips[1].transition, cutFade);
assert.equal(videoLayout(pastedCut.videoClips)[1].start, 4);
assert.equal(pasteWithCut(incoming).videoClips[0].transition, null);
assert.equal(pasteWithCut(mainCopy('other', 0), incoming).videoClips[1].transition, null);

// Models, frozen graphics, photos in nested inputs, draft edits, and stabilized originals are
// usable after pasting into a project with colliding ids and a different recipe for the same file.
{
  const { clipMediaReferences } = await import('../../../shared/clipMediaReferences.mjs');
  const image = (id, file) => ({ id, type: 'image', path: '/' + file });
  const picture = image('pic', 'src.png'), draftPicture = image('draft', 'draft.png');
  const model = { id: 'model', type: 'model', path: '/model.glb' };
  const scene = { renderer: 'three', inputs: { scene: { objects: [{ id: 'model', shape: 'model', model_id: 'model' }] } } };
  const frozen = { ...image('still', 'still.png'), frozenGraphic: { graphic: scene, at: .2 } };
  const graphic = { ...vid('card', '/card.mov'), graphic: {
    schema: { title: { type: 'text' }, tiles: { type: 'list', items: { fields: { image: { type: 'image' } } } } },
    inputs: { title: 'pic', tiles: [{ image: 'pic' }, { image: 'still' }] },
  } };
  const current = { ...vid('processed', '/stabilized.mov'), origin: 'stabilize' };
  const graphicClip = { ...clipboard.clip, mediaId: graphic.id,
    graphicDraft: { inputs: { title: 'pic', tiles: [{ image: 'draft' }] } } };
  const processed = { ...clipboard.clip, id: 'stabilized', mediaId: current.id, stabilize: { mediaId: graphic.id, in: 4, out: 8, level: 'recommended' } };
  const sourceProject = { ...emptyProject(), id: 'src', media: [current, graphic, picture, frozen, draftPicture, model] };
  const dest = { ...emptyProject(), media: [image('pic','dest.png'), image('still','unrelated.png'),
    image('draft','other.png'), { ...model, path: '/rock.glb' }, { ...graphic, graphic: { inputs: { title: 'destination clip' } } }] };
  const pasting = [graphicClip, processed].map((clip, i) => ({
    track: 'overlay', clip, start: i, newId: 'p' + i, sources: clipMediaReferences(sourceProject, [clip]),
  }));
  const go = (p, items) => historyReducer({ present: p, past: [], future: [] }, { type: 'pasteSelection', items, at: 0 }).present;
  const result = go(dest, pasting), [card, stable] = result.overlayClips;
  const get = id => result.media.find(m => m.id === id);
  assert.equal(get(card.mediaId).path, '/card.mov'); assert.notEqual(card.mediaId, 'card');
  assert.equal(get('card').graphic.inputs.title, 'destination clip');
  assert.equal(get(card.mediaId).graphic.inputs.title, 'pic');
  const [copiedPicture, copiedStill] = get(card.mediaId).graphic.inputs.tiles.map(tile => get(tile.image));
  assert.equal(copiedPicture.path, picture.path); assert.equal(copiedStill.path, frozen.path);
  const object = copiedStill.frozenGraphic.graphic.inputs.scene.objects[0];
  assert.equal(object.id, 'model'); assert.equal(get(object.model_id).path, model.path);
  assert.equal(get(card.graphicDraft.inputs.tiles[0].image).path, draftPicture.path);
  assert.equal(card.graphicDraft.inputs.title, 'pic'); assert.equal(stable.stabilize.mediaId, card.mediaId);
  const next = go(result, pasting.map((item,i) => ({ ...item, newId: 'again' + i })));
  assert.equal(next.media, result.media, 'pasting the same graphic reuses the correctly remapped render and all inputs');
  assert.equal(go(dest,[{ ...pasting[1], sources: clipMediaReferences({ ...sourceProject, media: [current] }, [processed]) }]), dest);
}
