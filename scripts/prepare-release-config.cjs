// Release-build config generator (used by .github/workflows/release.yml and for local
// release verification): derives electron-builder.release.json from package.json's
// build config with the ONE release difference — the bundled content pack
// (build.extraResources → ../clipcraft-pack-merged) is REMOVED, so public release
// artifacts are light. The dev default in package.json is never touched.
// Run: node scripts/prepare-release-config.cjs   (writes ./electron-builder.release.json)
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
function releaseConfig() {
  const cfg = JSON.parse(JSON.stringify(pkg.build || {}));
  delete cfg.extraResources;
  // Deterministic installer names. The .deb keeps electron-builder's Debian-policy default.
  if (cfg.win) cfg.win.artifactName = 'ClipCraft-Setup-${version}.${ext}';
  // The packaged FFmpeg and ffprobe are architecture-specific, so macOS ships one DMG per CPU.
  if (cfg.mac) cfg.mac.artifactName = 'ClipCraft-${version}-${arch}.${ext}';
  // The separate Publish job owns uploads. Disabling implicit publishing also works without GH_TOKEN.
  cfg.publish = null;
  return cfg;
}

if (require.main === module) {
  const cfg = releaseConfig();
  const out = path.join(root, 'electron-builder.release.json');
  fs.writeFileSync(out, JSON.stringify(cfg, null, 2) + '\n');
  console.log(`wrote ${path.relative(root, out)} (extraResources removed: ${!('extraResources' in cfg)}, version ${pkg.version})`);
}

module.exports = { releaseConfig };
