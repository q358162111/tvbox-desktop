'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, session } = require('electron');
const path = require('path');
const store = require('./lib/store');
const configLib = require('./lib/config');
const spiderLib = require('./lib/spider');
const liveLib = require('./lib/live');
const relay = require('./lib/relay');
const javaBridge = require('./lib/java-bridge');
const rtspHls = require('./lib/rtsp-hls');

let win = null;
let relayInfo = null;
let rtspHlsInfo = null;
let liveCache = null;

const STATE_FILE = 'window-state.json';

function createWindow() {
  const state = store.readJson(STATE_FILE, { width: 1360, height: 860, x: undefined, y: undefined, maximized: false });
  win = new BrowserWindow({
    width: state.width || 1360,
    height: state.height || 860,
    x: state.x,
    y: state.y,
    minWidth: 960,
    minHeight: 600,
    frame: false,
    show: false,
    backgroundColor: '#101114',
    icon: path.join(__dirname, 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });

  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.once('ready-to-show', () => {
    if (state.maximized) win.maximize();
    win.show();
  });

  win.on('close', () => {
    if (!win) return;
    const bounds = win.isMaximized() ? { width: 1360, height: 860, x: undefined, y: undefined } : win.getBounds();
    store.writeJson(STATE_FILE, Object.assign(bounds, { maximized: win.isMaximized() }));
  });

  win.on('closed', () => { win = null; });
}

function saveState() {
  if (!win) return;
  const bounds = win.isMaximized() ? { width: 1360, height: 860, x: undefined, y: undefined } : win.getBounds();
  store.writeJson(STATE_FILE, Object.assign(bounds, { maximized: win.isMaximized() }));
}

function registerIpc() {
  const detailCache = new Map();
  const handle = (name, fn) => {
    ipcMain.handle('tv:' + name, async (event, ...args) => {
      try {
        return { ok: true, data: await fn(...args) };
      } catch (e) {
        return { ok: false, error: (e && e.message) || String(e) };
      }
    });
  };

  // 配置
  handle('config:get', () => ({ config: configLib.getConfig(), meta: configLib.getMeta() }));
  handle('config:save', (cfg) => configLib.saveConfig(cfg));
  handle('config:importUrl', async (url) => {
    spiderLib.clearSpiderCache();
    detailCache.clear();
    liveCache = null;
    return await configLib.importFromUrl(url);
  });
  handle('config:importFile', async () => {
    if (!win) throw new Error('窗口未就绪');
    const result = await dialog.showOpenDialog(win, {
      title: '选择 TVBox 配置文件',
      filters: [{ name: '配置文件', extensions: ['json', 'txt'] }, { name: '所有文件', extensions: ['*'] }],
      properties: ['openFile']
    });
    if (result.canceled || !result.filePaths.length) return null;
    spiderLib.clearSpiderCache();
    detailCache.clear();
    liveCache = null;
    return configLib.importFromFile(result.filePaths[0]);
  });
  handle('config:paste', (text) => {
    spiderLib.clearSpiderCache();
    detailCache.clear();
    liveCache = null;
    return configLib.importFromText(text, '手动粘贴');
  });
  handle('config:reset', () => configLib.resetConfig());

  // 点播
  handle('vod:home', async (siteKey) => {
    const cfg = configLib.getConfig();
    if (!cfg) throw new Error('请先导入配置');
    const site = cfg.sites.find((s) => s.key === siteKey);
    if (!site) throw new Error('站点不存在');
    const sp = await spiderLib.getSpider(site, cfg);
    return await sp.home(true);
  });
  handle('vod:category', async (siteKey, tid, pg, filterObj) => {
    const cfg = configLib.getConfig();
    if (!cfg) throw new Error('请先导入配置');
    const site = cfg.sites.find((s) => s.key === siteKey);
    if (!site) throw new Error('站点不存在');
    const sp = await spiderLib.getSpider(site, cfg);
    return await sp.category(tid, pg || 1, filterObj || {});
  });
  handle('vod:search', async (siteKey, key, pg, searchId) => {
    const cfg = configLib.getConfig();
    if (!cfg) throw new Error('请先导入配置');
    const sites = siteKey && siteKey !== '__all__'
      ? cfg.sites.filter((s) => s.key === siteKey)
      : cfg.sites.filter((s) => s.searchable);
    const total = sites.length;
    let finished = 0;
    const send = (payload) => {
      if (!win || win.isDestroyed()) return;
      try { win.webContents.send('vod:search-progress', payload); } catch (e) {}
    };
    const withTimeout = (promise, ms) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('站点响应超时')), ms);
      promise.then(
        (v) => { clearTimeout(timer); resolve(v); },
        (e) => { clearTimeout(timer); reject(e); }
      );
    });
    const one = async (site) => {
      const out = { list: [], siteKey: site.key, siteName: site.name };
      try {
        const sp = await spiderLib.getSpider(site, cfg);
        if (sp.unsupported) { out.error = '站点不支持搜索'; return out; }
        const data = await withTimeout(sp.search(key, pg || 1), 15000);
        out.list = (data && Array.isArray(data.list)) ? data.list : [];
        out.list.forEach((v) => { v.siteKey = site.key; v.siteName = site.name; });
        out.page = (data && data.page) || pg || 1;
        out.pagecount = (data && data.pagecount) || 1;
        return out;
      } catch (e) {
        out.error = (e && e.message) || String(e);
        return out;
      } finally {
        finished += 1;
        send({
          searchId: searchId || null,
          siteKey: site.key,
          siteName: site.name,
          list: out.list || [],
          error: out.error || null,
          finished,
          total,
          done: finished >= total
        });
      }
    };
    // 参考安卓版：所有站点同时并发搜索，单站 15 秒超时，完成一个就推一个结果
    const results = await Promise.all(sites.map(one));
    const list = results.flatMap((r) => r.list || []);
    return { list, groups: results, page: pg || 1, pagecount: 1 };
  });
  handle('vod:detail', async (siteKey, id) => {
    const cfg = configLib.getConfig();
    if (!cfg) throw new Error('请先导入配置');
    const site = cfg.sites.find((s) => s.key === siteKey);
    if (!site) throw new Error('站点不存在');
    const cacheKey = siteKey + '|' + id;
    if (detailCache.has(cacheKey)) return detailCache.get(cacheKey);
    const sp = await spiderLib.getSpider(site, cfg);
    const pending = Promise.race([
      sp.detail(id),
      new Promise((_, reject) => setTimeout(() => reject(new Error('详情加载超时')), 40000))
    ]);
    detailCache.set(cacheKey, pending);
    try {
      return await pending;
    } catch (e) {
      detailCache.delete(cacheKey);
      throw e;
    }
  });
  handle('vod:play', async (siteKey, flag, id) => {
    const cfg = configLib.getConfig();
    if (!cfg) throw new Error('请先导入配置');
    const site = cfg.sites.find((s) => s.key === siteKey);
    if (!site) throw new Error('站点不存在');
    const sp = await spiderLib.getSpider(site, cfg);
    return await sp.play(flag, id, cfg.flags || []);
  });

  // 直播（内存缓存，避免重复拉取订阅）
  handle('live:channels', async () => {
    const cfg = configLib.getConfig();
    if (!cfg) throw new Error('请先导入配置');
    if (liveCache) return liveCache;
    const groups = await liveLib.loadLiveSources(cfg);
    liveLib.saveCachedGroups(groups);
    liveCache = {
      groups,
      epg: liveLib.epgUrlTemplate(cfg),
      logo: liveLib.logoTemplate(cfg)
    };
    return liveCache;
  });
  handle('live:epg', async (channelName, dayOffset) => {
    const cfg = configLib.getConfig();
    if (!cfg) throw new Error('请先导入配置');
    return await liveLib.fetchEpg(cfg, channelName, dayOffset);
  });
  handle('live:logo', (channelName) => {
    const cfg = configLib.getConfig();
    if (!cfg) return '';
    return liveLib.fillTemplate(liveLib.logoTemplate(cfg), channelName, '');
  });

  // 中继
  handle('relay:info', () => relayInfo);
  handle('relay:build', (url, headers) => relay.buildRelayUrl(url, headers || {}));

  // 系统
  handle('sys:openExternal', (url) => shell.openExternal(url));
  handle('sys:selectFile', async () => {
    if (!win) throw new Error('窗口未就绪');
    const result = await dialog.showOpenDialog(win, {
      title: '选择媒体文件',
      properties: ['openFile'],
      filters: [{ name: '媒体文件', extensions: ['mp4', 'mkv', 'avi', 'm3u8', 'flv', 'webm'] }, { name: '所有文件', extensions: ['*'] }]
    });
    return result.canceled ? null : result.filePaths[0];
  });
  handle('sys:window', (action) => {
    if (!win) return;
    if (action === 'minimize') win.minimize();
    else if (action === 'maximize') win.isMaximized() ? win.unrestore() : win.maximize();
    else if (action === 'close') { saveState(); win.close(); }
  });
  handle('sys:version', () => app.getVersion());
  handle('sys:javaStatus', () => ({ available: javaBridge.isAvailable() }));
  handle('sys:rtspStatus', () => ({ available: rtspHls.isAvailable(), base: rtspHlsInfo ? rtspHlsInfo.base : '', token: rtspHlsInfo ? rtspHlsInfo.token : '' }));
  handle('sys:rtspStart', async (url) => {
    if (!rtspHlsInfo) throw new Error('rtsp 转码服务未启动');
    const res = await fetch(`http://127.0.0.1:${rtspHlsInfo.port}/rtsp?u=${encodeURIComponent(url)}&t=${rtspHlsInfo.token}`);
    const data = await res.json();
    if (!res.ok || !data.url) throw new Error('rtsp 拉流失败');
    return data.url;
  });
  handle('sys:clearCache', () => {
    const fs = require('fs');
    const dir = store.cacheDir();
    fs.readdirSync(dir).forEach((f) => { try { fs.unlinkSync(path.join(dir, f)); } catch (e) {} });
    return true;
  });
}

app.whenReady().then(async () => {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) { app.quit(); return; }
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });

  try {
    relayInfo = await relay.start();
  } catch (e) {
    relayInfo = { port: 0, token: '', base: '' };
  }
  try {
    rtspHlsInfo = await rtspHls.start();
  } catch (e) {
    rtspHlsInfo = null;
  }

  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = details.requestHeaders;
    if (!headers['User-Agent']) {
      headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    }
    callback({ requestHeaders: headers });
  });

  registerIpc();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  relay.stop();
  rtspHls.stop();
  javaBridge.stop();
  if (process.platform !== 'darwin') app.quit();
});
