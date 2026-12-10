// Full-quality playback prefers a compatible copy when Chromium needs one.
export function fullPreviewPath(item) {
  return item.proxy || (item.proxyRequired && [item.proxies?.high, item.proxies?.medium, item.proxies?.low]
    .find(file => typeof file === 'string')) || item.path;
}

// Only ordinary, decoder-compatible VP8 needs the source-resolution seek copy.
// Older media records may have no alpha metadata and are probed before encoding.
export function supportsFullSeekProxy(item) {
  if (item.type !== 'video' || item.missing || item.vcodec !== 'vp8' || item.hasAlpha === true || item.hdr
    || (item.pixFmt !== undefined && item.pixFmt !== 'yuv420p')) return false;
  const { width, height } = item;
  return Number.isInteger(width) && width > 0 && width % 2 === 0
    && Number.isInteger(height) && height > 0 && height % 2 === 0
    && width * height <= 1920 * 1088;
}
