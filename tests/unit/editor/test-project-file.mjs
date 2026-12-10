// The project document and its chat sidecar (src/state/projectFile.js, electron/project/sidecar.cjs,
// docs/architecture/project-file.md): the split, exact change detection, the merge on load with the
// sidecar winning over an embedded legacy chat, the sidecar path, atomic write and removal.
// Usage: node tests/unit/editor/test-project-file.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { projectDoc, projectChat, sameDoc, mergeChat, classifyChange } from '../../../src/state/projectFile.js';
import { serializeProjectParts } from '../../../src/state/projectSerialization.js';
const sidecar = createRequire(import.meta.url)('../../../electron/project/sidecar.cjs');

const checks = [], check = (name, ok) => { assert.ok(ok, name); checks.push(name); };
const chat = { version: 1, sessions: [{ id: 's1', title: 'Chat', messages: [{ role: 'user', text: 'Hi' }], contents: [], draft: '', timelineAttachments: [], images: [], videos: [], queue: [], queuePaused: false }], activeSessionId: 's1' };
const empty = { version: 1, sessions: [{ id: 's0', title: 'New chat', messages: [], contents: [], draft: '', timelineAttachments: [], images: [], videos: [], queue: [], queuePaused: false }], activeSessionId: 's0' };
const p = { id: 'p', name: 'Doc', media: [], videoClips: [{ id: 'v1' }], craftAI: chat };

const doc = projectDoc(p);
check('the document is the project without its chat', !('craftAI' in doc) && doc.videoClips === p.videoClips && doc.name === 'Doc');
check('the same project gives the same document object (serializer cache hits)', projectDoc(p) === doc);
check('a chat with content is stored; an empty default chat is not', projectChat(p) === chat && projectChat({ ...p, craftAI: empty }) === null && projectChat({ ...p, craftAI: undefined }) === null);
check('a chat-only change keeps the document the same', sameDoc(p, { ...p, craftAI: { ...chat, activeSessionId: null } }));
check('a timeline change is a document change', !sameDoc(p, { ...p, videoClips: [{ id: 'v1' }] }) && !sameDoc(p, { ...p, name: 'Other' }));
check('an added or removed field is a document change', !sameDoc(p, { ...p, posterAt: 1 }) && !sameDoc({ ...p, posterAt: 1 }, p));
check('sameDoc is safe on null', !sameDoc(null, p) && sameDoc(p, p));
check('the sidecar merges into craftAI', mergeChat({ id: 'p' }, JSON.stringify(chat)).craftAI.activeSessionId === 's1');
check('the sidecar wins over an embedded legacy chat', mergeChat({ id: 'p', craftAI: empty }, JSON.stringify(chat)).craftAI.sessions[0].id === 's1');
check('no sidecar keeps the embedded chat; a torn sidecar is ignored', mergeChat({ id: 'p', craftAI: empty }, null).craftAI === empty && mergeChat({ id: 'p', craftAI: empty }, '{oops').craftAI === empty && mergeChat({ id: 'p' }, '[1]').craftAI === undefined);
// Change classification is conservative: only a clean chat swap skips the document.
const swapped = { ...p, craftAI: { ...chat, activeSessionId: null } };
check('a clean chat swap is chat-only', JSON.stringify(classifyChange(p, swapped)) === '{"doc":false,"chat":true}');
check('a timeline edit is a document change without a chat write', JSON.stringify(classifyChange(p, { ...p, videoClips: [] })) === '{"doc":true,"chat":false}');
check('a chat swap together with any other change writes both', JSON.stringify(classifyChange(p, { ...swapped, name: 'Both' })) === '{"doc":true,"chat":true}');
const mutated = { ...p }; mutated.videoClips.push({ id: 'v2' }); // in place, behind a fresh object
check('a fresh object with no differing field still writes the document (in-place mutation)', classifyChange(p, mutated).doc === true && classifyChange(p, mutated).chat === false);
check('no snapshot before means both; the same snapshot means neither', classifyChange(null, p).doc && classifyChange(null, p).chat && !classifyChange(p, p).doc && !classifyChange(p, p).chat);
const parts = await serializeProjectParts(p);
check('serializeProjectParts gives the document and the chat apart', !JSON.parse(parts.doc.compact).craftAI && JSON.parse(parts.chat.compact).activeSessionId === 's1' && JSON.parse(parts.doc.pretty).name === 'Doc');
check('a project without chat content serializes no chat', (await serializeProjectParts({ ...p, craftAI: empty })).chat === null);

// main-process sidecar
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-sidecar-')), file = path.join(dir, 'My video.clipcraft.json');
check('the sidecar sits next to the file with the .chat.json suffix', sidecar.chatPath(file) === path.join(dir, 'My video.clipcraft.chat.json') && sidecar.chatPath('/x/a.JSON') === '/x/a.chat.json');
check('no sidecar reads as null', sidecar.readChat(file) === null);
sidecar.writeChat(file, JSON.stringify(chat));
check('the chat is written atomically and reads back', JSON.parse(sidecar.readChat(file)).activeSessionId === 's1' && !fs.existsSync(`${sidecar.chatPath(file)}.part`));
check('mergeChat in the main process matches the renderer', sidecar.mergeChat({ id: 'p' }, sidecar.readChat(file)).craftAI.sessions.length === 1 && sidecar.mergeChat({ id: 'p', craftAI: empty }, '{').craftAI === empty);
// Precedence: a document that embeds a chat and is newer than the sidecar wins (an older app saved it).
fs.writeFileSync(file, '{"id":"p"}');
const past = new Date(Date.now() - 60000);
fs.utimesSync(sidecar.chatPath(file), past, past);
check('a sidecar older than a document without an embedded chat still loads', JSON.parse(sidecar.readChat(file, '{"id":"p"}')).activeSessionId === 's1');
const embedded = '{"id":"p","craftAI":{"version":1,"sessions":[{"id":"x","messages":[{"role":"user","text":"hi"}]}]}}';
check('an embedded chat with content in a newer document wins over the sidecar', sidecar.readChat(file, embedded) === null);
check('an empty embedded chat (the older app\'s default) never outranks the sidecar', JSON.parse(sidecar.readChat(file, '{"id":"p","craftAI":{"version":1,"sessions":[{"id":"x","messages":[]}]}}')).activeSessionId === 's1' && JSON.parse(sidecar.readChat(file, '{"id":"p","craftAI":{"version":1}}')).activeSessionId === 's1');
fs.utimesSync(sidecar.chatPath(file), new Date(Date.now() + 60000), new Date(Date.now() + 60000));
check('a sidecar newer than the embedding document wins', sidecar.readChat(file, embedded) !== null);
check('picking the sidecar in Open gives its document; a lone sidecar stays as picked', sidecar.documentFor(sidecar.chatPath(file)) === file && sidecar.documentFor(path.join(dir, 'lone.clipcraft.chat.json')) === path.join(dir, 'lone.clipcraft.chat.json') && sidecar.documentFor(file) === file);
sidecar.writeChat(file, null);
check('null removes the sidecar', !fs.existsSync(sidecar.chatPath(file)) && sidecar.readChat(file) === null);
sidecar.writeChat(file, null);
check('removing a missing sidecar is fine', true);
fs.writeFileSync(sidecar.chatPath(file), '{"sessions":[{"id":"s1","messages":[{"role":"user","text":"keep me"');
check('a sidecar that is not JSON is moved aside as .bad, never deleted, and reads as no chat', sidecar.readChat(file) === null && !fs.existsSync(sidecar.chatPath(file)) && fs.readFileSync(`${sidecar.chatPath(file)}.bad`, 'utf8').includes('keep me'));
check('chatHasContent follows the renderer rule', !sidecar.chatHasContent({ sessions: [{ id: 'a', messages: [], draft: '  ' }] }) && sidecar.chatHasContent({ sessions: [{ id: 'a', draft: 'x' }] }) && !sidecar.chatHasContent(null));
fs.rmSync(dir, { recursive: true, force: true });
console.log(`project file: ${checks.length} checks passed`);

// A portable project with both source renders must still restore its original picture and voice
// when opened without the source machine's cache.
{
  const projectFiles = createRequire(import.meta.url)('../../../electron/project/projectfile.cjs');
  const { beginProjectBundle, prepareProjectBundle } = createRequire(import.meta.url)('../../../electron/export/projectBundle.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-portable-edits-'));
  try {
    const cache = path.join(root, 'cache');
    fs.mkdirSync(cache);
    const file = name => { const file = path.join(cache, name); fs.writeFileSync(file, name); return file; };
    const assets = ['source.mp4', 'stabilized.mp4', 'reversed.mp4'].map(name => ({ id: name, path: file(name), name, type: 'video' }));
    const voice = file('clean.wav');
    const project = { id: 'source', media: assets, videoClips: [{ id: 'clip', mediaId: assets[2].id, in: 0, out: 3,
      reversed: { mediaId: assets[1].id, in: 0, out: 3, original: { enhance: { on: true, path: voice, from: 0, to: 3 } } },
      stabilize: { mediaId: assets[0].id, in: 4, out: 7 } }] };
    const bundle = beginProjectBundle(root, 'Portable edits', 'mp4');
    const paths = await prepareProjectBundle(bundle, project, () => {}, async () => []);
    fs.renameSync(cache, cache + '-off');
    const { bundleRenderProject } = await import('../../../shared/clipMediaReferences.mjs');
    const render = bundleRenderProject(project, paths);
    assert.equal(fs.readFileSync(render.media[2].path, 'utf8'), 'reversed.mp4');
    assert.equal(fs.readFileSync(render.videoClips[0].reversed.original.enhance.path, 'utf8'), 'clean.wav');
    assert.equal(project.videoClips[0].reversed.original.enhance.path, voice, 'the live edit keeps its original binding');
    const json = fs.readFileSync(bundle.projectFile, 'utf8');
    const packed = JSON.parse(json);
    assert.ok(packed.videoClips[0].reversed.original.enhance.path.startsWith('media/'));
    assert.deepEqual(packed.media.map(m => m.id), assets.map(m => m.id));
    const opened = projectFiles.checkGenerated(projectFiles.relocateMedia(json, bundle.projectFile), cache);
    const restored = JSON.parse(opened);
    assert.deepEqual(restored.media.map(m => fs.readFileSync(m.path, 'utf8')), assets.map(m => m.name));
    const enhancement = restored.videoClips[0].reversed.original.enhance;
    assert.equal(fs.readFileSync(enhancement.path, 'utf8'), 'clean.wav');
    assert.equal(JSON.parse(projectFiles.relativizeBundleAssets(opened,bundle.projectFile)).videoClips[0].reversed.original.enhance.path,
      packed.videoClips[0].reversed.original.enhance.path);
    fs.unlinkSync(enhancement.path);
    const gone = JSON.parse(projectFiles.checkGenerated(opened, cache)).videoClips[0].reversed.original.enhance;
    assert.deepEqual(gone, { on: false, from: 0, to: 3, missing: true });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

// If another application replaces a same-size asset during copying, the
// destination must not be published as a successful snapshot.
{
  const { beginProjectBundle, prepareProjectBundle } = createRequire(import.meta.url)('../../../electron/export/projectBundle.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-bundle-snapshot-'));
  try {
    const file = path.join(root, 'source.wav'), replacement = path.join(root, 'replacement.wav');
    fs.writeFileSync(file, Buffer.alloc(192000));
    fs.writeFileSync(replacement, Buffer.alloc(192000, 7));
    const bundle = beginProjectBundle(root, 'Delivery', 'mp4');
    const project = { media: [{ id: 'audio', type: 'audio', path: file }], videoClips: [],
      audioClips: [{ id: 'clip', mediaId: 'audio', in: 0, out: 1 }] };
    let replaced = false;
    await assert.rejects(prepareProjectBundle(bundle, project, fraction => {
      if (fraction < 1 && !replaced) {
        replaced = true;
        fs.renameSync(replacement, file);
      }
    }, async () => []), /Media changed during export/);
    assert.ok(replaced);
    assert.ok(!bundle.prepared && !fs.existsSync(bundle.projectFile));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
