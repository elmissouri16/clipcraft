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
  const pair = path.join(dir, 'pair.clipcraft.json'), sidecar = chatPath(pair);
  fs.mkdirSync(pair + '.part');
  await assert.rejects(writer.writeProject(pair, '{"v":1}', '{"v":1}'));
  assert.ok(!fs.existsSync(pair) && !fs.existsSync(sidecar), 'failed document staging publishes no chat');
  fs.rmdirSync(pair + '.part');
  fs.mkdirSync(pair);
  await assert.rejects(writer.writeProject(pair, '{}', '{"new":true}'));
  assert.ok(!fs.existsSync(sidecar), 'failed rename removes a new chat');
  fs.writeFileSync(sidecar, '{"old":true}');
  for (const chat of ['{"new":true}', null]) {
    await assert.rejects(writer.writeProject(pair, '{}', chat));
    assert.equal(fs.readFileSync(sidecar, 'utf8'), '{"old":true}', 'failed rename restores previous chat');
    assert.ok(!fs.existsSync(pair + '.part'));
  }
  fs.rmdirSync(pair);
  await writer.writeProject(pair, '{"v":1}', '{"v":1}');
  fs.mkdirSync(sidecar + '.part');
  await assert.rejects(writer.writeProject(pair, '{"v":2}', '{"v":2}'));
  assert.equal(fs.readFileSync(pair, 'utf8'), '{"v":1}', 'failed chat staging leaves the document unchanged');
  assert.equal(fs.readFileSync(sidecar, 'utf8'), '{"v":1}');
  fs.rmdirSync(sidecar + '.part');
  await writer.writeProject(pair, '{"v":2}', null);
  assert.equal(fs.readFileSync(pair, 'utf8'), '{"v":2}');
  assert.ok(!fs.existsSync(sidecar));
  const openFile = path.join(dir, 'open.clipcraft.json');
  const openDocument = JSON.stringify({ id: 'open', media: [], videoClips: [] });
  await writer.writeProject(openFile, openDocument);
  await writer.writeChat(openFile, '{"sessions":[{"id":"one"}]}');
  assert.equal((await writer.readProject(chatPath(openFile), dir)).file, openFile);
  assert.equal(JSON.parse((await writer.readProject(openFile, dir)).chat).sessions[0].id, 'one');
  await writer.writeSlot(root, { id: 'open', file: openFile, projectJson: openDocument });
  assert.equal((await writer.readSlot(root, 'open', dir)).knownFile, openFile);
  await writer.writeChat(openFile, '{"sessions":[{"id":"changed"}]}');
  assert.equal((await writer.readSlot(root, 'open', dir)).slot.fileChanged, true);
  fs.rmSync(chatPath(openFile));
  fs.mkdirSync(chatPath(openFile));
  let timerRan = false;
  setTimeout(() => { timerRan = true; }, 40);
  await assert.rejects(writer.readProject(openFile, dir), { code: 'CHAT_UNREADABLE' });
  assert.equal(timerRan, true, 'retrying a held sidecar leaves the calling event loop responsive');
  assert.ok(fs.statSync(chatPath(openFile)).isDirectory(), 'an unreadable sidecar stays intact');
  console.log('Worker persistence keeps atomic ordered writes, slot roundtrips, validation and error recovery.');
 }finally{await Promise.all([writer.close(),otherWriter.close()]);fs.rmSync(dir,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
