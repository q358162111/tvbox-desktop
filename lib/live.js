'use strict';

const fs = require('fs');
const { fileURLToPath } = require('url');
const store = require('./store');
const configLib = require('./config');
const { httpClient } = require('./spider');

const LIVE_FILE = 'tvbox-live-cache.json';
const EPG_FILE = 'tvbox-epg-cache.json';

function str(v, d) {
  if (v === undefined || v === null) return d === undefined ? '' : d;
  if (typeof v === 'string') return v.trim();
  return String(v);
}

function decode(text) {
  if (!text) return '';
  const buf = Buffer.from(text, 'utf8');
  if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) return buf.slice(3).toString('utf8');
  const s = buf.toString('utf8');
  // GBK 订阅常见于国内源：utf8 解码出现大量替换符时尝试 gbk
  if ((s.match(/\uFFFD/g) || []).length > s.length * 0.02) {
    try { return new TextDecoder('gbk').decode(buf); } catch (e) { return s; }
  }
  return s;
}

function sourceScore(url) {
  if (/^https?:\/\//i.test(url) && /\.m3u8(\?|$)/i.test(url)) return 0;
  if (/^https?:\/\//i.test(url)) return 1;
  if (/^rtmp:\/\//i.test(url)) return 2;
  return 3;
}

function sortSources(urls) {
  return urls.slice().sort((a, b) => sourceScore(a) - sourceScore(b));
}

function splitSources(line) {
  return sortSources(line.split('#').map((x) => x.trim()).filter((x) => /^(https?|rtsp|rtmp|rtp):/i.test(x)));
}

function parseTxt(text, sourceName) {
  const groups = [];
  let current = null;
  decode(text).split(/\r?\n/).forEach((raw) => {
    const line = raw.trim();
    if (!line) return;
    if (line.includes('#genre#')) {
      const name = line.split('#genre#')[0].trim() || '默认';
      current = { name, channels: [] };
      groups.push(current);
      return;
    }
    const comma = line.indexOf(',');
    if (comma < 0) return;
    const name = line.slice(0, comma).trim();
    const urls = splitSources(line.slice(comma + 1));
    if (!name || !urls.length) return;
    if (!current) {
      current = { name: sourceName || '默认', channels: [] };
      groups.push(current);
    }
    const existing = current.channels.find((c) => c.name === name);
    if (existing) {
      urls.forEach((u) => {
        if (!existing.urls.some((x) => x.url === u)) existing.urls.push({ url: u, name: '线路' + (existing.urls.length + 1) });
      });
    } else {
      current.channels.push({ name, urls: urls.map((u, i) => ({ url: u, name: '线路' + (i + 1) })) });
    }
  });
  return groups;
}

function parseM3u(text, sourceName) {
  const groups = [];
  let current = null;
  decode(text).split(/\r?\n/).forEach((raw) => {
    const line = raw.trim();
    if (!line) return;
    if (line.startsWith('#EXTINF:')) {
      const rest = line.slice(8);
      const comma = rest.indexOf(',');
      const attrs = comma >= 0 ? rest.slice(0, comma) : '';
      const name = (comma >= 0 ? rest.slice(comma + 1) : rest).trim();
      const groupMatch = attrs.match(/group-title="([^"]*)"/i);
      const groupName = groupMatch ? groupMatch[1] : (sourceName || '默认');
      if (!current || current.name !== groupName) {
        current = groups.find((g) => g.name === groupName);
        if (!current) { current = { name: groupName, channels: [] }; groups.push(current); }
      }
      current.channels.push({ name, urls: [{ url: '', name: '线路1' }] });
      return;
    }
    if (line.startsWith('#')) return;
    if (current && current.channels.length) {
      const last = current.channels[current.channels.length - 1];
      if (!last.urls[0].url) last.urls[0].url = line;
      else if (!last.urls.some((u) => u.url === line)) last.urls.push({ url: line, name: '线路' + (last.urls.length + 1) });
    } else {
      const g = groups.find((x) => x.name === (sourceName || '默认')) || { name: sourceName || '默认', channels: [] };
      if (!groups.includes(g)) groups.push(g);
      g.channels.push({ name: line.split('/').pop(), urls: [{ url: line, name: '线路1' }] });
    }
  });
  return groups.map((g) => ({ name: g.name, channels: g.channels.filter((c) => c.urls.some((u) => u.url)) })).filter((g) => g.channels.length);
}

function parseInline(lives) {
  const groups = [];
  (lives || []).forEach((live) => {
    if (live && Array.isArray(live.channels) && live.channels.length) {
      const name = live.group || live.name || '默认';
      let g = groups.find((x) => x.name === name);
      if (!g) { g = { name, channels: [] }; groups.push(g); }
      (live.channels || []).forEach((c) => {
        if (!c.name || !c.urls || !c.urls.length) return;
        const existing = g.channels.find((x) => x.name === c.name);
        if (existing) {
          c.urls.forEach((u) => { if (!existing.urls.some((x) => x.url === u.url)) existing.urls.push(u); });
        } else {
          g.channels.push({ name: c.name, urls: c.urls.slice() });
        }
      });
    }
  });
  return groups;
}

async function loadLiveSources(cfg) {
  if (!cfg) return [];
  const inline = parseInline(cfg.lives);
  const remote = [];
  for (const live of cfg.lives || []) {
    if (!live || !live.url) continue;
    let url = str(live.url);
    if (url.startsWith('proxy://')) {
      const m = url.match(/ext=([^&]+)/);
      if (m) {
        try {
          let v = decodeURIComponent(m[1]);
          if (!/^(https?|file):\/\//i.test(v) && /^[A-Za-z0-9+/=_-]+$/.test(v)) {
            const b = Buffer.from(v.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
            if (/^(https?|file):\/\//i.test(b)) v = b;
          }
          url = v;
        } catch (e) {}
      }
    }
    if (!/^(https?|file):\/\//i.test(url)) {
      const resolved = configLib.resolveUrl(cfg.baseUrl || '', url);
      if (resolved) url = resolved;
    }
    let text = null;
    try {
      if (/^file:\/\//i.test(url)) {
        const localPath = fileURLToPath(url);
        if (fs.existsSync(localPath)) text = fs.readFileSync(localPath, 'utf8');
      } else if (!/^https?:\/\//i.test(url) && fs.existsSync(url)) {
        text = fs.readFileSync(url, 'utf8');
      } else if (/^https?:\/\//i.test(url)) {
        const res = await httpClient(url, { timeout: 20000 });
        text = res.text;
      }
    } catch (e) {
      text = null;
    }
    if (text === null) continue;
    const parsed = /#EXTM3U/i.test(text) ? parseM3u(text, live.name || '直播') : parseTxt(text, live.name || '直播');
    parsed.forEach((g) => {
      let target = remote.find((x) => x.name === g.name);
      if (!target) { target = { name: g.name, channels: [] }; remote.push(target); }
      g.channels.forEach((c) => {
        const ex = target.channels.find((x) => x.name === c.name);
        if (ex) c.urls.forEach((u) => { if (!ex.urls.some((y) => y.url === u.url)) ex.urls.push(u); });
        else target.channels.push(c);
      });
    });
  }
  const merged = inline.slice();
  remote.forEach((g) => {
    const ex = merged.find((x) => x.name === g.name);
    if (ex) g.channels.forEach((c) => {
      const e = ex.channels.find((x) => x.name === c.name);
      if (e) c.urls.forEach((u) => { if (!e.urls.some((y) => y.url === u.url)) e.urls.push(u); });
      else ex.channels.push(c);
    });
    else merged.push(g);
  });
  merged.forEach((g) => {
    g.channels.forEach((c) => {
      c.urls = sortSources(c.urls.map((u) => u.url)).map((url, i) => ({ url, name: '线路' + (i + 1) }));
    });
  });
  return merged;
}

function epgUrlTemplate(cfg) {
  for (const live of cfg.lives || []) {
    if (live && live.epg) return str(live.epg);
  }
  return '';
}

function logoTemplate(cfg) {
  for (const live of cfg.lives || []) {
    if (live && live.logo) return str(live.logo);
  }
  return '';
}

function fillTemplate(tpl, name, date) {
  if (!tpl) return '';
  return tpl.replace(/\{name\}/g, encodeURIComponent(name)).replace(/\{epgid\}/g, encodeURIComponent(name)).replace(/\{date\}/g, date || '');
}

function dateStr(offset) {
  const d = new Date();
  if (offset) d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
}

function normalizePrograms(data) {
  if (!data) return [];
  if (Array.isArray(data)) return data.map(normalizeProgram).filter(Boolean);
  const candidates = data.epgs || data.list || data.programs || data.data || (data.epg && data.epg.list) || [];
  if (!Array.isArray(candidates)) return [];
  return candidates.map(normalizeProgram).filter(Boolean);
}

function normalizeProgram(p) {
  if (!p || typeof p !== 'object') return null;
  const start = str(p.start || p.startTime || p.time || p.begin);
  const end = str(p.end || p.endTime || p.stop);
  return {
    title: str(p.title || p.name || p.program || p.epg_name),
    start,
    end,
    description: str(p.description || p.desc || p.intro || p.content)
  };
}

async function fetchEpg(cfg, channelName, dayOffset) {
  const tpl = epgUrlTemplate(cfg);
  if (!tpl) return [];
  const url = fillTemplate(tpl, channelName, dateStr(dayOffset || 0));
  if (!/^https?:\/\//i.test(url)) return [];
  try {
    const res = await httpClient(url, { timeout: 15000 });
    const text = res.text.replace(/^\uFEFF/, '').trim();
    let data;
    try { data = JSON.parse(text); } catch (e) { return []; }
    return normalizePrograms(data);
  } catch (e) {
    return [];
  }
}

function getCachedGroups() {
  return store.readJson(LIVE_FILE, null);
}

function saveCachedGroups(groups) {
  store.writeJson(LIVE_FILE, groups);
}

module.exports = {
  parseTxt,
  parseM3u,
  parseInline,
  loadLiveSources,
  epgUrlTemplate,
  logoTemplate,
  fillTemplate,
  fetchEpg,
  getCachedGroups,
  saveCachedGroups
};
