// A transition from a gap (a deleted, deactivated or hidden clip) runs against the background in the
// player, as the export's xfade with the gap's background frames does (not a hard cut).
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
module.exports=async(win,app,dir)=>{
 const q=code=>win.webContents.executeJavaScript(code),wait=ms=>new Promise(r=>setTimeout(r,ms));
 const until=async(code)=>{for(let i=0;i<400;i++){if(await q(code))return;await wait(50);}throw Error('Timeout: '+code);};
 const ff=require('../../electron/media/ffmpeg.cjs'),result={checks:[],measurements:[]};
 const check=(name,value)=>{assert.ok(value,name);result.checks.push(name);};
 const save=()=>fs.writeFileSync(path.join(dir,'result.json'),JSON.stringify(result,null,2));
 try{
  if(process.platform==='linux')win.show(); // a never-shown window keeps its old picture on Linux; this one stays see-through
  await until('!!window.__fve&&!!document.querySelector(".home-frame-card")');await q('document.querySelector(".home-frame-card").click()');await until('!!document.querySelector(".topbar")');
  const W=320,H=180,source=path.join(dir,'white.png');
  execFileSync(ff.ffmpegPath,['-v','error','-y','-f','lavfi','-i',`color=c=white:s=${W}x${H}`,'-frames:v','1',source]);
  const media={...await ff.probe(source),id:'m',path:source,name:'White'};
  // A (2 s), a 2 s gap (B deleted with the magnet off), C fading in from the gap over 1 s (timeline 3..4),
  // then D deactivated: its fade-in becomes a fade from C into the background.
  const project={id:'gap-transition',name:'Gap transition',ratio:'16:9',width:W,height:H,fps:10,background:'#000000',media:[media],magnet:{video:false,overlay:false,audio:true,text:false},
   videoClips:[{id:'a',mediaId:'m',in:0,out:2,speed:1},{id:'g',gap:true,in:0,out:2,speed:1},{id:'c',mediaId:'m',in:0,out:3,speed:1,transition:{type:'fade',duration:1,timelineOverlap:1}},
    {id:'d',mediaId:'m',in:0,out:3,speed:1,disabled:true,transition:{type:'fade',duration:1}}],overlayClips:[],audioClips:[],textClips:[],effectClips:[]};
  await q('window.__fve.load('+JSON.stringify(project)+')');await wait(300);
  // What the stage shows, as a brightness from 0 (the black background) to 1 (the white picture):
  // the visible slots composited bottom to top at their opacity; a gap's slot is filled with the background.
  const shown=()=>q(`(()=>{let lum=0;const slots=[...document.querySelectorAll('.stage > .slot')].filter(s=>s.style.visibility==='visible').sort((a,b)=>Number(a.style.zIndex)-Number(b.style.zIndex));
   for(const s of slots){const gap=s.querySelector('.layer').style.display==='none',op=s.style.opacity===''?1:Number(s.style.opacity);lum=lum*(1-op)+(gap?0:1)*op;}return lum;})()`);
  const previews=[];
  for(const time of [3.3,3.5,3.7,5.5]){await q('window.__fve.seek('+time+')');await wait(200);previews.push({time,white:await shown()});}
  await q('window.__fve.exportNow()');check('app export completes',await q('!!document.querySelector(".modal-icon.ok")'));await q('[...document.querySelectorAll(".modal-backdrop button")].find(b=>b.textContent.trim()==="OK")?.click()');
  const file=path.join(dir,'ui-export.mp4');
  const mean=t=>{const b=execFileSync(ff.ffmpegPath,['-v','error','-ss',String(t),'-i',file,'-frames:v','1','-f','rawvideo','-pix_fmt','gray','-']);return b.reduce((s,v)=>s+v,0)/b.length;};
  // Brightness on the same 0..1 scale: the exported black (the gap) and white (clip A) frames as its ends.
  const black=mean(2.5),white=mean(1),frame=t=>(mean(t)-black)/(white-black);
  for(const {time,white} of previews){const exported=frame(time);result.measurements.push({time,preview:white,export:exported});save();
   check(`the preview at ${time} s shows the clip at the export's strength (${white.toFixed(2)} vs ${exported.toFixed(2)})`,Math.abs(white-exported)<0.12);}
  check('the fade from the gap is not a hard cut',previews[0].white<0.5&&previews[2].white>0.5);
  check('the fade into a deactivated clip runs to the background',previews[3].white>0.2&&previews[3].white<0.8);

  // A narrow incoming shot exposes the canvas on either side. Sample the real
  // composited player and the same pixel of the encoded frame during the fade.
  const narrowFile=path.join(dir,'narrow.png');
  execFileSync(ff.ffmpegPath,['-v','error','-y','-f','lavfi','-i','color=c=red:s=90x180','-frames:v','1',narrowFile]);
  const narrow={...await ff.probe(narrowFile),id:'narrow',path:narrowFile,name:'Portrait'};
  const mixed={...project,id:'portrait-transition',fps:30,media:[media,narrow],videoClips:[
    {id:'wide',mediaId:'m',in:0,out:3,speed:1},
    {id:'portrait',mediaId:'narrow',in:0,out:3,speed:1,transition:{type:'fade',duration:1,timelineOverlap:1}},
  ]};
  await q('window.__fve.load('+JSON.stringify(mixed)+')');
  await q('window.__fve.seek(2.9)');
  await until('[...document.querySelectorAll(".stage > .slot img")].every(img=>img.complete && img.naturalWidth>0)');
  await wait(200);
  const sample=await q('(()=>{const r=document.querySelector(".stage").getBoundingClientRect();return {x:Math.round(r.left+r.width*.1),y:Math.round(r.top+r.height*.5),width:4,height:4};})()');
  const bitmap=(await win.capturePage(sample)).toBitmap();
  const preview=bitmap[0];
  await q('window.__fve.exportNow()');
  check('portrait transition export completes',await q('!!document.querySelector(".modal-icon.ok")'));
  const pixel=execFileSync(ff.ffmpegPath,['-v','error','-ss','2.9','-i',file,'-vf','format=rgb24,crop=1:1:32:90','-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','-']);
  result.margin={preview,exported:pixel[0]};
  check('letterbox margins fade with the incoming picture',Math.abs(preview-pixel[0])<8 && preview>10 && preview<45);
  await q('[...document.querySelectorAll(".modal-backdrop button")].find(b=>b.textContent.trim()==="OK")?.click()');

  // One frame at 60 fps is shorter than the old gap cleanup threshold.
  // A white shot ends one frame early. The blue shot and its mic must still
  // begin together at 0.5 s in the preview and in the encoded movie.
  const bluePath=path.join(dir,'blue.mp4'),micPath=path.join(dir,'mic.wav');
  execFileSync(ff.ffmpegPath,['-v','error','-f','lavfi','-i','color=blue:s=320x180:r=60:d=1','-c:v','libx264',bluePath]);
  execFileSync(ff.ffmpegPath,['-v','error','-f','lavfi','-i','sine=f=880:r=48000:d=1',micPath]);
  const blue={...await ff.probe(bluePath),id:'blue',path:bluePath,name:'Blue'};
  const mic={...await ff.probe(micPath),id:'mic',path:micPath,name:'Mic'};
  // A white marker follows an invisible tracked picture across all three
  // pieces. The middle second plays twice as fast after the edit.
  const pinned={...project,id:'speed-pin',fps:20,media:[media,blue],layers:{overlay:2},
    videoClips:[.5,1,.5].map((out,i)=>({id:'v'+i,mediaId:'blue',in:0,out,speed:1})),
    overlayClips:[
      {id:'target',mediaId:'m',start:0,in:0,out:2,speed:1,layer:0,opacity:0,
        track:{points:[{t:0,x:.5,y:.5},{t:2,x:.5,y:.5}]},keyframes:{x:[{t:0,v:0},{t:2,v:.4,e:'linear'}]}},
      {id:'marker',mediaId:'m',start:0,in:0,out:2,speed:1,layer:1,transform:{x:-.2,y:0,scale:.1},pin:{to:'target'}},
    ]};
  await q('window.__fve.load('+JSON.stringify(pinned)+')');
  await until('window.__fve.rawProject().id==="speed-pin"');
  await q('window.__fve.dispatch({type:"retimeVideo",id:"v1",speed:2})');
  await until('window.__fve.rawProject().overlayClips.length===6');
  const pinFile=path.join(dir,'speed-pin.mp4');
  check('retimed pin export succeeds',(await q('window.__fve.exportEvaluationMovie()'))?.ok);
  fs.copyFileSync(file,pinFile);
  result.pinSamples=[];
  for(const [time,x] of [[.25,.35],[.75,.5],[1.25,.65]]){
    await q('window.__fve.seek('+time+')');await wait(250);
    const rect=await q(`(()=>{const r=document.querySelector(".stage").getBoundingClientRect();return {x:Math.round(r.left+r.width*${x}),y:Math.round(r.top+r.height/2),width:3,height:3};})()`);
    const previewRed=(await win.capturePage(rect)).toBitmap()[2];
    const pixels=execFileSync(ff.ffmpegPath,['-v','error','-ss',String(time),'-i',pinFile,'-vf','scale=320:180','-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','-']);
    const white=[];
    for(let i=0;i<W;i++)if(pixels[(90*W+i)*3]>180)white.push(i+.5);
    const center=white.length?(white[0]+white.at(-1))/(2*W):null;
    result.pinSamples.push({time,x,previewRed,center});
    check(`the pinned marker tracks the same point in preview and export at ${time}s`,previewRed>180 && center!==null && Math.abs(center-x)<.015);
  }

  const short={...project,id:'frame-gap',fps:60,media:[media,blue,mic],videoClips:[
    {id:'first',mediaId:'m',in:0,out:0.5,speed:1},
    {id:'second',mediaId:'blue',in:0,out:0.5,speed:1,muted:true,linkId:'pair'},
  ],audioClips:[{id:'sound',mediaId:'mic',start:0.5,in:0,out:0.5,speed:1,volume:1,linkId:'pair',linkOff:0,linkInOff:0}]};
  await q('window.__fve.load('+JSON.stringify(short)+')');
  await until('window.__fve.rawProject().id==="frame-gap"');
  await q('window.__fve.dispatch({type:"trimClip",track:"video",id:"first",edge:"right",delta:1/60})');
  await until('window.__fve.rawProject().videoClips[0].out<0.5');
  check('trim retains one frame and the linked audio start',await q('window.__fve.rawProject().videoClips[1].gap && window.__fve.rawProject().audioClips[0].start===0.5'));
  await q('window.__fve.seek(29.5/60)');await wait(250);
  const center=await q('(()=>{const r=document.querySelector(".stage").getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),width:4,height:4};})()');
  const gapPixel=(await win.capturePage(center)).toBitmap();
  check('preview shows the one-frame gap',Math.max(...gapPixel.subarray(0,3))<12);
  const movie=await q('window.__fve.exportEvaluationMovie()');
  check('one-frame gap export succeeds',movie?.ok);
  const strip=execFileSync(ff.ffmpegPath,['-v','error','-i',file,'-vf','scale=1:1,format=rgb24','-f','rawvideo','-']);
  const pcm=execFileSync(ff.ffmpegPath,['-v','error','-i',file,'-vn','-ac','1','-ar','48000','-f','s16le','-']);
  const peak=frame=>{
    let max=0;
    for(let i=frame*800+100;i<frame*800+700;i++)max=Math.max(max,Math.abs(pcm.readInt16LE(i*2)));
    return max;
  };
  const rgb=frame=>Array.from(strip.subarray(frame*3,frame*3+3));
  result.oneFrame={frames:strip.length/3,rgb:[28,29,30].map(rgb),peak:[29,30].map(peak)};
  check('white, gap and blue occupy the expected frames',strip.length===60*3 && Math.min(...rgb(28))>220 && Math.max(...rgb(29))<12 && rgb(30)[2]>200);
  check('the linked mic starts on the blue frame',peak(29)<150 && peak(30)>1000);
 }catch(error){result.error=error.stack;}save();app.exit(result.error?1:0);
};
