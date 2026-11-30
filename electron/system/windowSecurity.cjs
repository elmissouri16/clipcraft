// Identify both the owning WebContents and its committed top-level document.
const renderers = new WeakMap();

function documentURL(value) {
  const url = new URL(value);
  url.hash = '';
  return url;
}

function sameDocument(expected, value) {
  try { return documentURL(value).href === expected.href; }
  catch { return false; }
}

function trustRenderer(contents, url, channels) {
  const expected = documentURL(url);
  renderers.set(contents, { expected, channels: channels ? new Set(channels) : null });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const preventForeignNavigation = (event, url) => {
    if (event.isMainFrame === false || !sameDocument(expected, event.url || url)) event.preventDefault();
  };
  contents.on('will-navigate', preventForeignNavigation);
  contents.on('will-frame-navigate', preventForeignNavigation);
  contents.on('will-redirect', preventForeignNavigation);
  contents.on('will-attach-webview', event => event.preventDefault());
  // Some internally committed Chromium documents, such as about:blank, can bypass
  // the cancellable navigation events. The IPC guard rejects them during recovery.
  contents.on('did-navigate', (_event, url) => {
    if (!sameDocument(expected, url) && !contents.isDestroyed()) contents.loadURL(expected.href).catch(() => {});
  });
}

function allowsApplicationIpc(event, channel) {
  const renderer = renderers.get(event?.sender);
  if (!renderer || (renderer.channels && !renderer.channels.has(channel))) return false;
  const frame = event.senderFrame;
  return !!frame && frame === event.sender.mainFrame && sameDocument(renderer.expected, frame.url) &&
    (renderer.expected.protocol === 'file:' || renderer.expected.origin === frame.origin);
}

module.exports = { trustRenderer, allowsApplicationIpc };
