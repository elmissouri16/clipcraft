// Bundled online sources stop when nobody uses them and start again on demand, in the real extension
// runtime. An extension the user added, a running request and an open library panel are left alone.
const assert = require('node:assert/strict');
const {createHost, sleep} = require('../../fixtures/extensionRuntimeHarness.cjs');
const {MediaSources} = require('../../../electron/library/mediaSources.cjs');

const code = `exports.activate = async context => {
  await context.services.register('media', {
    describe: async () => ({kinds:['photo'], configured:true}),
    search: async input => { if (input.q === 'slow') await new Promise(r => setTimeout(r, 700)); return {page:1, pages:1, total:1, results:[{id:'one', title:String(process.pid)}]}; },
  });
  await context.ui.registerIntegration({id:'media', point:'media.sources', service:'media', title:context.extension.id});
};`;
const source = id => ({manifest:{id, activationEvents:['ui:media.sources']}, code});
const until = async (test, label) => { for (let i = 0; i < 200; i++) { if (test()) return; await sleep(25); } throw Error('Timed out: ' + label); };

(async () => {
  const {host, close} = createHost({bundled:source('clipcraft.photos'), added:source('someone.photos')});
  try {
    const manager = host.manager;
    Object.assign(manager, {extensions:host, ready:Promise.resolve(), bundledMediaKeys:new Map([['bundled','photos']])});
    const media = new MediaSources(manager, host.root, null, {restMs:300});
    const running = key => host.active.get(key)?.state === 'running';
    const search = q => media.search({kind:'photo', provider:'clipcraft.photos.media', q});

    const catalog = await media.catalog();
    assert.equal(catalog.length, 2);
    const first = (await search('sea')).results[0].title;
    assert.ok(running('bundled'));

    await search('slow'); // longer than the idle time
    assert.equal((await search('sea')).results[0].title, first, 'a running request is never stopped');

    // The panel refreshes when a source leaves the catalog, as OnlineMediaBrowser does.
    let refreshed;
    host.ui.onChanged = () => { refreshed ||= media.catalog(); };
    await until(() => !host.active.has('bundled'), 'the idle source stops');
    assert.ok(running('added'), 'an extension the user added keeps running');
    assert.deepEqual(await refreshed, catalog, 'the open panel keeps its list');
    host.ui.onChanged = () => {};
    await sleep(100);
    assert.ok(!host.active.has('bundled'), 'and its refresh does not start the source again');

    const again = (await search('sea')).results[0].title;
    assert.notEqual(again, first, 'the next search starts a new process');
    assert.equal((await media.catalog()).length, 2);
    console.log('Idle bundled media sources stop and restart on demand.');
  } finally { await close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
