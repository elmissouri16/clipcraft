import assert from 'node:assert/strict';
import fs from 'node:fs';
import {validateManifest} from '../../../shared/pluginManifest.mjs';
import {validateTimelineContributions,setCustomTimelineTypes,customTypeId,customTimelineEdit,customTimelineRequest,customTimelinePage,projectCustomTimeline,customTypesRevision,validateCustomTimeline} from '../../../shared/customTimeline.mjs';
import {emptyProject,historyReducer,renderable,exportDuration,projectDuration,normalizeProject,clipLocked,lockedMediaUse} from '../../../src/state/store.js';
import {setPluginEffects,assertPluginEffects} from '../../../src/features/plugins/effectRegistry.js';
import {pixelPasses} from '../../../src/features/effects/apply.js';
import {ExtensionDraft} from '../../../src/features/plugins/extensionDraft.js';
const manifest=validateManifest(JSON.parse(fs.readFileSync('examples/extensions/sdk-workbench/plugin.json'))),digest='a'.repeat(64),stamp=definition=>({...definition,pluginId:manifest.id,digest,version:'0.1.0',contributionId:manifest.id+'/'+definition.id,preferred:true});
const catalog={tracks:manifest.contributes.trackTypes.map(stamp),clips:manifest.contributes.clipTypes.map(stamp),effects:manifest.contributes.effects.map(stamp),blankPath:'/tmp/custom-blank.png'};setCustomTimelineTypes(catalog);setPluginEffects(catalog.effects);const trackType=customTypeId(catalog.tracks[0],'track'),clipType=customTypeId(catalog.clips[0],'clip'),base=emptyProject(),ops=[{type:'create-track',id:'track',typeId:trackType},{type:'create-clip',id:'clip',typeId:clipType,trackId:'track',start_sec:0,duration_sec:2}];
let p=customTimelineEdit(base,ops);assert.equal(base.customClips,undefined);assert.equal(p.customClips[0].data.radius,.35);assert.equal(projectDuration(p),2);assert.equal(exportDuration(p),2);const projected=renderable(p);assert.equal(projected.videoClips[0].out,2);assert.equal(projected.overlayClips.length,1);assert.equal(projected.media[0].customInput,true);assert.deepEqual(projected.customClips,[]);assert.equal(projected.customRenderIssues.length,0);assertPluginEffects(projected);
// The custom layer sets the default export length, but background footage
// is appended to the actual end of Main, which can be earlier or empty.
const withTitle = historyReducer({ past: [], future: [], present: p }, {
  type: 'addText', clipId: 'title', at: 0, patch: { duration: 3 }, coverExport: true,
});
assert.equal(exportDuration(withTitle.present), 3);
assert.equal(withTitle.present.videoClips.at(-1).out, 3);
assert.equal(exportDuration(historyReducer(withTitle, { type: 'undo' }).present), 2);
const replaced=customTimelineEdit(p,[{type:'update-track',id:'track',patch:{data:{},replaceData:true}}]);assert.deepEqual(replaced.customTracks[0].data,{});assert.throws(()=>customTimelineEdit(p,[{type:'update-clip',id:'clip',patch:{data:{},replaceData:true}}]),/contract/);
const changed=customTimelineEdit(p,[{type:'update-clip',id:'clip',patch:{data:{radius:.5}}}]);assert.equal(changed.customClips[0].data.radius,.5);assert.equal(changed.customClips[0].data.title,'Signal field');assert.equal(p.customClips[0].data.radius,.35);
for(const invalid of [[{type:'update-clip',id:'clip',patch:{data:{radius:4}}}],[{type:'create-clip',id:'clip',typeId:clipType,trackId:'track',start_sec:1,duration_sec:2}],[{type:'update-clip',id:'clip',patch:{data:[]}}],[{type:'update-clip',id:'clip',patch:{start_sec:-1}}],[{type:'delete-track',id:'track'}],[{type:'split-clip',id:'clip',newId:'split',at_sec:2}]])assert.throws(()=>customTimelineEdit(p,invalid));
const split=customTimelineEdit(p,[{type:'split-clip',id:'clip',newId:'right',at_sec:.75}]);assert.equal(split.customClips[0].duration,.75);assert.equal(split.customClips[1].sourceIn,.75);assert.equal(split.customClips[1].data.radius,.35);const pass=pixelPasses(renderable(split),renderable(split).overlayClips[1],.75,.25);assert.equal(pass[0].T,1);
const state={past:[],present:p,future:[]},edited=historyReducer(state,{type:'customTimeline',base:p,catalogRevision:customTypesRevision(),operations:[{type:'update-clip',id:'clip',patch:{data:{radius:.4}}}]});assert.equal(edited.past.length,1);const locked=historyReducer(edited,{type:'customTrackState',base:edited.present,operations:[{type:'update-track',id:'track',patch:{locked:true}}]});assert.equal(locked.past.length,1);assert.equal(clipLocked(locked.present,'custom',locked.present.customClips[0]),true);const undone=historyReducer(locked,{type:'undo'});assert.equal(undone.present.customClips[0].data.radius,.35);assert.equal(undone.present.customTracks[0].locked,true);assert.throws(()=>customTimelineEdit(locked.present,[{type:'delete-clip',id:'clip'}]),/locked/);assert.equal(historyReducer(edited,{type:'customTimeline',base:p,operations:[{type:'delete-clip',id:'clip'}]}),edited);
const roundTrip=normalizeProject(JSON.parse(JSON.stringify(p)));assert.deepEqual(roundTrip.customClips,p.customClips);assert.ok(!JSON.stringify(roundTrip).includes('vec4 effect'));const scope={documentId:'doc',projectRevision:2};assert.equal(customTimelinePage(p,scope,{section:'clips'}).items.length,1);assert.throws(()=>customTimelineRequest(p,scope,{...scope,projectRevision:1,operations:ops}),/stale/);assert.throws(()=>customTimelinePage(p,scope,{section:'clips',cursor:1}),/stale/);const bad=structuredClone(p);bad.customClips[0].id='same';bad.videoClips=[{id:'same',in:0,out:1,speed:1,gap:true}];assert.throws(()=>validateCustomTimeline(bad),/identity/);
setCustomTimelineTypes();const missing=renderable(p);assert.ok(missing.customRenderIssues.length);assert.throws(()=>assertPluginEffects(missing),/Custom timeline/);const disabled=customTimelineEdit(p,[{type:'update-clip',id:'clip',patch:{disabled:true}}]);assert.equal(renderable(disabled).customRenderIssues.length,0);const deleted=customTimelineEdit(p,[{type:'delete-track',id:'track',removeClips:true}]);assert.equal(deleted.customTracks.length,0);assert.equal(deleted.customClips.length,0);
setCustomTimelineTypes(catalog);const hidden=customTimelineEdit(p,[{type:'update-track',id:'track',patch:{hidden:true}}]);assert.equal(renderable(hidden).overlayClips.length,0);assert.equal(exportDuration(renderable(hidden)),2);
const privateBase=emptyProject(),draft=new ExtensionDraft({past:[],present:privateBase,future:[]}),privateScope=draft.read('timeline.read',{section:'tracks'});draft.write('timeline.apply',{documentId:privateScope.documentId,projectRevision:privateScope.projectRevision,operations:ops});assert.equal(privateBase.customTracks,undefined);assert.equal(draft.project.customClips.length,1);assert.equal(draft.steps,1);assert.equal(draft.valid(),true);assert.throws(()=>draft.write('timeline.apply',{documentId:privateScope.documentId,projectRevision:privateScope.projectRevision,operations:[{type:'delete-clip',id:'clip'}]}),/stale/);setCustomTimelineTypes();assert.equal(draft.valid(),false);setCustomTimelineTypes(catalog);
console.log('Custom type schema/data, atomic edits, private history, lock preservation, projection, split timing, paging and missing-type recovery passed');

// Range edits invoked by CraftAI must leave the project loadable and preserve the source clock.
const {createToolRunner} = await import('../../../src/features/agent/tools.js');
let history = {past:[],future:[],present:{...p,fps:60,videoClips:[{id:'cover',gap:true,in:0,out:10,speed:1}],
  customClips:[{...p.customClips[0],start:1,duration:8,sourceIn:2,speed:1.5}]}};
const runner=createToolRunner({getProject:()=>history.present,dispatch:action=>{history=historyReducer(history,action);},settle:async()=>{}});
const beforeRange=history;
const refused=await runner.run('cut_range',{start_sec:1+1/60,end_sec:2});
assert.equal(refused.status,'blocked');assert.match(refused.error,/0\.02/);assert.equal(history,beforeRange);
const cut=await runner.run('cut_range',{start_sec:2,end_sec:4});
assert.equal(cut.status,'applied',cut.error);
const saved=normalizeProject(JSON.parse(JSON.stringify(history.present)));
assert.deepEqual(saved.customClips.map(c=>[c.start,c.duration,c.sourceIn]),[[1,1,2],[2,5,6.5]]);
const rendered=renderable(saved);assert.equal(rendered.overlayClips[1].in,6.5);
assert.equal(pixelPasses(rendered,rendered.overlayClips[1],2,0)[0].T,6.5);

// A plugin clip spanning a retime boundary must keep playing the same
// source moments before, inside, and after the retimed interval.
const speedProject = { ...beforeRange.present, media:[{id:'m',type:'video',duration:10}],
  videoClips:['lead','middle','tail'].map((id,i)=>({id,mediaId:'m',in:[0,2,6][i],out:[2,6,10][i],speed:1})) };
history = { past:[], future:[], present:speedProject };
const faster = await runner.run('set_speed',{clip_id:'middle',speed:2});
assert.equal(faster.ok,true,faster.error);
const retimed = normalizeProject(JSON.parse(JSON.stringify(history.present)));
assert.deepEqual(retimed.customClips.map(c=>[c.start,c.duration,c.sourceIn,c.speed]),
  [[1,1,2,1.5],[2,2,3.5,3],[4,3,9.5,1.5]]);
const projectedSpeed = renderable(retimed);
assert.equal(pixelPasses(projectedSpeed,projectedSpeed.overlayClips[1],2,1)[0].T,6.5);
assert.equal(pixelPasses(projectedSpeed,projectedSpeed.overlayClips[2],4,1)[0].T,11);
assert.deepEqual(historyReducer(history,{type:'undo'}).present,speedProject);
for (const patch of [{speed:3},{start:1.99}]) {
  const old = {past:[],future:[],present:{...speedProject,customClips:[{...speedProject.customClips[0],...patch}]}};
  history=old;
  const blocked = await runner.run('set_speed',{clip_id:'middle',speed:2});
  assert.ok(blocked.error);
  assert.equal(history,old,'an unrepresentable custom range leaves the complete edit untouched');
}
