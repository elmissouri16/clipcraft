// Exercise the transport in Electron with real media and a project that uses authored clip speeds.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

module.exports = async (win, app, dir) => {
  const result = { errors: [] };
  const q = code => win.webContents.executeJavaScript(code);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async code => {
    for (let i = 0; i < 200; i++) {
      const value = await q(code);
      if (value) return value;
      await wait(50);
    }
    throw Error('Timed out: ' + code);
  };
  const selector = '.player > .transport select[aria-label="Preview playback speed"]';
  const click = css => q('document.querySelector(' + JSON.stringify(css) + ').click()');
  const choose = rate => q(`(() => {
    const select = document.querySelector(${JSON.stringify(selector)});
    select.value = ${JSON.stringify(String(rate))};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const play = () => click('.player > .transport .play-btn');
  const seek = time => q('window.__fve.seek(' + time + ')');
  const position = () => q('window.__fve.currentTime()');
  const snapshot = () => q(`(() => {
    const editor = window.__fve;
    return JSON.stringify([editor.rawProject(), editor.history(), editor.exportData()]);
  })()`);
  const media = `[...document.querySelectorAll('.stage video,.stage audio')].filter(el => !el.paused && el.readyState >= 2)`;
  const rates = () => q(media + '.map(el => el.playbackRate).sort((a, b) => a - b)');
  const measureRate = () => q(`(async () => {
    const stamp = performance.now(), start = window.__fve.currentTime();
    await new Promise(resolve => setTimeout(resolve, 850));
    return (window.__fve.currentTime() - start) / ((performance.now() - stamp) / 1000);
  })()`);
  win.webContents.setBackgroundThrottling(false);
  win.webContents.setAudioMuted(true);
  win.webContents.on('console-message', ({ level, message }) => { if (level === 'error') result.errors.push(message); });
  try {
    require('../../electron/system/settings.cjs').setFirstRun({ tourSeen: true });
    const { ffmpegPath } = require('../../electron/media/ffmpeg.cjs');
    const video = path.join(dir, 'preview-speed.mp4');
    const audio = path.join(dir, 'preview-speed.wav');
    execFileSync(ffmpegPath, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=30:duration=48',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', video]);
    execFileSync(ffmpegPath, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=30', audio]);
    await until('!!window.__fve && !!document.querySelector(".home-frame-card")');
    await click('.home-frame-card');
    await until('!!document.querySelector(".topbar")');
    await q('document.querySelector(".welcome-go")?.click()');
    const sources = await q(`window.api.probePaths(${JSON.stringify([video, audio])})`);
    const project = {
      id: 'preview-speed-test', name: 'Preview speed verification', ratio: '16:9', width: 640, height: 360, fps: 30,
      media: sources.map((source, index) => ({ ...source, id: 'media-' + index })),
      videoClips: [
        { id: 'main-1', mediaId: 'media-0', in: 2, out: 14 },
        { id: 'main-2', mediaId: 'media-0', in: 4, out: 10, speed: 0.5, transition: { type: 'fade', duration: 2, timelineOverlap: 2 } },
        { id: 'main-3', mediaId: 'media-0', in: 0, out: 48, speed: 16 },
      ],
      overlayClips: [{ id: 'overlay', mediaId: 'media-0', in: 1, out: 16, start: 0, speed: 1.5, muted: true,
        enhance: { on: true, path: audio, from: 1, to: 16 } }],
      audioClips: [{ id: 'audio', mediaId: 'media-1', in: 2, out: 26, start: 0 }],
      textClips: [],
    };
    await q('window.__fve.load(' + JSON.stringify(project) + ')');
    // Media preparation updates the project asynchronously. Take the baseline once it has finished.
    await until(`(() => {
      const project = window.__fve.rawProject();
      return project.id === 'preview-speed-test' && project.media[0].thumb && project.media[0].poster && project.media[1].wave;
    })()`);
    assert.deepEqual(await q(`[...document.querySelector(${JSON.stringify(selector)}).options].map(option => option.label)`),
      ['1×', '1.25×', '1.5×', '2×']);
    assert.equal(await q(`document.querySelector(${JSON.stringify(selector)}).value`), '1');
    const before = await snapshot();

    for (const width of [1000, 1400]) {
      win.setContentSize(width, 720);
      await until(`(() => {
        const transport = document.querySelector('.player > .transport').getBoundingClientRect();
        const controls = document.querySelectorAll('.player > .transport :is(button, select)');
        return window.innerWidth === ${width} && [...controls].every(control => {
          const bounds = control.getBoundingClientRect();
          return bounds.width > 0 && bounds.left >= transport.left && bounds.right <= transport.right;
        });
      })()`);
    }
    await choose(2);
    assert.equal(await position(), 0, 'changing speed while paused keeps the current frame');
    await play();
    await until(media + '.length === 4');
    result.ratesAt2x = await rates();
    assert.deepEqual(result.ratesAt2x, [2, 2, 3, 3]);
    result.timelineRateAt2x = await measureRate();
    assert.ok(Math.abs(result.timelineRateAt2x - 2) < 0.3);
    result.sourceDrift = await q(`(() => {
      const time = window.__fve.currentTime();
      const main = document.querySelector('.stage > .slot video:not([style*="display: none"])');
      const audio = document.querySelector('audio[data-preview-audio="audio"]');
      return Math.max(Math.abs(main.currentTime - time - 2), Math.abs(audio.currentTime - time - 2));
    })()`);
    assert.ok(result.sourceDrift < 0.2, 'main video and audio track follow timeline time');
    result.pitchHz = await q(`(async () => {
      const url = performance.getEntriesByType('resource').map(e => e.name).find(name => name.includes('/src/features/audio/audioTap.js'));
      const { ctx, left } = (await import(url)).ensureAudioGraph();
      const bins = new Float32Array(left.frequencyBinCount);
      left.getFloatFrequencyData(bins);
      return bins.indexOf(Math.max(...bins)) * ctx.sampleRate / left.fftSize;
    })()`);
    assert.ok(Math.abs(result.pitchHz - 660) < 50, '2× playback preserves audio pitch');

    const beforeSwitch = await position();
    await choose(1);
    await until(`(() => {
      const active = ${media};
      return active.length === 4 && active.every(el => el.playbackRate <= 1.5);
    })()`);
    const afterSwitch = await position();
    assert.ok(afterSwitch >= beforeSwitch && afterSwitch - beforeSwitch < 0.5, 'changing speed while playing keeps the playhead');
    result.timelineRateAt1x = await measureRate();
    assert.ok(Math.abs(result.timelineRateAt1x - 1) < 0.2);

    await choose(2);
    await seek(10.25);
    result.transitionRates = await until(`(() => {
      const active = ${media};
      const videos = active.filter(el => el.matches('.stage > .slot video'));
      if (videos.length === 2 && active.length === 3) return active.map(el => el.playbackRate).sort((a, b) => a - b);
    })()`);
    assert.deepEqual(result.transitionRates, [1, 2, 2], 'both sides of the transition play at their composed rates');
    await until('window.__fve.currentTime() > 12.1');
    await play();
    await until(media + '.length === 0');
    const pausedAt = await position();
    await click('.player > .transport [aria-label^="Next frame"]');
    await until('window.__fve.currentTime() > ' + pausedAt);
    assert.ok(Math.abs((await position()) - pausedAt - 1 / 30) < 1e-6, 'frame stepping uses project FPS');

    await seek(22.1);
    await play();
    await until(media + '.some(el => el.playbackRate === 16)');
    result.timelineRateWithClampedVideo = await measureRate();
    assert.ok(Math.abs(result.timelineRateWithClampedVideo - 2) < 0.3);
    await until('window.__fve.currentTime() === window.__fve.duration() && ' + media + '.length === 0');
    assert.deepEqual(JSON.parse(await snapshot()), JSON.parse(before), 'preview speed is outside the project, undo history and export inputs');
    result.projectAndExportInputsUnchanged = true;
    await q(`[...document.querySelectorAll('.asset')].find(asset => asset.title.startsWith('preview-speed.mp4')).click()`);
    await until('!!document.querySelector(".peek video") && !document.querySelector(".peek video").paused');
    assert.equal(await q('document.querySelector(".peek video").playbackRate'), 1);
    result.libraryPreviewRate = 1;
    assert.deepEqual(result.errors, []);
    result.ok = true;
  } catch (error) {
    result.error = error.stack;
  }
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result, null, 2));
  app.exit(result.ok ? 0 : 1);
};
