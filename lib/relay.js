'use strict';

const http = require('http');
const { Readable } = require('stream');
const crypto = require('crypto');
const { UA } = require('./spider');

let server = null;
let token = '';

function b64urlEncode(text) {
  return Buffer.from(text, 'utf8').toString('base64url');
}

function b64urlDecode(s) {
  return Buffer.from(s || '', 'base64url').toString('utf8');
}

function isPlaylist(contentType, url) {
  return /mpegurl|m3u8/i.test(contentType || '') || /\.m3u8(\?|$)/i.test(url || '');
}

function rewritePlaylist(text, base, headers) {
  const lines = text.split(/\r?\n/);
  const out = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) {
      return line
        .replace(/(URI=")([^"]+)(")/gi, (m, a, uri, c) => a + buildRelayUrl(new URL(uri, base).href, headers) + c)
        .replace(/((?:^|[\s,]))([^,\s]+\.key(?:\?[^,\s]*)?)/gi, (m, pre, uri) => pre + buildRelayUrl(new URL(uri, base).href, headers));
    }
    try {
      return buildRelayUrl(new URL(trimmed, base).href, headers);
    } catch (e) {
      return line;
    }
  });
  return out.join('\n');
}

function buildRelayUrl(url, headers) {
  const h = b64urlEncode(JSON.stringify(headers || {}));
  const u = b64urlEncode(url);
  return `http://127.0.0.1:${server ? server.address().port : 0}/r?u=${u}&h=${h}&t=${token}`;
}

async function handler(req, res) {
  try {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    if (parsed.pathname !== '/r') {
      res.writeHead(404); res.end('Not Found'); return;
    }
    if (parsed.searchParams.get('t') !== token) {
      res.writeHead(403); res.end('Forbidden'); return;
    }
    const target = b64urlDecode(parsed.searchParams.get('u'));
    if (!/^https?:\/\//i.test(target)) {
      res.writeHead(400); res.end('Bad URL'); return;
    }
    let headers = {};
    try { headers = JSON.parse(b64urlDecode(parsed.searchParams.get('h') || '')) || {}; } catch (e) {}
    const requestHeaders = Object.assign({ 'User-Agent': UA }, headers);
    if (req.headers.range && !requestHeaders.Range && !requestHeaders.range) requestHeaders.Range = req.headers.range;
    // 删除 hop-by-hop 头
    ['host', 'connection', 'content-length', 'transfer-encoding'].forEach((k) => {
      Object.keys(requestHeaders).forEach((key) => { if (key.toLowerCase() === k) delete requestHeaders[key]; });
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    let upstream;
    try {
      upstream = await fetch(target, {
        method: 'GET',
        headers: requestHeaders,
        redirect: 'follow',
        signal: controller.signal
      });
    } catch (e) {
      clearTimeout(timer);
      res.writeHead(502); res.end('Upstream error: ' + e.message); return;
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const ctLower = contentType.toLowerCase();
    const likelyPlaylist = isPlaylist(contentType, target);
    const isMedia = /^(image|video|audio)\//.test(ctLower);
    const isText = /^text\/|json|xml|javascript|mpegurl/.test(ctLower);
    const hasMediaExt = /\.(m3u8|mp4|mkv|avi|flv|webm|ts|m4s|mp3|aac|m4a|ogg|wav|jpg|jpeg|png|webp|gif|bmp|svg|avif|ico)(\?|$)/i.test(target);
    let text = '';
    if (likelyPlaylist) {
      text = await upstream.text();
      clearTimeout(timer);
      // 有些 CDN 鉴权失败时会返回 403 HTML 页面（URL 仍以 .m3u8 结尾），不要把错误页当播放列表改写
      if (!/^\s*#EXTM3U/i.test(text)) {
        res.writeHead(upstream.status || 200, {
          'Content-Type': contentType,
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-cache'
        });
        res.end(text);
        return;
      }
      const body = rewritePlaylist(text, upstream.url || target, requestHeaders);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-cache'
      });
      res.end(body);
      return;
    }

    // 无后缀 / 错误 Content-Type 的 m3u8：仅对文本类响应按内容特征识别，避免破坏 webp 等二进制图片
    if (!isMedia && !hasMediaExt && /\/|\?/.test(target) && (isText || ctLower === 'application/octet-stream')) {
      text = await upstream.text();
      clearTimeout(timer);
      if (/^\s*#EXTM3U/i.test(text)) {
        const body = rewritePlaylist(text, upstream.url || target, requestHeaders);
        res.writeHead(200, {
          'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-cache'
        });
        res.end(body);
        return;
      }
      res.writeHead(upstream.status || 200, {
        'Content-Type': contentType,
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-cache'
      });
      res.end(text);
      return;
    }

    clearTimeout(timer);
    const responseHeaders = {
      'Content-Type': contentType,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache'
    };
    const len = upstream.headers.get('content-length');
    const encoding = upstream.headers.get('content-encoding');
    if (len && !encoding) responseHeaders['Content-Length'] = len;
    const cr = upstream.headers.get('content-range');
    if (cr) responseHeaders['Content-Range'] = cr;
    const ar = upstream.headers.get('accept-ranges');
    if (ar) responseHeaders['Accept-Ranges'] = ar;
    res.writeHead(upstream.status || 200, responseHeaders);
    if (upstream.body) {
      Readable.fromWeb(upstream.body).pipe(res);
    } else {
      res.end();
    }
  } catch (e) {
    try { res.writeHead(500); res.end(String(e && e.message || e)); } catch (err) {}
  }
}

function start() {
  if (server) return Promise.resolve({ port: server.address().port, token, base: `http://127.0.0.1:${server.address().port}` });
  token = crypto.randomBytes(16).toString('hex');
  return new Promise((resolve, reject) => {
    server = http.createServer(handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({ port: server.address().port, token, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function stop() {
  if (server) { try { server.close(); } catch (e) {} server = null; }
}

module.exports = { start, stop, buildRelayUrl, b64urlEncode, b64urlDecode };
