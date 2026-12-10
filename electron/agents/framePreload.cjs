const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('frameInspection',{
  load:()=>ipcRenderer.invoke('agent:frameJob'),
  ready:(error,sequence)=>ipcRenderer.invoke('agent:frameReady',error,sequence),
  onFrame: callback => {
    const receive = (_event, frame) => callback(frame);
    ipcRenderer.on('agent:frameNext', receive);
    return () => ipcRenderer.removeListener('agent:frameNext', receive);
  },
});
// Only the read capabilities needed by the shared preview renderer.
contextBridge.exposeInMainWorld('api',{
  platform:process.platform,
  fontsList:()=>ipcRenderer.invoke('fonts:list'),
  fontData:(id,face)=>ipcRenderer.invoke('fonts:data',id,face),
  readLut: async ref => {
    const { bytes, ...result } = await ipcRenderer.invoke('lut:read', ref);
    return bytes ? { ...result, text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes) } : result;
  },
});
