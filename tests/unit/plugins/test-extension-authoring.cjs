const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
(async()=>{
 await require('../../../scripts/build-plugin-sdk.cjs').buildSdk();const sdk=require('../../../packages/plugin-sdk/dist/authoring.cjs'),dir=await fs.mkdtemp(path.join(os.tmpdir(),'clipcraft-node-author-')),source=path.join(dir,'extension'),checks=[];
 await sdk.createPlugin(source,{id:'studio.author',name:'Node author',publisher:'Fixture',template:'extension'});
 const entry=path.join(source,'src/extension.ts'),original=await fs.readFile(entry,'utf8'),config=await fs.readFile(path.join(source,'tsconfig.json'),'utf8');
 assert.equal((await sdk.checkPlugin(source)).typecheck,'passed');const built=await sdk.buildPlugin(source);assert.equal(built.manifest.main,'dist/extension.cjs');checks.push('Node template strictly checks and bundles a persistent activation entry');
 await fs.writeFile(entry,original.replace('export async function activate','export default async function activate'));
 await assert.rejects(sdk.checkPlugin(source),error=>error.code==='TYPECHECK_FAILED'&&/activate/.test(error.details));
 await fs.writeFile(path.join(source,'src/message.ts'),'export const message = "aliased";');
 const aliased=JSON.parse(config);aliased.compilerOptions.paths={'local-message':['./src/message.ts']};
 await fs.writeFile(path.join(source,'tsconfig.json'),JSON.stringify(aliased));
 await fs.writeFile(entry,'import { message } from "local-message"; export function activate() { return message.toUpperCase(); }');
 const aliasBuild=await sdk.buildPlugin(source);assert.equal(require(path.join(aliasBuild.directory,aliasBuild.manifest.main)).activate(),'ALIASED');
 await fs.writeFile(path.join(source,'tsconfig.json'),config);
 await fs.writeFile(entry,original);await sdk.buildPlugin(source);
 checks.push('named activation and path aliases agree between typechecking and the built entry');
 const marker=path.join(dir,'executed.txt');await fs.writeFile(entry,original+`\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)},'must not execute');\n`);await sdk.checkPlugin(source);await assert.rejects(fs.stat(marker),{code:'ENOENT'});checks.push('author validation does not execute extension code');
 await fs.writeFile(entry,original.replace("await context.log('Extension activated');", "await context.editor.apply({documentId:23,revision:'bad',operations:[]});"));await assert.rejects(sdk.checkPlugin(source),e=>e.code==='TYPECHECK_FAILED'&&e.details.includes('not assignable'));checks.push('invalid SDK transaction shapes fail strict checking');
 await fs.writeFile(entry,original+'\nconst mustBeNumber:number="wrong";\n');await assert.rejects(sdk.buildPlugin(source),e=>e.code==='TYPECHECK_FAILED');checks.push('type errors stop the build before replacing prior output');assert.equal(await fs.readFile(path.join(source,'tsconfig.json'),'utf8'),config);checks.push('generated compiler configuration leaves the author project untouched');
 await fs.writeFile(entry,original);const archive=path.join(dir,'node.tgz');await sdk.packPlugin(built.directory,archive);assert.equal((await sdk.validatePlugin(archive)).key,built.key);checks.push('Node output retains exact fingerprint through packaging and validation');
 const rollbackSource=path.join(dir,'rollback-preset');
 await sdk.createPlugin(rollbackSource,{id:'studio.rollback',name:'Rollback',publisher:'Fixture',template:'export-preset'});
 const beforeRollback=await sdk.buildPlugin(rollbackSource);
 const rollbackManifest=path.join(rollbackSource,'plugin.json'),buildMarker=path.join(rollbackSource,'.clipcraft-build.json');
 const nextManifest=JSON.parse(await fs.readFile(rollbackManifest,'utf8'));
 await fs.writeFile(rollbackManifest,JSON.stringify({...nextManifest,description:'Changed preset package'}));
 const rename=fs.rename;
 try{
  fs.rename=async (from,to)=>{
   if(to===buildMarker)throw Object.assign(Error('Simulated marker publication failure'),{code:'ENOSPC'});
   return rename(from,to);
  };
  await assert.rejects(sdk.buildPlugin(rollbackSource),{code:'ENOSPC'});
 }finally{fs.rename=rename;}
 assert.equal((await sdk.validatePlugin(beforeRollback.directory)).key,beforeRollback.key,'failed publication keeps the previous build');
 assert.notEqual((await sdk.buildPlugin(rollbackSource)).key,beforeRollback.key,'the build can be retried');
 checks.push('failed marker publication restores the previous build and remains retryable');
 const pack=path.join(dir,'declared-asset');
 await sdk.createPlugin(pack,{id:'studio.assets',name:'Content assets',publisher:'Fixture',template:'content-pack'});
 const packManifest=path.join(pack,'plugin.json'),asset=path.join(pack,'src/assets/tone.wav');
 const packData=JSON.parse(await fs.readFile(packManifest,'utf8'));
 packData.contributes.sounds=[{id:'tone',name:'Tone',kind:'sfx',license:'Test fixture',file:'assets/tone.wav'}];
 await fs.writeFile(packManifest,JSON.stringify(packData));
 await assert.rejects(sdk.checkPlugin(pack),/assets\/tone\.wav: missing declared asset/);
 await assert.rejects(sdk.buildPlugin(pack),/assets\/tone\.wav: missing declared asset/);
 await fs.writeFile(asset,'Invalid WAV');
 await assert.rejects(sdk.checkPlugin(pack),/assets\/tone\.wav: .*WAV/);
 await fs.writeFile(asset,require('../../fixtures/extensionAudio.cjs').wav());
 assert.equal((await sdk.checkPlugin(pack)).typecheck,'not-needed');
 assert.ok((await sdk.buildPlugin(pack)).files.includes('assets/tone.wav'));
 checks.push('check and build diagnose missing declared assets and accept valid fixtures');
 const manifestPath=path.join(source,'plugin.json'),serviceOnly=JSON.parse(await fs.readFile(manifestPath,'utf8'));delete serviceOnly.contributes;await fs.writeFile(manifestPath,JSON.stringify(serviceOnly));await fs.writeFile(entry,"import type {ExtensionContext} from '@clipcraft/plugin-sdk/extension'; export async function activate(context:ExtensionContext){await context.log('Original declaration-free fixture');}\n");const declarationFree=await sdk.buildPlugin(source);assert.equal(declarationFree.manifest.main,'dist/extension.cjs');assert.deepEqual(Object.values(declarationFree.manifest.contributes).flat(),[]);assert.equal(JSON.parse(await fs.readFile(manifestPath,'utf8')).contributes,undefined);checks.push('general Node extensions build without declarative contributions');
 await fs.writeFile(entry,`import type {ExtensionContext} from '@clipcraft/plugin-sdk/extension';
 const contract={version:1,methods:{length:{input:{type:'object',properties:{text:{type:'string'},suffix:{type:'string'}},required:['text']},output:{type:'integer'}},chunks:{input:{type:'null'},output:{type:'bytes'},stream:true}}} as const;
 export async function activate(context:ExtensionContext){
  const capabilities=await context.host.capabilities();const revision:number|undefined=capabilities.features['services.contracts'];
  await context.services.registerTyped('text',contract,{length:value=>value.text.length+(value.suffix?.length||0),async *chunks(){yield new Uint8Array(1);}});
  const client=await context.services.connect('studio.author.text',contract);const value:number=await client.call('length',{text:'hello'});
  for await(const chunk of client.stream('chunks',null)){const bytes:Uint8Array=chunk;}
  if(false){
   const process=await context.processes.spawn({file:'node',args:[],encoding:'bytes',output:'both'});const binary:Uint8Array=(await process.result).stdout;
   // @ts-expect-error captured bytes are not text
   const wrongBinary:string=(await process.result).stdout;
   await context.ui.registerStatus({id:'state',title:'Ready',alignment:'right',tooltip:''});
   await context.ui.registerView({id:'rail',title:'Rail',entry:'assets/view.html',placement:'left-rail'});
   // @ts-expect-error native setting groups cannot be menus
   await context.ui.registerSettings({id:'bad',title:'Bad',location:'menu.project',fields:[]});
   // @ts-expect-error lifecycle changes require an explicit document anchor
   await context.projects.create({name:'Unanchored'});
   // @ts-expect-error Undo requires the project revision
   await context.editor.undo({documentId:'doc'});
   // @ts-expect-error method arguments must satisfy required properties
   await client.call('length',{});
   // @ts-expect-error unary methods cannot be called through stream
   client.stream('length',{text:'hello'});
   // @ts-expect-error result values retain their method output types
   const wrong:string=await client.call('length',{text:'hello'});
   // @ts-expect-error project settings require a document anchor
   await context.configuration.update({scope:'project',key:'mode',value:'draft'});
   // @ts-expect-error implementations must satisfy their method output schema
   await context.services.registerTyped('wrong',{version:1,methods:{number:{input:{type:'null'},output:{type:'integer'}}}} as const,{number:()=> 'wrong'});
  }
 }`);assert.equal((await sdk.checkPlugin(source)).typecheck,'passed');checks.push('feature discovery, inferred service inputs/results/streams and anchored project settings strictly check with negative fixtures');
 const firstRoot=path.join(dir,'repro-one'),secondRoot=path.join(dir,'nested location','repro-two');await sdk.createPlugin(firstRoot,{id:'studio.repro',name:'Reproducible fixture',publisher:'Fixture',template:'extension'});await fs.mkdir(path.join(firstRoot,'src/feature'));await fs.writeFile(path.join(firstRoot,'src/feature/value.ts'),'export const value=73;\n');await fs.writeFile(path.join(firstRoot,'src/extension.ts'),"import type {ExtensionContext} from '@clipcraft/plugin-sdk/extension';import {value} from './feature/value';export async function activate(context:ExtensionContext){await context.commands.register('hello',()=>value);}\n");await fs.mkdir(path.join(firstRoot,'node_modules/local-dependency'),{recursive:true});await fs.writeFile(path.join(firstRoot,'node_modules/local-dependency/package.json'),JSON.stringify({name:'local-dependency',version:'1.0.0',main:'index.cjs',types:'index.d.ts'}));await fs.writeFile(path.join(firstRoot,'node_modules/local-dependency/index.cjs'),'exports.dependency=37;\n');await fs.writeFile(path.join(firstRoot,'node_modules/local-dependency/index.d.ts'),'export const dependency:number;\n');await fs.appendFile(path.join(firstRoot,'src/extension.ts'),"\nimport {dependency} from 'local-dependency';export const dependencyProof=dependency;\n");await fs.cp(firstRoot,secondRoot,{recursive:true});
 const firstRepro=await sdk.buildPlugin(firstRoot),secondRepro=await sdk.buildPlugin(secondRoot);assert.equal(secondRepro.key,firstRepro.key,'Relocating unchanged source must preserve its payload fingerprint');assert.deepEqual(await fs.readFile(path.join(firstRepro.directory,firstRepro.manifest.main)),await fs.readFile(path.join(secondRepro.directory,secondRepro.manifest.main)));assert.equal(require(path.join(firstRepro.directory,firstRepro.manifest.main)).dependencyProof,37);const caller=path.join(dir,'unrelated caller');await fs.mkdir(caller);const oldCwd=process.cwd();try{process.chdir(caller);assert.equal((await sdk.buildPlugin(firstRoot)).key,firstRepro.key,'Caller cwd must not affect generated bundle bytes');}finally{process.chdir(oldCwd);}assert.ok(!(await fs.readFile(path.join(firstRepro.directory,firstRepro.manifest.main),'utf8')).includes(dir));checks.push('relocated source and unrelated caller directories produce identical bundled bytes and fingerprints');
 await fs.writeFile(path.join(dir,'result.json'),JSON.stringify({ok:true,checks},null,2));console.log('Strict Node authoring verified: '+dir);
})().catch(e=>{console.error(e);process.exitCode=1;});
