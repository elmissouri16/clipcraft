const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),{spawn}=require('node:child_process');
(async()=>{
 const root=path.resolve(__dirname,'../../..'),dir=await fs.mkdtemp(path.join(os.tmpdir(),'clipcraft-extension-jobs-runtime-')),source=path.join(dir,'source');await fs.mkdir(path.join(source,'dist'),{recursive:true});await fs.writeFile(path.join(source,'plugin.json'),JSON.stringify({id:'fixture.jobs',name:'Job runtime proof',publisher:'ClipCraft tests',version:'0.1.0',apiVersion:1,main:'dist/extension.cjs',contributes:{commands:[{id:'long',name:'Long managed job'}]}}));await fs.writeFile(path.join(source,'dist/extension.cjs'),`
 exports.activate=async c=>{
  let serviceDenial,detachedWrites;
  await c.commands.register('long',()=>c.jobs.run('Long managed work',async({progress})=>{await progress(.1,'Started');await new Promise(resolve=>setTimeout(resolve,300));await progress(1,'Done');return true;}));
  await c.commands.register('responsive',()=>c.jobs.run('Responsive work',async({signal})=>{await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));throw Object.assign(Error('Job canceled'),{name:'AbortError'});}));
  await c.commands.register('late',()=>c.jobs.run('Late callback',async({signal})=>{await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));await new Promise(resolve=>setTimeout(resolve,10));try{await c.editor.read();}catch(error){await c.configuration.update({key:'late-denied',value:error.name==='AbortError'});}return false;}));
  await c.commands.register('file',input=>c.jobs.run('Publish owned file',({signal})=>c.files.publish(input,{signal})));
  await c.commands.register('service',()=>c.jobs.run('Call nested service',()=>c.services.call('fixture.jobs.waiter','wait',{})));
  await c.services.register('waiter',{wait:async(_input,{signal})=>{
   await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
   serviceDenial=await c.configuration.update({key:'service-canceled',value:true}).then(()=>null,error=>error.message);
   return false;
  }});
  await c.commands.register('service-denial',()=>serviceDenial);
  await c.commands.register('detached',()=>{
   setTimeout(async()=>{
    const results=await Promise.allSettled([
     c.configuration.update({key:'detached',value:true}),
     c.secrets.store({key:'detached',value:'fixture'}),
     c.secrets.delete('detached'),
    ]);
    detachedWrites=results.map(result=>result.status==='rejected'?result.reason.message:null);
   },40);
  });
  await c.commands.register('detached-results',()=>detachedWrites);
  await c.commands.register('queued',()=>c.configuration.update({key:'queued',value:true}));
  await c.commands.register('uncooperative',()=>c.jobs.run('Ignored cancellation',()=>new Promise(()=>{})));
  await c.commands.register('invalid',()=>c.jobs.run('Bad deadline',async()=>true,{timeoutMs:1}));
 };`);
 const runner=path.join(dir,'runner.cjs');await fs.writeFile(runner,`
 const {app,utilityProcess,safeStorage}=require('electron'),fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
 app.whenReady().then(async()=>{
  const checks=[],check=(name,value)=>{assert.ok(value,name);checks.push(name);},wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),until=async predicate=>{for(let end=Date.now()+5000;Date.now()<end;){if(await predicate())return;await wait(10);}throw Error('Runtime condition timed out');};
  const manager=new (require(${JSON.stringify(path.join(root,'electron/plugins/manager.cjs'))}).PluginManager)(${JSON.stringify(path.join(dir,'plugins'))},'2.0.0'),row=(await manager.install(${JSON.stringify(source)},true))[0],host=new (require(${JSON.stringify(path.join(root,'electron/plugins/extensionRuntime.cjs'))}).ExtensionRuntime)({manager,utilityProcess,safeStorage});
  host.jobsHost=new (require(${JSON.stringify(path.join(root,'electron/plugins/extensionJobs.cjs'))}).ExtensionJobs)(host,{defaultMs:1000,graceMs:150});host.files=new (require(${JSON.stringify(path.join(root,'electron/plugins/extensionFiles.cjs'))}).ExtensionFiles)({isActive:job=>host.active.get(job.key)===job&&job.state==='running'});let reads=0;
  host.invoke=async request=>{const job=host.active.get(request.key);if(request.method==='files.publish')return host.files.publish(job,request.args,{signal:host.callSignal(job,request.execution,request.jobOperation),verify:()=>{host.jobsHost.authorize(job,request.jobOperation,request.method);if(!host.executionActive(job,request.execution))throw Error('Callback stopped');}});if(request.method==='files.cancel')return host.files.cancel(job,request.args.token);if(request.method==='editor.read'){reads++;return {documentId:'proof'};}throw Error(request.method);};
  await host.trust(row.key);await host.start(row.key);let job=host.active.get(row.key);check('jobs keep a real command alive beyond its invoking request deadline',await host.request(job,{type:'invoke',kind:'command',name:'long'},120)===true&&job.jobs.size===0);
  const responsive=host.execute('fixture.jobs.responsive'),responsiveRejected=assert.rejects(responsive,/canceled/);await until(()=>job.jobs.size===1);let operation=[...job.jobs.keys()][0];check('a stale UI generation cannot cancel current work',host.cancel(job.key,operation,'wrong-generation')===false&&job.jobs.size===1);host.cancel(job.key,operation,job.generation);await responsiveRejected;check('cooperative cancellation removes only the job and keeps activation alive',host.active.get(row.key)===job&&job.jobs.size===0);
  const late=host.execute('fixture.jobs.late');await until(()=>job.jobs.size===1);host.cancel(job.key,[...job.jobs.keys()][0],job.generation);assert.equal(await late,false);check('canceled jobs can return cleanup receipts without resuming host reads',reads===0&&await host.call(job,'configuration.get','late-denied')===true);
  const file=${JSON.stringify(path.join(dir,'input.dat'))},output=${JSON.stringify(path.join(dir,'output.dat'))};await fs.writeFile(file,Buffer.alloc(10000,65));let release,entered=false;const copy=host.files.copy.bind(host.files);host.files.copy=async(...args)=>{entered=true;await new Promise(resolve=>{release=resolve;});return copy(...args);};const publishing=host.execute('fixture.jobs.file',{path:file,destination:output}),publicationRejected=assert.rejects(publishing,/canceled|aborted/);await until(()=>entered);host.cancel(job.key,[...job.jobs.keys()][0],job.generation);release();await publicationRejected;check('job cancellation revokes native publication before bytes are committed',!(await fs.stat(output).catch(()=>null))&&host.files.records.size===0&&host.active.get(row.key)===job);host.files.copy=copy;
  const service=host.execute('fixture.jobs.service'),serviceRejected=assert.rejects(service,/canceled/);await until(()=>job.jobs.size===1&&[...host.pending.values()].some(record=>record.owner===job));host.cancel(job.key,[...job.jobs.keys()][0],job.generation);await serviceRejected;
  await until(async()=>/callback canceled or finished/.test(await host.execute('fixture.jobs.service-denial')));
  check('a canceled nested service cannot write settings',host.active.get(row.key)===job&&await host.call(job,'configuration.get','service-canceled')===undefined);
  await host.execute('fixture.jobs.detached');
  let detached;await until(async()=>!!(detached=await host.execute('fixture.jobs.detached-results')));
  check('settings and secret mutations from a returned handler are rejected',detached.every(value=>/callback canceled or finished/.test(value))&&await host.call(job,'configuration.get','detached')===undefined);
  const writeFile=fs.writeFile,queuedController=new AbortController();
  let staged,unstage;const staging=new Promise(resolve=>{staged=resolve;});
  try{
   fs.writeFile=async(file,...args)=>{
    await writeFile(file,...args);
    if(path.basename(file).startsWith('settings.json.')&&String(args[0]).includes('"queued":true')){
     await new Promise(resolve=>{unstage=resolve;staged(file);});
    }
   };
   const queued=host.execute('fixture.jobs.queued',undefined,{signal:queuedController.signal});
   const denied=assert.rejects(queued,/canceled/);
   const stagedPath=await staging;
   queuedController.abort();await denied;unstage();await host.queue;
   check('canceling a callback discards its staged settings write',await host.call(job,'configuration.get','queued')===undefined&&!(await fs.stat(stagedPath).catch(()=>null)));
  }finally{fs.writeFile=writeFile;unstage?.();}
  await assert.rejects(host.execute('fixture.jobs.invalid'),/timeout/);check('invalid job options do not strand a pending native job',job.jobs.size===0);
  const ignored=host.execute('fixture.jobs.uncooperative'),ignoredRejected=assert.rejects(ignored,/cancellation/);await until(()=>job.jobs.size===1);host.cancel(job.key,[...job.jobs.keys()][0],job.generation);await ignoredRejected;check('uncooperative cancellation kills only the offending utility and clears authority',!host.active.has(row.key)&&host.jobsHost.records.size===0&&host.suspended.has(row.key));
  await host.dispose();await fs.writeFile(${JSON.stringify(path.join(dir,'result.json'))},JSON.stringify({ok:true,checks},null,2));app.exit(0);
 }).catch(error=>{console.error(error);app.exit(1);});`);
 const child=spawn(require('electron'),['--use-mock-keychain','--password-store=basic','--user-data-dir='+path.join(dir,'user-data'),runner],{cwd:root,env:{...process.env,NODE_PATH:path.join(root,'node_modules')},stdio:['ignore','pipe','pipe']});let log='';child.stdout.on('data',value=>log+=value);child.stderr.on('data',value=>log+=value);const timer=setTimeout(()=>child.kill('SIGKILL'),45000),code=await new Promise(resolve=>child.once('exit',resolve));clearTimeout(timer);await fs.writeFile(path.join(dir,'runtime.log'),log);const result=await fs.readFile(path.join(dir,'result.json')).then(JSON.parse).catch(()=>({error:log}));assert.equal(code,0,result.error||log);assert.ok(result.ok);console.log('Native managed job scopes verified: '+dir);
})().catch(error=>{console.error(error);process.exitCode=1;});
