// Editor keyboard shortcuts: the actions, their default keys, and the user's
// remapping (stored in settings.json through the main process). The editor's
// key handlers ask `actionFor(event)` instead of hard-coding keys.
//
// A combo is a string like "Ctrl+Shift+S": modifiers in the order Ctrl, Alt,
// Shift, then one key ("A"–"Z", "0"–"9", "Space", "ArrowLeft", "Delete"…).
// On macOS, Cmd counts as Ctrl so the usual Mac keys work too.
import shortcutContract from 'clipcraft/internal/shortcut-contract';
import { t } from '../i18n/index.js';

// The group names are also the headings of the Shortcuts settings, so they are translated once here.
const GROUP = { playback: t('keymap.playback'), editing: t('keymap.editing'), tools: t('keymap.tools'), file: t('keymap.file') };
export const SHORTCUT_GROUPS = [GROUP.playback, GROUP.editing, GROUP.tools, GROUP.file];

export const SHORTCUT_ACTIONS = [
  { id: 'togglePlay', label: t('keymap.play_pause'), group: GROUP.playback, keys: ['Space'] },
  { id: 'stepBack', label: t('keymap.previous_frame'), group: GROUP.playback, keys: ['ArrowLeft'] },
  { id: 'stepForward', label: t('keymap.next_frame'), group: GROUP.playback, keys: ['ArrowRight'] },
  { id: 'jumpBack', label: t('keymap.back_1_second'), group: GROUP.playback, keys: ['Shift+ArrowLeft'] },
  { id: 'jumpForward', label: t('keymap.forward_1_second'), group: GROUP.playback, keys: ['Shift+ArrowRight'] },
  { id: 'goStart', label: t('keymap.go_to_start'), group: GROUP.playback, keys: ['Home'] },
  { id: 'fullscreen', label: t('keymap.full_screen_player'), group: GROUP.playback, keys: ['F'] },
  { id: 'split', label: t('keymap.split_at_playhead'), group: GROUP.editing, keys: ['S', 'Ctrl+B'] },
  { id: 'duplicate', label: t('keymap.duplicate'), group: GROUP.editing, keys: ['Ctrl+D'] },
  { id: 'delete', label: t('keymap.delete'), group: GROUP.editing, keys: ['Delete', 'Backspace'] },
  { id: 'trimLeft', label: t('keymap.delete_left_of_playhead'), group: GROUP.editing, keys: ['Q'] },
  { id: 'trimRight', label: t('keymap.delete_right_of_playhead'), group: GROUP.editing, keys: ['W'] },
  { id: 'marker', label: t('keymap.marker_at_playhead'), group: GROUP.editing, keys: ['M'] },
  { id: 'copy', label: t('keymap.copy'), group: GROUP.editing, keys: ['Ctrl+C'] },
  { id: 'cut', label: t('keymap.cut'), group: GROUP.editing, keys: ['Ctrl+X'] },
  { id: 'paste', label: t('keymap.paste'), group: GROUP.editing, keys: ['Ctrl+V'] },
  // Keep the saved action ID so existing custom bindings still detach audio.
  { id: 'extractAudio', label: t('app.detach_audio'), group: GROUP.editing, keys: ['Ctrl+Shift+S'] },
  { id: 'undo', label: t('keymap.undo'), group: GROUP.editing, keys: ['Ctrl+Z'] },
  { id: 'redo', label: t('keymap.redo'), group: GROUP.editing, keys: ['Ctrl+Y', 'Ctrl+Shift+Z'] },
  { id: 'razorTool', label: t('keymap.razor_tool'), group: GROUP.tools, keys: ['B'] },
  { id: 'selectTool', label: t('keymap.select_tool'), group: GROUP.tools, keys: ['V', 'Escape'] },
  { id: 'save', label: t('close.save'), group: GROUP.file, keys: ['Ctrl+S'] },
  { id: 'saveAs', label: t('keymap.save_as'), group: GROUP.file, keys: ['Ctrl+Alt+S'] },
];
// Shortcuts that also work while typing in a field.
export const WORKS_IN_FIELDS = new Set(['save', 'saveAs']);
const isMac = () => typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent || '');
// The key held for "Ctrl" gestures, as this computer's keyboard names it.
export const mainModifier = () => (isMac() ? '⌘' : 'Ctrl');
// Mouse gestures shown for reference; they are not remappable.
export const FIXED_GESTURES = [{ label: t('keymap.zoom_the_timeline'), keys: t('keymap.ctrl_mouse_wheel', { key: mainModifier() }) }];

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Fn', 'OS']);
const NAMED = { ' ': 'Space', Spacebar: 'Space', Esc: 'Escape', Del: 'Delete', Left: 'ArrowLeft', Right: 'ArrowRight', Up: 'ArrowUp', Down: 'ArrowDown' };

// The combo a key press represents, or null for a bare modifier.
export function comboFromEvent(e) {
  if (!e || MODIFIER_KEYS.has(e.key)) return null;
  let key = NAMED[e.key] || e.key;
  if (!key || key === 'Unidentified' || key === 'Dead') {
    const code = e.code || '';
    key = /^Key[A-Z]$/.test(code) ? code.slice(3) : /^Digit\d$/.test(code) ? code.slice(5) : code;
  }
  if (!key) return null;
  // A character outside A–Z / 0–9 typed on a letter or digit key (a Cyrillic, Arabic, Greek or Hebrew
  // layout, AZERTY's digit row, macOS Option+S giving "ß") names the physical key, so the shortcuts
  // work on every layout. Latin layouts keep their letters (AZERTY's A is A). AltGr keeps its
  // character: it types text (Polish AltGr+S is "ś", not Ctrl+Alt+S).
  if ([...key].length === 1 && !/^[a-z0-9]$/i.test(key) && !e.getModifierState?.('AltGraph')) {
    const code = e.code || '';
    if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
    else if (/^Digit\d$/.test(code)) key = code.slice(5);
  }
  if (key.length === 1) key = key.toUpperCase();
  const ctrl = e.ctrlKey || (isMac() && e.metaKey);
  return [ctrl && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', key].filter(Boolean).join('+');
}

export const validCombo = shortcutContract.validCombo;
let extensions=[],rawOverrides={},active,lookup=null;
const subscribers=new Set();
export const shortcutActions=()=>[...SHORTCUT_ACTIONS,...extensions];
export const subscribeShortcuts=listener=>{subscribers.add(listener);return()=>subscribers.delete(listener);};
const changed=()=>{active=resolveKeymap(rawOverrides,shortcutActions().filter(action=>action.enabled!==false));lookup=null;for(const listener of subscribers)listener();};
export function setExtensionShortcuts(rows){
 const next=rows.map(row=>({...row,label:row.title,group:'extension:'+row.extensionId}));
 if(JSON.stringify(next)===JSON.stringify(extensions))return;
 extensions=next;changed();
}
export const extensionShortcut=id=>extensions.find(action=>action.id===id&&action.enabled!==false);
export const extensionShortcutCombos=()=>extensions.filter(action=>action.enabled!==false).flatMap(action=>active[action.id]||[]);

// Explicit user choices win over defaults. Core defaults precede extension
// defaults; unavailable extension rows keep their displayed keys without owning
// those keys. The active lookup contains only available actions.
export function resolveKeymap(overrides = {}, actions=shortcutActions()) {
 const map={};for(const action of actions)map[action.id]=Array.isArray(overrides?.[action.id])?[...new Set(overrides[action.id].filter(validCombo))].slice(0,4):[...action.keys];
 const ordered=[...actions.filter(action=>Array.isArray(overrides?.[action.id])),...actions.filter(action=>!Array.isArray(overrides?.[action.id]))],owner=new Map();
 for(const action of ordered)if(action.enabled!==false)map[action.id]=map[action.id].filter(combo=>!owner.has(combo)&&owner.set(combo,action.id));
 return map;
}

// Preserve overrides for temporarily absent or disabled extensions. Compare to
// resolved defaults so a suppressed default does not become an accidental unbind.
export function overridesFor(map,actions=shortcutActions(),previous={},shown=resolveKeymap(previous,actions)) {
 const defaults=resolveKeymap({},actions),known=new Set(actions.map(action=>action.id));
 const out=Object.fromEntries(Object.entries(previous).filter(([id])=>!known.has(id)));
 for(const {id} of actions){
  const keys=map[id]||[], prior=previous[id];
  if(Array.isArray(prior)&&JSON.stringify(keys)===JSON.stringify(shown[id])){out[id]=[...prior];continue;}
  const dormant=Array.isArray(prior)?prior.filter(combo=>!shown[id]?.includes(combo)):[];
  if(JSON.stringify(keys)!==JSON.stringify(defaults[id])||dormant.length)out[id]=[...new Set([...keys,...dormant])].slice(0,4);
 }
 return out;
}

// Assign a combo to an action, taking it from whichever action had it.
// Returns { map, movedFrom } (movedFrom: the action id that lost the combo).
export function assignCombo(map, actionId, combo) {
  if (!validCombo(combo)) return { map, movedFrom: null };
  let movedFrom = null;
  const next = {};
  for (const [id, combos] of Object.entries(map)) {
    if (id !== actionId && combos.includes(combo)) movedFrom = id;
    next[id] = id === actionId ? combos : combos.filter(c => c !== combo);
  }
  if (!next[actionId]) return {map,movedFrom:null};
  if (!next[actionId].includes(combo)) next[actionId] = [...next[actionId], combo].slice(-4);
  return { map: next, movedFrom };
}

// Shared active keymap so every key handler sees the same mapping.
active=resolveKeymap();
export function setActiveKeymap(overrides) {rawOverrides=overrides||{};changed();return active;}
export const activeKeymap = () => active;
export function actionFor(e, map = active) {
  const combo = comboFromEvent(e);
  if (!combo) return null;
  if (map === active) {
    lookup ||= new Map(Object.entries(active).flatMap(([id, combos]) => combos.map(c => [c, id])));
    return lookup.get(combo) || null;
  }
  for (const [id, combos] of Object.entries(map)) if (combos.includes(combo)) return id;
  return null;
}

// Display form: "Ctrl+Shift+S" → ["Ctrl", "Shift", "S"], with arrow glyphs. A Mac shows its own key
// symbols in the order its menus use: ["⇧", "⌘", "S"].
const GLYPH = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' };
const MAC_GLYPH = { Alt: '⌥', Shift: '⇧', Ctrl: '⌘', Backspace: '⌫', Delete: '⌦' };
const MAC_ORDER = ['Alt', 'Shift', 'Ctrl'];
export const comboParts = combo => {
  const parts = combo === '+' ? ['+'] : combo.endsWith('++') ? [...combo.slice(0, -2).split('+'), '+'] : combo.split('+');
  if (!isMac()) return parts.map(part => GLYPH[part] || part);
  const key = parts.pop();
  return [...MAC_ORDER.filter(part => parts.includes(part)), key].map(part => MAC_GLYPH[part] || GLYPH[part] || part);
};

// Tooltip text with the current keys: label("Split at playhead", "split") →
// "Split at playhead (S / Ctrl+B)". Unbound actions show the plain label.
const FRIENDLY = { Delete: 'Del', Escape: 'Esc' };
export const comboText = combo => comboParts(combo).map(p => FRIENDLY[p] || p).join(isMac() ? '' : '+');
export function shortcutHint(id, map = active) {
  const combos = (map[id] || []).slice(0, 2);
  // The key marked "delete" on a Mac keyboard is Backspace; most have no forward delete, so it comes second.
  if (isMac() && combos[0] === 'Delete' && combos[1] === 'Backspace') combos.reverse();
  return combos.map(comboText).join(' / ');
}
export const withShortcut = (text, id, map = active) => { const hint = shortcutHint(id, map); return hint ? t('keymap.label_with_keys', { label: text, keys: hint }) : text; };
