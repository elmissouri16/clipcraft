const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {ProjectPersistence}=require('../../../electron/project/persistence.cjs');
const {chatPath}=require('../../../electron/project/sidecar.cjs');
const slots=require('../../../electron/project/autosave.cjs');
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'clipcraft-persistence-')),file=path.join(dir,'project.json'),writer=new ProjectPersistence(),otherWriter=new ProjectPersistence();
 try{
  const writes=Array.from({length:12},(_,n)=>writer.writeProject(file,JSON.stringify({id:'project',n})));
  await Promise.all(writes);assert.equal(JSON.parse(fs.readFileSync(file)).n,11,'queued writes remain ordered');assert.equal(fs.existsSync(file+'.part'),false);
  const root=path.join(dir,'slots');
  await Promise.all(Array.from({length:12},(_,n)=>writer.writeSlot(root,{id:'project',title:'Edit '+n,updatedAt:n+1,projectJson:JSON.stringify({id:'project',n})})));
  assert.equal(slots.readSlot(root,'project').project.n,11);assert.equal(slots.listSlots(root).length,1);
  await assert.rejects(writer.writeProject(path.join(dir,'missing','file.json'),'{}'),/ENOENT/);
  await writer.writeProject(file,'{"recovered":true}');assert.equal(JSON.parse(fs.readFileSync(file)).recovered,true,'one failed write does not poison later saves');
  assert.equal(await writer.writeSlot(root,{id:'../bad',projectJson:'{}'}),null,'slot path validation remains in force');
  const newProject=path.join(dir,'new.clipcraft.json');
  const competingSaves=await Promise.allSettled([
   writer.writeNewProject(newProject,'{"id":"first"}','{"sessions":["first"]}'),
   otherWriter.writeNewProject(newProject,'{"id":"second"}','{"sessions":["second"]}'),
  ]);
  const winner=competingSaves.findIndex(result=>result.status==='fulfilled');
  assert.notEqual(winner,-1);
  assert.match(competingSaves[1-winner].reason?.message,/already exists/);
  const id=winner===0?'first':'second';
  assert.equal(JSON.parse(fs.readFileSync(newProject)).id,id);
  assert.deepEqual(JSON.parse(fs.readFileSync(chatPath(newProject))).sessions,[id]);
  const orphan=path.join(dir,'orphan.clipcraft.json');
  fs.writeFileSync(chatPath(orphan),'existing chat');
  await assert.rejects(writer.writeNewProject(orphan,'{}',null),/already exists/);
  assert.equal(fs.existsSync(orphan),false);
  assert.equal(fs.readFileSync(chatPath(orphan),'utf8'),'existing chat');
  console.log('Worker persistence keeps atomic ordered writes, slot roundtrips, validation and error recovery.');
 }finally{await Promise.all([writer.close(),otherWriter.close()]);fs.rmSync(dir,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
