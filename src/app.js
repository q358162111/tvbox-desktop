'use strict';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const state = {
  config: null,
  meta: null,
  view: 'home',
  siteKey: null,
  classId: '',
  filters: {},
  filterObj: {},
  page: 1,
  pagecount: 1,
  searchMode: false,
  searchKey: '',
  searchSeq: 0,
  searchId: null,
  searchItems: [],
  searchDone: 0,
  searchTotal: 0,
  vodLoadSeq: 0,
  liveGroups: [],
  liveGroup: null,
  currentChannel: null,
  epgDay: 0,
  currentVod: null,
  currentSite: null,
  playingLine: 0,
  relay: null,
  hls: null,
  toastTimer: null
};

function apiError(e) {
  return e && e.message ? e.message : String(e);
}

function showLoading(text) {
  $('#loadingText').textContent = text || '加载中…';
  $('#loading').classList.add('show');
}

function hideLoading() {
  $('#loading').classList.remove('show');
}

function toast(msg, type) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast show' + (type === 'error' ? ' error' : '');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => { el.className = 'toast'; }, 2600);
}

function b64url(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function parsePic(input) {
  let url = String(input || '').trim();
  const headers = {};
  if (!url) return { url: '', headers };
  if (url.startsWith('//')) url = 'https:' + url;
  const at = url.search(/@(Referer|User-Agent|Cookie|Origin)=/i);
  if (at > 0) {
    const suffix = url.slice(at + 1);
    url = url.slice(0, at);
    suffix.split('@').forEach((part) => {
      const eq = part.indexOf('=');
      if (eq <= 0) return;
      const k = part.slice(0, eq).trim();
      const v = part.slice(eq + 1).trim();
      if (/^(Referer|User-Agent|Cookie|Origin)$/i.test(k) && v) headers[k] = v;
    });
  }
  return { url, headers };
}

function siteBaseUrl(siteKey) {
  const cfg = state.config;
  if (!cfg || !siteKey) return '';
  const site = (cfg.sites || []).find((s) => s.key === siteKey);
  if (!site) return '';
  if (/^https?:\/\//i.test(site.api || '')) {
    try { return new URL(site.api).origin + '/'; } catch (e) {}
  }
  let ext = site.ext;
  if (typeof ext === 'string') { try { ext = JSON.parse(ext); } catch (e) { ext = null; } }
  if (ext && typeof ext === 'object') {
    const host = ext.host || ext.url || ext.site || '';
    if (/^https?:\/\//i.test(host)) { try { return new URL(host).origin + '/'; } catch (e) {} }
  }
  return '';
}

function imgUrl(pic, siteKey) {
  const parsed = parsePic(pic);
  let url = parsed.url;
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) {
    if (/^\//.test(url)) {
      const base = siteBaseUrl(siteKey || state.siteKey);
      if (base) url = base.replace(/\/$/, '') + url;
    }
    if (!/^https?:\/\//i.test(url)) return url;
  }
  if (!state.relay || !state.relay.token) return url;
  let origin = '';
  try { origin = new URL(url).origin + '/'; } catch (e) {}
  const headers = Object.assign({ 'User-Agent': UA, Referer: origin }, parsed.headers);
  const h = b64url(JSON.stringify(headers));
  const u = b64url(url);
  return `http://127.0.0.1:${state.relay.port}/r?u=${u}&h=${h}&t=${state.relay.token}`;
}

function imgFallback(img, original) {
  img.onerror = null;
  let clean = parsePic(original).url;
  if (clean && /^\//.test(clean)) {
    const base = siteBaseUrl((img.dataset && img.dataset.site) || '');
    if (base) clean = base.replace(/\/$/, '') + clean;
  }
  if (clean && img.src.indexOf(clean) < 0 && /^https?:\/\//i.test(clean)) {
    img.src = clean;
    img.onerror = function () { img.style.opacity = '.2'; img.removeAttribute('src'); };
  } else {
    img.style.opacity = '.2';
    img.removeAttribute('src');
  }
}

function mediaUrl(url, extraHeaders) {
  if (!url || !/^https?:\/\//i.test(url)) return url || '';
  if (/^https?:\/\/(127\.0\.0\.1|localhost)/i.test(url)) return url;
  if (!state.relay || !state.relay.token) return url;
  const headers = Object.assign({ 'User-Agent': UA }, extraHeaders || {});
  return `http://127.0.0.1:${state.relay.port}/r?u=${b64url(url)}&h=${b64url(JSON.stringify(headers))}&t=${state.relay.token}`;
}

function switchView(name) {
  state.view = name;
  closeSourceDrawer();
  $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
  $('#content').scrollTop = 0;
  if (name === 'vod' && state.config && !state.currentVod && !state.searchMode) renderVodPage();
  if (name === 'live' && state.config && !state.liveGroups.length) loadLive();
  if (name === 'settings') renderSettings();
}

function renderHome() {
  const cfg = state.config;
  const status = $('#configStatus');
  if (cfg) {
    status.textContent = `${cfg.sites.length} 个站点 · ${state.meta ? '已加载配置' : ''}`;
    $('#siteCount').textContent = cfg.sites.length + ' 个站点';
    $('#homeSitesTitle').style.display = '';
    $('#homeTips').style.display = 'none';
    $('#homeSites').innerHTML = cfg.sites.map((s) =>
      `<button class="site-chip" tabindex="0" data-key="${escapeAttr(s.key)}">${escapeHtml(s.name)}</button>`
    ).join('');
    $$('#homeSites .site-chip').forEach((b) => b.onclick = () => {
      state.siteKey = b.dataset.key;
      state.searchMode = false;
      state.classId = '';
      switchView('vod');
      loadVodHome();
    });
  } else {
    status.textContent = '未加载配置';
    $('#siteCount').textContent = '0 个站点';
    $('#homeSites').innerHTML = '';
    $('#homeSitesTitle').style.display = 'none';
    $('#homeTips').style.display = '';
  }
}

function escapeHtml(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function escapeAttr(s) { return escapeHtml(s); }

function renderSettings() {
  const meta = state.meta;
  $('#configMeta').textContent = meta
    ? `当前配置来源：${meta.source || '未知'} · 导入时间：${new Date(meta.importedAt).toLocaleString()} · 站点 ${state.config ? state.config.sites.length : 0} 个`
    : '尚未导入配置。';
  if (state.config) $('#configText').value = '';
}

async function importConfig(fn, label) {
  showLoading('正在导入配置…');
  try {
    const result = await fn();
    if (!result) { hideLoading(); return; }
    await applyConfig(result, label);
    toast('配置导入成功');
  } catch (e) {
    toast('导入失败：' + apiError(e), 'error');
  } finally {
    hideLoading();
  }
}

async function applyConfig(result, fallbackSource) {
  state.config = result.config;
  state.meta = result.meta || { source: fallbackSource || '', importedAt: new Date().toISOString() };
  state.siteKey = state.config.sites.length ? state.config.sites[0].key : null;
  state.classId = '';
  state.page = 1;
  state.searchMode = false;
  state.liveGroups = [];
  state.currentChannel = null;
  renderHome();
  renderSiteChips();
  if (state.siteKey) loadVodHome();
}

function renderSiteChips() {
  const cfg = state.config;
  if (!cfg) {
    $('#siteChips').innerHTML = '';
    $('#currentSiteName').textContent = '未导入配置';
    $('#sourceCount').textContent = '';
    return;
  }
  const current = cfg.sites.find((s) => s.key === state.siteKey);
  $('#currentSiteName').textContent = current ? current.name : '请选择站点';
  $('#sourceCount').textContent = cfg.sites.length + ' 个源';
  $('#siteChips').innerHTML = cfg.sites.map((s) => {
    const typeName = Number(s.type) === 3 ? '爬虫' : (Number(s.type) === 0 ? 'XML' : 'CMS');
    return `<button class="source-item ${s.key === state.siteKey ? 'active' : ''}" tabindex="0" data-key="${escapeAttr(s.key)}">
      <span class="dot"></span>
      <span class="txt"><span class="nm">${escapeHtml(s.name)}</span><span class="ty">${typeName} · ${escapeHtml(s.key)}</span></span>
    </button>`;
  }).join('');
  $$('#siteChips .source-item').forEach((b) => b.onclick = () => {
    state.siteKey = b.dataset.key;
    state.classId = '';
    state.page = 1;
    state.searchMode = false;
    renderSiteChips();
    closeSourceDrawer();
    loadVodHome();
  });
}

function openSourceDrawer() { $('#sourceDrawer').classList.add('open'); }
function closeSourceDrawer() { $('#sourceDrawer').classList.remove('open'); }

function renderFilterBar() {
  const rawGroups = (state.filters && state.classId && state.filters[state.classId]) || [];
  const groups = (Array.isArray(rawGroups) ? rawGroups : []).map((g, gi) => {
    if (!g || typeof g !== 'object') return null;
    const rawKey = g.key !== undefined && g.key !== null ? String(g.key) : '';
    const name = String(g.name || g.title || rawKey || '筛选');
    const key = rawKey || name || ('g' + gi);
    const rawVals = Array.isArray(g.value) ? g.value : (Array.isArray(g.values) ? g.values : []);
    let values = rawVals.map((v) => {
      if (v && typeof v === 'object') {
        const val = v.v !== undefined && v.v !== null ? v.v : (v.value !== undefined && v.value !== null ? v.value : v.n);
        const label = v.n !== undefined && v.n !== null ? v.n : (v.name !== undefined && v.name !== null ? v.name : val);
        return { n: String(label === undefined || label === null ? '' : label), v: String(val === undefined || val === null ? '' : val) };
      }
      const s = String(v === undefined || v === null ? '' : v);
      return { n: s, v: s };
    }).filter((v) => v.n !== '');
    if (!values.length) return null;
    if (!values.some((v) => v.v === '')) values = [{ n: '全部', v: '' }].concat(values);
    return { key, name, values };
  }).filter(Boolean);
  if (state.searchMode || !groups.length) {
    $('#filterBar').style.display = 'none';
    $('#filterChips').innerHTML = '';
    return;
  }
  $('#filterBar').style.display = '';
  $('#filterChips').innerHTML = groups.map((g) => {
    const active = state.filterObj[g.key];
    const activeVal = active === undefined || active === null ? '' : String(active);
    const chips = g.values.map((v) =>
      `<button class="chip ${activeVal === v.v ? 'active' : ''}" tabindex="0" data-k="${escapeAttr(g.key)}" data-v="${escapeAttr(v.v)}">${escapeHtml(v.n)}</button>`
    ).join('');
    return `<div class="filter-group">
      <span class="filter-label" title="${escapeAttr(g.name)}">${escapeHtml(g.name)}</span>
      <div class="filter-values">${chips}</div>
    </div>`;
  }).join('');
  $$('#filterChips .chip').forEach((b) => b.onclick = () => {
    if (b.dataset.v === '') delete state.filterObj[b.dataset.k];
    else state.filterObj[b.dataset.k] = b.dataset.v;
    state.page = 1;
    renderFilterBar();
    loadCategory();
  });
}

function renderClassChips(result) {
  const classes = result && result.classes && result.classes.length ? result.classes : [{ type_id: '', type_name: '全部' }];
  state.filters = result && result.filters && typeof result.filters === 'object' ? result.filters : {};
  $('#classChips').innerHTML = classes.map((c) =>
    `<button class="class-item ${c.type_id === state.classId ? 'active' : ''}" tabindex="0" data-id="${escapeAttr(c.type_id)}"><span class="bar"></span><span>${escapeHtml(c.type_name)}</span></button>`
  ).join('');
  $$('#classChips .class-item').forEach((b) => b.onclick = () => {
    if (state.classId === b.dataset.id) return;
    state.classId = b.dataset.id;
    state.page = 1;
    state.filterObj = {};
    $$('#classChips .class-item').forEach((x) => x.classList.toggle('active', x === b));
    renderFilterBar();
    loadCategory();
  });
  renderFilterBar();
}

function vodCardHtml(v) {
  const siteKey = v.siteKey || state.siteKey;
  return `
    <div class="vod-card" tabindex="0" data-id="${escapeAttr(v.vod_id)}" data-site="${escapeAttr(siteKey)}">
      <img class="poster" src="${escapeAttr(imgUrl(v.vod_pic, siteKey))}" alt="" loading="lazy" data-origin="${escapeAttr(v.vod_pic)}" data-site="${escapeAttr(siteKey)}" />
      <span class="poster-ph">${escapeHtml((v.vod_name || '?').slice(0, 2))}</span>
      ${v.vod_remarks ? `<span class="remarks">${escapeHtml(v.vod_remarks)}</span>` : ''}
      <div class="title">${escapeHtml(v.vod_name)}</div>
      ${v.siteName ? `<div class="site-tag">${escapeHtml(v.siteName)}</div>` : ''}
    </div>
  `;
}

function bindVodCards(container) {
  container.querySelectorAll('.poster').forEach((img) => {
    img.onerror = () => imgFallback(img, img.dataset.origin);
  });
  container.querySelectorAll('.vod-card').forEach((card) => {
    card.onclick = () => openDetail(card.dataset.site, card.dataset.id);
    card.onkeydown = (e) => { if (e.key === 'Enter') openDetail(card.dataset.site, card.dataset.id); };
  });
}

function renderVodGrid(data) {
  const grid = $('#vodGrid');
  const list = data && data.list ? data.list : [];
  $('#vodEmpty').style.display = list.length ? 'none' : '';
  grid.innerHTML = list.map(vodCardHtml).join('');
  bindVodCards(grid);
  if (data) {
    state.pagecount = data.pagecount || 1;
    $('#vodPage').textContent = `${state.page} / ${state.pagecount}`;
    $('#vodListTitle').textContent = state.searchMode ? `“${state.searchKey}” 的搜索结果` : '推荐';
  }
}

function renderVodPage() {
  renderSiteChips();
  if (!state.config || !state.config.sites.length) {
    $('#vodGrid').innerHTML = '<div class="empty">请先在设置中导入配置</div>';
    return;
  }
  loadVodHome();
}

async function loadVodHome() {
  if (!state.siteKey) return;
  const seq = ++state.vodLoadSeq;
  const siteKey = state.siteKey;
  showLoading('加载站点内容…');
  try {
    const data = await window.tvbox.vod.home(siteKey);
    // 搜索开始或切站后，丢弃过期的主页响应，避免覆盖搜索结果
    if (seq !== state.vodLoadSeq || state.searchMode || state.siteKey !== siteKey) return;
    renderClassChips(data);
    if (data.list && data.list.length) {
      renderVodGrid(data);
      return;
    }
    const classes = (data.classes || []).filter((c) => c.type_id);
    if (classes.length) {
      state.classId = classes[0].type_id;
      state.page = 1;
      state.filterObj = {};
      $$('#classChips .class-item').forEach((b) => b.classList.toggle('active', b.dataset.id === state.classId));
      renderFilterBar();
      await loadCategory();
    } else {
      renderVodGrid(data);
    }
  } catch (e) {
    if (seq !== state.vodLoadSeq || state.searchMode || state.siteKey !== siteKey) return;
    toast('加载失败：' + apiError(e), 'error');
    renderVodGrid({ list: [] });
  } finally {
    if (seq === state.vodLoadSeq && !state.searchMode) hideLoading();
  }
}

async function loadCategory() {
  if (!state.siteKey) return;
  const seq = ++state.vodLoadSeq;
  const siteKey = state.siteKey;
  const classId = state.classId;
  showLoading('加载分类…');
  try {
    const data = await window.tvbox.vod.category(siteKey, classId, state.page, state.filterObj);
    if (seq !== state.vodLoadSeq || state.searchMode || state.siteKey !== siteKey || state.classId !== classId) return;
    renderVodGrid(data);
  } catch (e) {
    if (seq !== state.vodLoadSeq || state.searchMode || state.siteKey !== siteKey) return;
    toast('加载失败：' + apiError(e), 'error');
  } finally {
    if (seq === state.vodLoadSeq && !state.searchMode) hideLoading();
  }
}

function appendSearchCards(list) {
  if (!list || !list.length) return;
  const grid = $('#vodGrid');
  const wrap = document.createElement('div');
  wrap.innerHTML = list.map(vodCardHtml).join('');
  bindVodCards(wrap);
  Array.from(wrap.children).forEach((el) => grid.appendChild(el));
  $('#vodEmpty').style.display = 'none';
  state.searchItems = state.searchItems.concat(list);
}

function updateSearchTitle() {
  if (!state.searchMode) return;
  const n = state.searchItems.length;
  if (state.searchDone < state.searchTotal) {
    $('#vodListTitle').textContent = `“${state.searchKey}” 搜索中 ${state.searchDone}/${state.searchTotal} · 已找到 ${n} 条`;
  } else {
    $('#vodListTitle').textContent = `“${state.searchKey}” 共找到 ${n} 条（${state.searchTotal} 个站点）`;
  }
}

function onSearchProgress(payload) {
  if (!payload || !state.searchId || payload.searchId !== state.searchId) return;
  if (payload.siteKey && state.searchSeenSites.has(payload.siteKey)) return;
  if (payload.siteKey) state.searchSeenSites.add(payload.siteKey);
  state.searchDone = payload.finished || state.searchDone;
  state.searchTotal = payload.total || state.searchTotal;
  if (payload.list && payload.list.length) {
    appendSearchCards(payload.list);
    // 参考安卓版：首个站点有结果就撤掉遮罩，边搜边显示
    if (!$('#detailOverlay').classList.contains('show')) hideLoading();
  }
  updateSearchTitle();
  if (payload.done) {
    if (state.searchItems.length) $('#vodEmpty').style.display = 'none';
    else $('#vodEmpty').style.display = '';
    updateSearchTitle();
    if (!$('#detailOverlay').classList.contains('show')) hideLoading();
  }
}

async function doSearch(key) {
  if (!key || !key.trim()) return;
  const searchKey = key.trim();
  state.searchMode = true;
  state.searchKey = searchKey;
  state.classId = '';
  state.searchSeq += 1;
  const searchId = String(state.searchSeq);
  state.searchId = searchId;
  state.searchItems = [];
  state.searchDone = 0;
  state.searchTotal = 0;
  state.searchSeenSites = new Set();
  state.vodLoadSeq += 1;
  switchView('vod');
  $('#filterBar').style.display = 'none';
  $('#classChips').innerHTML = '<button class="class-item active"><span class="bar"></span><span>全部站点</span></button>';
  $('#vodGrid').innerHTML = '';
  $('#vodEmpty').style.display = 'none';
  $('#vodPage').textContent = '1 / 1';
  $('#vodListTitle').textContent = `“${searchKey}” 搜索中…`;
  showLoading('搜索中…');
  try {
    const data = await window.tvbox.vod.search('__all__', searchKey, 1, searchId);
    if (state.searchId !== searchId) return;
    // 等进度事件入队后再兜底补齐（防止极少数事件丢失或乱序）
    setTimeout(() => {
      if (state.searchId !== searchId) return;
      const groups = (data && data.groups) || [];
      groups.forEach((g) => {
        if (!g || !g.siteKey || state.searchSeenSites.has(g.siteKey)) return;
        state.searchSeenSites.add(g.siteKey);
        appendSearchCards(g.list || []);
      });
      if (groups.length) state.searchTotal = groups.length;
      if (!state.searchTotal) state.searchTotal = state.searchDone;
      state.searchDone = state.searchTotal;
      updateSearchTitle();
      $('#vodEmpty').style.display = state.searchItems.length ? 'none' : '';
      if (!$('#detailOverlay').classList.contains('show')) hideLoading();
    }, 80);
  } catch (e) {
    if (state.searchId === searchId) {
      toast('搜索失败：' + apiError(e), 'error');
      $('#vodEmpty').style.display = '';
      if (!$('#detailOverlay').classList.contains('show')) hideLoading();
    }
  }
}

async function openDetail(siteKey, id) {
  if (!siteKey || !id) return;
  showLoading('加载详情…');
  try {
    const data = await window.tvbox.vod.detail(siteKey, id);
    const vod = data.list && data.list[0];
    if (!vod) throw new Error('未获取到详情');
    state.currentVod = vod;
    state.currentSite = siteKey;
    $('#detailPoster').dataset.site = siteKey;
    $('#detailPoster').src = imgUrl(vod.vod_pic, siteKey);
    $('#detailPoster').onerror = () => imgFallback($('#detailPoster'), vod.vod_pic);
    $('#detailName').textContent = vod.vod_name;
    const meta = [vod.type_name, vod.vod_year, vod.vod_area, vod.vod_actor, vod.vod_director].filter(Boolean).join(' · ');
    $('#detailMeta').textContent = meta;
    $('#detailContent').textContent = vod.vod_content || '暂无简介';
    renderEpisodes(vod);
    $('#detailOverlay').classList.add('show');
  } catch (e) {
    toast('详情加载失败：' + apiError(e), 'error');
  } finally {
    hideLoading();
  }
}

function renderEpisodes(vod) {
  const groups = vod.playGroups || [];
  if (!groups.length) {
    $('#episodeArea').innerHTML = '<div class="muted">暂无播放线路</div>';
    return;
  }
  $('#episodeArea').innerHTML = groups.map((g, gi) => `
    <div class="line-block">
      <h3>${escapeHtml(g.flag)}</h3>
      <div class="episode-grid">
        ${g.episodes.map((ep, ei) => `<button class="episode" tabindex="0" data-g="${gi}" data-e="${ei}" title="${escapeAttr(ep.url)}">${escapeHtml(ep.name)}</button>`).join('')}
      </div>
    </div>
  `).join('');
  $$('#episodeArea .episode').forEach((b) => {
    const play = () => {
      const g = groups[Number(b.dataset.g)];
      const ep = g.episodes[Number(b.dataset.e)];
      $$('#episodeArea .episode').forEach((x) => x.classList.remove('playing'));
      b.classList.add('playing');
      playVideo(ep.url, vod.vod_name + ' · ' + ep.name, { flag: g.flag, siteKey: state.currentSite, id: ep.url });
    };
    b.onclick = play;
    b.onkeydown = (e) => { if (e.key === 'Enter') play(); };
  });
}

async function playVideo(rawUrl, title, ctx) {
  state.playingLine = 0;
  $('#playerTitle').textContent = title || '播放';
  $('#playerStatus').textContent = '正在加载…';
  $('#playerOverlay').classList.add('show');
  const video = $('#video');
  if (state.hls) { state.hls.destroy(); state.hls = null; }
  video.pause();

  let url = rawUrl;
  let headers = {};
  try {
    if (ctx && ctx.siteKey && ctx.flag && ctx.id) {
      const play = await window.tvbox.vod.play(ctx.siteKey, ctx.flag, ctx.id);
      if (play && play.url) url = play.url;
      if (play && play.header) {
        try { headers = typeof play.header === 'string' ? JSON.parse(play.header) : play.header; } catch (e) {}
      }
      if (play && play.parse === 1) $('#playerStatus').textContent = '该资源需要解析，正在尝试直接播放…';
    }
  } catch (e) {
    $('#playerStatus').textContent = '解析接口调用失败，尝试直接播放';
  }

  if (/^rtsp:\/\//i.test(url)) {
    try {
      const rtspStatus = await window.tvbox.sys.rtspStatus();
      if (rtspStatus.available) {
        $('#playerStatus').textContent = '正在连接 rtsp 流…';
        url = await window.tvbox.sys.rtspStart(url);
        headers = {};
      } else {
        toast('未检测到 ffmpeg，无法播放 rtsp 线路', 'error');
        return;
      }
    } catch (e) {
      toast('rtsp 转换失败：' + apiError(e), 'error');
      return;
    }
  }
  if (ctx && ctx.live) headers = Object.assign({ 'User-Agent': 'okhttp/4.9.0' }, headers);
  const finalUrl = mediaUrl(url, headers);
  const isMp4 = /\.(mp4|mkv|avi|flv|webm)(\?|$)/i.test(url);
  const isHls = !isMp4 && (ctx && ctx.live || /\.m3u8(\?|$)/i.test(url) || /mpegurl/i.test(url));
  let failed = false;
  let ready = false;
  let loadTimer = null;
  const clearLoadTimer = () => {
    if (loadTimer) { clearTimeout(loadTimer); loadTimer = null; }
  };
  const markReady = () => {
    if (ready || failed) return;
    ready = true;
    clearLoadTimer();
    $('#playerStatus').textContent = video.paused ? '请点击播放按钮开始播放' : '播放中';
  };
  const onFail = () => {
    clearLoadTimer();
    if (failed) return;
    failed = true;
    $('#playerStatus').textContent = '当前线路播放失败';
    if (ctx && ctx.live && ctx.channel && ctx.channel.urls.length > 1) {
      const nextIdx = ctx.channel.urls.findIndex((u, i) => i > (ctx.line || 0));
      if (nextIdx >= 0) {
        $('#playerStatus').textContent = '切换线路…';
        setTimeout(() => playLiveLine(ctx.channel, nextIdx), 300);
      }
    }
  };
  loadTimer = setTimeout(() => {
    if (!ready) onFail();
  }, ctx && ctx.live ? 20000 : 15000);
  video.onloadeddata = null;
  video.onerror = null;
  video.onplaying = null;
  try {
    if (isHls && window.Hls && window.Hls.isSupported()) {
      state.hls = new window.Hls({ enableWorker: true, lowLatencyMode: false });
      state.hls.loadSource(finalUrl);
      state.hls.attachMedia(video);
      state.hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        video.play().catch(() => {
          if (!ready && !failed) $('#playerStatus').textContent = '请点击播放按钮开始播放';
        });
      });
      // 必须等首个分片真正缓冲完成才算可播，避免只解析到列表但分片 403/无画面却显示“播放中”
      state.hls.on(window.Hls.Events.FRAG_BUFFERED, markReady);
      state.hls.on(window.Hls.Events.ERROR, (_e, data) => {
        if (data.fatal) onFail();
      });
      video.onplaying = markReady;
    } else {
      video.src = finalUrl;
      video.onloadeddata = markReady;
      video.onplaying = markReady;
      video.onerror = onFail;
      await video.play().catch(() => {
        if (!ready && !failed) $('#playerStatus').textContent = '请点击播放按钮开始播放';
      });
    }
  } catch (e) {
    onFail();
  }
}

function playLiveLine(channel, line) {
  if (!channel || !channel.urls[line]) return;
  playVideo(channel.urls[line].url, channel.name, { live: true, channel, line });
}

let liveLoading = false;
async function loadLive() {
  if (liveLoading) return;
  liveLoading = true;
  $('#channelGrid').innerHTML = '<div class="muted" style="padding:20px">正在加载直播源…</div>';
  try {
    const data = await Promise.race([
      window.tvbox.live.channels(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('直播源加载超时')), 25000))
    ]);
    state.liveGroups = data.groups || [];
    state.liveGroup = state.liveGroups.length ? state.liveGroups[0].name : null;
    renderLiveGroups();
    renderChannels();
    if (!state.liveGroups.length) toast('未获取到直播频道，请检查配置中的直播源', 'error');
  } catch (e) {
    $('#channelGrid').innerHTML = `<div class="muted" style="padding:20px">直播加载失败：${escapeHtml(apiError(e))}</div>`;
    toast('直播加载失败：' + apiError(e), 'error');
  } finally {
    liveLoading = false;
  }
}

function renderLiveGroups() {
  $('#liveGroups').innerHTML = state.liveGroups.map((g) =>
    `<button class="chip ${g.name === state.liveGroup ? 'active' : ''}" tabindex="0" data-name="${escapeAttr(g.name)}">${escapeHtml(g.name)} <span style="opacity:.6">(${g.channels.length})</span></button>`
  ).join('');
  $$('#liveGroups .chip').forEach((b) => b.onclick = () => {
    state.liveGroup = b.dataset.name;
    renderLiveGroups();
    renderChannels();
  });
}

async function renderChannels() {
  const group = state.liveGroups.find((g) => g.name === state.liveGroup);
  const channels = group ? group.channels : [];
  $('#channelGrid').innerHTML = channels.map((c, i) => `
    <div class="channel-card" tabindex="0" data-i="${i}">
      <img class="channel-logo" src="" alt="" data-name="${escapeAttr(c.name)}" />
      <div><div class="channel-name">${escapeHtml(c.name)}</div><div class="channel-sub">${c.urls.length} 个线路</div></div>
    </div>
  `).join('');
  $$('#channelGrid .channel-card').forEach((card) => {
    const c = channels[Number(card.dataset.i)];
    const open = () => {
      state.currentChannel = c;
      $$('#channelGrid .channel-card').forEach((x) => x.style.borderColor = '');
      card.style.borderColor = 'var(--accent)';
      $('#epgTitle').textContent = c.name + ' 节目单';
      loadEpg(c.name);
      playLive(c);
    };
    card.onclick = open;
    card.onkeydown = (e) => { if (e.key === 'Enter') open(); };
  });
  $$('#channelGrid .channel-logo').forEach(async (img) => {
    try {
      const logo = await window.tvbox.live.logo(img.dataset.name);
      if (logo) img.src = imgUrl(logo);
      else img.style.visibility = 'hidden';
    } catch (e) { img.style.visibility = 'hidden'; }
  });
}

function playLive(channel) {
  if (!channel || !channel.urls.length) { toast('该频道暂无可用线路', 'error'); return; }
  playLiveLine(channel, 0);
}

async function loadEpg(name) {
  if (!name) return;
  $('#epgList').innerHTML = '<div class="muted">加载节目单…</div>';
  try {
    const list = await window.tvbox.live.epg(name, state.epgDay);
    if (!list.length) { $('#epgList').innerHTML = '<div class="muted">暂无节目数据</div>'; return; }
    const now = Date.now();
    $('#epgList').innerHTML = list.map((p) => {
      const start = p.start ? new Date(p.start).getTime() : 0;
      const isNow = start && start <= now && (!p.end || new Date(p.end).getTime() > now);
      return `<div class="epg-item ${isNow ? 'now' : ''}">
        <div class="t">${escapeHtml(p.start || '')} ${p.end ? '- ' + escapeHtml(p.end) : ''}</div>
        <div class="n">${escapeHtml(p.title)}</div>
      </div>`;
    }).join('');
  } catch (e) {
    $('#epgList').innerHTML = '<div class="muted">节目单加载失败</div>';
  }
}

function closePlayer() {
  if (state.hls) { state.hls.destroy(); state.hls = null; }
  const video = $('#video');
  video.pause();
  video.removeAttribute('src');
  video.load();
  $('#playerOverlay').classList.remove('show');
}

function moveFocus(dir) {
  const items = $$('.view.active [tabindex="0"], .overlay.show [tabindex="0"]').filter((el) => el.offsetParent !== null);
  const cur = document.activeElement;
  if (!items.includes(cur)) { if (items[0]) items[0].focus(); return; }
  const r = cur.getBoundingClientRect();
  let best = null, bestDist = Infinity;
  items.forEach((el) => {
    if (el === cur) return;
    const b = el.getBoundingClientRect();
    const dx = b.left + b.width / 2 - (r.left + r.width / 2);
    const dy = b.top + b.height / 2 - (r.top + r.height / 2);
    let ok = false, dist = 0;
    if (dir === 'ArrowRight') { ok = dx > 5; dist = dx + Math.abs(dy) * 2; }
    if (dir === 'ArrowLeft') { ok = dx < -5; dist = -dx + Math.abs(dy) * 2; }
    if (dir === 'ArrowDown') { ok = dy > 5; dist = dy + Math.abs(dx) * 2; }
    if (dir === 'ArrowUp') { ok = dy < -5; dist = -dy + Math.abs(dx) * 2; }
    if (ok && dist < bestDist) { bestDist = dist; best = el; }
  });
  if (best) best.focus();
}

function bindEvents() {
  $$('.nav-item').forEach((b) => b.onclick = () => switchView(b.dataset.view));
  $('#brandHome').onclick = () => switchView('home');
  $('#heroImport').onclick = () => switchView('settings');
  $('#heroVod').onclick = () => switchView('vod');
  $$('.quick-card').forEach((b) => b.onclick = () => {
    const a = b.dataset.action;
    if (a === 'import') switchView('settings');
    else if (a === 'vod') switchView('vod');
    else if (a === 'live') switchView('live');
    else switchView('settings');
  });

  $('#sourceSwitchBtn').onclick = () => {
    const drawer = $('#sourceDrawer');
    drawer.classList.contains('open') ? closeSourceDrawer() : openSourceDrawer();
  };
  $('#sourceDrawerClose').onclick = closeSourceDrawer;

  $('#winMin').onclick = () => window.tvbox.sys.window('minimize');
  $('#winMax').onclick = () => window.tvbox.sys.window('maximize');
  $('#winClose').onclick = () => window.tvbox.sys.window('close');

  $('#globalSearch').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doSearch($('#globalSearch').value);
  });

  $('#vodPrev').onclick = () => { if (state.page > 1) { state.page--; loadCategory(); } };
  $('#vodNext').onclick = () => { if (state.page < state.pagecount) { state.page++; loadCategory(); } };

  $('#detailClose').onclick = () => { $('#detailOverlay').classList.remove('show'); state.currentVod = null; };
  $('#playerClose').onclick = closePlayer;
  $('#playerOpenExternal').onclick = () => {
    const src = $('#video').src;
    if (src) window.tvbox.sys.openExternal(src);
  };
  $('#playerLines').onclick = () => {
    if (state.currentVod && $('#detailOverlay').classList.contains('show')) {
      $('#playerOverlay').classList.remove('show');
      toast('请在详情中选择其它线路');
    } else toast('暂无其它线路');
  };

  $('#importUrlBtn').onclick = () => {
    const url = $('#configUrl').value.trim();
    if (!url) return toast('请输入配置地址', 'error');
    importConfig(() => window.tvbox.config.importUrl(url), url);
  };
  $('#importFileBtn').onclick = () => importConfig(() => window.tvbox.config.importFile(), '本地文件');
  $('#importPasteBtn').onclick = () => {
    const text = $('#configText').value.trim();
    if (!text) return toast('请粘贴配置 JSON', 'error');
    importConfig(() => window.tvbox.config.paste(text), '手动粘贴');
  };
  $('#importDemoBtn').onclick = async () => {
    const demo = {
      spider: '',
      wallpaper: '',
      sites: [
        { key: 'demo', name: '演示站点', type: 1, api: 'https://example.com/api.php/vod/', searchable: 1, filterable: 1 }
      ],
      lives: [
        { name: '演示直播', type: 0, url: '', epg: '' }
      ]
    };
    await importConfig(() => window.tvbox.config.paste(JSON.stringify(demo, null, 2)), '演示配置');
    toast('演示配置已载入，请导入真实配置以使用');
  };
  $('#clearCacheBtn').onclick = async () => {
    try { await window.tvbox.sys.clearCache(); toast('缓存已清理'); } catch (e) { toast('清理失败：' + apiError(e), 'error'); }
  };

  $$('.epg-days button').forEach((b) => b.onclick = () => {
    $$('.epg-days button').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    state.epgDay = Number(b.dataset.day);
    if (state.currentChannel) loadEpg(state.currentChannel.name);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if ($('#playerOverlay').classList.contains('show')) closePlayer();
      else if ($('#detailOverlay').classList.contains('show')) $('#detailOverlay').classList.remove('show');
      else if ($('#sourceDrawer').classList.contains('open')) closeSourceDrawer();
      return;
    }
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      const tag = document.activeElement && document.activeElement.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      e.preventDefault();
      moveFocus(e.key);
    }
  });
}

async function init() {
  bindEvents();
  if (window.tvbox.on) window.tvbox.on('vod:search-progress', onSearchProgress);
  try {
    state.relay = await window.tvbox.relay.info();
  } catch (e) { state.relay = null; }
  try {
    const version = await window.tvbox.sys.version();
    $('#version').textContent = 'v' + version;
    $('#aboutVersion').textContent = 'TVBox 桌面版 v' + version;
  } catch (e) {}
  try {
    const java = await window.tvbox.sys.javaStatus();
    $('#aboutVersion').textContent += java.available ? ' · Java 爬虫已就绪' : ' · 未检测到 Java，jar 爬虫不可用';
  } catch (e) {}
  try {
    const rtsp = await window.tvbox.sys.rtspStatus();
    $('#aboutVersion').textContent += rtsp.available ? ' · rtsp 播放已就绪' : ' · 未检测到 ffmpeg，rtsp 不可播';
  } catch (e) {}
  try {
    const data = await window.tvbox.config.get();
    if (data && data.config) {
      state.config = data.config;
      state.meta = data.meta;
      state.siteKey = state.config.sites.length ? state.config.sites[0].key : null;
    }
  } catch (e) {}
  renderHome();
  renderSiteChips();
}

document.addEventListener('DOMContentLoaded', init);
