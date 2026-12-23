const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{EventEmitter}=require('node:events'),{ExtensionCommits}=require('../../../electron/plugins/extensionCommits.cjs'),{ExtensionHooks}=require('../../../electron/plugins/extensionHooks.cjs');
(async()=>{
 const owner=Object.assign(new EventEmitter(),{isDestroyed:()=>false}),job={key:'one',manifest:{id:'fixture.one'},state:'running'},service={key:'two',manifest:{id:'fixture.two'},state:'running'},runtime={active:new Map([['one',job],['two',service]]),hooks:new Map(),activate:async()=>{}},media={committed:[],released:[],async commitLease(id){this.committed.push(id);},async releaseLease(id){this.released.push(id);}},gate=new ExtensionCommits({isActive:job=>runtime.active.get(job.key)===job&&job.state==='running'}),hooks=new ExtensionHooks({runtime,media,commits:gate});runtime.operations=hooks;
 const input=()=>({id:randomUUID(),kind:'save',document:{documentId:'document',name:'Fixture',width:1280,height:720,fps:30,duration_sec:10}}),names=[];let mode='ok',grant;
 runtime.hooks.set('project.validateSave',new Map([['one',job]]));runtime.hooks.set('project.willSave',new Map([['one',job]]));
 runtime.request=async(owner,request,_ms,_consumer,signal)=>{names.push(request.name);grant=request.operation;hooks.authorize(owner,grant,'editor.read');if(request.input.phase==='validate'){assert.throws(()=>hooks.authorize(owner,grant,'editor.apply'),/Validation/);assert.throws(()=>hooks.authorize(owner,grant,'markers.apply'),/Validation/);return;}
  hooks.join(grant,service);hooks.authorize(service,grant,'captions.write');hooks.authorize(service,grant,'markers.apply');assert.throws(()=>hooks.authorize(owner,grant,'exports.render'),/another export/);
  if(mode==='cancel')return {cancel:'Do not save this draft'};
  if(mode==='wait')await new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('Aborted')),{once:true}));
 };
 const first=input(),result=await hooks.begin(owner,first);assert.equal(result.participants,2);assert.deepEqual(names,['project.validateSave','project.willSave']);assert.throws(()=>hooks.authorize(job,grant,'editor.apply'),/no longer active/);
 const lease=hooks.acquire(owner,first.id);assert.equal(gate.apply(owner,lease.id),true);hooks.claimed(owner,lease.id);job.state='stopping';hooks.prune();let drained=false;const waiting=gate.drain(job).then(()=>{drained=true;});await Promise.resolve();assert.equal(drained,false);await hooks.finish(owner,lease.id,true);gate.finish(owner,lease.id);await waiting;assert.deepEqual(media.committed,[first.id]);assert.equal(hooks.records.size,0);job.state='running';
 mode='cancel';const canceled=input();await assert.rejects(hooks.begin(owner,canceled),/Do not save/);assert.ok(media.released.includes(canceled.id));assert.equal(hooks.grants.size,0);
 // A broken extension is named and can be left out; a refusal is marked as a decision.
 await assert.rejects(hooks.begin(owner,input()),error=>error.refused===true&&error.extension.key==='one'&&error.reason==='Do not save this draft');
 const request=runtime.request;job.manifest.name='First tool';runtime.request=async()=>{throw TypeError('x is undefined');};
 await assert.rejects(hooks.begin(owner,input()),error=>error.message==='First tool: x is undefined'&&error.refused===false&&error.extension.name==='First tool');
 const skipped=input(),alone=await hooks.begin(owner,{...skipped,skip:['one']});assert.equal(alone.participants,0);await hooks.cancel(owner,skipped.id);runtime.request=request;
 mode='wait';const delayed=input(),pending=hooks.begin(owner,delayed);for(let i=0;i<20&&!hooks.records.get(delayed.id)?.jobs.has(service);i++)await Promise.resolve();assert.equal(await hooks.cancel(owner,delayed.id),true);await assert.rejects(pending,/Aborted/);assert.equal(hooks.records.size,0);
 mode='ok';const stopped=input();await hooks.begin(owner,stopped);const reserved=hooks.acquire(owner,stopped.id);job.state='stopping';hooks.prune();await gate.drain(job);assert.equal(gate.apply(owner,reserved.id),false);assert.equal(hooks.records.size,0);job.state='running';
 const lost=input();await hooks.begin(owner,lost);const uncertain=hooks.acquire(owner,lost.id);assert.equal(gate.apply(owner,uncertain.id),true);hooks.claimed(owner,uncertain.id);owner.emit('destroyed');await new Promise(resolve=>setImmediate(resolve));assert.ok(media.committed.includes(lost.id));assert.equal(gate.records.size,0);assert.equal(hooks.records.size,0);
 assert.equal(owner.listenerCount('destroyed'),0);assert.equal(owner.listenerCount('did-navigate'),0);
 console.log('Native hook phases, grants, nested participants, cancellation, pending revocation and uncertain committed-media retention passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
