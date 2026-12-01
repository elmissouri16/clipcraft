// Use the pinned compiler's CLI. TypeScript 7 does not expose the old JS compiler API.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{spawn}=require('node:child_process');
function runCompiler(compiler,args,root,limit=16000){
 return new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,[compiler,...args],{cwd:root,stdio:['ignore','pipe','pipe']});let text='',timedOut=false;
  const record=data=>{text=(text+data).slice(-limit);};child.stdout.on('data',record);child.stderr.on('data',record);
  const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},30000);
  child.on('error',e=>{clearTimeout(timer);reject(e);});child.on('close',code=>{clearTimeout(timer);resolve({code,text:timedOut?'Node type check timed out':text});});
 });
}
async function checkNodeExtension(root,typesDirectory){
 const compilerPackage=require.resolve('typescript/package.json');
 const compiler=path.resolve(path.dirname(compilerPackage),require(compilerPackage).bin.tsc);
 const nodeTypes=path.dirname(path.dirname(require.resolve('@types/node/package.json')));
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'clipcraft-node-check-'));
 try{
  const project=path.join(root,'tsconfig.json');
  let author={};
  try{
   await fs.access(project);
   const result=await runCompiler(compiler,['--project',project,'--showConfig','--pretty','false'],root,2*1024*1024);
   if(result.code!==0)return result;
   author=JSON.parse(result.text).compilerOptions||{};
  }catch(error){if(error.code!=='ENOENT')throw error;}
  const aliases=Object.fromEntries(Object.entries(author.paths||{}).filter(([name])=>!['@clipcraft/plugin-sdk','@clipcraft/plugin-sdk/extension'].includes(name)).map(([name,paths])=>[name,paths.map(target=>path.resolve(root,author.baseUrl||'.',target))]));
  const entry=path.join(root,'src/extension.ts'),contract=path.join(directory,'entry-check.ts');
  const location=path.relative(directory,entry).split(path.sep).join('/').replace(/\.ts$/,'');
  await fs.writeFile(contract,`import { activate } from ${JSON.stringify(location)};\nimport type { ExtensionContext } from '@clipcraft/plugin-sdk/extension';\nconst entry: (context: ExtensionContext) => unknown = activate;\n`);
  const config={compilerOptions:{strict:true,noEmit:true,target:'ES2022',module:'Preserve',moduleResolution:'Bundler',customConditions:['node'],lib:['ES2022'],types:['node'],typeRoots:[path.join(root,'node_modules/@types'),nodeTypes],paths:{...aliases,'@clipcraft/plugin-sdk/extension':[path.join(typesDirectory,'extension.d.ts')],'@clipcraft/plugin-sdk':[path.join(typesDirectory,'index.d.ts')]}},files:[entry,contract]};
  const file=path.join(directory,'tsconfig.json');await fs.writeFile(file,JSON.stringify(config));
  const result=await runCompiler(compiler,['--project',file,'--pretty','false'],root);
  return {...result,aliases};
 }finally{await fs.rm(directory,{recursive:true,force:true});}
}
module.exports={checkNodeExtension};
