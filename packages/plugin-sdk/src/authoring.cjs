const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {readFolder,readArchive,readRegularFile,validateFiles,validateIntake,validateMainEntry}=require('../../../electron/plugins/package.cjs');
const {assertExtensionPaths,extensionDirectory,EXTENSION_LIMITS}=require('../../../shared/pluginExtensionFiles.cjs');
const {templateFiles}=require('./templates.cjs');
const schema=import('../../../shared/pluginManifest.mjs');
const SDK_ROOT=path.resolve(__dirname,'..'),APP_VERSION='2.0.0';
const TEMPLATES=['extension','effect','transition','export-preset','content-pack','text-style-pack','color-pack','motion-pack'];
class ToolError extends Error {constructor(code,message,details){super(message);this.code=code;if(details)this.details=details;}}
const fail=(code,message,details)=>{throw new ToolError(code,message,details);};
const regular=async file=>{const stat=await fs.lstat(file);if(!stat.isFile()||stat.isSymbolicLink())fail('INVALID_FILE','Expected a regular file: '+file);return stat;};
const readJson=async file=>{try{const bytes=await readRegularFile(file,256*1024,'JSON');return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch(error){if(error instanceof ToolError)throw error;fail('VALIDATION_FAILED','Cannot read JSON: '+file,error.message);}};
async function workspace(directory){const root=path.resolve(directory);if(!(await fs.lstat(root)).isDirectory())fail('CONFIG_INVALID','Workspace must be a regular directory.');return root;}
async function manifestAt(root,appVersion=APP_VERSION){try{const input=await readJson(path.join(root,'plugin.json'));(await schema).validateManifest(input,appVersion);return input;}catch(error){if(error instanceof ToolError)throw error;fail('VALIDATION_FAILED',error.message);}}
async function createPlugin(directory,{id,name,publisher,template='extension'}={}){
 if(['panel','command','ai-provider','local-tool'].includes(template))fail('MIGRATION_REQUIRED','Executable recipes are retired. Use the extension template and general APIs.');
 if(!TEMPLATES.includes(template))fail('INVALID_ARGUMENT','Choose template: '+TEMPLATES.join(', '));
 const root=path.resolve(directory),sdkDependency=require('node:url').pathToFileURL(await fs.realpath(SDK_ROOT)).href;
 const files=templateFiles({id,name,publisher,template,sdkDependency});
 try{(await schema).validateManifest(JSON.parse(files['plugin.json']));}catch(error){if(error instanceof ToolError)throw error;fail('VALIDATION_FAILED',error.message);}
 try{await fs.lstat(root);fail('OUTPUT_EXISTS','Destination already exists. Choose a new directory.');}catch(error){if(error.code!=='ENOENT')throw error;}
 await fs.mkdir(path.dirname(root),{recursive:true});const stage=await fs.mkdtemp(path.join(path.dirname(root),'.clipcraft-create-'));
 try{for(const [file,source] of Object.entries(files)){const target=path.join(stage,file);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,source,{flag:'wx'});}await fs.rename(stage,root);}finally{await fs.rm(stage,{recursive:true,force:true});}
 return {directory:root,template,id};
}
function requireAuthorable(bundle){
 if(bundle.manifest.legacyExecutable)fail('MIGRATION_REQUIRED','This historical executable package cannot be authored or run. Rebuild it as a Node extension.');
 return bundle;
}
async function inspectPlugin(source,{appVersion=APP_VERSION}={}){
 try{const stat=await fs.lstat(source),bundle=await validateFiles(await(stat.isDirectory()?readFolder(source):readArchive(source)),appVersion);if(!bundle.manifest.legacyExecutable)validateMainEntry(bundle);return {key:bundle.key,manifest:bundle.manifest,files:[...bundle.files.keys()],migrationRequired:!!bundle.manifest.legacyExecutable};}catch(error){if(error instanceof ToolError)throw error;fail('VALIDATION_FAILED',error.message);}
}
async function validatePlugin(source,{appVersion=APP_VERSION}={}){
 try{
  const stat=await fs.lstat(source),files=await(stat.isDirectory()?readFolder(source):readArchive(source));
  const bundle=requireAuthorable(await validateIntake(files,appVersion));
  return {key:bundle.key,manifest:bundle.manifest,files:[...bundle.files.keys()]};
 }catch(error){if(error instanceof ToolError)throw error;fail('VALIDATION_FAILED',error.message);}
}
async function checkPlugin(directory,{appVersion=APP_VERSION}={}){
 const {root,manifest,typecheck,assets,files}=await checkSource(directory,appVersion);
 await collectDeclaredAssets(root,assets,files,'VALIDATION_FAILED');
 const {validateContentBytes}=await import('../../../shared/pluginContent.mjs');
 for(const [name,kind] of assets){
  try{validateContentBytes(kind,files.get(name),name);}
  catch(error){fail('VALIDATION_FAILED',name+': '+error.message);}
 }
 return {manifest,typecheck};
}
async function checkSource(directory,appVersion){
 const root=await workspace(directory),manifest=await manifestAt(root,appVersion);
 const {contentAssets}=await import('../../../shared/pluginContent.mjs'),assets=contentAssets(manifest);
 try{assertExtensionPaths(['plugin.json',...assets.keys()]);}catch(error){fail('VALIDATION_FAILED',error.message);}
 let typecheck='not-needed',aliases;
 if(manifest.main){
  await regular(path.join(root,'src/extension.ts'));
  const result=await require('./nodeCheck.cjs').checkNodeExtension(root,__dirname);
  if(result.code!==0)fail('TYPECHECK_FAILED','TypeScript check failed for extension.ts.',result.text);
  typecheck='passed';aliases=result.aliases;
 }
 const formatted=JSON.stringify(manifest,null,2)+'\n';
 const bytes=Buffer.from(Buffer.byteLength(formatted)<=256*1024?formatted:JSON.stringify(manifest));
 return {root,manifest,typecheck,aliases,assets,files:new Map([['plugin.json',bytes]])};
}
async function collectNodeAssets(root,files){
 const base=path.join(root,'src','assets');let stat;try{stat=await fs.lstat(base);}catch(error){if(error.code==='ENOENT')return;throw error;}if(!stat.isDirectory()||stat.isSymbolicLink())fail('INVALID_FILE','Node assets must be a regular directory.');
 const {extensionFile}=await import('../../../shared/pluginExtension.mjs'),{CONTENT_LIMITS}=await import('../../../shared/pluginContent.mjs');let bytes=[...files.values()].reduce((n,value)=>n+value.length,0),count=files.size,visited=assertExtensionPaths(files.keys())+1;
 const pending=[{directory:base,prefix:'assets'}];while(pending.length){const {directory,prefix}=pending.pop();for await(const entry of await fs.opendir(directory)){
  if(++visited>EXTENSION_LIMITS.nodes)fail('BUILD_FAILED','Node assets exceed directory resource limits');
  const file=path.join(directory,entry.name),name=prefix+'/'+entry.name;
  if(entry.isDirectory()){if(!extensionDirectory(name))fail('INVALID_FILE','Unsupported Node asset directory: '+name);pending.push({directory:file,prefix:name});continue;}
  if(!extensionFile(name))fail('INVALID_FILE','Unsupported Node asset: '+name);await regular(file);
  if(++count>EXTENSION_LIMITS.files||bytes>CONTENT_LIMITS.total)fail('BUILD_FAILED','Node assets exceed package limits');
  let captured;try{captured=await readRegularFile(file,Math.min(EXTENSION_LIMITS.file,CONTENT_LIMITS.total-bytes),'Node asset');}catch(error){fail('BUILD_FAILED','Node assets exceed package limits: '+error.message);}
  bytes+=captured.length;files.set(name,captured);
 }}
}
async function collectDeclaredAssets(root,assets,files,readErrorCode){
 const {CONTENT_LIMITS}=await import('../../../shared/pluginContent.mjs');let bytes=[...files.values()].reduce((n,value)=>n+value.length,0);
 for(const [name,kind] of assets){
  if(files.has(name))continue; // Node assets already have one coherent captured snapshot.
  try{
   if(!(await fs.lstat(path.join(root,'src','assets'))).isDirectory())fail('INVALID_FILE','assets must be a regular directory');
   const file=path.join(root,'src',name);
   await regular(file);
   const captured=await readRegularFile(file,Math.min(CONTENT_LIMITS[kind],CONTENT_LIMITS.total-bytes),'Content asset');
   bytes+=captured.length;files.set(name,captured);
  }catch(error){
   if(error instanceof ToolError)throw error;
   if(error.code==='ENOENT')fail('VALIDATION_FAILED',name+': missing declared asset');
   fail(readErrorCode,name+': '+error.message);
  }
 }
}
async function collect(directory,appVersion){
 const {root,manifest,typecheck,aliases,assets,files}=await checkSource(directory,appVersion);
 if(manifest.main){const result=await require('esbuild').build({absWorkingDir:await fs.realpath(root),entryPoints:['src/extension.ts'],bundle:true,write:false,platform:'node',format:'cjs',target:'node20',tsconfigRaw:{compilerOptions:{paths:aliases}},sourcemap:'inline',sourcesContent:true,logLevel:'silent'});files.set(manifest.main,result.outputFiles[0].contents);await collectNodeAssets(root,files);}
 await collectDeclaredAssets(root,assets,files,'BUILD_FAILED');
 try{const bundle=await validateIntake(files,appVersion);return {root,bundle,typecheck};}catch(error){if(error instanceof ToolError)throw error;fail('VALIDATION_FAILED',error.message);}
}
const buildMarker='.clipcraft-build.json',publicationJournal='.clipcraft-build-publish.json';
async function outputKey(directory){
 try{await fs.lstat(directory);}catch(error){if(error.code==='ENOENT')return null;throw error;}
 const files=await readFolder(directory),manifest=JSON.parse(files.get('plugin.json'));
 return (await validateFiles(files,manifest.minClipcraftVersion||APP_VERSION)).key;
}
async function writeBuildRecord(file,data){
 const temp=file+'.'+crypto.randomUUID()+'.tmp';
 try{await fs.writeFile(temp,JSON.stringify(data)+'\n',{flag:'wx'});await fs.rename(temp,file);}
 finally{await fs.rm(temp,{force:true});}
}
async function recoverPublication(root){
 const journal=path.join(root,publicationJournal),marker=path.join(root,buildMarker),output=path.join(root,'dist');let record;
 try{record=JSON.parse(await readRegularFile(journal,8192,'Build publication journal'));}
 catch(error){if(error.code==='ENOENT')return;throw error;}
 const fingerprint=key=>typeof key==='string'&&/^[a-f0-9]{64}$/.test(key);
 if(record?.version!==1||!fingerprint(record.next)||record.previous!==null&&!fingerprint(record.previous)||
 !/^\.clipcraft-stage-[A-Za-z0-9]+$/.test(record.stage)||!/^\.clipcraft-backup-[a-f0-9-]{36}$/.test(record.backup))
  fail('OUTPUT_EXISTS','Cannot recover the previous SDK publication safely. Inspect the saved build journal.');
 const stage=path.join(root,record.stage),backup=path.join(root,record.backup);
 const key=await outputKey(output).catch(()=>false);
 const backupKey=await outputKey(backup).catch(()=>false);
 if(key===record.next)await writeBuildRecord(marker,{version:1,key});
 else if(key===null&&record.previous&&backupKey===record.previous){
  await fs.rename(backup,output);
  await writeBuildRecord(marker,{version:1,key:record.previous});
 }else if(key!==record.previous)fail('OUTPUT_EXISTS','dist was changed during an interrupted SDK publication. Move it aside to recover the previous build.');
 if(await outputKey(stage).catch(()=>false)===record.next)await fs.rm(stage,{recursive:true,force:true});
 if(key===record.next&&record.previous&&backupKey===record.previous)await fs.rm(backup,{recursive:true,force:true});
 await fs.rm(journal,{force:true});
}
async function publishPlugin(directory,{appVersion=APP_VERSION}={}){
 await recoverPublication(directory);
 const {root,bundle,typecheck}=await collect(directory,appVersion),output=path.join(root,'dist'),marker=path.join(root,buildMarker),journal=path.join(root,publicationJournal);
 const previous=await outputKey(output).catch(()=>false);
 if(previous!==null){
  let owned=false;
  try{const metadata=await readJson(marker);owned=!!previous&&metadata.version===1&&metadata.key===previous;}catch{}
  if(!owned)fail('OUTPUT_EXISTS','dist is not an unchanged SDK build. Move it aside before building.');
 }
 const stage=await fs.mkdtemp(path.join(root,'.clipcraft-stage-')),backup=path.join(root,'.clipcraft-backup-'+crypto.randomUUID());
 let moved=false,published=false,keepRecovery=false,warning;
 try{
  for(const [file,bytes] of bundle.files){await fs.mkdir(path.dirname(path.join(stage,file)),{recursive:true});await fs.writeFile(path.join(stage,file),bytes,{flag:'wx'});}
  await writeBuildRecord(journal,{version:1,next:bundle.key,previous,stage:path.basename(stage),backup:path.basename(backup)});
  try{
   if(previous){
    await fs.rename(output,backup);moved=true;
    if(await outputKey(backup).catch(()=>false)!==previous)fail('OUTPUT_EXISTS','dist changed while the SDK was building. The previous output was preserved.');
   }else if(await outputKey(output).catch(()=>false)!==null)fail('OUTPUT_EXISTS','dist appeared while the SDK was building.');
   await fs.rename(stage,output);published=true;
   await writeBuildRecord(marker,{version:1,key:bundle.key});
  }catch(error){
   try{
    if(published)await fs.rename(output,stage);
    if(moved)await fs.rename(backup,output);
   }catch{keepRecovery=true;}
   throw error;
  }
  if(moved){
   try{
    if(await outputKey(backup).catch(()=>false)!==previous)throw Error('Previous output changed');
    await fs.rm(backup,{recursive:true,force:true});
   }catch(error){warning=`Build published, but the previous output at ${backup} was preserved: ${error.message}`;}
  }
 }finally{
  if(!keepRecovery){
   await fs.rm(journal,{force:true});
   await fs.rm(stage,{recursive:true,force:true});
  }
 }
 return {directory:output,key:bundle.key,manifest:bundle.manifest,files:[...bundle.files.keys()],typecheck,...(warning?{warning}:{})};
}
async function buildPlugin(directory,options={}){
 const root=await workspace(directory),lock=path.join(root,'.clipcraft-build.lock');let handle;
 try{handle=await fs.open(lock,'wx');}catch(error){if(error.code==='EEXIST')fail('BUILD_BUSY','Another build owns this workspace. If its process stopped, remove .clipcraft-build.lock.');throw error;}
 try{await handle.writeFile(JSON.stringify({pid:process.pid})+'\n');return await publishPlugin(root,options);}finally{await handle.close();await fs.rm(lock,{force:true});}
}
async function packPlugin(source,output,{appVersion=APP_VERSION}={}){
 const bundle=requireAuthorable(await validateIntake(await readFolder(source),appVersion));
 // Share the host's compressed-byte cap, captured buffers and exclusive atomic
 // publication. Keep the SDK's existing support for arbitrary output suffixes.
 try{await require('../../../electron/plugins/packageWriter.cjs').writePackage(bundle,path.resolve(output),{requireTgz:false});}
 catch(error){if(error.code==='EEXIST')fail('OUTPUT_EXISTS','Package output already exists.');throw error;}
 return {file:path.resolve(output),key:bundle.key,id:bundle.manifest.id,version:bundle.manifest.version};
}
module.exports={ToolError,TEMPLATES,createPlugin,validatePlugin,inspectPlugin,checkPlugin,buildPlugin,packPlugin};
