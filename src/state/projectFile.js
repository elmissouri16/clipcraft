// The project document and its chat log, saved apart (docs/architecture/project-file.md). The
// document is everything but `craftAI`; the chat is `craftAI` when it has content. App's autosave
// tells the two kinds of change apart so an agent step (chat) never rewrites the document, and a
// timeline edit never rewrites the chat. Pure helpers: no React, no IO.
import { hasChatContent } from '../features/agent/chatSessions.js';

const docs = new WeakMap(); // project -> its document, so the serializer's identity cache hits
export function projectDoc(project) {
  let doc = docs.get(project);
  if (!doc) { const { craftAI, ...rest } = project; doc = rest; docs.set(project, doc); }
  return doc;
}
// The chat worth storing, or null (an empty default chat leaves no sidecar).
export const projectChat = (project) => (hasChatContent(project) ? project.craftAI : null);
// Same document: every top-level field apart from the chat is the same value. The reducers keep
// untouched fields by identity, so this is exact and cheap.
export function sameDoc(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a).filter((k) => k !== 'craftAI'), kb = Object.keys(b).filter((k) => k !== 'craftAI');
  return ka.length === kb.length && ka.every((k) => k in b && a[k] === b[k]);
}
// Which part of the project changed between two snapshots, for App's autosave. Conservative: only a
// change that swaps the chat and leaves every other field identical takes the chat-only path; any
// other new project object writes the document, exactly as the single-file autosave did (so a field
// mutated in place behind a fresh top-level object is still saved).
export function classifyChange(previous, project) {
  if (!previous) return { doc: true, chat: true };
  if (previous === project) return { doc: false, chat: false };
  const chat = previous.craftAI !== project.craftAI;
  return { doc: !(chat && sameDoc(previous, project)), chat };
}
// A loaded document with its sidecar's text merged in: the sidecar wins over an embedded legacy chat.
export function mergeChat(project, chatJson) {
  if (!chatJson || typeof chatJson !== 'string') return project;
  try { const chat = JSON.parse(chatJson); if (chat && typeof chat === 'object' && !Array.isArray(chat)) return { ...project, craftAI: chat }; } catch { /* a torn sidecar: the document's own chat, if any, stands */ }
  return project;
}

const carriedFields=new Set(['craftAI','posterImage','posterImageAt']);
const mediaVisualFields=new Set(['thumb','thumbCount','thumbInterval','thumbW','thumbH','imageThumb','poster','wave','proxy','proxies','lightProxy','proxyRequired','proxyFailed','optimizing','hasAlpha']);
const sameFields=(a,b,ignored)=>{if(a===b)return true;if(!a||!b)return false;const keys=Object.keys(a).filter(key=>!ignored.has(key));return keys.length===Object.keys(b).filter(key=>!ignored.has(key)).length&&keys.every(key=>Object.hasOwn(b,key)&&a[key]===b[key]);};
const sameMedia=(a,b)=>a===b||Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((item,index)=>sameFields(item,b[index],mediaVisualFields));
// Chat progress and a completed cover preview do not change the prepared
// timeline. Carry their latest values forward instead of clobbering them or
// rejecting an otherwise current draft.
export function samePreparationDocument(a,b){
 if(a===b)return true;if(!a||!b)return false;
 const keys=Object.keys(a).filter(key=>!carriedFields.has(key)),other=Object.keys(b).filter(key=>!carriedFields.has(key));
 return keys.length===other.length&&keys.every(key=>Object.hasOwn(b,key)&&(key==='media'?sameMedia(a[key],b[key]):a[key]===b[key]));
}
export function carryPreparationMetadata(draft,current){
 const currentMedia=new Map(current.media.map(item=>[item.id,item]));
 const merged=draft.media.map(item=>{const latest=currentMedia.get(item.id);if(!latest||latest===item||latest.path!==item.path||[...mediaVisualFields].every(key=>Object.hasOwn(item,key)===Object.hasOwn(latest,key)&&item[key]===latest[key]))return item;if(sameFields(item,latest,mediaVisualFields))return latest;return {...Object.fromEntries(Object.entries(item).filter(([key])=>!mediaVisualFields.has(key))),...Object.fromEntries(Object.entries(latest).filter(([key])=>mediaVisualFields.has(key)))};});
 const media=merged.length===current.media.length&&merged.every((item,index)=>item===current.media[index])?current.media:merged.every((item,index)=>item===draft.media[index])?draft.media:merged;
 return {...Object.fromEntries(Object.entries(draft).filter(([key])=>!carriedFields.has(key))),media,...Object.fromEntries([...carriedFields].filter(key=>Object.hasOwn(current,key)).map(key=>[key,current[key]]))};
}
