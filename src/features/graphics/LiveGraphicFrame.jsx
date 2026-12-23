// The player asks a persistent sandbox for only the newest visible frame. No component code runs
// here. The normal overlay layer still owns placement, compositing, effects and z-order.
import { useCallback, useEffect, useRef } from 'react';
import { resolveGraphicFonts } from './graphicFonts.js';
import { graphicImageRefs } from './graphicImages.js';
import { SCENE3D_MODE, sceneModelIds, graphicModelRefs, scene3dFrameCount } from '../../../shared/scene3d.mjs';
import { graphicEdits, graphicSourceDuration } from './graphicEdits.js';

export default function LiveGraphicFrame({ project, clip, media, time, clockRef, playing, imageRef, redraw }) {
  const latest = useRef();
  latest.current = { project, clip, time, clockRef, playing, redraw };
  const wake = useRef(null);
  const img = useRef(null);
  const attach = useCallback(node => { img.current = node; imageRef(node); }, [imageRef]);
  // The pictures a graphic uses are part of its sandbox session: choosing another one reopens it.
  const three = media.graphic.renderer === SCENE3D_MODE;
  const effective = clip.graphicDraft?.inputs || media.graphic.inputs;
  const pictureKey = three ? JSON.stringify(sceneModelIds(effective.scene).map(id => [id, project.media.find(m => m.id === id)?.path]))
    : graphicImageRefs(project, effective).map(r => r.id).join('|');
  useEffect(() => {
    let stopped = false, raf, side = 960, lastKey = '', slow = 0, failedInputs;
    const owner = `live-${clip.id}-${crypto.randomUUID()}`, api = window.api;
    // The loop runs while playing and until the newest value is drawn. Paused, the next render (a seek, an
    // edited control, playback) starts it again.
    let looping = false;
    const next = () => { looping = true; raf = requestAnimationFrame(tick); };
    const finish = () => { stopped = true; wake.current = null; cancelAnimationFrame(raf); api.closeLiveGraphic?.(owner); };
    const paint = async () => {
      if (stopped) return;
      const { project: p, clip: c, time: paused, clockRef: clock } = latest.current;
      const at = clock?.current?.time ?? paused, fps = p.fps || 30;
      const sourceDuration = graphicSourceDuration(c, media);
      const frames = three ? scene3dFrameCount(sourceDuration, fps) : Math.max(1, Math.round(sourceDuration * fps));
      const frame = Math.min(frames - 1, Math.max(0, Math.floor(((c.in || 0) + (at - c.start) * (c.speed || 1)) * fps)));
      const inputsKey = JSON.stringify(c.graphicDraft.inputs), key = `${frame}:${frames}:${inputsKey}`;
      if (at >= c.start && at < c.start + (c.out - c.in) / (c.speed || 1) && key !== lastKey && inputsKey !== failedInputs) {
        const started = performance.now(), draft = c.graphicDraft;
        const out = await api.drawLiveGraphic({ owner, frame, frames, inputs: draft.inputs, side });
        if (stopped) return;
        if (out.error) { graphicEdits.previewError(c.id, out.error); failedInputs = inputsKey; next(); return; }
        // Do not display a stale control value that finished after a newer edit.
        if (latest.current.clip.graphicDraft === draft && img.current) {
          lastKey = key;
          img.current.dataset.session = out.session;
          img.current.dataset.frame = frame;
          img.current.dataset.renderMs = out.render_ms;
          img.current.dataset.latencyMs = performance.now() - started;
          img.current.src = out.image;
          graphicEdits.previewError(c.id, null);
        }
        const latency = performance.now() - started;
        slow = latency > 50 ? slow + 1 : Math.max(0, slow - 1);
        if (slow >= 3) { side = Math.max(320, Math.round(side * .75)); slow = 0; }
      } else if (!latest.current.playing) { looping = false; return; }
      if (!stopped) next();
    };
    const tick = () => paint().catch(error => { if (!stopped) graphicEdits.previewError(clip.id, error.message); });
    (async () => {
      try {
        if (!api.openLiveGraphic) throw Error('Restart ClipCraft to enable live graphics.');
        const fonts = three ? { fonts: [], missing: [] } : await resolveGraphicFonts(media.graphic.fonts || []);
        if (stopped) return;
        if (fonts.missing.length) throw Error(`Fonts not bundled: ${fonts.missing.join(', ')}.`);
        const out = await api.openLiveGraphic({ owner,
          ...(three ? { renderer: SCENE3D_MODE, inputs: effective, model_refs: graphicModelRefs(project, effective.scene) }
            : { code: media.graphic.code, fonts: fonts.fonts, images: graphicImageRefs(project, effective), inputs: {} }),
          width: project.width, height: project.height, fps: project.fps || 30, duration_sec: Math.max(.2, graphicSourceDuration(clip, media)) });
        if (stopped) { api.closeLiveGraphic(owner); return; }
        if (out.error) throw Error(out.error);
        wake.current = () => { if (!looping) next(); };
        next();
      } catch (error) { if (!stopped) graphicEdits.previewError(clip.id, error.message); }
    })();
    return finish;
  }, [clip.id, media.id, project.width, project.height, project.fps, pictureKey]);
  useEffect(() => { wake.current?.(); });
  return <img ref={attach} alt="" data-live-graphic={clip.id} style={{ display: 'none' }}
    onLoad={() => { if (img.current) img.current.dataset.ready = 'true'; latest.current.redraw(); }} />;
}
