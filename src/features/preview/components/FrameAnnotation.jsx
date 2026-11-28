import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, ClipboardCopy, Paperclip, Pen, Square, Trash2, Undo2, X } from 'lucide-react';
import { t } from '../../../i18n/index.js';
import { formatTime } from '../../../state/store.js';

const tools = [
  ['pen', Pen],
  ['arrow', ArrowUpRight],
  ['box', Square],
];
const colors = [
  ['red', '#ff4058'],
  ['yellow', '#ffe34a'],
  ['green', '#52eb90'],
  ['white', '#ffffff'],
];

function paintMark(ctx, { tool, color, points }, width, height) {
  const [start] = points;
  const end = points.at(-1);
  const x = start.x * width, y = start.y * height;
  const ex = end.x * width, ey = end.y * height;
  const line = Math.max(2, Math.min(width, height) * 0.006);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = line;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  if (tool === 'box') {
    ctx.strokeRect(x, y, ex - x, ey - y);
  } else if (tool === 'arrow') {
    const angle = Math.atan2(ey - y, ex - x);
    const head = Math.min(line * 5, Math.hypot(ex - x, ey - y) / 2);
    ctx.moveTo(x, y);
    ctx.lineTo(ex, ey);
    for (const offset of [-Math.PI / 6, Math.PI / 6]) {
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - head * Math.cos(angle + offset), ey - head * Math.sin(angle + offset));
    }
    ctx.stroke();
  } else if (points.length === 1) {
    ctx.arc(x, y, line / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.moveTo(x, y);
    for (const point of points.slice(1)) ctx.lineTo(point.x * width, point.y * height);
    ctx.stroke();
  }
}

export default function FrameAnnotation({ time, stage, width, height, onClose, onCapture, onAttach }) {
  const canvas = useRef(null);
  const closeButton = useRef(null);
  const gesture = useRef(null);
  const live = useRef(false);
  const [marks, setMarks] = useState([]);
  const [preview, setPreview] = useState(null);
  const [tool, setTool] = useState('pen');
  const [color, setColor] = useState(colors[0][1]);
  const [sharing, setSharing] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState(null);
  const timecode = formatTime(time);
  const scale = Math.min(1, 1568 / Math.max(width, height));
  const canvasWidth = Math.max(1, Math.round(width * scale));
  const canvasHeight = Math.max(1, Math.round(height * scale));

  useEffect(() => {
    live.current = true;
    closeButton.current?.focus({ preventScroll: true });
    return () => { live.current = false; };
  }, []);

  useEffect(() => {
    const key = event => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onClose]);

  useLayoutEffect(() => {
    if (!canvas.current) return;
    const ctx = canvas.current.getContext('2d');
    ctx.clearRect(0, 0, canvasWidth, canvasHeight);
    for (const mark of marks) paintMark(ctx, mark, canvasWidth, canvasHeight);
    if (preview) paintMark(ctx, preview, canvasWidth, canvasHeight);
  }, [stage, canvasWidth, canvasHeight, marks, preview]);

  const pointAt = event => {
    const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (event.clientX - left) / width)),
      y: Math.min(1, Math.max(0, (event.clientY - top) / height)) };
  };
  const begin = event => {
    if (sharing || gesture.current || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const mark = { tool, color, points: [pointAt(event)] };
    gesture.current = { pointer: event.pointerId, mark };
    setPreview(mark);
    setNotice('');
    setError(null);
  };
  const extend = event => {
    const current = gesture.current;
    if (current?.pointer !== event.pointerId) return;
    const p = pointAt(event);
    const points = current.mark.points;
    const last = points.at(-1);
    if (p.x === last.x && p.y === last.y) return;
    current.mark = { ...current.mark, points: current.mark.tool === 'pen' ? [...points, p] : [points[0], p] };
    setPreview(current.mark);
  };
  const end = (event, commit) => {
    if (gesture.current?.pointer !== event.pointerId) return;
    if (commit) {
      extend(event);
      const { mark } = gesture.current;
      if (mark.tool === 'pen' || mark.points.length > 1) setMarks(previous => [...previous, mark]);
    }
    gesture.current = null;
    setPreview(null);
  };

  const share = async copy => {
    if (sharing || gesture.current) return;
    setSharing(true);
    setError(null);
    setNotice('');
    let capturing = true;
    try {
      const frame = await onCapture();
      if (!frame || !live.current) return;
      const { width, height, bytes, context } = frame;
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const composite = document.createElement('canvas');
      composite.width = width;
      composite.height = height;
      const ctx = composite.getContext('2d');
      ctx.drawImage(image, 0, 0, width, height);
      image.close();
      for (const mark of marks) paintMark(ctx, mark, width, height);
      capturing = false;
      const blob = await new Promise(resolve => composite.toBlob(resolve, 'image/png'));
      if (!blob) throw Error(t('annotation.encode_failed'));
      if (!live.current) return;
      if (copy) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (!live.current) return;
        await window.api.copyAnnotationImage(bytes);
        if (live.current) setNotice(t('annotation.copied'));
      } else {
        const name = t('annotation.filename', { time: timecode.replaceAll(':', '-') }) + '.png';
        await onAttach(new File([blob], name, { type: 'image/png' }), context);
      }
    } catch (failure) {
      if (live.current) setError({ message: failure.message, retry: capturing ? copy : null });
    } finally {
      if (live.current) setSharing(false);
    }
  };

  const blocked = sharing || !!preview;
  return (
    <div className="frame-annotation">
      {stage && createPortal(
        <canvas ref={canvas} width={canvasWidth} height={canvasHeight} className="annotation-canvas" aria-label={t('annotation.canvas')}
          onPointerDown={begin} onPointerMove={extend} onPointerUp={event => end(event, true)}
          onPointerCancel={event => end(event, false)} onLostPointerCapture={event => end(event, false)} />,
        stage
      )}
      <div className="annotation-toolbar" role="group" aria-label={t('annotation.tools')}>
        <span className="annotation-time">{timecode}</span>
        {tools.map(([id, Icon]) => (
          <button key={id} type="button" className="icon-btn" disabled={blocked}
            aria-label={t('annotation.' + id)} title={t('annotation.' + id)} aria-pressed={tool === id} onClick={() => setTool(id)}><Icon size={16} /></button>
        ))}
        <div className="annotation-colors" role="group" aria-label={t('annotation.colors')}>
          {colors.map(([id, value]) => (
            <button key={id} type="button" className="annotation-color" style={{ '--ink': value }} disabled={blocked}
              title={t('annotation.' + id)} aria-label={t('annotation.' + id)} aria-pressed={color === value} onClick={() => setColor(value)} />
          ))}
        </div>
        <button type="button" className="icon-btn" disabled={blocked || !marks.length}
          aria-label={t('annotation.undo')} title={t('annotation.undo')} onClick={() => setMarks(previous => previous.slice(0, -1))}><Undo2 size={16} /></button>
        <button type="button" className="icon-btn" disabled={blocked || !marks.length}
          aria-label={t('annotation.clear')} title={t('annotation.clear')} onClick={() => { setMarks([]); setNotice(''); setError(null); }}><Trash2 size={16} /></button>
        <button ref={closeButton} type="button" className="icon-btn annotation-close"
          aria-label={t('annotation.close')} title={t('annotation.close')} onClick={onClose}><X size={16} /></button>
      </div>
      {error && <div className="annotation-feedback" role="alert">
        <span>{error.message}</span>
        {error.retry !== null && <button type="button" className="btn btn-sm" onClick={() => share(error.retry)}>{t('annotation.retry')}</button>}
      </div>}
      <div className="annotation-actions">
        <button type="button" className="btn btn-primary btn-sm" disabled={blocked || !marks.length} onClick={() => share(false)}>
          <Paperclip size={15} />{t('annotation.attach')}
        </button>
        <button type="button" className="btn btn-sm" disabled={blocked || !marks.length} onClick={() => share(true)}>
          <ClipboardCopy size={15} />{t('annotation.copy')}
        </button>
        <span role="status">{sharing ? t('annotation.sharing') : notice}</span>
      </div>
    </div>
  );
}
