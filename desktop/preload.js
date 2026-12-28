const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame) {
  // Hold the navigation generation in this isolated context, never in the page.
  let generation;
  const methods = {};
  for (const op of ['health','scan','status','manual','revert','confirm','prepare','retained','restore','discard','cancel']) {
    methods[op] = async (json = '{}') => {
      if (typeof json !== 'string' || json.length > 20 * 1024 * 1024) return null;
      generation ??= ipcRenderer.invoke('rf-open');
      const epoch = await generation;
      return epoch ? ipcRenderer.invoke('rf-' + op, epoch, json) : null;
    };
  }
  methods.onLoss = callback => {
    const listener = () => callback();
    ipcRenderer.on('rf-lost', listener);
    return () => { ipcRenderer.removeListener('rf-lost', listener); };
  };
  contextBridge.exposeInMainWorld('electron', methods);
}
