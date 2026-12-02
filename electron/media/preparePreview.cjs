const fs = require('node:fs');
const { qualityTargetSize, derivedCurrent } = require('./quality.cjs');
const { supportsFullSeekProxy } = require('../../shared/mediaPreview.mjs');

// Prepare the copy the user will actually play before thumbnails/waveforms.
// High and the compatibility proxy share one file/encode. Lower copies defer
// the separate Full fallback until Full is requested.
async function preparePreview(item, quality, cache, emit, services) {
  if (item.type === 'image') {
    await services.makeVisuals(item, cache, emit).catch(() => {});
    return item;
  }
  let current = { ...item };
  const send = patch => {
    if (patch.proxies) patch = { ...patch, proxies: { ...(current.proxies || {}), ...patch.proxies } };
    current = { ...current, ...patch };emit(patch);
  };
  // A saved copy is reused only while it still belongs to the source as it is now: a file replaced at
  // the same path (new size or time) gets new copies instead of showing the old picture.
  const exists = (file) => (services.exists || fs.existsSync)(file) && (services.current || derivedCurrent)(item, file);
  try {
    let proxy = item.proxy && exists(item.proxy) ? item.proxy : null;
    if (item.proxy && !proxy) send({ proxy: null });
    const checkSeekProxy = quality === 'full' && !proxy && !item.proxyFailed && supportsFullSeekProxy(item);
    const info = item.pixFmt === undefined || item.hdr === undefined || checkSeekProxy
      ? { ...item, ...(await services.probe(item.path)) } : item;
    const required = services.needsProxy(info);
    const makeSeekProxy = checkSeekProxy && !required && info.hasAlpha === false && supportsFullSeekProxy(info);
    if (info.hasAlpha !== undefined && info.hasAlpha !== item.hasAlpha) send({ hasAlpha: info.hasAlpha });
    const size = quality !== 'full' && qualityTargetSize(info.width, info.height, quality);
    send({ proxyRequired: required && !proxy, optimizing: info.type === 'video' && (required && !proxy || makeSeekProxy || !!size) });
    if (info.type === 'video' && size) {
      const old = item.proxies?.[quality];
      let file = typeof old === 'string' && exists(old) ? old : null;
      if (!file && old !== false) {
        try { file = await services.makeQualityProxy(info, cache, quality); }
        catch { send({ proxies: { [quality]: false } }); }
      }
      if (file) {
        if (quality === 'high' && required) proxy = file;
        send({ ...(proxy ? { proxy } : {}), proxies: { [quality]: file }, proxyRequired: required && !proxy, proxyFailed: false, optimizing: false });
      } else if (required && !proxy) proxy = await services.makeProxy(info, cache);
    } else if (required && !proxy) proxy = await services.makeProxy(info, cache);
    else if (makeSeekProxy) proxy = await services.makeQualityProxy(info, cache, 'full', { force: true });
    if (proxy) send({ proxy, proxyRequired: false, proxyFailed: false, optimizing: false });
    if (info.type === 'video' && quality !== 'full' && !size) send({ proxies: { [quality]: proxy || item.path } });
    send({ optimizing: false });
  } catch {
    send({ proxyFailed: true, optimizing: false });
  }
  await services.makeVisuals(current, cache, send).catch(() => {});
  return current;
}
module.exports = { preparePreview };
