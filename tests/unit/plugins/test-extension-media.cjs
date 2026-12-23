const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {ExtensionMedia}=require('../../../electron/plugins/extensionMedia.cjs');
const {wav}=require('../../fixtures/extensionAudio.cjs');
(async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'clipcraft-extension-media-')),job={key:'fixture'},other={key:'fixture'},active=new Set([job,other]),media=new ExtensionMedia({root:path.join(directory,'host'),isActive:j=>active.has(j)}),checks=[];
 const source=path.join(directory,'source.wav');await fs.writeFile(source,wav());const artifact=await media.import(job,{path:source,name:'Original generated speech'});await fs.unlink(source);assert.equal(artifact.type,'audio');assert.ok(Math.abs(artifact.duration-.5)<.01);assert.equal(artifact.path,undefined);const item=await media.item(job,artifact.id);assert.ok((await fs.stat(item.path)).size>44);checks.push('owned decoded snapshot survives source deletion and exposes an opaque handle');
 await assert.rejects(media.item(other,artifact.id),/belongs/);await assert.rejects(media.import(job,{path:'https://example.invalid/speech.wav'}),/absolute local/);await assert.rejects(media.import(job,{bytes:new Uint8Array(0),name:'empty.wav'}),/1–32/);await assert.rejects(media.import(job,{bytes:wav(),path:source,name:'ambiguous.wav'}),/exactly one/);await assert.rejects(media.import(job,{bytes:wav(),name:'executable.exe'}),/Unsupported/);checks.push('generation ownership, local file and byte/type validation');
 const target=path.join(directory,'target.wav'),link=path.join(directory,'link.wav');await fs.writeFile(target,wav());await fs.symlink(target,link);await assert.rejects(media.import(job,{path:link}),/regular/);checks.push('symlink sources rejected');
 const adopted=await media.item(job,artifact.id,true);assert.ok(adopted.path.includes(path.sep+'owned'+path.sep));await media.release(job,artifact.id);await assert.rejects(fs.stat(item.path),{code:'ENOENT'});assert.ok((await fs.stat(adopted.path)).isFile());checks.push('release removes pending copy and preserves adopted project media');
 const bytes=await media.import(job,{bytes:new Uint8Array(wav()),name:'bytes.wav'});
 const firstPreview=media.openPreview(job,bytes.id),secondPreview=media.openPreview(job,bytes.id);
 assert.equal(media.closePreview(job,bytes.id,firstPreview),false);
 await assert.rejects(media.release(job,bytes.id),/Close the preview/);
 assert.equal(media.closePreview(job,bytes.id,secondPreview),true);
 assert.equal(media.closePreview(job,bytes.id,firstPreview),false);
 const pending=await media.item(job,bytes.id);
 active.delete(job);await media.stopped(job);
 await assert.rejects(fs.stat(pending.path),{code:'ENOENT'});await assert.rejects(media.item(job,bytes.id),/no longer active/);
 assert.ok((await fs.stat(adopted.path)).isFile());checks.push('preview leases are individually closed and stop cleanup preserves adopted media');
 let started;const waiting=new Promise(r=>started=r),cancelJob={key:'cancel'},cancellable=new ExtensionMedia({root:path.join(directory,'cancel'),isActive:j=>active.has(j),inspectFile:(_file,signal)=>new Promise((_resolve,reject)=>{started();signal.addEventListener('abort',()=>reject(Error('canceled')),{once:true});})});active.add(cancelJob);const operation=cancellable.import(cancelJob,{bytes:wav(),name:'cancel.wav'});await waiting;active.delete(cancelJob);await cancellable.stopped(cancelJob);await assert.rejects(operation,/canceled/);checks.push('stop aborts in-flight media inspection');
 let failInspection, beginInspection;
 const inspecting=new Promise(resolve=>{beginInspection=resolve;});
 const capacity=new ExtensionMedia({
  root:path.join(directory,'capacity'),
  isActive:j=>active.has(j),
  inspectFile:()=>new Promise((_resolve,reject)=>{failInspection=reject;beginInspection();}),
 });
 for(let i=0;i<255;i++)capacity.records.set('stub-'+i,{job:other});
 const input={bytes:wav(),name:'capacity.wav'};
 const firstImport=capacity.import(other,input);
 const failedImport=assert.rejects(firstImport,/fixture inspection failed/);
 await inspecting;
 await assert.rejects(capacity.import(other,input),/Release unused media/);
 failInspection(Error('fixture inspection failed'));
 await failedImport;
 capacity.inspectFile=async()=>({type:'audio',duration:.5});
 const last=await capacity.import(other,input);
 assert.equal(capacity.records.size,256);
 await assert.rejects(capacity.import(other,input),/Release unused media/);
 await capacity.release(other,last.id);
 assert.equal(capacity.records.size,255);
 checks.push('pending imports reserve capacity across awaits, and a failed inspection releases its slot');
 const titled=async name=>(await media.import(other,{bytes:wav(),name})).name;
 assert.equal(await titled('Rain\n on\ta  roof.wav'),'Rain on a roof.wav');
 const long=await titled('é'.repeat(400)+'.wav');assert.ok(long.length<=240&&long.endsWith('.wav')&&long.startsWith('ééé'));
 assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(await titled('🎵'.repeat(200)+'.wav')));checks.push('provider titles are cleaned and shortened, keeping their extension');
 await fs.writeFile(path.join(directory,'result.json'),JSON.stringify({ok:true,checks},null,2));console.log('Extension media ownership passed: '+directory);
})().catch(e=>{console.error(e);process.exitCode=1;});
