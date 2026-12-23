// Every name used in the source must be defined, imported or a known global. A leftover name is
// valid syntax, so the build passes and the app only fails when that line runs.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { parse } = require('@babel/parser'), traverse = require('@babel/traverse').default;
const root = path.resolve(__dirname, '../../..');
// Node's own globals, the CommonJS names, and the browser ones the interface uses.
const allowed = new Set([...Object.getOwnPropertyNames(globalThis), 'require', 'module', 'exports', '__dirname', '__filename', 'arguments',
  'window', 'self', 'document', 'localStorage', 'matchMedia', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
  'ResizeObserver', 'MutationObserver', 'IntersectionObserver', 'Worker', 'CSS', 'DOMParser', 'FontFace', 'ProgressEvent',
  'Image', 'ImageData', 'ImageBitmap', 'ImageDecoder', 'createImageBitmap', 'OffscreenCanvas', 'WebGLRenderingContext',
  'HTMLVideoElement', 'HTMLImageElement', 'HTMLCanvasElement', 'Audio', 'AudioContext', 'MediaStream', 'MediaRecorder', 'VideoFrame',
  // Optional names inside the bundled three.js.
  'XRWebGLLayer', 'XRWebGLBinding', '__THREE_DEVTOOLS__']);
const files = [];
const walk = dir => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
  const file = path.join(dir, entry.name);
  if (entry.isDirectory()) { if (!['node_modules', 'dist'].includes(entry.name)) walk(file); }
  else if (/\.(jsx?|mjs|cjs)$/.test(entry.name)) files.push(file);
} };
for (const dir of ['src', 'electron', 'shared']) walk(path.join(root, dir));
const unknown = [];
for (const file of files) {
  const ast = parse(fs.readFileSync(file, 'utf8'), { sourceType: 'unambiguous', allowReturnOutsideFunction: true, plugins: ['jsx'] });
  traverse(ast, { Program(program) {
    for (const [name, node] of Object.entries(program.scope.globals)) if (!allowed.has(name)) unknown.push(`${path.relative(root, file)}:${node.loc?.start.line} ${name}`);
    program.stop();
  } });
}
assert.ok(files.length > 300, 'the scan must cover the source');
assert.deepEqual(unknown, [], `undefined names:\n${unknown.join('\n')}`);
console.log(`undefined names: ${files.length} files checked`);
