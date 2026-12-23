// The UI language in the real app (docs/design/localization.md): with settings.json { language: 'fr' } the shell
// renders in French, and with 'ar' in Arabic from right to left (FVE_SMOKE_MODE=language, tests/smoke/index.cjs).
// FVE_UI_LANGUAGE=es runs only that language. One isolated Vite server, one Electron profile per language.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),net=require('node:net');
(async()=>{
 const root=path.resolve(__dirname,'../../..'),base=fs.mkdtempSync(path.join(os.tmpdir(),'clipcraft-language-ui-'));
 const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
 const fd=fs.openSync(path.join(base,'runtime.log'),'w'),url='http://127.0.0.1:'+port;
 const vite=spawn(process.execPath,[path.join(root,'node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port',String(port),'--strictPort'],{cwd:root,stdio:['ignore',fd,fd]});const apps=[];
 const run=async language=>{
  const dir=path.join(base,language),launcher=path.join(dir,'launcher'),userData=path.join(dir,'user-data');
  for(const folder of [launcher,userData,path.join(dir,'settings-test')])fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(path.join(dir,'settings-test/settings.json'),JSON.stringify({firstRun:{tourSeen:true,packPromptSeen:true},language}));
  fs.writeFileSync(path.join(launcher,'package.json'),JSON.stringify({name:'clipcraft-language-test',version:require('../../../package.json').version,main:'main.cjs'}));
  fs.writeFileSync(path.join(launcher,'main.cjs'),`const {app}=require('electron');app.setPath('userData',${JSON.stringify(userData)});require(${JSON.stringify(path.join(root,'electron/main.cjs'))});`);
  const electron=spawn(process.env.ELECTRON_BIN||require('electron'),[launcher],{cwd:root,stdio:['ignore',fd,fd],env:{...process.env,FVE_SMOKE:dir,FVE_SMOKE_MODE:'language',FVE_UI_LANGUAGE:language,VITE_DEV_SERVER_URL:url}});apps.push(electron);
  const code=await new Promise(resolve=>{const timer=setTimeout(()=>{electron.kill('SIGKILL');resolve(-1);},120000);electron.once('exit',code=>{clearTimeout(timer);resolve(code);});});
  const result=JSON.parse(fs.readFileSync(path.join(dir,'result.json')));
  assert.equal(code,0,result.error);assert.ok(!result.error,result.error);assert.equal(result.userData,userData);assert.equal(result.noSandbox,false);
  assert.ok(result.ok,language+' UI: '+JSON.stringify({lang:result.lang,homeActions:result.homeActions,expected:result.expectedActions,newProject:result.newProject,railLanguage:result.railLanguage,railGeneral:result.railGeneral,railOverflow:result.railOverflow,selected:result.selected,englishLeft:result.englishLeft,direction:result.direction,errors:result.errors}));
  console.log(language+' UI in the real app passed; evidence: '+dir);
 };
 try{
  let ready=false;for(let i=0;i<400;i++){try{ready=(await fetch(url)).ok;}catch{}if(ready)break;await new Promise(r=>setTimeout(r,50));}assert.ok(ready,'Vite starts');
  // One after the other: the drag check needs a window that is not covered by another one.
  for(const language of process.env.FVE_UI_LANGUAGE?[process.env.FVE_UI_LANGUAGE]:['fr','ar'])await run(language);
 }finally{for(const app of apps)app.kill();vite.kill();fs.closeSync(fd);}
})().catch(error=>{console.error(error);process.exitCode=1;});
