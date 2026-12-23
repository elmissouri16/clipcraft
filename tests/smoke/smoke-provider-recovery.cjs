// The real main-process provider layer under the real CraftAI panel, against a local stand-in for a service.
// FVE_SMOKE_MODE=provider-recovery.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),settings=require('../../electron/system/settings.cjs');
module.exports=async(win,app,dir)=>{
 const q=js=>win.webContents.executeJavaScript(js),wait=ms=>new Promise(r=>setTimeout(r,ms));
 const until=async(js,ms=40000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await q(js))return;await wait(60);}throw Error('Timeout: '+js);};
 const click=selector=>q(`document.querySelector(${JSON.stringify(selector)}).click()`);
 const result={checks:[],errors:[]},check=(name,value)=>{assert.ok(value,name);result.checks.push(name);};
 const capture=async name=>fs.writeFileSync(path.join(dir,name+'.png'),(await win.capturePage()).toPNG());
 win.webContents.setBackgroundThrottling(false);win.webContents.on('console-message',(_e,level,message)=>{if(level>=3)result.errors.push(message);});
 const asked=[],chat=(finish_reason,message)=>({choices:[{finish_reason,message}]}),rename=args=>chat('tool_calls',{tool_calls:[{id:'a',function:{name:'set_project',arguments:args}}]});
 // Unreadable arguments, a reply cut off by its budget, the corrected call, a dropped connection, the answer.
 const script=[rename('{"name":"Must not apply"'),chat('length',{content:'Let me'}),rename('{"name":"Renamed after recovery"}'),null,chat('stop',{content:'The project is renamed.'})];
 const server=require('node:http').createServer((req,res)=>{let body='';req.on('data',c=>body+=c);req.on('end',()=>{asked.push(JSON.parse(body));const next=script[asked.length-1];if(!next)return req.socket.destroy();res.setHeader('content-type','application/json');res.end(JSON.stringify(next));});});
 try{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  settings.setFirstRun({tourSeen:true,packPromptSeen:true});settings.save({provider:'ollama',model:'stand-in',baseUrl:`http://127.0.0.1:${server.address().port}`});
  await until('!!window.__fve&&!!document.querySelector(".home-frame-card")');await click('.home-frame-card');await until('!!document.querySelector(".topbar")');await q('document.querySelector(".welcome-go")?.click()');
  await until('!!document.querySelector(".pilot-fab")');await click('.pilot-fab');await until('!!document.querySelector(".pilot-input textarea")');
  await q(`(()=>{const el=document.querySelector('.pilot-input textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'Rename the project.');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await until('!document.querySelector("button[aria-label=Send]").disabled');await click('button[aria-label=Send]');
  await until('!!document.querySelector("button[aria-label=Stop]")');await until('!document.querySelector("button[aria-label=Stop]")');
  check('unreadable arguments are answered and never applied',/not valid JSON/.test(asked[1].messages.at(-1).content)&&asked[1].messages.at(-2).tool_calls[0].function.arguments==='{}');
  check('a cut-off reply is asked for again with more room',asked[2].max_tokens>asked[1].max_tokens);
  check('the request survives a dropped connection and finishes',asked.length===5&&await q('window.__fve.rawProject().name==="Renamed after recovery"&&!document.querySelector(".pilot-error")&&document.body.innerText.includes("The project is renamed.")'));
  await wait(600);await capture('provider-recovery');
 }catch(error){result.error=error.stack;try{await capture('failure');result.dom=await q('document.body.innerText.slice(-1800)');}catch{}}
 server.close();result.asked=asked.length;
 fs.writeFileSync(path.join(dir,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));app.exit(result.error?1:0);
};
