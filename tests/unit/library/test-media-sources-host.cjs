// The host side of media sources with the real extension runtime: silent calls, unreadable keys,
// messages for the editor and the bounded cache. Usage: node tests/unit/library/test-media-sources-host.cjs
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { createHost, sleep } = require('../../fixtures/extensionRuntimeHarness.cjs');
const { MediaSources, mediaSourceError } = require('../../../electron/library/mediaSources.cjs');
const failure = async promise => mediaSourceError(await promise.then(() => assert.fail('expected a failure'), error => error));
(async () => {
  const h = createHost({
    source: { manifest: { id: 'test.source', name: 'Test source', activationEvents: ['ui:media.sources'] }, code: `
      const fs=require('node:fs'),path=require('node:path');
      exports.activate=async c=>{
        const cache=path.join(c.extension.storagePath,'media-cache');
        await c.ui.registerSettings({id:'connection',title:'Connection',location:'settings.plugins',fields:[{key:'apiKey',label:'Key',type:'secret'}]});
        await c.services.register('catalog',{
          describe:async()=>({kinds:['photo'],configured:!!await c.secrets.get('apiKey'),searchOnOpen:false}),
          search:async(input,{signal,keepAlive})=>{
            if(input.q==='works')for(let i=0;i<12;i++){await new Promise(r=>setTimeout(r,200));keepAlive();}
            if(input.q==='silent')await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('stopped waiting'))));
            if(input.q==='offline')throw TypeError('fetch failed');
            if(input.q==='explained')throw Object.assign(Error('Plain English'),{messageKey:'stock.source_stalled',messageParams:{name:'X',bad:{nested:1}}});
            if(input.q==='crash')setTimeout(()=>{throw Error('Boom from a timer');},10);
            return {results:[{id:'1',title:'One'}],page:1,pages:1,total:1};
          },
          preview:async({item})=>{fs.mkdirSync(cache,{recursive:true});return {path:path.join(cache,item.id)};},
        });
        await c.ui.registerIntegration({id:'media',title:'Test source',point:'media.sources',service:'catalog'});
      };` },
  });
  const { host } = h;
  host.manager.extensions = host; host.manager.ready = Promise.resolve();
  const media = new MediaSources(host.manager, path.join(h.dir, 'imports'), async () => [], { cacheLimit: 1000, idleMs: 20 });
  const search = q => media.search({ provider: 'test.source.catalog', kind: 'photo', q });
  const id = 'test.source.connection';
  try {
    await media.catalog(); await host.ui.update(id, 'apiKey', 'OLD');
    let [row] = await media.catalog(); assert.equal(row.configured, true); assert.equal(row.searchOnOpen, false);
    // A key the system can no longer decrypt: the source stays, asks for a key and accepts a new one.
    const decrypt = host.safeStorage.decryptString;
    host.safeStorage.decryptString = () => { throw Error('Error while decrypting the ciphertext'); };
    [row] = await media.catalog(); assert.equal(row?.configured, false);
    assert.deepEqual(await host.ui.settings(id), { apiKey: { saved: false, unreadable: true } });
    await host.ui.update(id, 'apiKey', 'NEW'); host.safeStorage.decryptString = decrypt;
    assert.deepEqual(await host.ui.settings(id), { apiKey: { saved: true } });

    // The limit is silence. Reaching it ends the call, not the source.
    const call = host.callService.bind(host);
    host.callService = (service, method, input, options) => call(service, method, input, { ...options, timeoutMs: method === 'search' ? 1500 : options.timeoutMs });
    assert.equal((await search('works')).results.length, 1);
    const { generation } = host.active.get('source');
    assert.deepEqual((await failure(search('silent'))).errorKey, 'stock.source_stalled');
    assert.equal((await search('ok')).results.length, 1); assert.equal(host.active.get('source').generation, generation, 'the same activation answers');

    assert.deepEqual(await failure(search('offline')), { error: 'Cannot reach Test source. Check the internet connection and try again.', errorKey: 'stock.source_offline', errorParams: { name: 'Test source' } });
    assert.deepEqual(await failure(search('explained')), { error: 'Plain English', errorKey: 'stock.source_stalled', errorParams: { name: 'X' } });

    // The cache drops what was unused for longest, never what is shown, playing or in use.
    const cache = path.join(host.root, 'test.source/media-cache'), file = name => path.join(cache, name), outside = path.join(h.dir, 'outside.png');
    fs.mkdirSync(path.join(cache, 'deep'), { recursive: true }); fs.writeFileSync(outside, Buffer.alloc(900)); fs.symlinkSync(outside, file('link.png'));
    ['shown.png', 'old.png', 'deep/older.mp3', 'new.png'].forEach((name, index) => { fs.writeFileSync(file(name), Buffer.alloc(400)); const at = new Date(Date.now() - (10 - index) * 60000); fs.utimesSync(file(name), at, at); });
    await media.preview({ sourceId: 'test.source.catalog', id: 'shown.png' });
    await sleep(150);
    assert.deepEqual(['shown.png', 'old.png', 'deep/older.mp3', 'new.png'].map(name => fs.existsSync(file(name))), [true, false, false, true]);
    assert.ok(fs.existsSync(outside) && fs.lstatSync(file('link.png')).isSymbolicLink(), 'links are left alone');
    media.running.set('test.source.catalog', 1); fs.writeFileSync(file('busy.png'), Buffer.alloc(4000));
    assert.equal(await media.prune('test.source.catalog', cache), 0, 'nothing is removed during a call'); media.running.set('test.source.catalog', 0);

    // A crash names its cause, and the source says how to start it again.
    await search('crash').catch(() => {}); for (let i = 0; i < 100 && host.active.has('source'); i++) await sleep(20);
    assert.equal(host.diagnostics().find(entry => entry.key === 'source').error, 'Extension crashed: Boom from a timer');
    const stopped = await failure(search('ok')); assert.equal(stopped.errorKey, 'stock.source_stopped'); assert.match(stopped.error, /choose Trust & activate/);
    console.log('Media source host behaviour passed');
  } finally { await h.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
