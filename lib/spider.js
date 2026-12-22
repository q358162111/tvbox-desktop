'use strict';

const vm = require('vm');
const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');
const store = require('./store');
const configLib = require('./config');
const javaBridge = require('./java-bridge');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function str(v, d) {
  if (v === undefined || v === null) return d === undefined ? '' : d;
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

async function httpClient(url, options) {
  const opts = Object.assign({}, options || {});
  const headers = Object.assign({ 'User-Agent': UA }, opts.headers || {});
  const controller = new AbortController();
  const timeout = opts.timeout || 20000;
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, {
      method: opts.method || 'GET',
      headers,
      body: opts.body,
      redirect: 'follow',
      signal: controller.signal
    });
    const text = await res.text();
    return { text, ok: res.ok, status: res.status, headers: res.headers, url: res.url };
  } finally {
    clearTimeout(timer);
  }
}

function wrapResponse(res) {
  const text = res.text || '';
  return {
    text,
    body: text,
    content: text,
    status: res.status,
    ok: res.ok,
    headers: res.headers ? Object.fromEntries(res.headers.entries()) : {},
    json() { return JSON.parse(text); },
    getContent() { return text; },
    toString() { return text; }
  };
}

function makeReq(site) {
  const req = async function (url, headers, method, data) {
    const opts = { headers: headers || {} };
    if (method) opts.method = String(method).toUpperCase();
    if (data !== undefined && data !== null) {
      opts.body = typeof data === 'string' ? data : JSON.stringify(data);
      if (!opts.headers['Content-Type'] && !opts.headers['content-type']) {
        opts.headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
      }
    }
    const res = await httpClient(url, opts);
    return wrapResponse(res);
  };
  req.get = (url, headers) => req(url, headers, 'GET');
  req.post = (url, data, headers) => req(url, headers, 'POST', data);
  req.request = req;
  req.fetch = (url, opts) => req(url, opts && opts.headers, opts && opts.method, opts && opts.body);
  return req;
}

function makeLocal() {
  const mem = new Map();
  return {
    get(key, def) { return mem.has(key) ? mem.get(key) : (def === undefined ? '' : def); },
    set(key, value) { mem.set(key, value); return true; },
    del(key) { mem.delete(key); },
    has(key) { return mem.has(key); }
  };
}

function parsePlayGroups(vod) {
  const flags = str(vod.vod_play_from).split('$$$').map((x) => x.trim()).filter(Boolean);
  const blocks = str(vod.vod_play_url).split('$$$');
  if (!flags.length) {
    const items = str(vod.vod_play_url).split('#').map(parseEpisode).filter((e) => e.url);
    return items.length ? [{ flag: '默认', episodes: items }] : [];
  }
  return flags.map((flag, i) => {
    const items = (blocks[i] || '').split('#').map(parseEpisode).filter((e) => e.url);
    return { flag, episodes: items };
  }).filter((g) => g.episodes.length);
}

function parseEpisode(part) {
  if (!part) return { name: '', url: '' };
  const idx = part.indexOf('$');
  if (idx < 0) return { name: part.trim(), url: part.trim() };
  return { name: part.slice(0, idx).trim(), url: part.slice(idx + 1).trim() };
}

function normalizeVod(v) {
  if (!v || typeof v !== 'object') return null;
  const vod = {
    vod_id: str(v.vod_id),
    vod_name: str(v.vod_name, '未命名'),
    vod_pic: str(v.vod_pic),
    vod_remarks: str(v.vod_remarks),
    vod_content: str(v.vod_content),
    vod_year: str(v.vod_year),
    vod_area: str(v.vod_area),
    vod_actor: str(v.vod_actor),
    vod_director: str(v.vod_director),
    type_name: str(v.type_name),
    vod_play_from: str(v.vod_play_from),
    vod_play_url: str(v.vod_play_url)
  };
  vod.playGroups = parsePlayGroups(vod);
  return vod;
}

function normalizeListResult(data) {
  const d = data && typeof data === 'object' ? data : {};
  return {
    list: (Array.isArray(d.list) ? d.list : []).map(normalizeVod).filter(Boolean),
    classes: (Array.isArray(d.class) ? d.class : []).map((c) => ({
      type_id: str(c.type_id),
      type_name: str(c.type_name, '全部'),
      type_flag: str(c.type_flag)
    })),
    filters: d.filters && typeof d.filters === 'object' ? d.filters : {},
    page: Number(d.page) || 1,
    pagecount: Number(d.pagecount) || 1,
    limit: Number(d.limit) || 0,
    total: Number(d.total) || 0
  };
}

function buildUrl(api, params) {
  const u = new URL(api);
  Object.keys(params || {}).forEach((k) => {
    const v = params[k];
    if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  });
  return u.toString();
}

function cmsSpider(site) {
  const api = site.api;
  const isXml = site.type === 0;
  async function request(params) {
    const url = buildUrl(api, params);
    const res = await httpClient(url, { headers: { Referer: new URL(api).origin + '/' } });
    return res.text;
  }
  function parse(text) {
    if (!isXml) return normalizeListResult(JSON.parse(text.replace(/^\uFEFF/, '')));
    return normalizeListResult(parseXmlCms(text));
  }
  return {
    kind: 'cms',
    async home() {
      let text = await request({ ac: 'list' });
      if (!text || text.length < 20) text = await request({ ac: 'videolist' });
      return parse(text);
    },
    async category(tid, pg, filterObj) {
      const params = Object.assign({ ac: 'videolist', t: tid, pg: pg || 1 }, filterObj || {});
      return parse(await request(params));
    },
    async search(key, pg) {
      return parse(await request({ ac: 'videolist', wd: key, pg: pg || 1 }));
    },
    async detail(id) {
      const text = await request({ ac: 'detail', ids: id });
      const data = JSON.parse(text.replace(/^\uFEFF/, ''));
      const list = Array.isArray(data.list) ? data.list : [];
      return { list: list.map(normalizeVod).filter(Boolean) };
    },
    async play(flag, id, vipFlags) {
      return { url: id, header: '', parse: 0, jx: 0, flag: flag || '' };
    }
  };
}

function parseXmlCms(text) {
  const pick = (s, tag) => {
    const m = s.match(new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>', 'i'));
    return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, '') : '';
  };
  const list = [];
  const blocks = text.match(/<video>[\s\S]*?<\/video>/gi) || [];
  blocks.forEach((b) => {
    list.push({
      vod_id: pick(b, 'id'),
      vod_name: pick(b, 'title'),
      vod_pic: pick(b, 'pic'),
      vod_remarks: pick(b, 'note'),
      vod_content: pick(b, 'des'),
      type_name: pick(b, 'type'),
      vod_play_from: pick(b, 'playfrom'),
      vod_play_url: pick(b, 'play')
    });
  });
  const classes = [];
  const types = text.match(/<ty?id>[\s\S]*?<\/ty?id>/gi) || [];
  types.forEach((t, i) => {
    const nameMatch = text.match(new RegExp('<name>([\\s\\S]*?)</name>', 'i'));
    classes.push({ type_id: pick(t, 'id') || String(i), type_name: nameMatch ? nameMatch[1] : '全部' });
  });
  return { list, class: classes };
}

function jsSpiderKey(site) {
  return 'js-' + site.key.replace(/[^\w\u4e00-\u9fa5-]/g, '_');
}

async function loadJsCode(site, cfg) {
  const key = jsSpiderKey(site);
  const cacheFile = path.join(store.cacheDir(), key + '.js');
  const url = site.api;
  const isHttp = /^https?:\/\//i.test(url);
  if (isHttp) {
    if (fs.existsSync(cacheFile)) {
      const stat = fs.statSync(cacheFile);
      if (Date.now() - stat.mtimeMs < 6 * 3600 * 1000) {
        return { code: fs.readFileSync(cacheFile, 'utf8'), baseDir: store.cacheDir(), baseUrl: url };
      }
    }
    const res = await httpClient(url);
    fs.writeFileSync(cacheFile, res.text, 'utf8');
    return { code: res.text, baseDir: store.cacheDir(), baseUrl: url };
  }
  let localPath = url;
  if (/^file:\/\//i.test(localPath)) {
    try { localPath = fileURLToPath(localPath); } catch (e) {}
  }
  if (fs.existsSync(localPath)) return { code: fs.readFileSync(localPath, 'utf8'), baseDir: path.dirname(localPath), baseUrl: '' };
  if (fs.existsSync(cacheFile)) return { code: fs.readFileSync(cacheFile, 'utf8'), baseDir: store.cacheDir(), baseUrl: '' };
  throw new Error('无法读取 JS 爬虫：' + url);
}

async function loadExtValue(site, cfg) {
  const ext = site.ext;
  if (ext === undefined || ext === null || ext === '') return '';
  if (typeof ext !== 'string') return JSON.stringify(ext);
  if (/^https?:\/\//i.test(ext)) {
    const res = await httpClient(ext);
    return res.text;
  }
  if (/^file:\/\//i.test(ext)) {
    try {
      const localPath = fileURLToPath(ext);
      if (fs.existsSync(localPath)) return fs.readFileSync(localPath, 'utf8');
    } catch (e) {}
  }
  if (fs.existsSync(ext)) return fs.readFileSync(ext, 'utf8');
  return ext;
}

function analyzeModule(code) {
  const imports = [];
  let body = code.replace(/^\uFEFF/, '').trim();
  body = body.replace(/(^|[;\n])\s*import\s*([^;]*?)\s*from\s*["']([^"']+)["']/g, (m, pre, clause, src) => {
    imports.push({ src, clause: clause.trim() });
    return pre;
  });
  body = body.replace(/(^|[;\n])\s*import\s*["']([^"']+)["']/g, (m, pre, src) => {
    imports.push({ src, clause: '' });
    return pre;
  });
  const exported = [];
  body.replace(/\bexport\s+(?:const|let|var|function|class)\s+(\w+)/g, (m, name) => { exported.push(name); return ''; });
  return { imports, exported, body };
}

function transformModule(code, modName, imports, exported) {
  const { body } = analyzeModule(code);
  let prelude = '';
  imports.forEach((imp, i) => {
    const ref = '__imp' + i;
    prelude += `const ${ref} = __modules[${JSON.stringify(imp.src)}] || {};\n`;
    const c = imp.clause.trim();
    if (!c) return;
    if (c.startsWith('{')) {
      const inner = c.slice(1, c.lastIndexOf('}'));
      inner.split(',').map((s) => s.trim()).filter(Boolean).forEach((n) => {
        const parts = n.split(/\s+as\s+/);
        prelude += `const ${parts[1] || parts[0]} = ${ref}.${parts[0]};\n`;
      });
    } else {
      const def = c.split(',')[0].trim();
      if (def) prelude += `const ${def} = (${ref}.default !== undefined ? ${ref}.default : ${ref});\n`;
    }
  });
  let out = body
    .replace(/\bexport\s+default\s*/g, `__modules[${JSON.stringify(modName)}].default = `)
    .replace(/\bexport\s*\{([\s\S]*?)\}\s*;?/g, (m, names) => names.split(',').map((n) => {
      const parts = n.trim().split(/\s+as\s+/);
      return parts[0] ? `__modules[${JSON.stringify(modName)}].${parts[1] || parts[0]} = ${parts[0]};` : '';
    }).join(';'))
    .replace(/\bexport\s+(const|let|var|function|class)\s+/g, '$1 ');
  const appendix = exported.map((n) => `__modules[${JSON.stringify(modName)}].${n} = ${n};`).join(';');
  return prelude + out + '\n' + appendix;
}

function makeHtmlHelpers(cheerio) {
  function parseRule(rule) {
    let s = String(rule || '').trim();
    let attr = '';
    const m = s.match(/@@([\w-]+)$/);
    if (m) { attr = m[1]; s = s.slice(0, m.index); }
    const mi = s.match(/:eq\((\d+)\)$/);
    const index = mi ? Number(mi[1]) : null;
    if (mi) s = s.slice(0, mi.index);
    return { selector: s, attr, index };
  }
  function values(html, rule) {
    if (!html || !rule) return [];
    const { selector, attr, index } = parseRule(rule);
    try {
      if (cheerio && typeof cheerio.load === 'function') {
        const $ = cheerio.load(String(html));
        let els = $(selector);
        if (index !== null) els = els.eq(index);
        return els.map((_i, el) => (attr ? $(el).attr(attr) || '' : $(el).text().trim())).get();
      }
      const re = new RegExp('<' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[^>]*>([\\s\\S]*?)</', 'gi');
      const out = [];
      let mm;
      while ((mm = re.exec(String(html))) !== null) out.push(mm[1].replace(/<[^>]+>/g, '').trim());
      return index !== null ? (out[index] ? [out[index]] : []) : out;
    } catch (e) {
      return [];
    }
  }
  return {
    pdfh(html, rule) { const v = values(html, rule); return v.length ? v[0] : ''; },
    pdfa(html, rule) { return values(html, rule); },
    pd(html, rule) { const v = values(html, rule); return v.length ? v[0] : ''; }
  };
}

function createModuleLoader(sandbox, baseDir, baseUrl) {
  const modules = Object.create(null);
  sandbox.__modules = modules;
  const loading = new Set();
  async function load(spec, fromDir, fromUrl) {
    if (modules[spec]) return modules[spec];
    let file = path.resolve(fromDir || baseDir, spec);
    if (!fs.existsSync(file) && fromUrl && /^https?:\/\//i.test(fromUrl)) {
      let depUrl;
      try { depUrl = new URL(spec, fromUrl).href; } catch (e) { depUrl = ''; }
      if (depUrl) {
        const cached = path.join(store.cacheDir(), path.basename(spec).replace(/[^\w.\u4e00-\u9fa5-]/g, '_'));
        if (!fs.existsSync(cached)) {
          try {
            const res = await httpClient(depUrl);
            fs.writeFileSync(cached, res.text, 'utf8');
          } catch (e) {}
        }
        if (fs.existsSync(cached)) file = cached;
      }
    }
    if (!fs.existsSync(file)) {
      modules[spec] = {};
      return modules[spec];
    }
    if (loading.has(file)) return modules[spec] || {};
    loading.add(file);
    modules[spec] = {};
    const code = fs.readFileSync(file, 'utf8');
    const { imports, exported } = analyzeModule(code);
    for (const imp of imports) await load(imp.src, path.dirname(file), fromUrl);
    vm.runInContext('(function(){\n' + transformModule(code, spec, imports, exported) + '\n})()', sandbox, { timeout: 15000, filename: file });
    loading.delete(file);
    return modules[spec];
  }
  return load;
}

async function compileJs(loaded, site, extValue, cfg) {
  const sandbox = {
    console,
    JSON, Math, Date, String, Number, Boolean, Array, Object, RegExp, Error,
    encodeURIComponent, decodeURIComponent, encodeURI, decodeURI,
    URL, URLSearchParams, Buffer, TextEncoder, TextDecoder,
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: (url, opts) => httpClient(url, opts).then(wrapResponse),
    req: makeReq(site),
    http: makeReq(site),
    local: makeLocal(),
    __EXT__: extValue,
    process: { env: {} }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const load = createModuleLoader(sandbox, loaded.baseDir, loaded.baseUrl);
  const mainSpec = '__main__';
  sandbox.__modules[mainSpec] = {};
  const { imports, exported } = analyzeModule(loaded.code);
  for (const imp of imports) await load(imp.src, loaded.baseDir, loaded.baseUrl);
  const cheerioMod = sandbox.__modules['cheerio.min.js'] || {};
  const cheerio = cheerioMod.default && typeof cheerioMod.default.load === 'function' ? cheerioMod.default : cheerioMod;
  const helpers = makeHtmlHelpers(cheerio);
  sandbox.pdfh = helpers.pdfh;
  sandbox.pdfa = helpers.pdfa;
  sandbox.pd = helpers.pd;
  try {
    vm.runInContext('(function(){\n' + transformModule(loaded.code, mainSpec, imports, exported) + '\n})()', sandbox, {
      timeout: 15000, filename: site.key + '.js'
    });
  } catch (e) {
    throw new Error('JS 爬虫执行失败：' + e.message);
  }
  let spider = sandbox.__modules[mainSpec].default;
  if (!spider && typeof sandbox.DRPY === 'function') spider = sandbox.DRPY();
  if (!spider && typeof sandbox.__jsEvalReturn === 'function') spider = sandbox.__jsEvalReturn();
  if (!spider || typeof spider !== 'object') throw new Error('JS 爬虫未导出有效对象');
  return { spider, sandbox };
}

async function callJs(spider, method, args) {
  if (typeof spider[method] !== 'function') {
    const alt = { home: 'homeContent', homeVod: 'homeVideoContent', category: 'categoryContent', detail: 'detailContent', search: 'searchContent', play: 'playerContent' }[method];
    if (alt && typeof spider[alt] === 'function') return await spider[alt](...args);
    throw new Error('JS 爬虫不支持方法：' + method);
  }
  return await spider[method](...args);
}

function parseJsonResult(text, method) {
  if (typeof text !== 'string') {
    if (text && typeof text === 'object') return text;
    throw new Error(method + ' 返回值不是字符串');
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, '').trim());
  } catch (e) {
    throw new Error(method + ' 返回内容不是有效 JSON：' + text.slice(0, 120));
  }
}

async function jsSpider(site, cfg) {
  const loaded = await loadJsCode(site, cfg);
  const extValue = await loadExtValue(site, cfg);
  const { spider, sandbox } = await compileJs(loaded, site, extValue, cfg);
  if (typeof spider.init === 'function') {
    try { await spider.init(extValue); } catch (e) { /* 部分爬虫 init 可失败但仍可调用 */ }
  }
  const call = async (method, args, parser) => {
    const text = await callJs(spider, method, args);
    return parser(text);
  };
  return {
    kind: 'js',
    async home(filter) {
      return normalizeListResult(parseJsonResult(await callJs(spider, 'home', [!!filter]), 'home'));
    },
    async homeVod() {
      return normalizeListResult(parseJsonResult(await callJs(spider, 'homeVod', []), 'homeVod'));
    },
    async category(tid, pg, filterObj) {
      const data = parseJsonResult(await callJs(spider, 'category', [tid, String(pg || 1), !!filterObj, filterObj || {}]), 'category');
      return normalizeListResult(data);
    },
    async search(key, pg) {
      let data;
      try {
        data = parseJsonResult(await callJs(spider, 'search', [key, false, String(pg || 1)]), 'search');
      } catch (e) {
        data = parseJsonResult(await callJs(spider, 'search', [key, false]), 'search');
      }
      return normalizeListResult(data);
    },
    async detail(id) {
      let data;
      try {
        data = parseJsonResult(await callJs(spider, 'detail', [id]), 'detail');
      } catch (e) {
        data = parseJsonResult(await callJs(spider, 'detail', [[id]]), 'detail');
      }
      const list = Array.isArray(data.list) ? data.list : [data];
      return { list: list.map(normalizeVod).filter(Boolean) };
    },
    async play(flag, id, vipFlags) {
      let data = parseJsonResult(await callJs(spider, 'play', [flag, id, vipFlags || []]), 'play');
      if (data && data.parse === 1 && data.url) {
        // 需要客户端嗅探解析：桌面端通过本地中继直连，标记为需解析
        data.needParse = true;
      }
      return data;
    }
  };
}

function javaSpider(site, cfg) {
  const cls = str(site.api).replace(/^csp_/i, '');
  const ext = site.ext;
  const invoke = async (method, args) => {
    const raw = await javaBridge.call(cls, method, args, ext);
    return javaBridge.parseResult(raw, method);
  };
  return {
    kind: 'java',
    async home(filter) {
      return normalizeListResult(await invoke('home', [!!filter]));
    },
    async homeVod() {
      return normalizeListResult(await invoke('homeVod', []));
    },
    async category(tid, pg, filterObj) {
      return normalizeListResult(await invoke('category', [tid, String(pg || 1), !!filterObj, filterObj || {}]));
    },
    async search(key, pg) {
      return normalizeListResult(await invoke('search', [key, false, String(pg || 1)]));
    },
    async detail(id) {
      const data = await invoke('detail', [[id]]);
      const list = Array.isArray(data.list) ? data.list : [data];
      return { list: list.map(normalizeVod).filter(Boolean) };
    },
    async play(flag, id, vipFlags) {
      const data = await invoke('play', [flag, id, vipFlags || []]);
      if (data && data.playUrl && data.url) data.url = data.playUrl + data.url;
      return data;
    }
  };
}

function dexSpider(site) {
  const hasJava = javaBridge.isAvailable();
  const msg = hasJava
    ? '站点「' + site.name + '」的爬虫类 ' + site.api + ' 未包含在内置 Java 爬虫中。'
    : '未检测到 Java 环境，无法运行 jar 爬虫。请安装 JRE 8+ 或设置 JAVA_HOME。';
  const fail = () => { throw new Error(msg); };
  return {
    kind: 'dex',
    unsupported: true,
    message: msg,
    home: fail, homeVod: fail, category: fail, search: fail, detail: fail, play: fail
  };
}

const spiderCache = new Map();

async function createSpider(site, cfg) {
  const type = Number(site.type);
  const api = str(site.api);
  if (type === 3) {
    if (/\.js(\?|$)/i.test(api)) return await jsSpider(site, cfg);
    if (/^csp_/i.test(api)) return javaBridge.isAvailable() ? javaSpider(site, cfg) : dexSpider(site);
    if (/^https?:\/\//i.test(api)) return dexSpider(site);
    return await jsSpider(site, cfg);
  }
  if ([0, 1, 4].includes(type) && /^https?:\/\//i.test(api)) return cmsSpider(site);
  if (/^https?:\/\//i.test(api)) return cmsSpider(site);
  return dexSpider(site);
}

function spiderCacheKey(site) {
  return [site.key, site.type, site.api, typeof site.ext === 'string' ? site.ext : JSON.stringify(site.ext || ''), site.jar || ''].join('|');
}

async function getSpider(site, cfg) {
  if (!site) throw new Error('站点不存在');
  const key = spiderCacheKey(site);
  if (spiderCache.has(key)) return spiderCache.get(key);
  const pending = createSpider(site, cfg);
  spiderCache.set(key, pending);
  try {
    const sp = await pending;
    if (sp && sp.unsupported) spiderCache.delete(key);
    return sp;
  } catch (e) {
    spiderCache.delete(key);
    throw e;
  }
}

function clearSpiderCache() {
  spiderCache.clear();
}

module.exports = {
  UA,
  httpClient,
  getSpider,
  clearSpiderCache,
  normalizeVod,
  normalizeListResult,
  parsePlayGroups,
  parseEpisode,
  dexSpider
};
