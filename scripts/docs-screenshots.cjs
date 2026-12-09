// Captures the documentation screenshots from the real app in a temporary profile:
//   node scripts/docs-screenshots.cjs            capture into a temporary folder and print it
//   node scripts/docs-screenshots.cjs --write    also copy the pictures into docs/screenshots
// Runs Vite and Electron like the UI suites do (tests/smoke/smoke-docs-shots.cjs drives the app).
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
// Captured name → published name in docs/screenshots.
const published = {
  editor: 'editor.png', home: 'home.png', 'graphics-3d': 'graphics-3d.png', agent: 'craftai.png',
  'tab-effects': 'effects.png', 'tab-transitions': 'transitions.png', 'tab-text': 'text.png', 'tab-audio': 'audio.png',
  'inspector-text': 'captions.png', export: 'export.png', 'settings-ai': 'settings-ai.png', 'settings-plugins': 'plugins.png',
  'settings-external': 'external-agents.png', 'settings-shortcuts': 'shortcuts.png',
};
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipcraft-docs-shots-'));
  fs.mkdirSync(path.join(dir, 'settings-test'));
  fs.writeFileSync(path.join(dir, 'settings-test/settings.json'), JSON.stringify({ firstRun: { tourSeen: true, packPromptSeen: true } }));
  const port = await new Promise(resolve => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const url = 'http://127.0.0.1:' + port, fd = fs.openSync(path.join(dir, 'runtime.log'), 'w');
  const vite = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: root, stdio: ['ignore', fd, fd] });
  let electron;
  try {
    let ready = false;
    for (let i = 0; i < 200 && !ready; i++) { try { ready = (await fetch(url)).ok; } catch {} if (!ready) await new Promise(r => setTimeout(r, 100)); }
    if (!ready) throw Error('Vite did not start. See ' + dir + '/runtime.log');
    electron = spawn(process.env.ELECTRON_BIN || require('electron'), [root], { cwd: root, stdio: ['ignore', fd, fd],
      env: { ...process.env, FVE_SMOKE: dir, FVE_SMOKE_MODE: 'docs-shots', CLIPCRAFT_BUNDLED_MEDIA: '1', VITE_DEV_SERVER_URL: url } });
    const code = await new Promise(resolve => { const timer = setTimeout(() => { electron.kill('SIGKILL'); resolve(-1); }, 240000); electron.once('exit', c => { clearTimeout(timer); resolve(c); }); });
    const result = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
    if (code !== 0 || !result.ok) throw Error(result.error || 'Electron exited with ' + code);
    if (process.argv.includes('--write')) {
      const target = path.join(root, 'docs/screenshots');
      fs.mkdirSync(target, { recursive: true });
      for (const [shot, name] of Object.entries(published)) {
        const from = path.join(dir, 'shots', shot + '.png');
        if (fs.existsSync(from)) fs.copyFileSync(from, path.join(target, name));
      }
    }
    console.log('Captured ' + result.shots.length + ' screenshots: ' + path.join(dir, 'shots'));
  } finally { electron?.kill(); vite.kill(); fs.closeSync(fd); }
})().catch(error => { console.error(error.message || error); process.exitCode = 1; });
