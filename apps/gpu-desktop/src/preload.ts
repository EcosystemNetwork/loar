import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('loar', {
  state: () => ipcRenderer.invoke('state'),
  act: (name: string, value?: unknown) => ipcRenderer.invoke('act', name, value),
  onState: (fn: (s: unknown) => void) => {
    ipcRenderer.on('state', (_e, s) => fn(s));
  },
});
