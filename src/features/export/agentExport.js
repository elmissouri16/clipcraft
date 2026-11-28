import { clipLen, renderable, exportDuration, videoLayout } from '../../state/store.js';
import { EXPORT_PRESETS, ENCODER_PRESETS, RES_CAPS, FPS_CHOICES, AUDIO_RATES, exportFrameSize, settingsPatch, storedExportSettings, resolveExport } from './exportQuality.js';
import exportFormats from 'clipcraft/internal/export-formats';

function projectForRange(project, range, outputFps) {
  const fps = Math.min(project.fps || 30, outputFps);
  const total = exportDuration(project);
  const {frameCount, startFrame, endFrame} = exportFormats.exportRangeFrames(range, total, outputFps);
  // The compositor rounds clip positions on its own frame grid before the
  // encoder resamples. The last picture can also be held to the file's end.
  const pictureBoundary = (time, snap) => Math.round(snap(time * fps) * outputFps / fps);
  const pictureUsed = (start, end, snap = Math.round) => pictureBoundary(start, snap) < endFrame
    && (end === total ? frameCount : pictureBoundary(end, snap)) > startFrame;
  const firstSample = Math.round(range.start * 48000);
  const endSample = Math.max(firstSample + 1, Math.round(range.end * 48000));
  const audioUsed = (start, end) => Math.round(start * 48000) < endSample && Math.round(end * 48000) > firstSample;
  const placedAudioUsed = clip => {
    // The mixer delays placed clips in whole milliseconds. Echo can carry
    // sound past the end of the clip's picture.
    const start = Math.round(Math.max(0, clip.start) * 1000) / 1000;
    const echo = clip.audioFx?.echo;
    const tail = echo ? Math.round(Math.min(900, Math.max(20, Number(echo.delay ?? 180) || 0))) / 1000 : 0;
    return !clip.muted && audioUsed(start, start + clipLen(clip) + tail);
  };
  const media = new Map(project.media.map(item => [item.id, item]));

  // Replace unused picture sources with gaps on the render snapshot. Keep
  // their timing and tracking metadata for transitions and pinned captions.
  const videoClips = videoLayout(project.videoClips).map(({clip, start, end, trans}) => {
    const item = media.get(clip.mediaId);
    const audible = item?.hasAudio && item.type !== 'image' && !clip.muted;
    const gap = clip.gap || !pictureUsed(start, end) && !(audible && audioUsed(start, end));
    const transition = trans > 0 && !pictureUsed(start, start + trans)
      ? {type:'fade', duration:trans, timelineOverlap:trans}
      : clip.transition;
    return gap === Boolean(clip.gap) && transition === clip.transition ? clip : {...clip, gap, transition};
  });
  const overlayClips = (project.overlayClips || []).map(clip => {
    const start = Math.max(0, clip.start), item = media.get(clip.mediaId);
    const needed = pictureUsed(start, start + clipLen(clip), Math.ceil) || item?.type === 'video' && item.hasAudio && placedAudioUsed(clip);
    return needed ? clip : {...clip, gap:true};
  });
  const visibleLayer = clip => pictureUsed(clip.start, clip.start + clip.duration, Math.ceil);
  return {
    ...project, videoClips, overlayClips,
    audioClips:(project.audioClips || []).filter(placedAudioUsed),
    textClips:(project.textClips || []).filter(visibleLayer),
    effectClips:(project.effectClips || []).filter(visibleLayer),
  };
}

// Export settings affect only this snapshot. Asking for a render never silently
// edits the document or changes the user's saved export preferences.
export function agentExportPlan(project, options = {}, caps = {}) {
  const container=exportFormats.exportSelection(options.review?{format:'mp4',codec:options.codec}:options);
  const format=container.id;
  let p = renderable(project);
  let range;
  if (!(exportDuration(p) > 0)) throw Error('The timeline is empty.');
  if (options.review || options.range) {
    const from = options.range?.start_sec ?? options.start_sec, to = options.range?.end_sec ?? options.end_sec, total = exportDuration(p);
    if (![from, to].every(Number.isFinite) || from < 0 || from >= total || to > total + 1e-6 || to <= from || options.review && to - from > 30) throw Error(options.review ? 'Review a valid timeline section of at most 30 seconds.' : 'Choose an export range inside the timeline.');
    // Slice the finished composition so transitions, animation and audio fades
    // keep their original timeline phase at either boundary.
    range = { start: from, end: Math.min(to, total) };
    p = { ...p, posterAt: undefined };
  }
  if (options.quality !== undefined && !Object.hasOwn(EXPORT_PRESETS, options.quality)) throw Error('quality must be low, medium, high or ultra.');
  let settings = options.quality ? { preset: options.quality,format } : {...storedExportSettings(p),format};
  const custom = { ...(settings.preset === 'custom' ? settings.custom : EXPORT_PRESETS[settings.preset]) };
  let changed = false;
  for (const [input, output, allowed] of [['codec', 'codec', ['h264', 'h265','vp9']], ['resolution', 'resCap', RES_CAPS], ['fps', 'fps', FPS_CHOICES], ['audio_kbps', 'audioKbps', AUDIO_RATES], ['encoder_preset', 'encoderPreset', ENCODER_PRESETS]]) if (options[input] !== undefined) {
    if (!allowed.includes(options[input])) throw Error(`Invalid export ${input}.`);custom[output] = options[input];changed = true;
  }
  if (options.dimensions !== undefined) {
    if (options.resolution !== undefined) throw Error('Use either exact dimensions or the longest-side resolution cap.');
    const { width, height } = options.dimensions || {};
    if (![width, height].every(side => Number.isSafeInteger(side) && side >= 2 && side % 2 === 0)) throw Error('Choose positive even integer width and height.');
    const cap = RES_CAPS.find(resCap => {
      const { outW, outH } = exportFrameSize(p, resCap);
      return outW === width && outH === height;
    });
    if (cap === undefined) {
      const sizes = [...new Set(RES_CAPS.map(resCap => {
        const { outW, outH } = exportFrameSize(p, resCap);
        return `${outW} × ${outH}`;
      }))];
      throw Error(`This project can export at ${sizes.join(', ')}. Choose one of these dimensions or change the project format.`);
    }
    custom.resCap = cap;
    changed = true;
  }
  if (options.crf !== undefined) {
    const codec=container.codecs.includes(custom.codec)?custom.codec:container.codecs[0];
    const max=codec==='vp9'?63:51;if (!Number.isInteger(options.crf) || options.crf < 0 || options.crf > max) throw Error('crf must be an integer from 0 to '+max+'.');
    custom.crf = options.crf;custom.mode = 'crf';changed = true;
  }
  if(options.bitrate_mbps!==undefined){
    if(!Number.isFinite(options.bitrate_mbps)||options.bitrate_mbps<.5||options.bitrate_mbps>100||options.crf!==undefined)throw Error('Choose bitrate_mbps from 0.5 to 100, or crf, separately.');
    custom.bitrateMbps=options.bitrate_mbps;custom.mode='bitrate';changed=true;
  }
  if (changed) settings = { preset: 'custom', custom,format };
  p = { ...p, ...settingsPatch(p, settings) };
  const effective=resolveExport(p,caps);if(!effective.available)throw Error('VP9/Opus export is unavailable in this FFmpeg build.');
  if(range)p=projectForRange(p,range,effective.outFps);
  return { project: p, effective, range };
}
