const fs = require('node:fs/promises');

// Chromium reads orientation from the PNG eXIf chunk before the image data.
// The bundled FFprobe omits it. Seek over unrelated chunks and read only the
// TIFF directory containing Orientation, even for large photos and profiles.
async function readPngOrientation(file) {
  const source = await fs.open(file, 'r');
  try {
    const read = async (position, length) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await source.read(buffer, 0, length, position);
      return bytesRead === length ? buffer : null;
    };
    const signature = await read(0, 8);
    if (signature?.toString('hex') !== '89504e470d0a1a0a') return null;
    let at = 8;
    for (;;) {
      const header = await read(at, 8);
      if (!header) return 1;
      const length = header.readUInt32BE(0), chunk = header.toString('ascii', 4);
      if (chunk === 'IDAT' || chunk === 'IEND') return 1;
      if (chunk === 'eXIf') {
        const start = at + 8;
        const tiff = length >= 8 && await read(start, 8);
        if (!tiff) return 1;
        const order = tiff.toString('ascii', 0, 2);
        if (order !== 'II' && order !== 'MM') return 1;
        const short = (b, i) => order === 'II' ? b.readUInt16LE(i) : b.readUInt16BE(i);
        const long = (b, i) => order === 'II' ? b.readUInt32LE(i) : b.readUInt32BE(i);
        const offset = long(tiff, 4);
        if (short(tiff, 2) !== 42 || offset < 8 || offset + 2 > length) return 1;
        const count = await read(start + offset, 2);
        if (!count) return 1;
        const size = short(count, 0) * 12;
        if (offset + 2 + size > length) return 1;
        const entries = await read(start + offset + 2, size);
        if (!entries) return 1;
        for (let i = 0; i < size; i += 12) {
          if (short(entries, i) === 0x112 && short(entries, i + 2) === 3 && long(entries, i + 4) === 1) {
            const value = short(entries, i + 8);
            return value >= 1 && value <= 8 ? value : 1;
          }
        }
        return 1;
      }
      at += length + 12;
    }
  } finally {
    await source.close();
  }
}

// Explicit input display matrices override FFmpeg builds that already honor
// the metadata as well as those that ignore it. They run before crop and scale.
function pngDisplayArgs(item) {
  if (item?.type !== 'image' || !/\.a?png$/i.test(item.path)) return [];
  switch (item.orientation) {
    case 2: return ['-display_hflip'];
    case 3: return ['-display_rotation', '180'];
    case 4: return ['-display_vflip'];
    case 5: return ['-display_rotation', '-90', '-display_hflip'];
    case 6: return ['-display_rotation', '-90'];
    case 7: return ['-display_rotation', '-90', '-display_vflip'];
    case 8: return ['-display_rotation', '90'];
    default: return [];
  }
}

module.exports = { readPngOrientation, pngDisplayArgs };
