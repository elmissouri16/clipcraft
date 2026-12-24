// Keeps UI test windows off the developer's screen. The windows still render, so captures and
// layout checks work, but they are fully transparent, let clicks through and never take the
// keyboard from the app in use. Set FVE_SMOKE_VISIBLE=1 to watch a test run.
const { app, BaseWindow, BrowserWindow } = require('electron');

app.setActivationPolicy?.('accessory');
app.dock?.hide();
app.focus = () => {};
// A test window sits behind the apps in use. Without this, macOS reports it as covered and it stops painting.
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

let focused = null;
const original = {};
for (const name of ['show', 'showInactive', 'isFocused']) original[name] = BrowserWindow.prototype[name];

// The page believes it has focus (document.hasFocus, clipboard, key events) while the window has none.
let focusedPage = null;
function focusPage(contents) {
  if (!contents || contents.isDestroyed()) return;
  focusedPage = contents;
  try {
    if (!contents.debugger.isAttached()) contents.debugger.attach('1.3');
    contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  } catch {}
}
// At exactly 0, Linux desktops redraw the window about once a second, so playback, scrolling and layout
// checks fail. 0.001 is just as invisible and keeps the full frame rate.
const HIDDEN = process.platform === 'linux' ? 0.001 : 0;
function show() {
  this.setOpacity(HIDDEN);
  this.setIgnoreMouseEvents(true);
  original.showInactive.call(this);
}
function focus() {
  focused = this;
  this.once('closed', () => { if (focused === this) focused = null; });
  focusPage(this.webContents);
}
const quiet = {
  show, showInactive: show, focus, moveTop() {},
  isFocused() { return focused === this; },
};
for (const prototype of [BaseWindow.prototype, BrowserWindow.prototype]) {
  for (const [name, value] of Object.entries(quiet)) Object.defineProperty(prototype, name, { value, configurable: true, writable: true });
}
// On macOS, focusing a page also brings its window and the whole app forward.
app.on('web-contents-created', (_event, contents) => {
  contents.setAudioMuted(true);
  contents.focus = () => focusPage(contents);
  contents.isFocused = () => focusedPage === contents;
});
