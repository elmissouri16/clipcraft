// Some bundled FFmpeg builds write binary TRF1 but only reliably read vid.stab's
// text format. Preserve the detector's measured vectors, field sizes and weights.
// Only the temporary motion data produced by the preceding detection pass enters here.
const fs = require('node:fs');
const { pipeline } = require('node:stream/promises');

async function prepareStabilizationMotions(binary, text, isCanceled) {
  const source = await fs.promises.open(binary, 'r');
  try {
    const magic = Buffer.alloc(4);
    await source.read(magic, 0, magic.length, 0);
    if (magic.toString('ascii') !== 'TRF1') return binary;

    // After the 24-byte TRF1 header, each frame stores its number and vector count.
    // The little-endian records contain five signed 16-bit integers and two doubles.
    // Process bounded chunks so memory use does not grow with a clip's duration.
    async function* toText(chunks) {
      yield 'VID.STAB 1\n';
      let tail = Buffer.alloc(0), remaining = 0, first = false;
      for await (const chunk of chunks) {
        if (isCanceled()) throw Object.assign(new Error('Canceled.'), { canceled: true });
        const bytes = tail.length ? Buffer.concat([tail, chunk]) : chunk;
        const parts = [];
        let at = 0;
        while (at < bytes.length) {
          if (remaining === 0) {
            if (bytes.length - at < 8) break;
            const frame = bytes.readUInt32LE(at);
            remaining = bytes.readUInt32LE(at + 4);
            at += 8;
            first = true;
            parts.push(`Frame ${frame} (List ${remaining} [`);
            if (!remaining) parts.push('])\n');
          } else {
            if (bytes.length - at < 26) break;
            const dx = bytes.readInt16LE(at), dy = bytes.readInt16LE(at + 2);
            const x = bytes.readInt16LE(at + 4), y = bytes.readInt16LE(at + 6), size = bytes.readInt16LE(at + 8);
            const contrast = bytes.readDoubleLE(at + 10), match = bytes.readDoubleLE(at + 18);
            parts.push(`${first ? '' : ','}(LM ${dx} ${dy} ${x} ${y} ${size} ${contrast} ${match})`);
            at += 26;
            first = false;
            remaining--;
            if (!remaining) parts.push('])\n');
          }
        }
        tail = bytes.subarray(at);
        yield parts.join('');
      }
      if (tail.length || remaining) throw Error('Incomplete stabilization motion data.');
    }
    await pipeline(source.createReadStream({ start: 24, autoClose: false }), toText, fs.createWriteStream(text, { flags: 'wx' }));
    return text;
  } finally {
    await source.close();
  }
}

module.exports = { prepareStabilizationMotions };
