// The Linux package carries the logo in the sizes menus and panels ask for.
// Usage: node tests/unit/system/test-linux-icons.cjs
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { writeLinuxIcons } = require('../../../build/before-pack.cjs');
const { build } = require('../../../package.json');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipcraft-linux-icons-'));
try {
  const target = path.join(dir, 'icons'), sizes = writeLinuxIcons(target);
  for (const size of [16, 32, 48, 128, 256]) assert.ok(sizes.includes(size), `${size} px is included`);
  assert.equal(fs.readdirSync(target).length, sizes.length);
  for (const size of sizes) {
    const png = fs.readFileSync(path.join(target, `${size}x${size}.png`));
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [size, size], `${size} px file has its own size`);
  }
  assert.equal(build.beforePack, 'build/before-pack.cjs');
  assert.equal(build.linux.icon, '.pkg-tmp/linux-icons', 'the package uses the generated sizes');
  console.log(`LINUX ICONS OK (${sizes.join(', ')} px)`);
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
