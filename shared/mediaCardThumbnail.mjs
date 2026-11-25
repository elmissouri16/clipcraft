// Media cards display a centered 4:3 crop. Keep enough pixels for wide cards
// at 2x density, and leave small or animated images on their original path.
export const MEDIA_CARD_WIDTH = 640;
export const MEDIA_CARD_HEIGHT = 480;

export function needsMediaCardThumbnail(item) {
  return item.type === 'image' && !(typeof item.imageThumb === 'string' && item.imageThumb) && !item.missing && item.container !== 'apng'
    && /\.(?:jpe?g|png|webp|bmp)$/i.test(item.path || '')
    && (item.width > MEDIA_CARD_WIDTH || item.height > MEDIA_CARD_HEIGHT);
}
