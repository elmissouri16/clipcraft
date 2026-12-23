// Linux menus and panels look an icon up by its size and know none above 512. electron-builder packs
// only the sizes it is given, so the single 1024 px picture was installed where no launcher looks and
// the app had no logo. assets/icon.ico already holds the logo as PNGs in the usual sizes: this writes
// them where build.linux.icon points, before the package is made.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

function writeLinuxIcons(directory = path.join(root, '.pkg-tmp', 'linux-icons'), ico = fs.readFileSync(path.join(root, 'assets', 'icon.ico'))) {
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  const sizes = [];
  for (let i = 0; i < ico.readUInt16LE(4); i++) {
    const at = 6 + i * 16, size = ico[at] || 256, start = ico.readUInt32LE(at + 12);
    const png = ico.subarray(start, start + ico.readUInt32LE(at + 8));
    if (png.toString('latin1', 1, 4) !== 'PNG') throw new Error(`assets/icon.ico: the ${size} px picture is not a PNG.`);
    fs.writeFileSync(path.join(directory, `${size}x${size}.png`), png);
    sizes.push(size);
  }
  return sizes;
}

module.exports = async function beforePack(context) {
  if (context.electronPlatformName === 'linux') writeLinuxIcons();
};
module.exports.writeLinuxIcons = writeLinuxIcons;
