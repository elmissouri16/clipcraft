// A template must keep the source footage and forward audio needed to undo processing.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const templates = require('../../../electron/project/templates.cjs');

async function main() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clipcraft-processed-template-'));
  const source = path.join(dir, 'sources');
  const root = path.join(dir, 'templates');
  try {
    await fs.mkdir(source);
    const media = [];
    for (const id of ['forward', 'steady', 'reversed']) {
      const file = path.join(source, id + '.mov');
      await fs.writeFile(file, id);
      media.push({ id, path: file, type: 'video', duration: 3, rotation: 0, hdr: false,
        sampleAspectRatio: 1, hasAlpha: false, channels: 2 });
    }
    // One picture lives only on the forward graphic, the other is a default that points to
    // a frozen 3D graphic. Editing either graphic after reopening needs its source files.
    const preview = path.join(source, 'graphic.webm');
    await fs.writeFile(preview, 'preview');
    const [, steady, reversed] = media;
    steady.graphic = { inputs: { photo: 'forward-photo' } };
    reversed.graphic = { schema: { photo: { type: 'image', default: 'frozen' } } };
    steady.proxy = reversed.proxy = preview;
    for (const [id, type] of [['forward-photo', 'image'], ['frozen', 'image'], ['model', 'model']]) {
      const file = path.join(source, id + (type === 'image' ? '.png' : '.glb'));
      await fs.writeFile(file, id);
      media.push({ id, type, path: file, orientation: 1, pngExifChecked: true, hasAlpha: false,
        ...(id === 'frozen' && { frozenGraphic: { graphic: { renderer: 'three',
          inputs: { scene: { objects: [{ shape: 'model', model_id: 'model' }] } } } } }) });
    }
    const voice = path.join(source, 'voice.wav');
    await fs.writeFile(voice, 'clean speech');
    const project = { media, videoClips: [{ id: 'clip', mediaId: 'reversed', in: 0, out: 2,
      stabilize: { mediaId: 'forward', in: 1, out: 3 },
      reversed: { mediaId: 'steady', in: 0, out: 2, original: { enhance: { on: true, path: voice } } } }],
      textClips: [{ id: 'title', text: 'Headline' }], template: { version: 1, title: 'Reversible effects',
        fields: [{ track: 'text', clipId: 'title', kind: 'text', label: 'Headline' }] } };
    const saved = await templates.save(root, JSON.stringify(project));
    assert.deepEqual(saved.substitutions, []);
    await fs.rename(source, source + '-moved');
    const reopened = await templates.open(root, saved.id);
    for (const item of media) {
      const copy = reopened.media.find(m => m.id === item.id);
      assert.ok(copy, item.id);
      assert.equal(await fs.readFile(copy.path, 'utf8'), item.id);
    }
    const enhanced = reopened.videoClips[0].reversed.original.enhance;
    assert.equal(await fs.readFile(enhanced.path, 'utf8'), 'clean speech');

    // Previously published templates could retain a now-offline external cache path.
    const manifest = path.join(root, saved.id, 'template.json');
    const entry = JSON.parse(await fs.readFile(manifest, 'utf8'));
    entry.project.videoClips[0].reversed.original.enhance.path = voice;
    await fs.writeFile(manifest, JSON.stringify(entry));
    const legacy = await templates.open(root, saved.id);
    assert.deepEqual(legacy.videoClips[0].reversed.original.enhance, { on: false, missing: true });
    console.log('Processed template media survive relocation and legacy templates still open');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
