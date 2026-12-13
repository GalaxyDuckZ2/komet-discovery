'use strict';

// Puente seguro entre la barra de herramientas (src/ui) y el proceso principal.
const { contextBridge, ipcRenderer } = require('electron');

const CHANNELS = new Set([
  'state', 'focus-address', 'find:open', 'find:result', 'bookmarks', 'downloads',
  'suggest:items', 'suggest:data', 'address:done', 'toast', 'overlay:show', 'win:focus', 'win:insets',
]);

contextBridge.exposeInMainWorld('komet', {
  cmd: (type, data) => ipcRenderer.send('ui:cmd', Object.assign({}, data || {}, { type })),
  on: (channel, cb) => {
    if (!CHANNELS.has(channel) || typeof cb !== 'function') return;
    ipcRenderer.on(channel, (_e, payload) => cb(payload));
  },
});
