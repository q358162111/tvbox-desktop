'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function call(name, ...args) {
  return ipcRenderer.invoke('tv:' + name, ...args).then((res) => {
    if (res && res.ok) return res.data;
    const err = new Error((res && res.error) || '调用失败');
    err.name = 'TvboxError';
    throw err;
  });
}

contextBridge.exposeInMainWorld('tvbox', {
  config: {
    get: () => call('config:get'),
    save: (cfg) => call('config:save', cfg),
    importUrl: (url) => call('config:importUrl', url),
    importFile: () => call('config:importFile'),
    paste: (text) => call('config:paste', text),
    reset: () => call('config:reset')
  },
  vod: {
    home: (siteKey) => call('vod:home', siteKey),
    category: (siteKey, tid, pg, filterObj) => call('vod:category', siteKey, tid, pg, filterObj),
    search: (siteKey, key, pg, searchId) => call('vod:search', siteKey, key, pg, searchId),
    detail: (siteKey, id) => call('vod:detail', siteKey, id),
    play: (siteKey, flag, id) => call('vod:play', siteKey, flag, id)
  },
  live: {
    channels: () => call('live:channels'),
    epg: (channelName, dayOffset) => call('live:epg', channelName, dayOffset),
    logo: (channelName) => call('live:logo', channelName)
  },
  relay: {
    info: () => call('relay:info'),
    build: (url, headers) => call('relay:build', url, headers)
  },
  sys: {
    openExternal: (url) => call('sys:openExternal', url),
    selectFile: () => call('sys:selectFile'),
    window: (action) => call('sys:window', action),
    version: () => call('sys:version'),
    javaStatus: () => call('sys:javaStatus'),
    rtspStatus: () => call('sys:rtspStatus'),
    rtspStart: (url) => call('sys:rtspStart', url),
    clearCache: () => call('sys:clearCache')
  },
  on: (channel, listener) => {
    const allowed = ['menu:home', 'menu:vod', 'menu:live', 'menu:settings', 'vod:search-progress'];
    if (!allowed.includes(channel)) return () => {};
    const handler = (_event, ...args) => listener(...args);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  }
});
