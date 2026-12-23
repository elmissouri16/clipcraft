// Network behaviour of the bundled sources: silence limits, plain messages, sign-in pages, and items
// from any catalog. No real network. Usage: node tests/unit/library/test-source-network.cjs
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const bundled = path.resolve(__dirname, '../../../electron/bundled-media'), sources = fs.readdirSync(bundled).filter(name => fs.existsSync(path.join(bundled, name, 'plugin.json')));
const net = require(path.join(bundled, 'openverse/dist/net.cjs'));
const client = name => require(path.join(bundled, name, 'dist/client.cjs'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  assert.equal(sources.length, 5);
  for (const name of sources) assert.equal(fs.readFileSync(path.join(bundled, name, 'dist/net.cjs'), 'utf8'), fs.readFileSync(path.join(bundled, 'openverse/dist/net.cjs'), 'utf8'), name + ' carries the shared network file');

  const server = http.createServer((req, res) => {
    if (req.url === '/slow') { let sent = 0; const timer = setInterval(() => { res.write('data'); if (++sent === 10) { clearInterval(timer); res.end(); } }, 60); return; }
    if (req.url === '/stall') { res.write('data'); return; }
    if (req.url === '/cut') { res.writeHead(200, { 'content-length': '1000' }); res.write('data'); setTimeout(() => res.destroy(), 30); return; }
    if (req.url === '/silent') return;
    res.writeHead(302, { location: '/slow' }); res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    let alive = 0;
    const control = { signal: new AbortController().signal, keepAlive: () => alive++ }, get = net.request('Source', control, { stallMs: 300 });
    const slow = await get(base + '/slow');
    assert.equal(await slow.text(), 'data'.repeat(10), 'a download longer than the limit finishes while data arrives');
    assert.ok(alive >= 10, 'each part reports activity'); assert.equal(slow.url, base + '/slow');
    await assert.rejects((await get(base + '/stall')).text(), { messageKey: 'stock.source_stalled' });
    await assert.rejects(get(base + '/silent'), { messageKey: 'stock.source_stalled' });
    await assert.rejects((await get(base + '/cut')).text(), { messageKey: 'stock.source_offline' });
    assert.equal((await get(base + '/redirect', { redirect: 'manual' })).status, 302);
    const stop = new AbortController(), canceled = net.request('Source', { signal: stop.signal })(base + '/silent');
    setTimeout(() => stop.abort(), 20);
    await assert.rejects(canceled, { name: 'AbortError' });
    await sleep(0);
  } finally { server.closeAllConnections(); server.close(); }

  const offline = async () => { throw TypeError('fetch failed'); }, portal = async () => new Response('<html>Hotel Wi-Fi</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  const searches = { openverse: f => client('openverse').search(f, { q: 'x' }), pixabay: f => client('pixabay').search(f, 'key', { q: 'x' }), myinstants: f => client('myinstants').search(f, { q: 'x' }) };
  for (const [name, search] of Object.entries(searches)) {
    await assert.rejects(search(offline), error => error.messageKey === 'stock.source_offline' && /^Cannot reach/.test(error.message), name);
    await assert.rejects(search(portal), error => error.messageKey === 'stock.source_web_page' && /sign-in/.test(error.message), name);
  }
  await assert.rejects(client('soundza').search(portal, 'key', { q: 'x' }), { messageKey: 'stock.source_web_page' });
  assert.equal((await client('myinstants').search(async () => new Response('<div id="instants_container"></div>'), { q: 'x' })).results.length, 0, 'an empty result page is not a sign-in page');

  // Poly Haven: words in other scripts are not ignored.
  const services = {}, storagePath = fs.mkdtempSync(path.join(os.tmpdir(), 'clipcraft-source-network-')), real = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json({ cafe_chair: { name: 'Café Chair', tags: ['seat'] }, ball: { name: 'Ball', tags: [] } });
    await require(path.join(bundled, 'poly-haven/dist/extension.cjs')).activate({ extension: { storagePath }, services: { register: async (id, value) => { services[id] = value; } }, ui: { registerIntegration: async () => {} } });
    const find = q => services.catalog.search({ q }, { signal: new AbortController().signal });
    assert.deepEqual((await find('cafe')).results.map(row => row.id), ['cafe_chair']);
    assert.deepEqual((await find('café')).results.map(row => row.id), ['cafe_chair']);
    assert.equal((await find('')).total, 2);
    for (const q of ['كرسي', '椅子', '???']) await assert.rejects(find(q), /English words/);
  } finally { globalThis.fetch = real; fs.rmSync(storagePath, { recursive: true, force: true }); }
  console.log('Bundled source network behaviour passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
