const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict'),{spawn}=require('node:child_process');
(async()=>{
 const root=path.resolve(__dirname,'../../..'),dir=await fs.mkdtemp(path.join(os.tmpdir(),'clipcraft-extension-events-runtime-'));
 for(const [name,id,events] of [['producer','fixture.producer',[]],['observer','fixture.observer',['event:fixture.producer.ping']]]){await fs.mkdir(path.join(dir,name,'dist'),{recursive:true});await fs.writeFile(path.join(dir,name,'plugin.json'),JSON.stringify({id,name:id,publisher:'Tests',version:'0.1.0',apiVersion:1,main:'dist/extension.cjs',activationEvents:events,contributes:{}}));}
 await fs.writeFile(path.join(dir,'producer/dist/extension.cjs'),`exports.activate=async c=>{
  let betweenRead=false;
  await c.commands.register('emit',input=>c.events.emit(input.name,input.value));
  await c.commands.register('catch-large',()=>c.events.emit('large','x'.repeat(1024*1024+1)).then(()=>false,()=>true));
  await c.commands.register('background',async()=>{const child=await c.processes.spawn({file:${JSON.stringify(process.execPath)},args:['-e','setTimeout(()=>{},20000)']});return {pid:child.pid};});
  await c.commands.register('between-status',()=>betweenRead);
  const delay=()=>new Promise(resolve=>setTimeout(resolve,200));
  await c.services.register('output',{
   render:()=>c.exports.render({}),
   async 'slow-open'(){await delay();return (async function*(){yield 'opened';})();},
   async *'slow-read'(){await delay();yield 'read';},
   async *between(){setTimeout(()=>{void c.editor.read().then(()=>{betweenRead=true;}).catch(()=>{});},15);yield 1;yield 2;}
  });
 };`);
 await fs.writeFile(path.join(dir,'observer/dist/extension.cjs'),`exports.activate=async c=>{
  const received=[],configEvents=[],streamWaits=[];let active=0,maximum=0,failed=0,core=0,lateRejected=false,settingsRejected=false,completedRead=false,rendered=false,replayed,firstStarted=false,firstFinished=false,secondRuns=0,releaseFirst;
  const handler=async(value,context)=>{active++;maximum=Math.max(maximum,active);await new Promise(resolve=>setTimeout(resolve,5));received.push({value,sequence:context.sequence,source:context.source,missed:context.missed,frozen:Object.isFrozen(context)&&Object.isFrozen(context.source)});active--;};let subscription=c.events.on('fixture.producer.ping',handler);await subscription.ready;
  await c.commands.register('between',async()=>{const iterator=c.services.stream('fixture.producer.output','between')[Symbol.asyncIterator]();await iterator.next();await new Promise(resolve=>setTimeout(resolve,50));await iterator.return();return true;});
  await c.commands.register('status',()=>({received,configEvents,maximum,failed,core,lateRejected,settingsRejected,completedRead,rendered,replayed,firstStarted,firstFinished,secondRuns,streamWaits}));
  await c.commands.register('dispose',()=>subscription.dispose());await c.commands.register('resubscribe',async()=>{subscription=c.events.on('fixture.producer.ping',handler);await subscription.ready;});
  await c.commands.register('replay',async()=>{const s=c.events.on('playback.changed',(value,context)=>{replayed={value,replay:context.replay};},{replay:true});await s.ready;});
  c.events.on('editor.changed',()=>{core++;});
  c.events.on('configuration.changed',value=>configEvents.push(value));await c.commands.register('reset-config',async()=>{await c.configuration.update({key:'temporary',value:12});await c.configuration.update({key:'temporary',value:undefined});return {cleared:await c.configuration.get('temporary')===undefined};});
  c.events.on('fixture.producer.failure',()=>{throw Error('Expected listener failure');});c.events.on('fixture.producer.failure',()=>{failed++;});
  c.events.on('fixture.producer.wait',async(_value,{signal})=>{
   await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
   try{await c.editor.read();}catch{lateRejected=true;}
   await c.configuration.update({key:'cancellation-cleanup',value:true}).catch(error=>{settingsRejected=/callback canceled or finished/.test(error.message);});
  });
  c.events.on('fixture.producer.timer',()=>{setTimeout(()=>c.editor.read().then(()=>{completedRead=true;}).catch(()=>{}),15);});
  c.events.on('fixture.producer.render',async()=>{await c.services.call('fixture.producer.output','render');rendered=true;});
  c.events.on('fixture.producer.stream-wait',async method=>{for await(const chunk of c.services.stream('fixture.producer.output',method))streamWaits.push(chunk);});
  c.events.on('fixture.producer.disposal',async()=>{firstStarted=true;await new Promise(resolve=>{releaseFirst=resolve;});firstFinished=true;});const second=c.events.on('fixture.producer.disposal',()=>{secondRuns++;});await c.commands.register('dispose-second',async()=>{await second.dispose();releaseFirst();});
  c.events.on('fixture.producer.hang',()=>new Promise(()=>{}));
 };`);
 const script=path.join(dir,'runner.cjs');await fs.writeFile(script,`
 const {app,utilityProcess,safeStorage}=require('electron'),assert=require('node:assert/strict'),fs=require('node:fs/promises');
 app.whenReady().then(async()=>{
  const manager=new (require(${JSON.stringify(path.join(root,'electron/plugins/manager.cjs'))}).PluginManager)(${JSON.stringify(path.join(dir,'plugins'))},'2.0.0');await manager.install(${JSON.stringify(path.join(dir,'producer'))},true);await manager.install(${JSON.stringify(path.join(dir,'observer'))},true);const rows=await manager.list(),pk=rows.find(row=>row.manifest.id==='fixture.producer').key,ok=rows.find(row=>row.manifest.id==='fixture.observer').key;
  const host=new (require(${JSON.stringify(path.join(root,'electron/plugins/extensionRuntime.cjs'))}).ExtensionRuntime)({manager,utilityProcess,safeStorage});const processes=new (require(${JSON.stringify(path.join(root,'electron/plugins/extensionProcesses.cjs'))}).ExtensionProcesses)({isActive:job=>host.active.get(job.key)===job});host.onStopped=job=>processes.stopped(job).catch(()=>{});let reads=0;
  host.invoke=async request=>{const job=host.active.get(request.key);if(request.method==='processes.start')return processes.start(job,request.args);if(request.method==='processes.wait')return processes.wait(job,request.args.id);if(request.method==='processes.kill')return processes.kill(job,request.args.id);if(request.method==='editor.read'){reads++;return {documentId:'doc'};}if(request.method==='exports.render'){await new Promise(resolve=>setTimeout(resolve,200));return {ok:true,file:'/mocked/managed-render.mp4'};}throw Error(request.method);};
  const checks=[],check=(name,value)=>{assert.ok(value,name);checks.push(name);},wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),until=async predicate=>{for(let i=0;i<300;i++){if(await predicate())return;await wait(10);}throw Error('Native event condition timed out');},emit=(name,value)=>host.execute('fixture.producer.emit',{name,value}),status=()=>host.execute('fixture.observer.status');
  await host.trust(pk);await host.start(pk);await emit('ping',0);await wait(40);check('event discovery cannot activate untrusted code',!host.active.has(ok));await host.trust(ok);await emit('ping',1);await until(()=>host.active.has(ok)&&host.active.get(ok).state==='running');await until(async()=>(await status()).received.length===1);check('trust invalidates event discovery and lazily activates a previously observed topic',true);
  for(let i=2;i<=21;i++)await emit('ping',i);await until(async()=>(await status()).received.length===21);const ordered=await status();check('async native listeners are serialized in publication order',ordered.maximum===1&&ordered.received.every((record,index)=>record.value===index+1&&record.frozen&&record.source.extensionId==='fixture.producer'&&(!index||record.sequence>ordered.received[index-1].sequence)));
  await emit('failure',true);await until(async()=>(await status()).failed===1);check('one failed callback does not prevent other callbacks or kill its activation',host.active.get(ok).state==='running');
  await host.execute('fixture.observer.dispose');const count=(await status()).received.length;await emit('ping',22);await wait(40);check('disposing the last listener removes its native subscription',!host.active.get(ok).subscriptions.has('fixture.producer.ping')&&(await status()).received.length===count);await host.execute('fixture.observer.resubscribe');await emit('ping',23);await until(async()=>(await status()).received.length===count+1);
  await emit('disposal',true);await until(async()=>(await status()).firstStarted);await host.execute('fixture.observer.dispose-second');await until(async()=>(await status()).firstFinished);check('disposing a waiting callback prevents a later invocation in the same event',(await status()).secondRuns===0);
  await host.emit('playback.changed',{documentId:'doc',time_sec:4,playing:true});await wait(20);await host.execute('fixture.observer.replay');await until(async()=>!!(await status()).replayed);check('explicit replay returns the latest native state',(await status()).replayed.replay===true&&(await status()).replayed.value.time_sec===4);
  const forged=await emit('editor.changed',{forged:true});await wait(20);check('custom extension topics cannot forge a core event',forged.name==='fixture.producer.editor.changed'&&(await status()).core===0);await assert.rejects(emit('large','x'.repeat(1024*1024+1)),/exceeds 1 MiB/);check('oversized event data rejects without killing its publisher',host.active.get(pk).state==='running');check('invalid custom payloads reject a Promise and can be caught by authors',await host.execute('fixture.producer.catch-large'));
  await assert.rejects(host.call(host.active.get(ok),'configuration.misspelled',{key:'temporary',value:'wrong'}),/Unsupported/);
  const reset=await host.execute('fixture.observer.reset-config');await until(async()=>(await status()).configEvents.some(event=>event.key==='temporary'&&event.deleted===true));check('resetting a configuration value reports an actual deletion',reset.cleared);
  await host.execute('fixture.observer.between');await until(()=>host.execute('fixture.producer.between-status'));check('completed stream pulls retain independent background read access',true);
  host.events.timeoutMs=60;host.events.graceMs=100;await emit('render',true);await until(async()=>(await status()).rendered);check('a nested managed render suspends its event listener deadline',host.active.get(ok).state==='running');
  await emit('stream-wait','slow-open');await until(async()=>(await status()).streamWaits.length===1);
  await emit('stream-wait','slow-read');await until(async()=>(await status()).streamWaits.length===2);
  assert.deepEqual((await status()).streamWaits,['opened','read']);
  check('opening and pulling a service stream suspend the event listener deadline',host.active.get(ok).state==='running');
  const before=reads;await emit('wait',true);await until(async()=>{const state=await status();return state.lateRejected&&state.settingsRejected;});check('event cancellation revokes document reads and persistent writes',reads===before&&host.active.get(ok).state==='running'&&await host.call(host.active.get(ok),'configuration.get','cancellation-cleanup')===undefined);await emit('timer',true);await until(async()=>(await status()).completedRead);check('completed event callbacks can schedule independent background reads',reads===before+1);
  host.active.get(pk).eventRate={tokens:64,at:Date.now()};let limited=false;for(let i=0;i<80;i++)try{await host.call(host.active.get(pk),'events.emit',{name:'rate',value:i});}catch(error){assert.match(error.message,/rate/);limited=true;break;}check('custom event publishing has a bounded rate',limited);
  const observerJob=host.active.get(ok);await host.emit('fixture.producer.hang',true);await until(()=>!host.active.has(ok));check('an ignored event deadline stops only the offending activation',host.suspended.has(ok)&&host.active.get(pk).state==='running'&&!host.events.jobs.has(observerJob));
  let timer;const background=await Promise.race([host.execute('fixture.producer.background'),new Promise((_resolve,reject)=>{timer=setTimeout(()=>reject(Error('Background process held command open')),1000);})]);clearTimeout(timer);check('ordinary commands can start activation-owned managed background processes',background.pid>0&&processes.records.size===1);
  await host.dispose();await until(()=>processes.records.size===0);await fs.writeFile(${JSON.stringify(path.join(dir,'result.json'))},JSON.stringify({ok:true,checks},null,2));app.exit(0);
 }).catch(error=>{console.error(error);app.exit(1);});`);
 const child=spawn(require('electron'),['--use-mock-keychain','--password-store=basic','--user-data-dir='+path.join(dir,'user-data'),script],{cwd:root,env:{...process.env,NODE_PATH:path.join(root,'node_modules')},stdio:['ignore','pipe','pipe']});let log='';child.stdout.on('data',value=>log+=value);child.stderr.on('data',value=>log+=value);const timer=setTimeout(()=>child.kill('SIGKILL'),45000),code=await new Promise(resolve=>child.once('exit',resolve));clearTimeout(timer);await fs.writeFile(path.join(dir,'runtime.log'),log);assert.equal(code,0,log);assert.ok(JSON.parse(await fs.readFile(path.join(dir,'result.json'))).ok);console.log('Native event runtime verified: '+dir);
})().catch(error=>{console.error(error);process.exitCode=1;});
