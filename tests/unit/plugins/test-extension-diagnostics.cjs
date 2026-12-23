// What the user sees of extensions that start slowly, crash or log a lot, and the declared app version.
// Usage: node tests/unit/plugins/test-extension-diagnostics.cjs
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {createHost,sleep}=require('../../fixtures/extensionRuntimeHarness.cjs'),root=path.resolve(__dirname,'../../..');
const manifest=(id,extra={})=>({id,name:id.split('.')[1],activationEvents:['onStartupFinished'],...extra});
const settled=async(host,key)=>{for(let i=0;i<200&&host.active.has(key);i++)await sleep(20);return host.diagnostics().find(entry=>entry.key===key);};
(async()=>{
 const states=[],t=createHost({
  slow:{manifest:manifest('test.slow'),code:`exports.activate=()=>new Promise(resolve=>setTimeout(resolve,1500));`},
  quick:{manifest:manifest('test.quick'),code:`exports.activate=async c=>{await c.commands.register('ping',()=>'pong');};`},
  broken:{manifest:manifest('test.broken'),code:`exports.activate=()=>{throw Error('No licence file');};`},
  missing:{manifest:manifest('test.missing',{activationEvents:[]}),code:`exports.activate=async()=>{const file='./not-shipped.cjs';require(file);};`},
  thrown:{manifest:manifest('test.thrown',{activationEvents:[]}),code:`exports.activate=()=>{setTimeout(()=>{throw Error('Boom');},30);};`},
  exits:{manifest:manifest('test.exits',{activationEvents:[]}),code:`exports.activate=()=>{setTimeout(()=>process.exit(7),30);};`},
  chatty:{manifest:manifest('test.chatty',{activationEvents:[]}),code:`exports.activate=async c=>{for(let i=0;i<200;i++)c.log('line '+i);};`},
 },{onChanged:state=>states.push(state)}),{host}=t;
 try{
  // One slow or broken extension holds up nobody else.
  const startup=host.activate('onStartupFinished').then(()=>null,error=>error);
  for(let i=0;i<60&&host.active.get('quick')?.state!=='running';i++)await sleep(20);
  assert.equal(host.active.get('quick')?.state,'running');assert.notEqual(host.active.get('slow')?.state,'running','the slow one is still starting');
  const failure=await startup;assert.equal(host.active.get('slow').state,'running');assert.equal(await host.execute('test.quick.ping'),'pong');
  assert.equal(failure?.extension?.name,'broken');assert.match(failure.message,/No licence file/);
  // Crash text says what happened, without Node's require stack.
  await assert.rejects(host.start('missing'),error=>/Cannot find module '\.\/not-shipped\.cjs'/.test(error.message)&&!/Require stack/.test(error.message));
  await host.start('thrown');assert.equal((await settled(host,'thrown')).error,'Extension crashed: Boom');
  await host.start('exits');assert.equal((await settled(host,'exits')).error,'Extension process stopped unexpectedly (exit code 7)');
  // Many log lines cost a few state updates, and the last one is complete.
  states.length=0;await host.start('chatty');await sleep(400);
  const logs=state=>state.find?.(entry=>entry.key==='chatty')?.logs;
  assert.ok(states.length<15,'200 log lines sent '+states.length+' updates');
  assert.ok(host.diagnostics().find(entry=>entry.key==='chatty').logs.some(line=>line.message==='line 199'));
  if(logs(states.at(-1)))assert.equal(logs(states.at(-1)).at(-1).message,'line 199');
 }finally{await t.close();}
 // The SDK and the manifest check speak for the app they ship with.
 const {version}=require(path.join(root,'package.json')),fs=require('node:fs');
 assert.match(fs.readFileSync(path.join(root,'packages/plugin-sdk/src/authoring.cjs'),'utf8'),new RegExp("APP_VERSION='"+version.replaceAll('.','\\.')+"'"));
 const {validateManifest}=await import(pathToFileURL(path.join(root,'shared/pluginManifest.mjs')));
 const sample={id:'test.sample',name:'Sample',publisher:'Tests',version:'0.1.0',apiVersion:1,main:'dist/extension.cjs',contributes:{commands:[]}};
 assert.ok(validateManifest({...sample,minClipcraftVersion:version}));assert.throws(()=>validateManifest({...sample,minClipcraftVersion:'99.0.0'}));
 console.log('Extension startup, crash text, log updates and app version passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
