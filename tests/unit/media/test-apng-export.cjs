// A separate poster is outside the animation. Exercise the native clip clock,
// export, legacy project restoration and Freeze Frame with unequal frame delays.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { crc32, deflateSync } = require('node:zlib');
const { execFileSync } = require('node:child_process');
const ff = require('../../../electron/media/ffmpeg.cjs');
const { runEditorMediaJob } = require('../../../electron/agents/editorMedia.cjs');
const { refreshMediaSizes } = require('../../../electron/project/projectfile.cjs');

function chunk(name, data) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(name, 4);
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}
function animation() {
  const w = 16, h = 8;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w); header.writeUInt32BE(h, 4); header[8] = 8; header[9] = 6;
  const raster = color => deflateSync(Buffer.concat(Array.from({length:h}, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 4, Buffer.from(color))]))));
  const control = Buffer.alloc(8); control.writeUInt32BE(3);
  const chunks = [Buffer.from('89504e470d0a1a0a','hex'), chunk('IHDR', header), chunk('acTL', control), chunk('IDAT', raster([255,255,0,255]))];
  let sequence = 0;
  for (const [delay,color] of [[1,[255,0,0,255]],[3,[0,255,0,255]],[2,[0,0,255,255]]]) {
    const frame = Buffer.alloc(26), sequenceBytes = Buffer.alloc(4);
    frame.writeUInt32BE(sequence++); frame.writeUInt32BE(w,4); frame.writeUInt32BE(h,8);
    frame.writeUInt16BE(delay,20); frame.writeUInt16BE(10,22);
    sequenceBytes.writeUInt32BE(sequence++);
    chunks.push(chunk('fcTL',frame), chunk('fdAT',Buffer.concat([sequenceBytes,raster(color)])));
  }
  return Buffer.concat([...chunks,chunk('IEND',Buffer.alloc(0))]);
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipcraft-apng-'));
  try {
    const bytes = animation();
    const colors = file => {
      const pixels = execFileSync(ff.ffmpegPath, ['-v','error','-i',file,'-vf','format=rgb24,crop=1:1:iw/2:ih/2:exact=1','-f','rawvideo','-']);
      const result = [];
      for (let i=0; i<pixels.length; i+=3) {
        const [r,g,b] = pixels.subarray(i,i+3);
        result.push(r>180 && g<40 && b<40 ? 'R' : g>180 && r<40 && b<40 ? 'G' : b>180 && r<40 && g<40 ? 'B' : '?');
      }
      return result.join('');
    };
    for (const ext of ['png','apng']) {
      const file = path.join(dir,'picture.'+ext); fs.writeFileSync(file,bytes);
      const media = {...await ff.probe(file),id:'art',path:file};
      assert.deepEqual([media.type,media.vcodec,media.animationFrames,media.animationDuration],['image','apng',3,.6]);
      const saved = {...media, ...(ext==='apng' ? {type:'video',duration:.6} : {vcodec:undefined,container:undefined})};
      delete saved.animationDuration; delete saved.animationFrames;
      assert.ok(await refreshMediaSizes({media:[saved]},ff.probe));
      assert.deepEqual([saved.type,saved.vcodec,saved.animationFrames,saved.animationDuration],['image','apng',3,.6]);
      assert.equal(await refreshMediaSizes({media:[saved]},ff.probe),false);
      const clip = {id:'c',mediaId:'art',start:0,in:1.22,out:3.22,speed:2};
      const gap = {id:'gap',gap:true,in:0,out:1};
      const project = {width:64,height:32,fps:10,media:[saved],videoClips:ext==='png'?[clip]:[gap],
        overlayClips:ext==='apng'?[clip]:[],textClips:[],audioClips:[]};
      const out = path.join(dir,ext+'.mp4');
      execFileSync(ff.ffmpegPath,ff.buildExportArgs(project,out,{encoder:'libx264'}).args,{stdio:'ignore'});
      assert.equal(colors(out),'RGBRGBRGBR','trim, speed, loop and unequal frame delays on '+ext);
      const probeAll = paths => Promise.all(paths.map(async path => ({...await ff.probe(path),path})));
      for (const [time,expected] of [[.15,'G'],[1.2,'R'],[1.73,'B']]) {
        const freeze = await runEditorMediaJob({action:'frame',item:media,at:time},{cacheDir:dir,probeAll});
        assert.equal(colors(freeze.path),expected,'native freeze at '+time);
      }
    }
    console.log('APNG import, looping, speed, legacy restore and native frame extraction passed');
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
})().catch(error=>{console.error(error);process.exitCode=1;});
