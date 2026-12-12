// Exercise editing shortcuts, clip menu operations and real disk recovery in one temporary project.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { dialog } = require('electron');
const { ffmpegPath } = require('../../electron/media/ffmpeg.cjs');

module.exports = async (win, app, dir) => {
  const q = code => win.webContents.executeJavaScript(code);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async code => {
    for (let end = Date.now() + 10000; Date.now() < end; await wait(40)) if (await q(code)) return;
    throw Error('Timed out waiting for ' + code);
  };
  const click = selector => q(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const key = async k => {
    await q(`window.dispatchEvent(new KeyboardEvent('keydown', {key:${JSON.stringify(k)},ctrlKey:true,bubbles:true}))`);
    await wait(90);
  };
  const menu = async label => {
    const code = `[...document.querySelectorAll('.ctx-menu button')].find(b => b.textContent.trim().startsWith(${JSON.stringify(label)}))`;
    await until('!!(' + code + ')');
    await q(code + '.click()');
  };
  const clipMenu = async label => {
    await q(`document.querySelector('[data-lane="video"] .clip.video:not(.gap)').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:420,clientY:260}))`);
    await menu(label);
  };
  const home = async () => {
    await wait(350); // The opened/closed lifecycle notification settles after the screen changes.
    await click('.project-menu-btn'); await menu('Projects'); await until('!!document.querySelector(".home-frame-card")'); await wait(200);
  };
  const read = () => q('window.__fve.rawProject()');
  const result = { checks: [] }, check = (name, condition) => { assert.ok(condition, name); result.checks.push(name); };
  const file = path.join(dir, 'edits.clipcraft.json'), video = path.join(dir, 'test.mp4');
  const oldOpen = dialog.showOpenDialog;
  try {
    win.webContents.setBackgroundThrottling(false);
    execFileSync(ffmpegPath, ['-v','error','-f','lavfi','-i','smptebars=size=160x90:rate=30',
      '-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','12','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',video]);
    const media = { id:'m',path:video,name:'Fixture.mp4',type:'video',width:160,height:90,duration:12,hasAudio:true,channels:1 };
    const clip = { id:'v',mediaId:'m',in:1,out:11,speed:1,volume:.5,fadeIn:2,fadeOut:1,
      volumeKeys:[{t:0,v:.5},{t:3,v:1},{t:12,v:.25}],audioFx:{eq:{low:1}},
      crop:{l:.1,t:0,r:.2,b:0},filter:'bw',effects:['grain'],fxStrength:{grain:.35},
      keyframes:{scale:[{t:1,v:1},{t:5,v:1.4}]},transform:{x:.05},opacity:.85 };
    const fixture = { id:'fixture',name:'Editing checks',width:160,height:90,ratio:'16:9',fps:60,
      media:[media],videoClips:[clip],audioClips:[],overlayClips:[],textClips:[],effectClips:[] };
    fs.writeFileSync(file,JSON.stringify(fixture));
    dialog.showOpenDialog = async () => ({ canceled:false,filePaths:[file] });
    await until('!!window.__fve && !!document.querySelector(".home-top")');

    const lut = path.join(dir, 'fixture.cube');
    const lutRef = JSON.stringify({ path: lut });
    const originalLut = 'TITLE "Café"\nLUT_3D_SIZE 2\n' + '0 0 0\n'.repeat(8);
    fs.writeFileSync(lut, originalLut);
    const firstLut = await q(`window.api.readLut(${lutRef})`);
    check('A user LUT keeps its UTF-8 content and a matching file stamp', firstLut.text === originalLut && firstLut.stamp === await q(`window.api.lutStamp(${lutRef})`));
    const updatedLut = originalLut.replace('Café', 'Test');
    fs.writeFileSync(lut, updatedLut);
    const rereadLut = await q(`window.api.readLut(${lutRef})`);
    check('Editing a user LUT invalidates its prior file stamp', rereadLut.text === updatedLut && rereadLut.stamp !== firstLut.stamp);

    const listenerWarnings = [];
    const collectWarnings = ({ message }) => {
      if (message.includes('MaxListenersExceededWarning') && message.includes('plugins:extensionUiChanged')) listenerWarnings.push(message);
    };
    win.webContents.on('console-message', collectWarnings);
    await q(`(() => {
      window.extensionUpdates = 0;
      window.removeExtensionSubscribers = Array.from({ length: 12 }, () => window.api.onExtensionUiChanged(update => {
        if (update?.[0]?.smokeFixture) window.extensionUpdates++;
      }));
    })()`);
    win.webContents.send('plugins:extensionUiChanged', [{ smokeFixture: true }]);
    await until('window.extensionUpdates === 12');
    await q('window.removeExtensionSubscribers.slice(0, 6).forEach(remove => remove())');
    win.webContents.send('plugins:extensionUiChanged', [{ smokeFixture: true }]);
    await until('window.extensionUpdates === 18');
    await q('window.removeExtensionSubscribers.forEach(remove => remove())');
    check('Extension UI delivers updates to each active subscriber', await q('window.extensionUpdates === 18'));
    win.webContents.removeListener('console-message', collectWarnings);
    check('Extension UI subscriptions avoid IPC listener warnings', listenerWarnings.length === 0);

    await q('window.alert = msg => {window.testAlert=msg}; window.confirm=()=>true; void 0');
    const openFile = async (id = 'fixture') => {
      await q(`[...document.querySelectorAll('.home-action')].find(b=>b.textContent.trim()==='Open project').click()`);
      await until(`!!document.querySelector('.topbar') && window.__fve.rawProject().id === ${JSON.stringify(id)}`);
      await q('document.querySelector(".welcome-go")?.click()');
    };
    // Open the same document in the already mounted editor after replacing its source image.
    const imagePath = path.join(dir, 'replaceable.png'), imageProject = path.join(dir, 'replaceable.clipcraft.json');
    const writeImage = color => execFileSync(ffmpegPath, ['-y','-v','error','-f','lavfi','-i',`color=${color}:s=32x18`,'-frames:v','1',imagePath]);
    const sound = path.join(dir, 'replaceable.wav'), replacement = path.join(dir, 'replacement.wav');
    const tone = '0.3*sin(2*PI*750*t)';
    for (const [file, channels] of [[sound, tone+'|0'], [replacement, '0|'+tone]]) {
      execFileSync(ffmpegPath, ['-y','-v','error','-f','lavfi','-i',`aevalsrc=${channels}:s=48000:d=2`,'-c:a','pcm_s16le',file]);
      fs.utimesSync(file, 1700000000, 1700000000);
    }
    const heard = async channel => {
      await q('window.__fve.seek(.10);window.__fve.play()');
      await until(`window.__fve.currentTime() > .25 && window.__meter.raw[${channel}] > -9 && window.__meter.raw[${1-channel}] < -50`);
      await q('window.__fve.pause()');
    };
    writeImage('red');
    fs.writeFileSync(imageProject, JSON.stringify({ ...fixture, id:'replaceable',
      media:[{id:'image',name:'Test image',type:'image',path:imagePath,width:32,height:18}, media,
        {id:'wav',type:'audio',path:sound,duration:2,hasAudio:true,channels:2}],
      videoClips:[{id:'still',mediaId:'image',in:0,out:2}],
      audioClips:[{id:'original-audio',mediaId:'wav',start:0,in:0,out:2}],
      overlayClips:[{id:'enhanced-audio',mediaId:media.id,start:0,in:0,out:2,opacity:0,
        enhance:{on:true,from:0,to:2,path:sound}}] }));
    dialog.showOpenDialog = async () => ({canceled:false,filePaths:[imageProject]});
    await openFile('replaceable');
    const picturePixel = `(() => {
      const image = Array.from(document.querySelectorAll('.stage .slot img')).find(el => el.naturalWidth && el.clientWidth);
      if (!image) return [];
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d'); ctx.drawImage(image,0,0,1,1); return [...ctx.getImageData(0,0,1,1).data];
    })()`;
    await until(`(${picturePixel})[0] > 180`);
    await heard(0);
    fs.renameSync(replacement, sound);
    writeImage('lime');
    await wait(350);
    win.webContents.send('app:command','open');
    await until(`(${picturePixel})[1] > 180`);
    check('Reopening unchanged project JSON decodes replacement source pixels', true);
    await heard(1);
    check('Reopened timeline plays the replacement WAV on both original and enhanced clips', true);
    await home();
    dialog.showOpenDialog = async () => ({canceled:false,filePaths:[file]});
    await openFile();
    await home();
    let newer = {...fixture,name:'Changed outside ClipCraft'};
    fs.writeFileSync(file,JSON.stringify(newer));
    await click('.home-frame-card'); await until('!!document.querySelector(".topbar")');
    check('Starting a project from Home preserves external changes',JSON.parse(fs.readFileSync(file)).name === newer.name);
    await home(); await openFile();
    await until('window.api.readProjectRecovery().then(s => s && JSON.parse(s).project.id==="fixture")');
    await wait(1700);
    newer = {...newer,name:'Changed before renderer recovery'};
    fs.writeFileSync(file,JSON.stringify(newer));
    // Deliver Electron's renderer-loss notification. The production handler reloads the window.
    const recover = async () => {
      const reload = new Promise(resolve => win.webContents.once('did-finish-load',resolve));
      win.webContents.emit('render-process-gone',{}, {reason:'crashed',exitCode:1});
      await reload;
      await until('!!document.querySelector(".recovered-note")');
    };
    const staged = await q('window.api.exportBegin("Recovery fixture", "mp4")');
    fs.writeFileSync(path.join(staged.frameDir, 'text.mov'), 'unfinished export');
    await recover();
    check('Crash recovery discards incomplete manual export staging', !fs.existsSync(staged.frameDir) && !fs.existsSync(staged.file));
    const stale = await q(`window.api.exportRun({}, ${JSON.stringify(staged)}, 0)`);
    check('A recovered renderer cannot reuse the old export target', !stale.ok && stale.error === 'Unknown frame folder');
    await wait(1700);
    check('Crash recovery loads and autosaves the newer file', (await read()).name === newer.name && JSON.parse(fs.readFileSync(file)).name === newer.name);

    await q('window.__fve.seek(8); window.__fve.play()');
    await until('window.__fve.currentTime()>8.12 && [...document.querySelectorAll(".stage video")].some(el=>!el.paused&&el.readyState>=2)');
    await q('window.__fve.seek(2)');
    await wait(280);
    const time = await q('window.__fve.currentTime()');
    check('A backwards seek while playing stays on the requested section', time>=2 && time<3);
    await q('window.__fve.pause(); window.__fve.seek(2)'); await wait(100);
    const processedPixels = () => q(`(() => {
      const canvas=[...document.querySelectorAll('.stage .slot canvas.keyed')].find(c=>c.style.display==='block' && c.closest('.slot').style.visibility==='visible');
      if (!canvas || !canvas.width || canvas.dataset.renderError) throw Error('Missing processed picture');
      return [...canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data];
    })()`);
    const beforeHold = await processedPixels();
    await clipMenu('Freeze frame');
    await until('window.__fve.rawProject().videoClips.length===3');
    let p = await read(), still = p.videoClips[1];
    check('Freeze keeps the source crop, filter, effect strength and sampled motion',still.crop.l===.1 && still.filter==='bw' && still.fxStrength.grain===.35 && Math.abs(still.transform.scale-1.2)<1e-6 && still.opacity===.85 && still.frozenEffectTime===2 && still.out===4);
    await q('window.__fve.seek(4.5)'); await wait(250);
    const duringHold = await processedPixels();
    assert.equal(beforeHold.length, duringHold.length);
    const error = beforeHold.reduce((sum,value,i)=>sum+Math.abs(value-duringHold[i]),0)/beforeHold.length;
    check('The styled source pixels match the middle of the held frame',beforeHold.some((v,i)=>i%4===0 && v>80) && error<4);
    result.freezeMeanPixelDifference = error;
    const undo = async () => { await q('window.__fve.dispatch({type:"undo"})'); await wait(100); };
    await undo();
    await clipMenu('Extract audio'); await until('window.__fve.rawProject().audioClips.length===1');
    p = await read();
    check('Extract retains the source envelope and audio processing',p.audioClips[0].fadeIn===2 && p.audioClips[0].volumeKeys[1].t===3 && p.audioClips[0].audioFx.eq.low===1);
    await undo();
    await clipMenu('Detach audio'); await until('!!window.__fve.rawProject().audioClips[0]?.linkId');
    p = await read();
    check('Detach selects the picture and its new sound', await q('document.querySelectorAll(".clip.selected").length===2'));
    check('Detach transfers fades, effects and source-time gain to the new file',p.audioClips[0].fadeOut===1 && p.audioClips[0].audioFx.eq.low===1 && p.audioClips[0].volumeKeys[1].t===2 && Math.abs(p.audioClips[0].volumeKeys[0].v-2/3)<1e-6);
    await q('window.__fve.seek(3)'); await clipMenu('Freeze frame');
    await until('window.__fve.rawProject().videoClips.length===3');
    p=await read();
    check('Freezing a detached picture moves its linked right-hand sound past the hold',p.audioClips.some(c=>c.linkId===p.videoClips[2].linkId && c.start===7));
    await undo(); p=await read();
    const link = p.videoClips[0].linkId;
    await q('window.__fve.select({track:"video",id:"v"}); document.activeElement?.blur()'); await wait(90);
    await key('x'); p = await read(); check('Cut removes both linked clips',!p.videoClips.length&&!p.audioClips.length);
    await key('v'); p = await read();
    check('Paste restores picture and sound with a fresh link at the snapped main-track position',p.videoClips.length===1 && p.audioClips.length===1 && p.videoClips[0].linkId!==link && p.videoClips[0].linkId===p.audioClips[0].linkId && p.audioClips[0].start===0);
    await undo(); await undo();
    check('Two undos restore the original linked pair',(await read()).videoClips[0].linkId===link);
    const audioResult = await q('window.api.exportAudio(window.__fve.exportData().project,"wav","Fixture")');
    check('Audio export publishes a decodable WAV',audioResult.ok && execFileSync(ffmpegPath,['-v','error','-i',audioResult.file,'-f','null','-']).length===0);
    const bytes = fs.readFileSync(audioResult.file);
    const broken = await q(`(()=>{const p=window.__fve.exportData().project;return window.api.exportAudio({...p,media:p.media.map(m=>({...m,path:m.path+'.missing'}))},'wav','Fixture')})()`);
    check('Failed export preserves previous bytes and clears temporary output',!broken.ok && bytes.equals(fs.readFileSync(audioResult.file)) && !fs.readdirSync(dir).some(name=>name.startsWith('.clipcraft-audio-')));
    await undo(); // undo detach
    await q(`window.__fve.dispatch({type:'update',track:'video',id:'v',patch:{keyframes:{x:[{t:1,v:0},{t:11,v:1,e:'in'}]}}})`);
    await clipMenu('Reverse'); await until('!!window.__fve.rawProject().videoClips[0].reversed');
    await q(`window.alert = message => { window.testAlert = message; }; document.querySelector('button.asset-remove[aria-label*="Fixture"]').click()`);
    check('Library removal protects the reverse original',await q('window.testAlert?.includes("original source") && window.__fve.rawProject().media.some(m=>m.id==="m")'));
    const positions = await q('window.__fve.exportData().project.motion.v.x');
    const [reverseTime, x] = positions.reduce((best, point) => Math.abs(point[0]-7.5) < Math.abs(best[0]-7.5) ? point : best);
    check('Reverse keeps the native ease in the render curve', Math.abs(x - (1 - reverseTime / 10) ** 3) < .0001);
    await q(`window.__fve.dispatch({type:'update',track:'video',id:'v',patch:{keyframes:{x:[{t:2,v:.7}]},volumeKeys:[]}})`);
    await clipMenu('Reverse'); await until('window.__fve.rawProject().videoClips[0].mediaId==="m"');
    const forward = (await read()).videoClips[0];
    check('Restoring forward playback keeps the reverse-side edits', forward.keyframes.x[0].t === 9
      && forward.keyframes.x[0].v === .7 && forward.volumeKeys.length === 0);

    await clipMenu('Speed / Duration');
    const durationInput = 'input[aria-label="Duration in seconds"]';
    await until(`!!document.querySelector('${durationInput}')`);
    await q(`(() => {
      const input = document.querySelector('${durationInput}');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '10.04');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await click('.modal .btn-primary');
    await until('window.__fve.rawProject().videoClips[0].speed !== 1');
    const appliedSpeed = (await read()).videoClips[0].speed;
    check('Speed / Duration applies a sub-percent duration adjustment', Math.abs(10 / appliedSpeed - 10.04) < 1e-9);
    await clipMenu('Speed / Duration');
    await click('.modal .btn-primary');
    check('Reopening and applying preserves the fractional speed', (await read()).videoClips[0].speed === appliedSpeed);

    const stabilizedFixture = { ...fixture, id: 'stabilized-fixture', media: [media, { ...media, id: 'stabilized', name: 'Stabilized.mp4' }],
      videoClips: [{ ...clip, mediaId: 'stabilized', stabilize: { level: 'recommended', mediaId: 'm', in: 0, out: 12 } }] };
    await q(`window.__fve.load(${JSON.stringify(stabilizedFixture)})`);
    await until('window.__fve.rawProject().id==="stabilized-fixture"');
    await q(`window.testAlert = ''; document.querySelector('button.asset-remove[aria-label*="Fixture"]').click()`);
    check('Library removal protects the stabilization original', await q('window.testAlert?.includes("stabilized clip") && window.__fve.rawProject().media.some(m=>m.id==="m")'));

    // An unavailable extension still leaves its saved track and media clock editable by native range cuts.
    const type = (kind,id) => 'custom-'+kind+':fixture/'+id+'@'+'a'.repeat(64);
    const customTrack = {id:'lane',name:'Custom',kind:'visual',typeId:type('track','lane'),data:{},locked:false,hidden:false,muted:false,solo:false};
    const customClip = {id:'piece',name:'Media',trackId:'lane',typeId:type('clip','media'),data:{},start:1,duration:6,sourceIn:.5,speed:1.5,opacity:1,disabled:true,mediaId:'m'};
    await q(`window.__fve.load(${JSON.stringify({...fixture,customTracks:[customTrack],customClips:[customClip]})})`);
    await until('!!document.querySelector(".custom-track-name")');
    await click('.custom-track-name'); await key('d');
    check('The duplicate shortcut on a track header leaves the editor usable',await q('!!document.querySelector(".topbar") && window.__fve.rawProject().customClips.length===1'));
    const cut = async (start,end) => { await q(`window.__fve.dispatch({type:'cutRanges',ranges:[{start:${start},end:${end}}],ripple:true})`); await wait(120); };
    await cut(1+1/60,2);
    check('A one-frame custom fragment is refused without modifying history or project', await q('window.__fve.history().past.length===0 && window.__fve.rawProject().customClips[0].duration===6'));
    await cut(2,4); p=await read();
    check('A valid ripple advances the custom source clock and survives serialization',p.customClips.length===2 && p.customClips[1].sourceIn===5 && p.customClips[1].start===2 && (await q('!!window.__fve.exportData().project')));
    await wait(1800);
    const invalid = 'Externally replaced file that ClipCraft cannot read';
    fs.writeFileSync(file, invalid);
    await recover();
    await wait(1750);
    p = await read();
    check('An unreadable changed file is preserved and the recovered edit has its own autosave slot',
      p.id!==fixture.id && p.customClips.length===2 && fs.readFileSync(file,'utf8')===invalid
      && await q(`window.api.slotRead(${JSON.stringify(p.id)}).then(s=>s?.file===null && s.project.customClips.length===2)`));

    await q(`window.__fve.load(${JSON.stringify({ ...fixture, id: 'held-trim', snapping: false,
      magnet: { video: false }, videoClips: [{ ...clip, anim: { out: { type: 'fade_out', duration: 5 } } }, { ...clip, id: 'next' }], markers: [] })})`);
    await until('window.__fve.rawProject().id==="held-trim"');
    const startTrim = (edge = 'right', lane = 'video') => q(`(() => {
      const el = document.querySelector('[data-lane="${lane}"] .clip:not(.gap) .handle.${edge}');
      const rect = el.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: 1 }));
      return {x,y};
    })()`);
    let handle = await startTrim();
    const moveTrim = (type, dx) => q(`window.dispatchEvent(new PointerEvent(${JSON.stringify(type)}, {
      clientX: ${handle.x + dx}, clientY: ${handle.y}, buttons: ${type === 'pointerup' ? 0 : 1}
    }))`);
    const shortcut = (key, ctrlKey = false) => q(`window.dispatchEvent(new KeyboardEvent('keydown', {key:${JSON.stringify(key)}, ctrlKey:${ctrlKey}, bubbles: true}))`);
    await moveTrim('pointermove', -16);
    await until('window.__fve.history().gestureStart && window.__fve.rawProject().videoClips[0].out < 11');
    const firstOut = (await read()).videoClips[0].out;
    const retainedOpacity = await q('window.__fve.exportData().project.motion.v.o.at(-1)[1]');
    check('The trim handle keeps the opacity of the last retained frame',
      Math.abs(retainedOpacity - clip.opacity * Math.min(1, (clip.out - firstOut) / 5)) < .0001);
    await shortcut('m');
    await until('window.__fve.rawProject().markers.length===1');
    await moveTrim('pointermove', -32);
    await until(`window.__fve.rawProject().videoClips[0].out < ${firstOut}`);
    check('A marker added during a held trim survives the next movement', (await read()).markers.length === 1);
    await shortcut('Delete');
    await until('!window.__fve.rawProject().videoClips.some(c=>c.id==="v")');
    await moveTrim('pointermove', -48);
    await moveTrim('pointerup', -48);
    check('A clip deleted during a held trim stays deleted', (await read()).videoClips.every(c => c.id !== 'v'));
    await undo();
    check('Undo restores the trimmed clip and keeps its marker', (await read()).videoClips[0].out < firstOut && (await read()).markers.length === 1);

    await q(`window.__fve.load(${JSON.stringify({ ...fixture, id: 'held-trim-duplicate', snapping: false,
      videoClips: [clip, { ...clip, id: 'next' }] })})`);
    await until('window.__fve.rawProject().id==="held-trim-duplicate"');
    handle = await startTrim();
    await moveTrim('pointermove', -16);
    await until('window.__fve.history().gestureStart && window.__fve.rawProject().videoClips[0].out < 11');
    const trimmedOut = (await read()).videoClips[0].out;
    await shortcut('d', true);
    await until('window.__fve.rawProject().videoClips.length===3');
    await moveTrim('pointermove', -32);
    await moveTrim('pointerup', -32);
    p = await read();
    check('Duplicating during a held trim commits the trim and keeps the copy', p.videoClips.length === 3
      && p.videoClips[0].out === trimmedOut && p.videoClips[1].out === trimmedOut);
    await undo();
    check('Undo removes only the duplicate', (await read()).videoClips.length === 2 && (await read()).videoClips[0].out === trimmedOut);

    await q(`window.__fve.load(${JSON.stringify({ ...fixture, id: 'extend-head', snapping: false, magnet: { video: true },
      videoClips: [{ ...clip, anim: { in: { type: 'fade_in', duration: .25 } } }] })})`);
    await until('window.__fve.rawProject().id==="extend-head"');
    const dragPixels = await q(`document.querySelector('[data-sel-id="v"]').getBoundingClientRect().width / 6`);
    handle = await startTrim('left');
    await moveTrim('pointermove', dragPixels);
    await until('window.__fve.rawProject().videoClips[0].in > 1.25');
    await moveTrim('pointerup', dragPixels);
    await until('!window.__fve.history().gestureStart');
    const trimmedSnapshot = await read();
    await q(`window.__fve.load(${JSON.stringify({ ...trimmedSnapshot, id: 'extend-reloaded' })})`);
    await until('window.__fve.rawProject().id==="extend-reloaded"');
    handle = await startTrim('left');
    await moveTrim('pointermove', -dragPixels);
    await moveTrim('pointerup', -dragPixels);
    await until('window.__fve.rawProject().videoClips[0].in < 1.01');
    const uncovered = await read(), opacity = await q('window.__fve.exportData().project.motion.v.o[0][1]');
    check('Extending the handle after reopening restores the fully trimmed entrance and effect phase',
      opacity < .01 && Math.abs(uncovered.videoClips[0].effectTimeOffset || 0) < .01);

    await q(`window.__fve.load(${JSON.stringify({ ...fixture, id:'trim-timed-clips', snapping:false,
      videoClips:[{ id:'v', mediaId:'m', in:0, out:8, track:{points:[{t:0,x:.2,y:.5},{t:8,x:.8,y:.5}]} }],
      textClips:[{id:'pinned',text:'Attached to motion',start:1,duration:4,pin:{to:'v'},animIn:{id:'fade',dur:2}}],
      effectClips:[{id:'pulse',fx:'fx_glowpulse',start:1,duration:4}],
    })})`);
    await until('window.__fve.rawProject().id==="trim-timed-clips" && !!document.querySelector(".clip.effect.free")');
    for (const lane of ['text','effect']) {
      handle = await startTrim('left', lane);
      await moveTrim('pointermove', 45);
      await until(`window.__fve.rawProject().${lane}Clips[0].start>1.1`);
      await moveTrim('pointerup', 45);
      await until('!window.__fve.history().gestureStart');
      const edited = (await read())[lane+'Clips'][0];
      const removed = edited.start - 1;
      check('Dragging the '+lane+' handle preserves the retained motion',
        Math.abs(edited.start + edited.duration - 5) < 1e-6 && (lane==='text'
          ? Math.abs(edited.pin.anchorOffset + removed)<1e-6 && Math.abs(edited.textMotionOffsets?.animIn - removed)<1e-6
          : Math.abs(edited.effectTimeOffset - removed)<1e-6));
      await undo();
      await until(`window.__fve.rawProject().${lane}Clips[0].start===1`);
    }

    // The first pair cannot ripple a later shot away from its locked mic.
    // Neither side of the first pair should be deleted if the ripple fails.
    const pairs = { ...fixture, id:'locked-ripple', layerState:{'audio:1':{locked:true}},
      videoClips:['first','second'].map(id=>({id,mediaId:'m',in:0,out:2,muted:true,linkId:'link-'+id})),
      audioClips:['first','second'].map((id,layer)=>({id:id+'-mic',mediaId:'m',in:0,out:2,layer,start:layer*2,
        linkId:'link-'+id,linkOff:0,linkInOff:0})),layers:{audio:2} };
    await q(`window.__fve.load(${JSON.stringify(pairs)})`);
    await until('window.__fve.rawProject().id==="locked-ripple"');
    const deletePair = async () => {
      await q(`window.__fve.select({ track:'video', id:'first', items:[{track:'video',id:'first'},{track:'audio',id:'first-mic'}] })`);
      await until('document.querySelectorAll(".clip.selected").length===2');
      await shortcut('Delete');
      await wait(120);
    };
    const pairState = () => q(`(() => {
      const {videoClips,audioClips,layerState,magnet} = window.__fve.rawProject();
      return {videoClips,audioClips,layerState,magnet,undo:window.__fve.history().past.length};
    })()`);
    const lockedBefore = await pairState();
    await deletePair();
    const lockedAfter = await pairState();
    result.lockedRipple = { before:lockedBefore, after:lockedAfter };
    check('A refused linked delete leaves both sources and Undo unchanged', JSON.stringify(lockedAfter)===JSON.stringify(lockedBefore));
    await q('window.__fve.dispatch({type:"setLayerState",track:"audio",layer:1,patch:{locked:false}})');
    await deletePair();
    const deleted = await read();
    check('Deleting the pair with the later mic unlocked applies both halves and syncs the survivor',
      deleted.videoClips.length===1 && deleted.videoClips[0].id==='second' && deleted.audioClips.length===1 &&
      deleted.audioClips[0].id==='second-mic' && deleted.audioClips[0].start===0);
    await undo();
    check('One Undo restores both pairs', (await read()).videoClips.length===2 && (await read()).audioClips.length===2);

    for (const side of ['q', 'w']) {
      await q(`window.__fve.select({track:'video',id:'first',items:[{track:'video',id:'first'},{track:'audio',id:'first-mic'}]}); window.__fve.seek(1)`);
      await until('document.querySelectorAll(".clip.selected").length===2 && window.__fve.currentTime()===1');
      await shortcut(side);
      await until('window.__fve.rawProject().videoClips[0].out-window.__fve.rawProject().videoClips[0].in===1');
      const selected = await q('document.querySelectorAll(".clip.selected").length');
      await shortcut('Delete');
      await until('window.__fve.rawProject().videoClips.length===1');
      const rest = await read();
      check(side.toUpperCase() + ' keeps the retained pair selected for Delete',
        selected===2 && rest.audioClips.length===1 && rest.audioClips[0].id==='second-mic' && rest.audioClips[0].start===0);
      await undo();
      await undo();
      check('Undo restores the pair before ' + side.toUpperCase(), (await read()).videoClips[0].id==='first' && (await read()).audioClips.length===2);
    }

    await home();
    const offlineProject = path.join(dir, 'offline.clipcraft.json');
    const missingMedia = (id, name, type) => ({ ...media, id, name, type, path: path.join(dir, 'old', name) });
    const offlineClip = (id, mediaId, out = 1.5) => ({ id, mediaId, in: 0, out });
    fs.writeFileSync(offlineProject, JSON.stringify({ ...fixture, id: 'offline-fixture', name: 'Missing timeline media',
      media: [media, missingMedia('camera', 'Missing-camera.mp4', 'video'), missingMedia('image', 'Missing-image.png', 'image'),
        missingMedia('sound', 'Missing-audio.wav', 'audio')],
      videoClips: [offlineClip('camera-first', 'camera', 3), offlineClip('camera-repeat', 'camera'),
        { id: 'gap', gap: true, in: 0, out: .5 }, offlineClip('online', 'm')],
      overlayClips: [{ ...offlineClip('image-clip', 'image'), start: 0 }],
      audioClips: [{ ...offlineClip('audio-clip', 'sound', .25), start: 0 }],
    }));
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [offlineProject] });
    await openFile('offline-fixture');
    await until(`document.querySelectorAll('.clip.missing-media').length === 4 && !!document.querySelector('[data-sel-id="online"]')`);
    const offlineClips = () => q(`[...document.querySelectorAll('.clip.missing-media')].map(clip => clip.dataset.selId).sort()`);
    const missingIds = ['audio-clip', 'camera-first', 'camera-repeat', 'image-clip'];
    assert.deepEqual(await offlineClips(), missingIds);
    check('Opening a project marks each missing clip, including repeated sources and short audio', await q(`
      [...document.querySelectorAll('.clip.missing-media')].every(clip => clip.querySelector('.clip-missing-badge svg')
        && clip.title.startsWith('Missing media') && !clip.querySelector('.filmstrip, .clip-wave, .clip-bg'))`));
    check('A missing clip keeps its source name in the tooltip', await q(`document.querySelector('[data-sel-id="camera-first"]').title.includes('Missing-camera.mp4')`));

    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [video] });
    await clipMenu('Locate…');
    await until(`!document.querySelector('[data-sel-id="camera-first"]').classList.contains('missing-media')`);
    check('Locating a clip clears both warnings for its source and leaves other warnings in place',
      JSON.stringify(await offlineClips()) === JSON.stringify(['audio-clip', 'image-clip']));
    await undo();
    check('Undo shows the missing-media warnings again', JSON.stringify(await offlineClips()) === JSON.stringify(missingIds));
  } catch (error) {
    result.error = error.stack;
    try { result.editor = await q('({alert:window.testAlert,screen:document.body.innerText.slice(0,800),id:window.__fve?.rawProject().id})'); } catch {}
  }
  finally {
    dialog.showOpenDialog = oldOpen;
    fs.writeFileSync(path.join(dir,'result.json'), JSON.stringify(result,null,2));
    app.exit(result.error ? 1 : 0);
  }
};
