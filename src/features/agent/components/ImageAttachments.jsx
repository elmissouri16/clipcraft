import { useEffect, useState } from 'react';
import { Image, X } from 'lucide-react';
import { t, fileText } from '../../../i18n/index.js';

function AttachedImage({ image, onRemove }) {
  const [preview, setPreview] = useState(null);
  useEffect(() => {
    let current = true;
    window.api.agentImagePreview?.(image.id).then(result => { if (current) setPreview(result); }).catch(() => { if (current) setPreview({ error: t('pilot.image_preview_unavailable') }); });
    return () => { current = false; };
  }, [image.id]);
  const layers = image.annotation?.layers.map(layer => `${layer.layer_name} · ${layer.name || layer.text || layer.clip_id}`) || [];
  const title = [`${image.name} · ${image.width} × ${image.height}`, ...layers].join('\n');
  return <div className={`pilot-image${preview?.error ? ' is-unavailable' : ''}`} title={preview?.error || title}>
    {preview?.url ? <img src={preview.url} alt={image.name} draggable={false} /> : <span className="pilot-image-placeholder"><Image size={18} /></span>}
    <span className="pilot-image-name">{fileText(image.name)}</span>
    {onRemove && <button type="button" className="pilot-image-remove" aria-label={t('pilot.remove_image', { name: image.name })} onClick={() => onRemove(image.id)}><X size={12} /></button>}
    {preview?.error && <span className="pilot-image-missing">{t('pilot.unavailable')}</span>}
  </div>;
}
export default function ImageAttachments({ images, onRemove, compact = false }) {
  if (!images?.length) return null;
  return <div className={`pilot-images${compact ? ' is-compact' : ''}`} aria-label={t('pilot.attached_images')}>
    {images.map(image => <AttachedImage key={image.id} image={image} onRemove={onRemove} />)}
  </div>;
}
