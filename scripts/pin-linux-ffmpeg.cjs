// Replaces the Linux FFmpeg that ffmpeg-static downloads with the 6.0 build of the same maker.
// ffmpeg-static's b6.1.1 release carries FFmpeg 7.0.2 on Linux. That build cannot run ClipCraft's
// exports: setpts drops the frame rate, so xfade refuses to start and tpad cannot delay an overlay
// (it goes missing without an error), and drawtext is not compiled in. macOS and Windows keep the
// build ffmpeg-static chose for them. Runs after every npm install; safe to run again.
// Run: node scripts/pin-linux-ffmpeg.cjs
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const RELEASE = 'b6.0';
// SHA-256 of the executables, identical to those in johnvansickle.com's ffmpeg-6.0 archives.
const SHA256 = {
  x64: 'ed652b2f32e0851d1946894fb8333f5b677c1b2ce6b9d187910a67f8b99da028',
  arm64: '237800b37bb65a81ad47871c6c8b7c45c0a3ca62a5b3f9d2a7a9a2dd9a338271',
};

const digest = (file) => fs.existsSync(file) ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null;

function pinLinuxFfmpeg({ env = process.env, directory, platform = env.npm_config_platform || process.platform, arch = env.npm_config_arch || process.arch, sums = SHA256, spawn = spawnSync } = {}) {
  // FFMPEG_BIN names an FFmpeg the developer manages; the bundled file is not used then.
  if (platform !== 'linux' || !sums[arch] || env.FFMPEG_BIN) return 'not needed';
  directory ||= path.dirname(require.resolve('ffmpeg-static/package.json'));
  const binary = path.join(directory, 'ffmpeg');
  if (digest(binary) === sums[arch]) return 'already pinned';
  // ffmpeg-static's own installer downloads it, so its proxy, mirror and cache settings still apply.
  // FFMPEG_BIN sends the files beside the current ones, which stay in place until the new one is verified.
  const stage = fs.mkdtempSync(path.join(directory, '.pin-')), staged = path.join(stage, 'ffmpeg');
  try {
    const result = spawn(process.execPath, [path.join(directory, 'install.js')], { stdio: 'inherit', env: { ...env, FFMPEG_BIN: staged, FFMPEG_BINARY_RELEASE: RELEASE, npm_config_platform: platform, npm_config_arch: arch } });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`FFmpeg ${RELEASE} for Linux ${arch} could not be downloaded.`);
    const actual = digest(staged);
    if (actual !== sums[arch]) throw new Error(`FFmpeg ${RELEASE} for Linux ${arch} does not match its expected checksum (${actual}).`);
    for (const suffix of ['.README', '.LICENSE', '']) if (fs.existsSync(staged + suffix)) fs.renameSync(staged + suffix, binary + suffix);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  return 'pinned';
}

if (require.main === module) {
  try {
    const outcome = pinLinuxFfmpeg();
    if (outcome === 'pinned') console.log(`Linux FFmpeg pinned to ${RELEASE}.`);
  } catch (error) {
    console.error(`${error.message} Exports need this build: check the connection and run npm install again.`);
    process.exitCode = 1;
  }
}

module.exports = { pinLinuxFfmpeg, SHA256 };
