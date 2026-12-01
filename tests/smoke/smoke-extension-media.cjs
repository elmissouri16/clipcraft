const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
module.exports=async(win,app,dir)=>{
 const {dialog}=require('electron'),fixtures=JSON.parse(fs.readFileSync(path.join(dir,'fixtures.json'))),result={ok:false,checks:[],errors:[]},original={open:dialog.showOpenDialog,message:dialog.showMessageBox};
 const q=s=>win.webContents.executeJavaScript('(async()=>('+s+'))()').catch(e=>{throw Error(s+': '+e.message);}),ui=require('./pluginSettingsUi.cjs')(win),wait=ms=>new Promise(r=>setTimeout(r,ms));
 const until=async s=>{for(let end=Date.now()+20000;Date.now()<end;){if(await q(s))return;await wait(25);}throw Error('Timeout '+s);},check=(name,value)=>{assert.ok(value,name);result.checks.push(name);};
 const command=(id,input={})=>q(`window.api.pluginsExtensionExecute(${JSON.stringify('studio.media.'+id)},${JSON.stringify(input)})`);
 win.setSize(1280,1000);win.webContents.setBackgroundThrottling(false);win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)result.errors.push(message);});
 dialog.showOpenDialog=async()=>({canceled:false,filePaths:[fixtures.archive]});dialog.showMessageBox=async()=>({response:1});
 const base={id:'generated-media',name:'Generated media',width:320,height:180,fps:24,media:[],videoClips:[],audioClips:[],overlayClips:[],effectClips:[],markers:[],textClips:[{id:'caption',caption:true,text:'Original cue',font:'montserrat',start:0,duration:1,layer:0}]};
 let artifact,key;
 try{
  await until('!!window.__fve&&!!document.querySelector(".home-frame-card")');await ui.click('.home-frame-card');await until('!!document.querySelector(".topbar")');await q('document.querySelector(".welcome-go")?.click()');await q(`window.__fve.load(${JSON.stringify(base)})`);
  if(['1','2'].includes(process.env.FVE_EXTENSION_MEDIA_REOPEN)){
   const saved=JSON.parse(fs.readFileSync(path.join(dir,'saved-project.json')));await q(`window.__fve.load(${JSON.stringify(saved)})`);
   const owned=saved.media.find(m=>m.origin==='plugin-media');check('generated audio survives a real restart after extension removal',!!owned&&fs.existsSync(owned.path)&&(await q(`window.api.probePaths([${JSON.stringify(owned?.path)}])`))[0]?.type==='audio');check('restarted project needs no extension process or installed package',await q('(await window.api.pluginsExtensionStatus()).length===0&&(await window.api.pluginsList()).length===0'));check('restart retains audio placement and decoded duration',saved.audioClips.length===1&&Math.abs(saved.media[0].duration-.5)<.01);
   const retained=JSON.parse(fs.readFileSync(path.join(dir,'retention.json')));
   check('unreferenced adopted media is collected on restart',!fs.existsSync(retained.orphan));
   if(process.env.FVE_EXTENSION_MEDIA_REOPEN==='1'){
    check('autosave-only and native-recovery-only media survive startup collection',fs.existsSync(retained.slot)&&fs.existsSync(retained.recovery));
    await q(`window.api.slotDelete('media-retention-slot')`);
    await q(`window.api.writeProjectRecovery(${JSON.stringify(JSON.stringify({savedAt:Date.now(),project:saved,unsaved:false}))})`);
   }else{
    check('discarded slot and replaced recovery sources are collected on the following restart',!fs.existsSync(retained.slot)&&!fs.existsSync(retained.recovery));
    check('the source saved in a project remains durable after all transient references are gone',fs.existsSync(owned.path));
   }
   result.ok=true;return;
  }
  await ui.click('button[aria-label="Settings"]');await until('!!document.querySelector(".settings2")');await ui.click('[data-section=plugins]');await until('!!document.querySelector("[data-install-plugin]")&&!document.querySelector(".plugin-settings[aria-busy=true]")');await ui.click('[data-install-plugin]');await until('document.querySelectorAll(".plugin-row").length===1');await ui.click('.plugin-row');await ui.click('[data-trust-extension]');await until('(await window.api.pluginsExtensionStatus()).some(s=>s.state==="running")');key=(await q('window.api.pluginsList()'))[0].key;
  const {ExtensionMedia}=require('../../electron/plugins/extensionMedia.cjs'),originalImport=ExtensionMedia.prototype.import;
  let inspected,stagedFile;
  const inspectionStarted=new Promise(resolve=>{inspected=resolve;});
  ExtensionMedia.prototype.import=async function(...args){
   const inspectFile=this.inspectFile;
   this.inspectFile=(file,signal)=>new Promise((_resolve,reject)=>{
    stagedFile=file;
    signal.addEventListener('abort',()=>reject(Error('Fixture inspection interrupted')),{once:true});
    inspected();
   });
   try{return await originalImport.apply(this,args);}finally{this.inspectFile=inspectFile;}
  };
  try{
   await q(`(()=>{window.mediaImportResult=null;window.api.pluginsExtensionExecute('studio.media.cancelable-import',${JSON.stringify(fixtures.tone)}).then(value=>window.mediaImportResult=value,error=>window.mediaImportResult={error:error.message});return true;})()`);
   await Promise.race([inspectionStarted,wait(3000).then(()=>{throw Error('Media inspection did not start');})]);
   const job=(await q('window.api.pluginsExtensionStatus()')).find(item=>item.key===key);
   assert.equal(await q(`window.api.pluginsExtensionCancelJob(${JSON.stringify(key)},${JSON.stringify(job.generation)},${JSON.stringify(job.jobs[0].operation)})`),true);
   await until('!!window.mediaImportResult');
   check('canceling a pending media inspection cleans up and keeps the activation running',await q(`window.mediaImportResult.canceled===true&&(await window.api.pluginsExtensionStatus()).some(item=>item.key===${JSON.stringify(key)}&&item.state==='running'&&item.jobs.length===0)`)&&!fs.existsSync(stagedFile)&&fs.existsSync(fixtures.tone));
  }finally{ExtensionMedia.prototype.import=originalImport;}
  const before=await q('JSON.stringify(window.__fve.rawProject())');artifact=await command('make',{path:fixtures.tone,name:'Generated speech'});check('decoded generated audio returns an opaque handle and keeps the project unchanged',artifact.type==='audio'&&Math.abs(artifact.duration-.5)<.01&&!artifact.path&&!fs.existsSync(fixtures.tone)&&await q(`JSON.stringify(window.__fve.rawProject())===${JSON.stringify(before)}&&window.__fve.history().past.length===0`));
  await command('preview',{id:artifact.id});await until('!!document.querySelector("[data-extension-media-preview] video")&&document.querySelector("[data-extension-media-preview] video").readyState>=2');check('preview decodes the owned copy without autoplay',await q('document.querySelector("[data-extension-media-preview] video").paused'));await q('document.querySelector("[data-extension-media-preview] .play-btn").click()');await until('document.querySelector("[data-extension-media-preview] video").currentTime>.05');check('shared preview transport plays the generated audio',true);await q('document.querySelector("[data-extension-media-preview] .play-btn").click()');
  await command('preview',{id:artifact.id});
  await assert.rejects(command('release',{id:artifact.id}),/Close the preview/);
  check('reopening the same artifact keeps its active preview protected',await q('!!document.querySelector("[data-extension-media-preview]")'));
  await win.webContents.capturePage({},{stayHidden:true,stayAwake:true}).then(image=>fs.writeFileSync(path.join(dir,'generated-preview.png'),image.toPNG()));
  await q('document.querySelector("[data-extension-media-preview] .peek-actions>.btn-primary").click()');await until('!document.querySelector("[data-extension-media-preview]")&&window.__fve.rawProject().audioClips.length===1');const owned=await q('window.__fve.rawProject().media[0]');check('preview Add adopts durable media and places it in one Undo step',owned.path.includes(path.sep+'owned'+path.sep)&&fs.existsSync(owned.path)&&await q('window.__fve.history().past.length===1'));await q('window.__fve.dispatch({type:"undo"})');await until('window.__fve.rawProject().audioClips.length===0');check('Undo removes the generated media and clip together',await q('window.__fve.rawProject().media.length===0'));await q('window.__fve.dispatch({type:"redo"})');await until('window.__fve.rawProject().audioClips.length===1');check('Redo restores usable owned media',fs.existsSync(owned.path));await q('window.__fve.dispatch({type:"undo"})');await until('window.__fve.rawProject().media.length===0');
  await q(`window.__fve.load(${JSON.stringify({...base,layerState:{'audio:0':{locked:true}}})})`);await assert.rejects(command('place',{id:artifact.id,start_sec:0}),/locked/);check('generated placement respects target locks without partial media import',await q('window.__fve.rawProject().media.length===0&&window.__fve.history().past.length===0'));await q(`window.__fve.load(${JSON.stringify(base)})`);
  const captions=await command('read-captions');await command('write-captions',{documentId:captions.documentId,revision:captions.revision,mode:'append',cues:[]});check('empty caption append does not add an Undo entry',await q('window.__fve.history().past.length===0'));await command('write-captions',{documentId:captions.documentId,revision:captions.revision,mode:'replace',cues:[{text:'Generated caption',start_sec:0,end_sec:1}]});check('caption replacement commits through one Undo step',await q('window.__fve.rawProject().textClips.length===1&&window.__fve.rawProject().textClips[0].text==="Generated caption"&&window.__fve.history().past.length===1'));await assert.rejects(command('write-captions',{documentId:captions.documentId,revision:captions.revision,mode:'replace',cues:[]}),/stale/);check('stale caption writes are rejected',true);await q('window.__fve.dispatch({type:"undo"})');await until('window.__fve.rawProject().textClips[0].text==="Original cue"');
  for(const [type,file,lane] of [['image',fixtures.png,'overlay'],['video',fixtures.video,'video']]){const media=await command('make',{path:file,name:'Generated '+type});check(type+' output decodes before insertion',media.type===type&&media.width===64&&media.height===36&&!fs.existsSync(file));await command('place',{id:media.id,lane,...(lane==='video'?{index:0}:{start_sec:0})});check(type+' placement uses one new Undo step',await q(`window.__fve.rawProject().${lane==='overlay'?'overlayClips':'videoClips'}.length===1&&window.__fve.history().past.length===1`));await q('window.__fve.dispatch({type:"undo"})');await until('window.__fve.rawProject().media.length===0');await command('release',{id:media.id});}
  await command('preview',{id:artifact.id});await until('!!document.querySelector("[data-extension-media-preview]")');await q(`window.__fve.load(${JSON.stringify({...base,id:'another-document'})})`);await until('!document.querySelector("[data-extension-media-preview]")');check('switching documents closes generated previews',true);
  await command('place',{id:artifact.id,start_sec:.25});await command('release',{id:artifact.id});
  const retained={};
  for(const label of ['orphan','recovery','slot']){
   const input=path.join(dir,'retention-'+label+'.wav');fs.writeFileSync(input,require('../fixtures/extensionAudio.cjs').wav());
   const item=await command('make',{path:input,name:'Retention '+label});await command('place',{id:item.id,start_sec:2});
   retained[label]=await q(`window.__fve.rawProject().media.find(item=>item.name===${JSON.stringify('Retention '+label)}).path`);
   await q('window.__fve.dispatch({type:"undo"})');await until('window.__fve.rawProject().audioClips.length===1');await command('release',{id:item.id});
   check(label+' source remains available after Undo during its creating session',fs.existsSync(retained[label]));
  }
  fs.writeFileSync(path.join(dir,'retention.json'),JSON.stringify(retained));
  await q(`window.api.pluginsExtensionStop(${JSON.stringify(key)})`);await until('(await window.api.pluginsExtensionStatus()).length===0');check('release and extension shutdown preserve adopted timeline audio',await q('window.__fve.rawProject().audioClips.length===1')&&fs.existsSync(owned.path));await assert.rejects(q(`window.api.pluginsExtensionInsertArtifact(${JSON.stringify(key)},${JSON.stringify({id:artifact.id})})`),/no longer active/);check('stopped generations cannot insert late results',true);await q(`window.api.pluginsRemove(${JSON.stringify(key)})`);check('removing the package retains generated project-owned audio',fs.existsSync(owned.path)&&await q('(await window.api.pluginsList()).length===0'));const saved=await q('window.__fve.rawProject()');fs.writeFileSync(path.join(dir,'saved-project.json'),JSON.stringify(saved));
  const savedFile=path.join(dir,'durable.clipcraft.json'),savedResult=await q(`window.api.saveProjectAgent(${JSON.stringify(JSON.stringify(saved))},${JSON.stringify(savedFile)},null)`);
  check('the real project save pins its generated source before publication',savedResult.file===savedFile&&fs.existsSync(savedFile));
  const snapshot=(file,id)=>({...base,id,media:[{...owned,path:file}],audioClips:[{id:'snapshot-audio',mediaId:owned.id,start:0,in:0,out:.5,speed:1,layer:0}]});
  await q(`window.api.slotWrite(${JSON.stringify({id:'media-retention-slot',projectJson:JSON.stringify(snapshot(retained.slot,'media-retention-slot')),title:'Retained media',updatedAt:Date.now()})})`);
  await q(`window.api.writeProjectRecovery(${JSON.stringify(JSON.stringify({savedAt:Date.now(),project:snapshot(retained.recovery,'media-retention-recovery'),unsaved:true}))})`);
  check('native recovery publishes its protected media snapshot atomically',JSON.parse(await q('window.api.readProjectRecovery()')).project.id==='media-retention-recovery');
  check('native generated-media workflow keeps the app hidden',!win.isVisible());check('native generated-media workflow has no renderer errors',result.errors.length===0);result.ok=true;
 }catch(e){result.error=e.stack;try{result.dom=await q('document.body.innerText.slice(-5000)');}catch{}}
 finally{dialog.showOpenDialog=original.open;dialog.showMessageBox=original.message;fs.writeFileSync(path.join(dir,process.env.FVE_EXTENSION_MEDIA_REOPEN==='2'?'collected-result.json':process.env.FVE_EXTENSION_MEDIA_REOPEN==='1'?'reopen-result.json':'result.json'),JSON.stringify(result,null,2));app.exit(result.ok?0:1);}
};
