import { exportDuration, newGap, projectDuration } from '../../state/store.js';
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
export function includeTimelineTail(project) {
  const end = exportDuration(project);
  const extra = projectDuration(project) - end;
  if (extra < 1e-6) return project;
  const ids = new Set(project.videoClips.map(c => c.id));
  let id = 'export-tail';
  for (let n = 2; ids.has(id); n++) id = 'export-tail-' + n;
  return { ...project, videoClips: [...project.videoClips, newGap(id, extra)] };
}
