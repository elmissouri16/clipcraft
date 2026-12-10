// Opening a file or recovering its autosave should mix old mono media at the same level as a fresh import.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ffmpegPath, probe, exportAudio } = require('../../../electron/media/ffmpeg.cjs');
const { refreshSizes, refreshMediaSizes } = require('../../../electron/project/projectfile.cjs');
const templates = require('../../../electron/project/templates.cjs');
const { ProjectPersistence } = require('../../../electron/project/persistence.cjs');

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipcraft-legacy-channels-'));
  const store = new ProjectPersistence();
  const ffmpeg = args => execFileSync(ffmpegPath, ['-v', 'error', '-y', ...args]);
  try {
    const media = [];
    for (const [name, audio, video] of [['mono.wav', 1, false], ['stereo.wav', 2, false], ['video.mov', 1, true], ['silent.mov', 0, true]]) {
      const file = path.join(dir, name);
      ffmpeg([...(video ? ['-f', 'lavfi', '-i', 'color=red:s=160x90:r=10:d=1'] : []),
        ...(audio ? ['-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=1', '-c:a', 'pcm_s16le', '-ac', String(audio)] : []), file]);
      media.push({ ...await probe(file), id: name, path: file });
    }
    const fresh = { media, videoClips: [], overlayClips: [], audioClips: [{ id: 'clip', mediaId: 'mono.wav', in: 0, out: 1, start: 0 }] };
    const sample = async (project, name) => {
      const file = path.join(dir, name + '.wav');
      await exportAudio(project, file, 'wav');
      return ffmpeg(['-i', file, '-f', 's16le', '-']);
    };
    const reference = await sample(fresh, 'reference');
    const legacy = structuredClone(fresh);
    for (const item of legacy.media) delete item.channels;
    legacy.media.push({ id: 'absent', type: 'audio', path: path.join(dir, 'offline.wav') });
    const projectJson = JSON.stringify(legacy);
    const reopened = JSON.parse(await refreshSizes(projectJson, probe));
    await store.writeSlot(dir, { id: 'old-project', projectJson });
    const { slot } = await store.readSlot(dir, 'old-project', dir);
    for (const [name, project] of [['file', reopened], ['slot', slot.project]]) {
      assert.deepEqual(project.media.map(item => item.channels), [1, 2, 1, 0, undefined]);
      assert.deepEqual(await sample(project, name), reference);
      let calls = 0;
      await refreshMediaSizes(project, async () => { calls++; });
      assert.equal(calls, 0, 'known channel counts and offline paths do not trigger another probe');
    }
    const templateProject = { ...legacy, textClips: [{ id: 'title', text: 'Title' }],
      template: { version: 1, title: 'Legacy template', fields: [{ track: 'text', clipId: 'title', kind: 'text', label: 'Title' }] } };
    const template = await templates.save(dir, JSON.stringify(templateProject));
    const instance = await templates.open(dir, template.id);
    assert.equal(instance.media[0].channels, 1);
    assert.deepEqual(await sample(instance, 'template'), reference);
    console.log('legacy sample levels and channel counts recover on file, autosave and template open');
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
