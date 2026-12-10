import { exportDuration, newGap, projectDuration, videoLayout } from '../../state/store.js';
import exportFormats from 'clipcraft/internal/export-formats';

export function coverFrameTime(time, duration, fps) {
  const start = Math.max(0, Math.min(time, duration));
  const { startFrame } = exportFormats.exportRangeFrames({ start, end: duration }, duration, fps);
  return startFrame / fps;
}

// Preserve logical project coordinates. Raster passes use the final dimensions
// and only render frames that can survive the export's FPS cap. Upsampling stays
// a final duplication step, retaining the timeline's motion sampling.
export function exportRenderPlan(project, effective) {
  return { ...project, export: effective, renderSize: {
    width: effective.outW, height: effective.outH,
    fps: Math.min(project.fps || 30, effective.outFps),
  } };
}
export function includeTimelineTail(project, duration = projectDuration(project)) {
  if (duration - exportDuration(project) < 1e-6) return project;
  // An editable document can have custom tracks between Main's last clip and the render end.
  const mainEnd = videoLayout(project.videoClips).at(-1)?.end || 0;
  const ids = new Set([project.videoClips, project.overlayClips, project.audioClips, project.textClips,
    project.effectClips, project.customClips].flatMap(clips => (clips || []).map(clip => clip.id)));
  let id = 'export-tail';
  for (let n = 2; ids.has(id); n++) id = 'export-tail-' + n;
  return { ...project, videoClips: [...project.videoClips, newGap(id, duration - mainEnd)] };
}
