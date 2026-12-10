// toFileUrl: a backslash is a path separator only on Windows; on macOS and Linux it is part of a
// file name and must reach the player encoded. Usage: node tests/unit/editor/test-file-url.mjs
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { toFileUrl } from '../../../src/state/store.js';

for (const platform of ['darwin', 'linux']) {
  for (const path of ['/Users/me/Movies/AC\\DC live.mp4', '/home/me/clips/2024\\05 trip/a.mp4', '/home/me/a #1 100% ?.mp4', '/home/me/Vidéos/café.mp4'])
    assert.equal(fileURLToPath(toFileUrl(path, platform), { windows: false }).replace(/^\/+/, '/'), path, `${platform}: ${path}`);
}
assert.equal(fileURLToPath(toFileUrl('C:\\Users\\me\\Vidéos\\a #1 100%.mp4', 'win32'), { windows: true }), 'C:\\Users\\me\\Vidéos\\a #1 100%.mp4', 'Windows separators');
assert.equal(toFileUrl('C:\\clips\\a.mp4', 'win32'), 'file:///C:/clips/a.mp4');
// Electron exposes process.platform in the sandboxed preload, while the isolated
// page has no process. Exercise that bridge with a Windows platform on any host.
const renderer = {};
const preload = readFileSync(new URL('../../../electron/agents/framePreload.cjs', import.meta.url), 'utf8');
runInNewContext(preload, {
  process: { platform: 'win32' },
  require(name) {
    assert.equal(name, 'electron');
    return { contextBridge: { exposeInMainWorld: (key, value) => { renderer[key] = value; } }, ipcRenderer: {} };
  },
});
assert.equal(renderer.api.platform, 'win32');
const previousWindow = globalThis.window;
globalThis.window = renderer;
try {
  const path = String.raw`C:\Users\editor\Vidéos\shot #1.mp4`;
  assert.equal(fileURLToPath(toFileUrl(path), { windows: true }), path, 'offscreen Windows capture URL');
} finally {
  if (previousWindow === undefined) delete globalThis.window;
  else globalThis.window = previousWindow;
}
console.log('File URLs keep backslashes in names on macOS/Linux and convert them on Windows');
