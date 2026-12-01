const {contextBridge,ipcRenderer}=require('electron');
const listeners=new Set(),themeListeners=new Set();
const pendingMessages=[];
let shortcuts=new Set(),currentTheme;
const boot=ipcRenderer.invoke('extensionView:boot',process.sandboxed===true);boot.catch(()=>{});
const apply=theme=>{for(const [key,value] of Object.entries(theme))document.documentElement?.style.setProperty('--cc-'+key,value);};
boot.then(info=>{currentTheme??=info.theme;}).catch(()=>{});
const invoke=(method,input)=>boot.then(info=>ipcRenderer.invoke('extensionView:call',info.token,method,input));
const tabControls=backward=>{
 const controls=[...document.querySelectorAll('button,input,select,textarea,a[href],[contenteditable],[tabindex]')]
  .filter(el=>(el.tabIndex>=0||!el.hasAttribute('tabindex')&&el.isContentEditable&&!el.parentElement?.isContentEditable)&&!el.matches(':disabled')&&!el.closest('[inert]')&&el.getClientRects().length&&!['hidden','collapse'].includes(getComputedStyle(el).visibility));
 const groups=new Map(),skipped=new Set();
 for(const el of controls)if(el.tagName==='INPUT'&&el.type==='radio'&&el.name){const owner=el.form||el.getRootNode();let names=groups.get(owner);if(!names)groups.set(owner,names=new Map());let group=names.get(el.name);if(!group)names.set(el.name,group=[]);group.push(el);}
 for(const names of groups.values())for(const group of names.values()){
  const selected=group.find(el=>el===document.activeElement)||group.find(el=>el.checked)||(backward?group.at(-1):group[0]);
  for(const el of group)if(el!==selected)skipped.add(el);
 }
 // Positive indices precede ordinary controls; equal indices retain DOM order.
 const index=el=>el.tabIndex>0?el.tabIndex:Infinity;
 return controls.filter(el=>!skipped.has(el)).sort((a,b)=>index(a)-index(b));
};
ipcRenderer.on('extensionView:focusCycle',(_event,direction)=>{const controls=tabControls(direction==='backward');(direction==='backward'?controls.at(-1):controls[0])?.focus();});
ipcRenderer.on('extensionView:pulse',(_event,sequence)=>{invoke('beat',sequence).catch(()=>{});});
function deliver(message){
 for(const callback of listeners)try{callback(structuredClone(message.value));}catch{}
 invoke('delivered',message.id).catch(()=>{});
}
ipcRenderer.on('extensionView:message',(_event,message)=>{if(listeners.size)deliver(message);else pendingMessages.push(message);});
ipcRenderer.on('extensionView:theme',(_event,value)=>{currentTheme=value;apply(value);for(const callback of themeListeners)try{callback(value);}catch{}});
ipcRenderer.on('extensionView:shortcuts',(_event,value)=>{shortcuts=new Set(value);});
window.addEventListener('DOMContentLoaded',()=>boot.then(info=>apply(currentTheme??info.theme)).catch(()=>{}),{once:true});
// Sandboxed preloads cannot require the editor's keymap module. Keep physical
// letter/digit handling here aligned with comboFromEvent in src/app/keymap.js.
const keyAliases = { ' ': 'Space', Spacebar: 'Space', Esc: 'Escape', Del: 'Delete', Left: 'ArrowLeft', Right: 'ArrowRight', Up: 'ArrowUp', Down: 'ArrowDown' };
const shadowHosts=new Set(['article','aside','blockquote','body','div','footer','h1','h2','h3','h4','h5','h6','header','main','nav','p','section','span']);
function shortcutCombo(event) {
 const code = event.code || '';
 const letter = /^Key([A-Z])$/.exec(code)?.[1];
 const digit = /^Digit([0-9])$/.exec(code)?.[1];
 let key = Object.hasOwn(keyAliases, event.key) ? keyAliases[event.key] : event.key;
 if (!key || key === 'Unidentified' || key === 'Dead') key = letter || digit || code;
 if (!key) return null;
 if ([...key].length === 1 && !/^[a-z0-9]$/i.test(key) && !event.getModifierState?.('AltGraph')) key = letter || digit || key;
 if (key.length === 1) key = key.toUpperCase();
 const ctrl = event.ctrlKey || (process.platform === 'darwin' && event.metaKey);
 return [ctrl && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', key].filter(Boolean).join('+');
}
window.addEventListener('keydown',event=>{
 if(!event.isTrusted)return;
 const path=event.composedPath(),target=path[0];
 // Closed roots retarget the event to their focused host. Treat that ambiguous
 // focus like an editor field so a plugin command cannot consume its keystroke.
 const shadowFocus=target?.matches?.(':focus')&&target===document.activeElement&&!target.shadowRoot&&
  (shadowHosts.has(target.localName)||target.localName?.includes('-'));
 const typing=shadowFocus||path.some(node=>['INPUT','TEXTAREA','SELECT'].includes(node?.tagName)||node?.isContentEditable);
 const combo=shortcutCombo(event);
 if(!typing&&!event.repeat&&!event.isComposing&&shortcuts.has(combo)){event.preventDefault();event.stopImmediatePropagation();invoke('shortcut',combo).catch(()=>{});return;}
 if(event.key==='Escape'&&!event.ctrlKey&&!event.metaKey&&!event.altKey){event.preventDefault();event.stopImmediatePropagation();invoke('focus','escape').catch(()=>{});}
 if(event.key==='Tab'){const controls=tabControls(event.shiftKey);if(!controls.length||(event.shiftKey?document.activeElement===controls[0]||document.activeElement===document.body:document.activeElement===controls.at(-1))){event.preventDefault();invoke('focus',event.shiftKey?'backward':'forward').catch(()=>{});}}
},true);
const subscribe=(set,callback)=>{if(typeof callback!=='function'||set.size>=32)throw Error('View listener limit reached');set.add(callback);return ()=>set.delete(callback);};
contextBridge.exposeInMainWorld('clipcraftView',{
 getInfo:()=>boot.then(({token,...info})=>({...info,theme:currentTheme??info.theme})),
 postMessage:value=>invoke('message',value),
 onMessage:callback=>{const off=subscribe(listeners,callback);while(listeners.size&&pendingMessages.length)deliver(pendingMessages.shift());return off;},
 onThemeChanged:callback=>subscribe(themeListeners,callback)
});
