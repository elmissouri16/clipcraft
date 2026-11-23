const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
module.exports=async(win,app,dir)=>{
 const {dialog,nativeImage}=require('electron'),fixture=JSON.parse(fs.readFileSync(path.join(dir,'fixtures.json'))),original={open:dialog.showOpenDialog,message:dialog.showMessageBox},result={ok:false,checks:[],errors:[],userData:app.getPath('userData')},ff=require('../../electron/media/ffmpeg.cjs');
 const {ExtensionExports}=require('../../electron/plugins/extensionExports.cjs'),assertExport=ExtensionExports.prototype.assert,frames=new Set(),hosts=new Set();ExtensionExports.prototype.assert=function(record){hosts.add(this);if(record.target)frames.add(record.target.frameDir);return assertExport.call(this,record);};
 const {TextStream}=require('../../electron/export/textstream.cjs'),textMethods=Object.fromEntries(['add','finish','kill'].map(name=>[name,TextStream.prototype[name]])),textRecords=new Map();let lastRequest=null,lastProgress=null;
 const openFile=fs.openSync;let injectFifoExit=false,fifoExit=null;
 fs.openSync=function(file,flags,...args){
  const fd=openFile.call(fs,file,flags,...args),stream=injectFifoExit&&flags===(fs.constants.O_WRONLY|fs.constants.O_NONBLOCK)&&[...textRecords.keys()].find(stream=>stream.fifo===file);
  if(stream){
   injectFifoExit=false;stream.proc.kill('SIGKILL');
   try{for(const until=Date.now()+2000;;){try{const probe=openFile.call(fs,file,flags);fs.closeSync(probe);}catch(error){if(error.code==='ENXIO')break;throw error;}if(Date.now()>until)throw Error('Injected encoder did not close its FIFO reader');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1);}}
   catch(error){fs.closeSync(fd);throw error;}
   fifoExit={pid:stream.proc.pid,file,readerClosedAfterProbe:true};fs.writeFileSync(path.join(dir,'fifo-exit-checkpoint.json'),JSON.stringify(fifoExit,null,2));
  }
  return fd;
 };
 const progressMethod=ExtensionExports.prototype.progress;
 ExtensionExports.prototype.progress=function(owner,id,input){lastProgress={id,...input};return progressMethod.call(this,owner,id,input);};
 for(const name of Object.keys(textMethods))TextStream.prototype[name]=function(...args){textRecords.set(this,{method:name,at:Date.now()});return textMethods[name].apply(this,args);};
 const diagnostics=()=>{const value={at:Date.now(),checks:result.checks,lastRequest,lastProgress,text:[...textRecords].map(([stream,record])=>({...record,file:stream.file,pid:stream.proc.pid,exitCode:stream.proc.exitCode,signalCode:stream.proc.signalCode,frames:stream.count,queued:stream.queued,waiters:stream.waiters?.length,failed:stream.failed?.message,fifo:!!stream.fifo}))};fs.writeFileSync(path.join(dir,'diagnostics.json'),JSON.stringify(value,null,2));};
 const diagnosticTimer=setInterval(diagnostics,1000);
 const q=source=>win.webContents.executeJavaScript('(async()=>('+source+'))()'),ui=require('./pluginSettingsUi.cjs')(win),wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),check=(name,value)=>{assert.ok(value,name);result.checks.push(name);diagnostics();};
 const until=async predicate=>{for(let end=Date.now()+45000;Date.now()<end;){if(typeof predicate==='string'?await q(predicate):await predicate())return;await wait(30);}throw Error('Timed out: '+predicate);};
 const command=(id,input={})=>q(`window.api.pluginsExtensionExecute(${JSON.stringify('fixture.exports.'+id)},${JSON.stringify(input)})`),status=()=>command('status'),snapshot=()=>q('window.__fve.rawProject()'),render=input=>{lastRequest=input;diagnostics();return command('render',input);};
 const launch=async input=>{lastRequest=input;diagnostics();await q(`(()=>{window.renderResult=null;window.api.pluginsExtensionExecute('fixture.exports.render',${JSON.stringify(input)}).then(value=>window.renderResult=value,error=>window.renderResult={error:error.message});return true})()`);};
 const close=async()=>{await until('!document.querySelector(".modal-backdrop")||!!document.querySelector(".export-file-name")||!!document.querySelector(".error-log")');await q('(()=>{const root=[...document.querySelectorAll(".modal-backdrop")].at(-1);if(root)[...root.querySelectorAll("button")].find(button=>["OK","Close"].includes(button.textContent.trim()))?.click();return true})()');await until('!document.getElementById("export-title")');};
 const frame=(file,at,name)=>{const target=path.join(dir,name+'.png');require('node:child_process').execFileSync(ff.ffmpegPath,['-v','error','-ss',String(at),'-i',file,'-frames:v','1',target],{stdio:'pipe'});return nativeImage.createFromPath(target);};
 let installArchive=fixture.archive;dialog.showOpenDialog=async()=>({canceled:false,filePaths:[installArchive]});dialog.showMessageBox=async()=>({response:1});win.webContents.setBackgroundThrottling(false);win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)result.errors.push(message);});
 try{
  await until('!!window.__fve&&!!document.querySelector(".home-frame-card")');await q('window.api.pluginsInstall()');const key=(await q('window.api.pluginsList()'))[0].key;await q(`window.api.pluginsExtensionTrust(${JSON.stringify(key)})`);
  const unavailable=await render({file_path:path.join(dir,'home.mp4')});check('Home cannot render an absent document',/No project/.test(unavailable.error)&&!fs.existsSync(path.join(dir,'home.mp4')));
  await ui.click('.home-frame-card');await until('!!document.querySelector(".topbar")');await q('document.querySelector(".welcome-go")?.click()');
  const blue=path.join(dir,'blue.png'),red=path.join(dir,'red.png');for(const [file,color] of [[blue,[180,50,20,255]],[red,[20,40,200,255]]])fs.writeFileSync(file,nativeImage.createFromBitmap(Buffer.from(color),{width:1,height:1}).resize({width:320,height:180}).toPNG());
  const project={id:'extension-render',name:'SDK export proof',width:320,height:180,fps:12,media:[{id:'blue',name:'Blue',path:blue,poster:blue,type:'image',width:320,height:180},{id:'red',name:'Red',path:red,poster:red,type:'image',width:320,height:180}],videoClips:[{id:'first',mediaId:'blue',in:0,out:1,speed:1},{id:'second',mediaId:'red',in:0,out:1,speed:1}],textClips:[],audioClips:[],overlayClips:[],effectClips:[]};
  await q(`window.__fve.load(${JSON.stringify(project)})`);await until('window.__fve.rawProject().id==="extension-render"');
  const invalid=await render({file_path:path.join(dir,'bad.mp4'),fps:17});check('malformed export options reject before rendering',/fps/.test(invalid.error)&&!fs.existsSync(path.join(dir,'bad.mp4')));
  const stale=await render({file_path:path.join(dir,'stale.mp4'),documentId:'old-document'});check('stale explicit document IDs reject',/no longer open/.test(stale.error)&&!fs.existsSync(path.join(dir,'stale.mp4')));
  await command('mode','caption');const full=path.join(dir,'full.mp4'),before=await snapshot(),history=await q('window.__fve.history().past.length');
  const rendered=await render({file_path:full,quality:'low',fps:24,crf:22,encoder_preset:'ultrafast'});result.full=rendered;assert.ok(rendered.ok,rendered.error);await until('!!document.querySelector(".export-file-name")');check('native export UI attributes the requesting extension',await q('document.querySelector(".modal-backdrop").innerText.includes("Requested by Render workbench")'));fs.writeFileSync(path.join(dir,'export-complete.png'),(await win.capturePage()).toPNG());
  const probe=await ff.probe(full);check('SDK returns a verified completed MP4',fs.statSync(full).size===rendered.size&&probe.width===320&&probe.height===180&&probe.fps===24&&Math.abs(probe.duration-2)<.1&&rendered.metadata.duration_sec===probe.duration&&rendered.metadata.audio_codec===probe.acodec&&rendered.metadata.has_audio===probe.hasAudio);
  const current=await snapshot();check('render settings do not rewrite project export preferences',JSON.stringify(current.exportSettings)===JSON.stringify(before.exportSettings)&&current.crf===before.crf&&current.fps===before.fps);check('extension export runs native preparation with one Undo',current.textClips.length===1&&await q(`window.__fve.history().past.length===${history+1}`));
  const progress=(await status()).progress;result.progress=progress;check('SDK receives bounded monotonic real pipeline progress',progress.length>0&&progress.at(-1).progress===1&&progress.every((p,index)=>p.progress>=0&&p.progress<=1&&(!index||p.progress>=progress[index-1].progress)&&!('project' in p)));
  const bitmap=frame(full,.6,'encoded-caption').getBitmap();let bright=0;for(let i=0;i<bitmap.length;i+=4)if(bitmap[i]>180&&bitmap[i+1]>180&&bitmap[i+2]>180)bright++;result.brightPixels=bright;check('hook-prepared caption appears in the actual SDK video',bright>30);await close();
  const imported=await command('import',full);check('rendered files work with normal extension media import/preview',imported.type==='video'&&imported.duration>1.9&&await q('!!document.querySelector("[data-extension-media-preview]")'));await q(`document.querySelector('[data-extension-media-preview] button[aria-label="Back to the project (Esc)"]')?.click()`);await until('!document.querySelector("[data-extension-media-preview]")');
  const old=fs.readFileSync(full),refused=await render({file_path:full});check('existing output requires explicit overwrite',/already exists/.test(refused.error)&&fs.readFileSync(full).equals(old));
  if(process.platform==='darwin'&&!process.env.FVE_PLAIN_FRAME_PIPES){
   await command('mode','none');
   // Use an uncached text raster so this request actually opens a FIFO.
   await q('window.__fve.dispatch({type:"setProject",patch:{width:322}})');
   injectFifoExit=true;
   const failed=await render({file_path:full,overwrite:true,range:{start_sec:0,end_sec:.5},encoder_preset:'ultrafast'});
   result.fifoExit={...fifoExit,result:failed};
   check('encoder exit between FIFO probe and open returns an error without freezing or replacing output',!!fifoExit&&!failed.ok&&/Text layer|stopped|FFmpeg/i.test(failed.error)&&fs.readFileSync(full).equals(old));
   await close();check('editor responds after the injected FIFO reader exit',await q('window.__fve.rawProject().id==="extension-render"'));
   await q('window.__fve.dispatch({type:"setProject",patch:{width:320}})');
  }
  await command('mode','none');const section=path.join(dir,'section.mp4'),ranged=await render({file_path:section,range:{start_sec:.8,end_sec:1.6},bitrate_mbps:1.5,encoder_preset:'ultrafast'});assert.ok(ranged.ok,ranged.error);const sectionProbe=await ff.probe(section);check('arbitrary section render uses exact timeline boundaries',Math.abs(sectionProbe.duration-.8)<.1&&ranged.settings.mode==='bitrate'&&ranged.settings.bitrateMbps===1.5);const start=frame(section,.05,'section-start').getBitmap(),end=frame(section,.6,'section-end').getBitmap();check('section output contains the expected source frames',start[0]>start[2]+80&&end[2]>end[0]+80);await close();
  result.formats=[];
  const beforeCut=await render({file_path:path.join(dir,'before-cut.mp4'),range:{start_sec:.96,end_sec:.99},encoder_preset:'ultrafast',showCompletion:false});
  assert.ok(beforeCut.ok,beforeCut.error);
  const beforeCutPixel=frame(beforeCut.file,0,'before-cut').getBitmap();
  check('a sub-frame range before a cut starts with the picture already on screen',beforeCutPixel[0]>beforeCutPixel[2]+80);
  for(const format of ['mov','mkv','webm']){
   const file=path.join(dir,'native-format.'+format),value=await render({format,file_path:file,range:{start_sec:0,end_sec:1.5},crf:18,encoder_preset:'ultrafast',showCompletion:false});assert.ok(value.ok,value.error);const probed=await ff.probe(file),header=fs.readFileSync(file).subarray(0,128);result.formats.push({format,result:value,probe:probed});
   check('SDK '+format+' uses the actual native container and codecs',value.settings.format===format&&probed.vcodec===(format==='webm'?'vp9':'h264')&&probed.acodec===(format==='webm'?'opus':'aac')&&value.metadata.container===probed.container&&Math.abs(probed.duration-1.5)<.1&&(format==='mov'?header.includes(Buffer.from('qt  ')):header.includes(Buffer.from(format==='webm'?'webm':'matroska'))));
   const pixels=frame(file,.6,'format-'+format).getBitmap();let white=0;for(let i=0;i<pixels.length;i+=4)if(pixels[i]>180&&pixels[i+1]>180&&pixels[i+2]>180)white++;check(format+' retains composited caption pixels in its encoded frames',white>30);
  }
  const incompatible=await render({format:'webm',file_path:path.join(dir,'wrong-format.mp4')});check('SDK refuses mismatched output suffix before publication',/extension/.test(incompatible.error)&&!fs.existsSync(path.join(dir,'wrong-format.mp4')));
  const chosenDefault=await render({format:'webm',name:'WebM default',encoder_preset:'ultrafast',showCompletion:false});check('SDK default output selection uses the requested format extension',chosenDefault.ok&&chosenDefault.file.endsWith('.webm')&&chosenDefault.settings.codecFamily==='vp9');
  const tone=path.join(dir,'off-range-tone.wav');
  fs.writeFileSync(tone,require('../fixtures/extensionAudio.cjs').wav());
  const extraMedia=[
   {...project.media[0],id:'prefix-source',name:'Prefix source'},
   {...project.media[1],id:'suffix-source',name:'Suffix source'},
   {...project.media[1],id:'overlay-source',name:'Overlay source'},
   {id:'tone-source',name:'Tone source',path:tone,type:'audio',hasAudio:true,duration:.5},
  ];
  const fadeProject={...project,id:'transition-section',exportSettings:{preset:'custom',format:'mkv',custom:{codec:'vp9'}},
   media:[...project.media,...extraMedia],
   videoClips:[
    {id:'prefix',mediaId:'prefix-source',in:0,out:1,speed:1},
    {...project.videoClips[0],out:3},
    {...project.videoClips[1],out:3,transition:{type:'fade',duration:1}},
    {id:'suffix',mediaId:'suffix-source',in:0,out:1,speed:1},
   ],
   overlayClips:[{id:'later-overlay',mediaId:'overlay-source',start:4.5,in:0,out:1,speed:1}],
   audioClips:[{id:'earlier-tone',mediaId:'tone-source',start:.5,in:0,out:.5,speed:1}],
  };
  await q(`window.__fve.load(${JSON.stringify(fadeProject)})`);
  const fadeFull=path.join(dir,'full-fade.mp4'),fadeSection=path.join(dir,'fade-section.mp4'),vp9File=path.join(dir,'inherited-vp9.mkv');
  const fadeRange={start_sec:3.25,end_sec:3.75},renderOptions={encoder_preset:'ultrafast',showCompletion:false};
  const fullFadeResult=await render({...renderOptions,file_path:fadeFull});
  assert.ok(fullFadeResult.ok,fullFadeResult.error);
  const offlineProject={...fadeProject,media:fadeProject.media.map(item=>extraMedia.includes(item)?{...item,path:path.join(dir,'offline-'+item.id+path.extname(item.path))}:item)};
  await q(`window.__fve.load(${JSON.stringify(offlineProject)})`);
  const sectionFadeResult=await render({...renderOptions,file_path:fadeSection,range:fadeRange});
  assert.ok(sectionFadeResult.ok,sectionFadeResult.error);
  const pixel=(file,at,name)=>[...frame(file,at,name).getBitmap().subarray(0,3)];
  const samePixel=(a,b)=>a.every((channel,index)=>Math.abs(channel-b[index])<12);
  const opening=pixel(fadeFull,3.25,'full-fade-opening'),closing=pixel(fadeFull,3.5,'full-fade-closing');
  check('a section within a fade matches the source timeline with unrelated media offline',!samePixel(opening,closing)&&samePixel(opening,pixel(fadeSection,0,'section-fade-opening'))&&samePixel(closing,pixel(fadeSection,.25,'section-fade-closing'))&&Math.abs((await ff.probe(fadeSection)).duration-.5)<.08);
  const inheritedVp9=await render({...renderOptions,file_path:vp9File,range:fadeRange,crf:60});
  check('Matroska export accepts CRF 60 with inherited VP9',inheritedVp9.ok&&inheritedVp9.settings.crf===60&&(await ff.probe(vp9File)).vcodec==='vp9');
  const missingTransitionSource={...offlineProject,media:offlineProject.media.map(item=>item.id==='red'?{...item,path:path.join(dir,'missing-red.png')}:item)};
  await q(`window.__fve.load(${JSON.stringify(missingTransitionSource)})`);
  const missingSection=path.join(dir,'missing-section.mp4');
  const missingResult=await render({...renderOptions,file_path:missingSection,range:fadeRange});
  check('a missing source inside the transition blocks export',!missingResult.ok&&/missing/i.test(missingResult.error)&&!fs.existsSync(missingSection));
  await close();
  const cutProject={...project,id:'range-cut-grid',fps:30};
  await q(`window.__fve.load(${JSON.stringify(cutProject)})`);
  const cutFile=path.join(dir,'range-across-cut.mp4');
  const cut=await render({...renderOptions,file_path:cutFile,range:{start_sec:.976,end_sec:1.014}});
  assert.ok(cut.ok,cut.error);
  const afterCutPixel=pixel(cutFile,.033,'range-second-frame');
  check('a short range across a cut includes the picture after the cut',afterCutPixel[2]>afterCutPixel[0]+80);
  const offGrid={...cutProject,id:'range-ignores-offline',media:cutProject.media.map((item,index)=>index?item:{...item,path:path.join(dir,'offline-still.png')}),
   videoClips:[{...cutProject.videoClips[0],out:1.01},cutProject.videoClips[1]],
   effectClips:[{id:'missing-later-effect',fx:'plugin:sample.pack/wash@'+'a'.repeat(64),start:1.5,duration:.5,strength:1}],
  };
  await q(`window.__fve.load(${JSON.stringify(offGrid)})`);
  const afterFile=path.join(dir,'range-ignores-offline.mp4');
  const afterCut=await render({...renderOptions,file_path:afterFile,range:{start_sec:1.001,end_sec:1.008}});
  assert.ok(afterCut.ok,afterCut.error);
  const visiblePixel=pixel(afterFile,0,'range-ignores-offline');
  check('a range skips an offline still and a missing effect outside the rendered frames',visiblePixel[2]>visiblePixel[0]+80);
  await q(`window.__fve.load(${JSON.stringify(current)})`);
  await ui.click('.topbar .btn-export:not(.caret)');await until('!!document.querySelector(".export-ready")');
  const chooseFormat=async name=>{await ui.click('.export-ready [aria-label="Output format"]');await until('!!document.querySelector("[role=option]")');await q(`(()=>{const node=[...document.querySelectorAll('[role=option]')].find(node=>node.textContent.trim()===${JSON.stringify(name)});node.click();})()`);};
  await chooseFormat('QuickTime MOV');await q(`(()=>{const node=[...document.querySelectorAll('.export-ready button')].find(node=>node.textContent.startsWith('Browse'));node.click();})()`);await until('document.querySelector(".x-path").textContent.endsWith("ui-export.mov")');
  await chooseFormat('WebM');await until('document.querySelector(".x-path").textContent==="Not chosen yet"');check('changing native formats clears the previously chosen destination',true);await q(`(()=>{const node=[...document.querySelectorAll('.export-ready button')].find(node=>node.textContent.startsWith('Browse'));node.click();})()`);await until('document.querySelector(".x-path").textContent.endsWith("ui-export.webm")');
  await ui.click('.export-ready .x-details-toggle');await until('!!document.querySelector(".export-summary")');check('native WebM summary reports its actual VP9 and Opus settings',await q('document.querySelector(".export-summary").innerText.includes("VP9")&&document.querySelector(".export-summary").innerText.includes("Opus")&&!document.querySelector(".export-summary").innerText.includes("AAC")'));
  fs.writeFileSync(path.join(dir,'native-format-selector.png'),(await win.webContents.capturePage()).toPNG());await ui.click('.export-ready .x-foot .btn-primary');await until('!!document.querySelector(".export-file-name")');const userOutput=await ff.probe(path.join(dir,'ui-export.webm'));check('native format selector exports actual WebM and persists its format preference',userOutput.vcodec==='vp9'&&userOutput.acodec==='opus'&&(await snapshot()).exportSettings.format==='webm');await close();
  const overwritten=await render({file_path:full,overwrite:true,range:{start_sec:0,end_sec:.5},encoder_preset:'ultrafast'});check('explicit overwrite atomically publishes the new video',overwritten.ok&&Math.abs((await ff.probe(full)).duration-.5)<.1);await close();
  const protectedBytes=fs.readFileSync(full);await q(`window.__fve.dispatch({type:'setProject',patch:{media:[...window.__fve.rawProject().media,{id:'rendered-source',path:${JSON.stringify(full)},type:'video',duration:.5,width:320,height:180}]}})`);await until('window.__fve.rawProject().media.some(media=>media.id==="rendered-source")');const protectedResult=await render({file_path:full,overwrite:true,encoder_preset:'ultrafast'});result.protected=protectedResult;check('source media cannot be overwritten by an extension render',/different from source media/.test(protectedResult.error)&&fs.readFileSync(full).equals(protectedBytes));await close();await q(`window.__fve.load(${JSON.stringify(project)})`);await until('window.__fve.rawProject().media.length===2');
  await command('mode','validate-cancel');const refusedFile=path.join(dir,'refused.mp4'),validation=await render({file_path:refusedFile});check('validation refusal prevents SDK output publication',/Export refused/.test(validation.error)&&!fs.existsSync(refusedFile));await close();
  await command('mode','wait');const canceledFile=path.join(dir,'canceled.mp4');await launch({file_path:canceledFile});await until(async()=>(await status()).hookStarted);await command('cancel');await until('!!window.renderResult');check('AbortSignal cancels a pending native preparation',await q('window.renderResult.name==="AbortError"')&&!fs.existsSync(canceledFile));await until(async()=>(await status()).hookAborted);await until('!document.querySelector(".modal-backdrop")');
  await command('mode','wait');const uiCanceledFile=path.join(dir,'ui-canceled.mp4');await launch({file_path:uiCanceledFile});await until('!!document.querySelector("[data-extension-preparation]")');await ui.click('[data-extension-preparation] button');await until('!!window.renderResult');check('native Cancel rejects the SDK promise as cancellation',await q('window.renderResult.name==="AbortError"')&&!fs.existsSync(uiCanceledFile));
  await command('mode','cancel-encode');const encodeCanceled=path.join(dir,'encode-canceled.webm'),sentinel=Buffer.from('Preserve existing destination');fs.writeFileSync(encodeCanceled,sentinel);await q('window.__fve.dispatch({type:"setProject",patch:{width:1600,height:900,fps:30}})');await q('window.__fve.dispatch({type:"update",track:"video",id:"first",patch:{out:12}})');await until('window.__fve.rawProject().width===1600');const canceledEncode=await render({format:'webm',file_path:encodeCanceled,overwrite:true,quality:'ultra'});check('cancellation during encoding preserves the prior destination',canceledEncode.name==='AbortError'&&fs.readFileSync(encodeCanceled).equals(sentinel));await until('!document.querySelector(".modal-backdrop")');
  await command('mode','none');const stopEncodeFile=path.join(dir,'stop-encoding.mp4');fs.writeFileSync(stopEncodeFile,sentinel);await launch({file_path:stopEncodeFile,overwrite:true,quality:'ultra'});await until(async()=>(await status()).progress.some(update=>update.phase==='encode'));await q(`window.api.pluginsExtensionStop(${JSON.stringify(key)})`);check('Stop cancels an encoding job and preserves an older output',fs.readFileSync(stopEncodeFile).equals(sentinel));await until('!document.querySelector(".modal-backdrop")');await q(`window.api.pluginsExtensionTrust(${JSON.stringify(key)})`);
  await command('mode','wait');const stoppedFile=path.join(dir,'stopped.mp4');await launch({file_path:stoppedFile});await until(async()=>(await status()).hookStarted);await q(`window.api.pluginsExtensionStop(${JSON.stringify(key)})`);check('Stop drains extension rendering before returning',!fs.existsSync(stoppedFile)&&!(await q('window.api.pluginsExtensionStatus()')).length);await q(`window.api.pluginsExtensionTrust(${JSON.stringify(key)})`);await command('mode','none');await q(`window.__fve.load(${JSON.stringify(project)})`);await until('window.__fve.rawProject().width===320');const recovered=await render({name:'After restart',encoder_preset:'ultrafast'});check('a restarted activation can render after cleanup',recovered.ok&&path.dirname(recovered.file)===fs.realpathSync(dir)&&fs.existsSync(recovered.file));await close();
  await ui.click('button[aria-label="Settings"]');await until('!!document.querySelector(".settings2")');await ui.click('[data-section=plugins]');installArchive=fixture.exampleArchive;await until('document.querySelector("[data-install-plugin]")?.disabled===false');await ui.click('[data-install-plugin]');await until('document.querySelectorAll(".plugin-row").length===2');await q('[...document.querySelectorAll(".plugin-row")].find(row=>row.textContent.includes("Workbench views")).click()');await ui.click('[data-trust-extension]');await until('(await window.api.pluginsExtensionStatus()).some(job=>job.id==="clipcraft-examples.workbench"&&job.state==="running")');await ui.click('[data-extension-command="render"] button');await until('!!document.querySelector(".export-file-name")');check('optional workbench example renders through its native Commands UI',await q('document.querySelector(".export-file-path").textContent.includes("SDK export proof-")&&document.querySelector(".export-file").closest(".modal").innerText.includes("Workbench views")'));await close();await until('!!document.querySelector(".plugin-commands [role=status]")');check('example command reports the actual saved path',await q('document.querySelector(".plugin-commands [role=status]").textContent.includes("Video saved to ")'));const exampleKey=(await q('window.api.pluginsList()')).find(row=>row.manifest.id==='clipcraft-examples.workbench').key;await q(`window.api.pluginsExtensionStop(${JSON.stringify(exampleKey)})`);
  await until(()=>[...textRecords.keys()].every(stream=>stream.proc.exitCode!==null||stream.proc.signalCode!==null));check('all temporary text encoders exit before the native workflow finishes',true);
  result.frameDirectories=[...frames];check('native frame folders and extension render records are released',[...frames].every(folder=>!fs.existsSync(folder))&&[...hosts].every(host=>host.records.size===0));
  check('generic export workflow has no renderer errors',result.errors.length===0);result.ok=true;
 }catch(error){result.error=error.stack;try{result.state=await q('({text:document.body.innerText,project:window.__fve?.rawProject(),renderResult:window.renderResult})');result.status=await status();fs.writeFileSync(path.join(dir,'failure.png'),(await win.capturePage()).toPNG());}catch{}}
 finally{fs.openSync=openFile;clearInterval(diagnosticTimer);diagnostics();ExtensionExports.prototype.progress=progressMethod;for(const [name,method] of Object.entries(textMethods))TextStream.prototype[name]=method;ExtensionExports.prototype.assert=assertExport;win.hide();dialog.showOpenDialog=original.open;dialog.showMessageBox=original.message;fs.writeFileSync(path.join(dir,'result.json'),JSON.stringify(result,null,2));app.exit(result.ok?0:1);}
};
