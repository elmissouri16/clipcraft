const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict'),{spawn}=require('node:child_process');
(async()=>{
 const sessionMs=Number(process.env.FVE_EXTENSION_SESSION_MS||0);assert.ok(Number.isSafeInteger(sessionMs)&&sessionMs>=0&&sessionMs<=1800000,'Session duration must be an integer from 0 to 1800000 ms');
 const root=path.resolve(__dirname,'../../..'),dir=await fs.mkdtemp(path.join(os.tmpdir(),'clipcraft-extension-views-ui-')),source=path.join(dir,'source');await fs.cp(path.join(root,'examples/extensions/workbench'),source,{recursive:true});await fs.rm(path.join(source,'dist'),{recursive:true,force:true});await require('../../../scripts/build-plugin-sdk.cjs').buildSdk();
 console.log('Native extension view profile: '+dir);
 const entry=path.join(source,'src/extension.ts');let body=await fs.readFile(entry,'utf8');body=body.slice(0,body.lastIndexOf('}'))+`
 await context.commands.register('post',async(input:any)=>views.get(input.id)!.postMessage(input.value));
 let deferredWrite:string|undefined,canceledWrite:string|undefined,waiting=false;
 await context.commands.register('view-write-status',async()=>({
  awaited:await context.configuration.get('awaited-view'),
  deferred:await context.configuration.get('background-view'),
  canceled:await context.configuration.get('cancelled'),
  deferredWrite,canceledWrite,waiting,
 }));
 views.get('overview')!.onMessage(async(value:any,{signal})=>{
  if(value.type==='write')await context.configuration.update({key:'awaited-view',value:true});
  if(value.type==='background')setTimeout(async()=>{
   try{await context.configuration.update({key:'background-view',value:true});deferredWrite='saved';}
   catch(error){deferredWrite=(error as Error).message;}
  },20);
  if(value.type==='wait'){
   waiting=true;
   await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}));
   try{await context.configuration.update({key:'cancelled',value:true});canceledWrite='saved';}
   catch(error){canceledWrite=(error as Error).message;}
  }
 });
 await context.commands.register('replace-notes',async()=>{const previous=views.get('notes')!;await previous.dispose();const next=await context.ui.registerView({id:'notes',title:'Replaced notes',entry:'assets/view.html'});views.set('notes',next);await previous.dispose();let rejected=false;try{await previous.postMessage({type:'proof',message:'wrong registration'});}catch{rejected=true;}await next.reveal();return {rejected};});
 await context.commands.register('bad-result',()=>({message:{bad:true}}));
 await context.commands.register('caption-required',async()=>{await new Promise(resolve=>setTimeout(resolve,250));throw Error('Select a caption before running this action.');});
 await context.commands.register('long-view',async()=>{const title='Project references and production notes with a deliberately long descriptive extension view title for a narrow workbench';const view=await context.ui.registerView({id:'long-title',title,entry:'assets/view.html'});views.set('long-title',view);await view.reveal();return {id:'clipcraft-examples.workbench.long-title',title};});
 await context.commands.register('remove-long-view',async()=>{await views.get('long-title')?.dispose();views.delete('long-title');return true;});
 await context.commands.register('reveal-overview',()=>views.get('overview')!.reveal());
 await context.ui.registerAction({id:'bad-result',title:'Malformed result proof',location:'inspector',command:'bad-result'});
 if(${sessionMs}>0){await context.services.register('session',{echo:(value:number)=>value,async *chunks(input:{cycle:number}){for(let i=0;i<8;i++)yield new Uint8Array(8192).fill(input.cycle%256);}});await context.commands.register('session-work',async(input:{cycle:number})=>context.jobs.run('Session service check',async job=>{const cycle=await context.services.call<number>(context.extension.id+'.session','echo',input.cycle);let chunks=0,bytes=0;for await(const chunk of context.services.stream<Uint8Array>(context.extension.id+'.session','chunks',input)){chunks++;bytes+=chunk.byteLength;}const document=await context.workspace.read();await job.progress(1,'Session service complete');return {cycle,chunks,bytes,documentId:document.documentId};}));}
 for(let i=0;i<12;i++)await context.ui.registerAction({id:'overflow-'+i,title:'Overflow action '+i+' with a deliberately long label',location:'toolbar',command:i===1?'caption-required':'bad-result'});
}\n`;await fs.writeFile(entry,body);
 let sessionMedia=null,sessionAssetBytes=0;if(sessionMs){const asset=JSON.stringify({payload:'s'.repeat(2*1024*1024)});sessionAssetBytes=Buffer.byteLength(asset);await fs.writeFile(path.join(source,'src/assets/session.json'),asset);sessionMedia=path.join(dir,'session.mp4');require('node:child_process').execFileSync(require('../../../electron/media/ffmpeg.cjs').ffmpegPath,['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=size=1280x720:rate=30','-t','10','-an','-c:v','libx264','-pix_fmt','yuv420p','-preset','ultrafast','-y',sessionMedia],{timeout:45000});}
 const sdk=require('../../../packages/plugin-sdk/dist/authoring.cjs'),built=await sdk.buildPlugin(source),archive=path.join(dir,'workbench.tgz');await sdk.packPlugin(built.directory,archive);await fs.writeFile(path.join(dir,'fixtures.json'),JSON.stringify({archive,sessionMs,sessionMedia,sessionAssetBytes}));await fs.mkdir(path.join(dir,'settings-test'));await fs.writeFile(path.join(dir,'settings-test/settings.json'),JSON.stringify({language:'en',firstRun:{tourSeen:true,packPromptSeen:true}}));
 const launcher=path.join(dir,'launcher');await fs.mkdir(launcher);await fs.mkdir(path.join(dir,'user-data'));await fs.writeFile(path.join(launcher,'package.json'),JSON.stringify({name:'clipcraft-extension-views-test',version:JSON.parse(await fs.readFile(path.join(root,'package.json'))).version,main:'main.cjs'}));await fs.writeFile(path.join(launcher,'main.cjs'),`const {app}=require('electron');app.setPath('userData',${JSON.stringify(path.join(dir,'user-data'))});require(${JSON.stringify(path.join(root,'electron/main.cjs'))});`);
 const child=spawn(require('electron'),[launcher],{cwd:root,env:{...process.env,FVE_SMOKE:dir,FVE_SMOKE_MODE:'extension-views',FVE_SMOKE_QUIET:process.env.FVE_EXTENSION_VIEWS_CAPTURE==='1'?'0':'1',VITE_DEV_SERVER_URL:'',CLIPCRAFT_DEV_EXAMPLES:'0'},stdio:['ignore','pipe','pipe'],detached:process.platform!=='win32'});let log='',timedOut=false;child.stdout.on('data',d=>log+=d);child.stderr.on('data',d=>log+=d);const timer=setTimeout(()=>{timedOut=true;if(process.platform==='win32')spawn('taskkill',['/pid',String(child.pid),'/T','/F'],{windowsHide:true}).on('error',()=>child.kill('SIGKILL'));else try{process.kill(-child.pid,'SIGKILL');}catch{child.kill('SIGKILL');}},sessionMs+120000),code=await new Promise(resolve=>child.once('close',resolve));clearTimeout(timer);await fs.writeFile(path.join(dir,'runtime.log'),log);const result=await fs.readFile(path.join(dir,'result.json'),'utf8').then(JSON.parse).catch(()=>({ok:false,error:(timedOut?'Native session exceeded its deadline':'Native app did not write its result')+'; see '+path.join(dir,'session-checkpoint.json')}));assert.equal(code,0,result.error||log);assert.ok(result.ok);assert.equal(result.userData,path.join(dir,'user-data'));console.log('Native sandboxed extension views passed: '+dir);
})().catch(error=>{console.error(error);process.exitCode=1;});
