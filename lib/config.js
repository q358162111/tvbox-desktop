'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL, fileURLToPath } = require('url');
const store = require('./store');

const CONFIG_FILE = 'tvbox-config.json';
const META_FILE = 'tvbox-config-meta.json';

// 对齐 TVBox 配置字段（DefaultConfig / ApiConfig）
const DEFAULT_CONFIG = {
  spider: '',
  wallpaper: '',
  logo: '',
  jarCache: 'true',
  livePlayHeaders: [],
  sites: [],
  flags: [],
  parses: [],
  lives: [],
  rules: [],
  ads: [],
  ijk: [],
  baseUrl: ''
};

function str(v, d) {
  if (v === undefined || v === null) return d === undefined ? '' : d;
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function int(v, d) {
  if (v === undefined || v === null || v === '') return d;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : d;
}

function arr(v) {
  return Array.isArray(v) ? v : [];
}

function stringList(v) {
  if (Array.isArray(v)) {
    return v.filter((x) => typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean')
      .map((x) => str(x))
      .filter(Boolean);
  }
  if (typeof v === 'string' && v.trim()) return [v.trim()];
  return [];
}

// 对齐 SourceBean 解析：缺少 key 的站点跳过；ext 对象/数组按 safeJsonString 序列化为字符串
function normalizeSite(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.key === undefined || raw.key === null) return null;
  const key = str(raw.key);
  if (!key) return null;
  const name = raw.name === undefined || raw.name === null ? key : str(raw.name);
  return {
    key,
    name: name || key,
    type: int(raw.type, 0),
    api: str(raw.api),
    searchable: int(raw.searchable, 1),
    quickSearch: int(raw.quickSearch, 1),
    filterable: int(raw.filterable, 1),
    hide: int(raw.hide, 0),
    playUrl: str(raw.playUrl),
    ext: raw.ext === undefined || raw.ext === null ? '' : str(raw.ext),
    jar: str(raw.jar),
    playerType: int(raw.playerType, -1),
    categories: stringList(raw.categories),
    click: str(raw.click),
    style: str(raw.style),
    changeable: int(raw.changeable, 0)
  };
}

function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('配置内容不是有效的 JSON 对象');
  const cfg = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  cfg.spider = str(raw.spider);
  cfg.wallpaper = str(raw.wallpaper);
  cfg.logo = str(raw.logo);
  cfg.baseUrl = str(raw.baseUrl);
  cfg.jarCache = raw.jarCache === undefined ? 'true' : str(raw.jarCache, 'true');
  cfg.livePlayHeaders = arr(raw.livePlayHeaders);
  // 新式配置把站点包在 video 对象里（Box: infoJson.get("video").get("sites")）
  const video = raw.video && typeof raw.video === 'object' && !Array.isArray(raw.video) ? raw.video : null;
  const rawSites = video && Array.isArray(video.sites) ? video.sites : raw.sites;
  cfg.sites = arr(rawSites).map(normalizeSite).filter(Boolean);
  cfg.flags = stringList(raw.flags);
  cfg.parses = arr(raw.parses)
    .filter((x) => x && typeof x === 'object' && !Array.isArray(x))
    .map((x) => ({
      name: str(x.name),
      url: str(x.url),
      ext: x.ext === undefined || x.ext === null ? '' : (typeof x.ext === 'object' ? JSON.stringify(x.ext) : str(x.ext)),
      type: int(x.type, 0)
    }))
    .filter((x) => x.name || x.url);
  cfg.ads = stringList(raw.ads);
  cfg.ijk = arr(raw.ijk);
  cfg.rules = arr(raw.rules);
  cfg.lives = normalizeLives(arr(raw.lives));
  return cfg;
}

function normalizeLives(lives) {
  return lives
    .filter((x) => x && typeof x === 'object' && !Array.isArray(x))
    .map((x) => {
      const out = {
        name: str(x.name),
        type: str(x.type),
        url: str(x.url),
        epg: str(x.epg),
        logo: str(x.logo),
        group: str(x.group),
        playerType: int(x.playerType, -1),
        channels: []
      };
      if (Array.isArray(x.channels)) {
        out.channels = x.channels
          .filter((c) => c && typeof c === 'object')
          .map((c) => {
            const urls = arr(c.urls).map((u) => {
              const text = str(u);
              const at = text.indexOf('$');
              return {
                url: at >= 0 ? text.slice(0, at) : text,
                name: at >= 0 ? text.slice(at + 1) : '线路'
              };
            }).filter((u) => u.url);
            return { name: str(c.name), urls };
          })
          .filter((c) => c.name);
      }
      return out;
    });
}

function resolveUrl(base, url) {
  if (!url) return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url) || url.startsWith('//')) return url;
  if (!base) return url;
  try {
    return new URL(url, base).href;
  } catch (e) {
    return url;
  }
}

/* ---------------- 宽松 JSON 清洗（对齐 Gson lenient） ---------------- */

// Gson.fromJson 默认宽松：支持 // 与 /* */ 注释、单引号字符串、无引号 key、尾随逗号
function cleanJsonText(src) {
  const n = src.length;
  let out = '';
  let i = 0;
  const stack = [];
  let expectingKey = false;
  while (i < n) {
    const c = src[i];
    if (c === '"' || c === "'") {
      const quote = c;
      let j = i + 1;
      let inner = '';
      while (j < n) {
        const ch = src[j];
        if (ch === '\\' && j + 1 < n) {
          const nx = src[j + 1];
          if (quote === "'") {
            if (nx === "'") inner += "'";
            else if (nx === '"') inner += '\\"';
            else if (nx === 'x' && /^[0-9a-fA-F]{2}$/.test(src.slice(j + 2, j + 4))) {
              const code = parseInt(src.slice(j + 2, j + 4), 16);
              inner += JSON.stringify(String.fromCharCode(code)).slice(1, -1);
              j += 4; continue;
            } else if (nx === 'u' && /^[0-9a-fA-F]{4}$/.test(src.slice(j + 2, j + 6))) {
              inner += '\\u' + src.slice(j + 2, j + 6);
              j += 6; continue;
            } else {
              inner += '\\' + nx;
            }
          } else {
            inner += '\\' + nx;
          }
          j += 2;
          continue;
        }
        if (ch === quote) break;
        if (quote === "'") {
          if (ch === '"') inner += '\\"';
          else if (ch === '\n') inner += '\\n';
          else if (ch === '\r') inner += '\\r';
          else if (ch === '\t') inner += '\\t';
          else inner += ch;
        } else {
          inner += ch;
        }
        j += 1;
      }
      out += '"' + inner + '"';
      i = j < n ? j + 1 : j;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < n && src[i] !== '\n' && src[i] !== '\r') i += 1;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i + 1 < n && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i = Math.min(n, i + 2);
      continue;
    }
    if (c === '{' || c === '[') {
      out += c;
      stack.push(c);
      expectingKey = c === '{';
      i += 1;
      continue;
    }
    if (c === '}' || c === ']') {
      out = out.replace(/,\s*$/, '');
      out += c;
      stack.pop();
      expectingKey = false;
      i += 1;
      continue;
    }
    if (c === ',') {
      out += c;
      if (stack[stack.length - 1] === '{') expectingKey = true;
      i += 1;
      continue;
    }
    if (c === ':') {
      out += c;
      expectingKey = false;
      i += 1;
      continue;
    }
    if (/\s/.test(c)) {
      out += c;
      i += 1;
      continue;
    }
    if (expectingKey && /[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_$\-]/.test(src[j])) j += 1;
      const name = src.slice(i, j);
      let k = j;
      while (k < n && /\s/.test(src[k])) k += 1;
      if (src[k] === ':') {
        out += JSON.stringify(name);
        expectingKey = false;
        i = j;
        continue;
      }
    }
    out += c;
    i += 1;
  }
  return out;
}

function parseConfigText(text) {
  if (Buffer.isBuffer(text)) text = text.toString('utf8');
  if (!text || typeof text !== 'string' || !text.trim()) throw new Error('配置内容为空');
  const cleaned = text.replace(/^\uFEFF/, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch (e1) {
    const lenient = cleanJsonText(cleaned);
    try {
      return JSON.parse(lenient);
    } catch (e2) {
      throw new Error('配置 JSON 解析失败：' + e2.message);
    }
  }
}

/* ---------------- 配置解密（对齐 Box ApiConfig.FindResult / AES） ---------------- */

function looksLikeJson(text) {
  const s = String(text || '').replace(/^\uFEFF/, '').trim();
  return s.startsWith('{') || s.startsWith('[');
}

function rightPad(value, replace, length) {
  if (value === null || value === undefined) return '';
  const s = String(value).trim();
  if (s.length > length) return s.slice(0, length);
  if (s.length === length) return s;
  return s + String(replace).repeat(length - s.length);
}

function keyBuffer(value) {
  let b = Buffer.from(rightPad(value, '0', 16), 'utf8');
  if (b.length > 16) b = b.subarray(0, 16);
  if (b.length < 16) b = Buffer.concat([b, Buffer.alloc(16 - b.length)]);
  return b;
}

function ivBuffer(value) {
  let b = Buffer.from(String(value || ''), 'utf8');
  if (b.length > 16) b = b.subarray(0, 16);
  if (b.length < 16) b = Buffer.concat([b, Buffer.alloc(16 - b.length)]);
  return b;
}

// 对齐 AES.toBytes：每两个字符按十六进制解析，非法字节置 0
function hexToBytes(text) {
  const s = String(text || '');
  const len = Math.floor(s.length / 2);
  const out = Buffer.alloc(len);
  for (let i = 0; i < len; i += 1) {
    const pair = s.slice(i * 2, i * 2 + 2);
    out[i] = /^[0-9a-fA-F]{2}$/.test(pair) ? parseInt(pair, 16) : 0;
  }
  return out;
}

function aesEcbDecrypt(data, key) {
  try {
    const decipher = crypto.createDecipheriv('aes-128-ecb', keyBuffer(key), null);
    decipher.setAutoPadding(true);
    return Buffer.concat([decipher.update(hexToBytes(data)), decipher.final()]).toString('utf8');
  } catch (e) {
    return '';
  }
}

function aesCbcDecrypt(data, key, iv) {
  try {
    const decipher = crypto.createDecipheriv('aes-128-cbc', keyBuffer(key), ivBuffer(iv));
    decipher.setAutoPadding(true);
    return Buffer.concat([decipher.update(hexToBytes(data)), decipher.final()]).toString('utf8');
  } catch (e) {
    return '';
  }
}

function decodeConfigContent(text, configKey) {
  let content = String(text === undefined || text === null ? '' : text).replace(/^\uFEFF/, '').trim();
  if (!content) return content;
  if (looksLikeJson(content)) return content;

  // 1) xxxxxxxx** 前缀 + Base64
  const marker = content.match(/[A-Za-z0-9]{8}\*\*/);
  if (marker) {
    const idx = content.indexOf(marker[0]);
    if (idx >= 0) {
      try {
        const decoded = Buffer.from(content.slice(idx + 10), 'base64').toString('utf8');
        if (decoded) content = decoded.replace(/^\uFEFF/, '').trim();
      } catch (e) {}
      if (looksLikeJson(content)) return content;
    }
  }

  // 2) 2423... 混淆格式（AES CBC + 动态 key/iv）
  if (content.startsWith('2423')) {
    const idx2324 = content.indexOf('2324');
    const idxDoc = content.indexOf('$#');
    const idxHash = content.indexOf('#$');
    if (idx2324 >= 0 && content.length >= 26 && idxDoc >= 0 && idxHash > idxDoc) {
      const data = content.slice(idx2324 + 4, content.length - 26);
      const decoded = hexToBytes(content).toString('utf8').toLowerCase();
      const key = rightPad(decoded.slice(idxDoc + 2, idxHash), '0', 16);
      const iv = rightPad(decoded.slice(Math.max(0, decoded.length - 13)), '0', 16);
      const json = aesCbcDecrypt(data, key, iv);
      if (json) return json.replace(/^\uFEFF/, '').trim();
    }
  }

  // 3) 地址带 ;pk;密钥：AES-128-ECB（十六进制密文）
  if (configKey && !looksLikeJson(content)) {
    const decrypted = aesEcbDecrypt(content, configKey);
    if (decrypted) return decrypted.replace(/^\uFEFF/, '').trim();
  }

  // 4) 纯 Base64 兜底
  if (!looksLikeJson(content) && /^[A-Za-z0-9+/=\s]+$/.test(content)) {
    try {
      const decoded = Buffer.from(content, 'base64').toString('utf8').replace(/^\uFEFF/, '').trim();
      if (looksLikeJson(decoded)) return decoded;
    } catch (e) {}
  }
  return content;
}

/* ---------------- 地址与相对路径（对齐 Box clan / fixContentPath） ---------------- */

function clanToAddress(link) {
  if (!link) return link;
  const s = String(link);
  if (s.startsWith('clan://localhost/')) {
    return 'http://127.0.0.1:9978/file/' + s.slice('clan://localhost/'.length);
  }
  if (!s.startsWith('clan://')) return s;
  const rest = s.slice(7);
  if (rest.length < 1) return s;
  const end = rest.indexOf('/');
  if (end < 0) return 'http://' + rest + '/file/';
  return 'http://' + rest.slice(0, end) + '/file/' + rest.slice(end + 1);
}

function parseConfigUrl(rawUrl) {
  const input = String(rawUrl || '').trim();
  if (!input) throw new Error('配置地址为空');
  let base = input;
  let configKey = '';
  const pk = input.indexOf(';pk;');
  if (pk >= 0) {
    base = input.slice(0, pk).trim();
    configKey = input.slice(pk + 4).trim();
    if (!base) throw new Error('配置地址格式错误');
  }
  if (base.startsWith('clan://')) base = clanToAddress(base);
  else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(base)) base = 'http://' + base;
  return { input, fetchUrl: base, configKey };
}

// Box fixContentPath: 若内容里出现 "./" 则把 ./ 全部替换成配置所在目录
function fixContentPaths(baseUrl, content) {
  if (!content || !(content.includes('"./') || content.includes("'./"))) return content;
  let url = String(baseUrl || '');
  if (url.startsWith('clan://')) url = clanToAddress(url);
  else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(url)) url = 'http://' + url;
  const slash = url.lastIndexOf('/');
  const dir = slash >= 0 ? url.slice(0, slash + 1) : url + '/';
  return content.split('./').join(dir);
}

// 解析剩余相对引用（如未触发 fixContentPath 的 ./xxx、../xxx），保留 img+ 前缀与 ;md5; 后缀
function resolveRef(base, value) {
  const raw = str(value);
  if (!raw) return '';
  let prefix = '';
  let rest = raw;
  if (/^img\+/i.test(rest)) {
    prefix = rest.slice(0, 4);
    rest = rest.slice(4);
  }
  let suffix = '';
  const md5At = rest.search(/;md5;/i);
  if (md5At >= 0) {
    suffix = rest.slice(md5At);
    rest = rest.slice(0, md5At);
  }
  if (!/^\.{1,2}\//.test(rest)) return raw;
  return prefix + resolveUrl(base, rest) + suffix;
}

function resolveConfigRefs(cfg, base) {
  if (!cfg || !base) return cfg;
  cfg.spider = resolveRef(base, cfg.spider);
  cfg.wallpaper = resolveRef(base, cfg.wallpaper);
  cfg.logo = resolveRef(base, cfg.logo);
  cfg.sites.forEach((s) => {
    s.api = resolveRef(base, s.api);
    s.jar = resolveRef(base, s.jar);
    s.playUrl = resolveRef(base, s.playUrl);
  });
  cfg.parses.forEach((p) => {
    p.url = resolveRef(base, p.url);
  });
  cfg.lives.forEach((l) => {
    if (l.url) l.url = resolveRef(base, l.url);
    if (l.epg) l.epg = resolveRef(base, l.epg);
    if (l.logo) l.logo = resolveRef(base, l.logo);
  });
  return cfg;
}

function getConfig() {
  return store.readJson(CONFIG_FILE, null);
}

function getMeta() {
  return store.readJson(META_FILE, { source: '', importedAt: '' });
}

function saveConfig(cfg, meta) {
  const normalized = normalizeConfig(cfg);
  store.writeJson(CONFIG_FILE, normalized);
  if (meta) store.writeJson(META_FILE, meta);
  return normalized;
}

function hasConfig() {
  return !!getConfig();
}

function resetConfig() {
  try { fs.unlinkSync(store.file(CONFIG_FILE)); } catch (e) {}
  try { fs.unlinkSync(store.file(META_FILE)); } catch (e) {}
}

function importFromText(text, source) {
  const decoded = decodeConfigContent(text, '');
  const data = parseConfigText(decoded);
  const cfg = normalizeConfig(data);
  const meta = { source: source || '手动粘贴', importedAt: new Date().toISOString() };
  store.writeJson(CONFIG_FILE, cfg);
  store.writeJson(META_FILE, meta);
  return { config: cfg, meta };
}

async function fetchText(url, timeout) {
  if (/^file:\/\//i.test(url)) {
    return readConfigFile(fileURLToPath(url));
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout || 20000);
  try {
    // 对齐 Box 拉取配置时的请求头
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'okhttp/3.15',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.9'
      }
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function readConfigFile(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) {
    return buf.subarray(2).toString('utf16le');
  }
  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
    const swapped = Buffer.from(buf.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  return buf.toString('utf8');
}

async function importFromUrl(url) {
  const { input, fetchUrl, configKey } = parseConfigUrl(url);
  const text = await fetchText(fetchUrl);
  let decoded = decodeConfigContent(text, configKey);
  // clan 地址：Box 会把配置内容里的 clan:// 指向服务端 file 目录
  if (/^clan:\/\//i.test(input.split(';pk;')[0])) {
    const addr = clanToAddress(input.split(';pk;')[0]);
    const idx = addr.indexOf('/file/');
    if (idx >= 0) decoded = decoded.split('clan://').join(addr.slice(0, idx + 6));
  }
  decoded = fixContentPaths(fetchUrl, decoded);
  const data = parseConfigText(decoded);
  data.baseUrl = fetchUrl;
  const cfg = normalizeConfig(data);
  resolveConfigRefs(cfg, fetchUrl);
  const meta = { source: input, importedAt: new Date().toISOString() };
  store.writeJson(CONFIG_FILE, cfg);
  store.writeJson(META_FILE, meta);
  return { config: cfg, meta };
}

function importFromFile(filePath) {
  const text = readConfigFile(filePath);
  const base = pathToFileURL(path.resolve(filePath)).href;
  let decoded = decodeConfigContent(text, '');
  decoded = fixContentPaths(base, decoded);
  const data = parseConfigText(decoded);
  data.baseUrl = base;
  const cfg = normalizeConfig(data);
  resolveConfigRefs(cfg, base);
  const meta = { source: filePath, importedAt: new Date().toISOString() };
  store.writeJson(CONFIG_FILE, cfg);
  store.writeJson(META_FILE, meta);
  return { config: cfg, meta };
}

module.exports = {
  DEFAULT_CONFIG,
  normalizeSite,
  normalizeConfig,
  parseConfigText,
  decodeConfigContent,
  parseConfigUrl,
  clanToAddress,
  cleanJsonText,
  resolveUrl,
  getConfig,
  getMeta,
  saveConfig,
  hasConfig,
  resetConfig,
  importFromText,
  importFromUrl,
  importFromFile,
  fetchText
};
