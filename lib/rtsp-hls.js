'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');

let ffmpegPath = undefined;
let ffprobePath = undefined;
let server = null;
let token = '';
const sessions = new Map();

function findFfmpeg() {
  if (ffmpegPath !== undefined) return ffmpegPath;
  const candidates = [];
  if (process.env.FFMPEG_PATH) candidates.push(process.env.FFMPEG_PATH);
  try {
    const w = spawnSync('where.exe', ['ffmpeg.exe'], { windowsHide: true, encoding: 'utf8' });
    if (w && w.status === 0 && w.stdout) {
      w.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).forEach((p) => candidates.push(p));
    }
  } catch (e) {}
  // 扫描各盘符一级目录及其 bin 子目录（覆盖常见下载目录）
  for (const drive of ['C:', 'D:', 'E:', 'F:', 'G:', 'H:']) {
    try {
      const entries = fs.readdirSync(drive + '\\', { withFileTypes: true });
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        const base = drive + '\\' + e.name;
        candidates.push(base + '\\ffmpeg.exe');
        candidates.push(base + '\\bin\\ffmpeg.exe');
        try {
          const nested = fs.readdirSync(base, { withFileTypes: true });
          for (const n of nested) {
            if (!n.isDirectory()) continue;
            candidates.push(base + '\\' + n.name + '\\ffmpeg.exe');
            candidates.push(base + '\\' + n.name + '\\bin\\ffmpeg.exe');
            candidates.push(base + '\\' + n.name + '\\' + n.name + '\\bin\\ffmpeg.exe');
          }
        } catch (err) {}
      }
    } catch (err) {}
  }
  candidates.push('ffmpeg');
  for (const c of candidates) {
    if (!c) continue;
    try {
      const r = spawnSync(c, ['-version'], { windowsHide: true, encoding: 'utf8' });
      if (r && r.status === 0) { ffmpegPath = c; return c; }
    } catch (e) {}
  }
  ffmpegPath = null;
  return null;
}

function findFfprobe() {
  if (ffprobePath !== undefined) return ffprobePath;
  const candidates = [];
  if (process.env.FFPROBE_PATH) candidates.push(process.env.FFPROBE_PATH);
  const ff = findFfmpeg();
  if (ff) {
    candidates.push(path.join(path.dirname(ff), path.basename(ff).replace(/ffmpeg/i, 'ffprobe')));
  }
  try {
    const w = spawnSync('where.exe', ['ffprobe.exe'], { windowsHide: true, encoding: 'utf8' });
    if (w && w.status === 0 && w.stdout) {
      w.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).forEach((p) => candidates.push(p));
    }
  } catch (e) {}
  candidates.push('ffprobe');
  for (const c of candidates) {
    if (!c) continue;
    try {
      const r = spawnSync(c, ['-version'], { windowsHide: true, encoding: 'utf8' });
      if (r && r.status === 0) { ffprobePath = c; return c; }
    } catch (e) {}
  }
  ffprobePath = null;
  return null;
}

function isAvailable() {
  return !!findFfmpeg();
}

function mime(file) {
  if (/\.m3u8$/i.test(file)) return 'application/vnd.apple.mpegurl; charset=utf-8';
  if (/\.ts$/i.test(file)) return 'video/mp2t';
  if (/\.m4s$/i.test(file)) return 'video/iso.segment';
  return 'application/octet-stream';
}

// 探测 RTSP 流编码：H.264 可直接 copy 封装为 HLS（零转码），其余编码才回退转码
function probeStreams(url) {
  const ffprobe = findFfprobe();
  if (!ffprobe) return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    let out = '';
    const proc = spawn(ffprobe, [
      '-v', 'error', '-rtsp_transport', 'tcp',
      '-show_entries', 'stream=codec_type,codec_name', '-of', 'json',
      url
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const finish = (val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { proc.kill(); } catch (e) {}
      resolve(val);
    };
    timer = setTimeout(() => finish(null), 4500);
    proc.stdout.on('data', (b) => { out += b.toString('utf8'); });
    proc.on('error', () => finish(null));
    proc.on('exit', () => {
      try {
        const j = JSON.parse(out || '{}');
        const streams = Array.isArray(j.streams) ? j.streams : [];
        const v = streams.find((s) => s.codec_type === 'video');
        const a = streams.find((s) => s.codec_type === 'audio');
        finish({ video: v ? String(v.codec_name || '') : '', audio: a ? String(a.codec_name || '') : '' });
      } catch (e) {
        finish(null);
      }
    });
  });
}

function startSession(url, mode, codecs) {
  const id = crypto.randomBytes(8).toString('hex');
  const dir = path.join(os.tmpdir(), 'tvbox-rtsp-' + id);
  fs.mkdirSync(dir, { recursive: true });
  const playlist = path.join(dir, 'index.m3u8');
  const encoder = findFfmpeg();
  const args = [
    '-hide_banner', '-loglevel', 'error',
    '-rtsp_transport', 'tcp',
    '-i', url
  ];
  if (mode === 'copy') {
    // 视频流原样复制不重编码；音频是 AAC 则也复制，否则仅音频转 AAC（开销极小）
    args.push('-c:v', 'copy');
    if (codecs && codecs.audio === 'aac') args.push('-c:a', 'copy');
    else args.push('-c:a', 'aac', '-b:a', '64k');
  } else {
    args.push('-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-c:a', 'aac', '-b:a', '64k');
  }
  args.push(
    '-f', 'hls', '-hls_time', '2', '-hls_list_size', '6',
    '-hls_flags', 'delete_segments', '-hls_allow_cache', '0',
    playlist
  );
  const proc = spawn(encoder, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (b) => { stderr += b.toString('utf8'); if (stderr.length > 4000) stderr = stderr.slice(-2000); });
  const session = { id, dir, playlist, proc, mode, created: Date.now(), lastAccess: Date.now(), stderr: () => stderr };
  proc.on('exit', () => { session.dead = true; });
  sessions.set(id, session);
  return session;
}

function cleanupSession(session) {
  if (!session) return;
  try { session.proc.kill(); } catch (e) {}
  try { fs.rmSync(session.dir, { recursive: true, force: true }); } catch (e) {}
  sessions.delete(session.id);
}

function getSession(id) {
  const s = sessions.get(id);
  if (!s) return null;
  s.lastAccess = Date.now();
  return s;
}

function waitPlaylist(session, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 12000);
  return new Promise((resolve, reject) => {
    const tick = () => {
      try {
        if (fs.existsSync(session.playlist) && fs.statSync(session.playlist).size > 0) return resolve();
      } catch (e) {}
      if (session.dead || Date.now() > deadline) {
        return reject(new Error('rtsp 拉流失败：' + session.stderr().slice(-200)));
      }
      setTimeout(tick, 120);
    };
    tick();
  });
}

async function handler(req, res) {
  try {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts[0] !== 'rtsp') { res.writeHead(404); res.end('Not Found'); return; }
    if (parsed.searchParams.get('t') !== token) { res.writeHead(403); res.end('Forbidden'); return; }

    const id = parts[1];
    if (!id) {
      const raw = parsed.searchParams.get('u');
      if (!raw || !/^rtsp:\/\//i.test(raw)) { res.writeHead(400); res.end('Bad rtsp url'); return; }
      const codecs = await probeStreams(raw).catch(() => null);
      // 只有非 H.264 视频（或未知但 copy 失败）才需要转码；H.264 默认直通封装
      let mode = (codecs && codecs.video && codecs.video !== 'h264') ? 'transcode' : 'copy';
      let session = startSession(raw, mode, codecs);
      try {
        await waitPlaylist(session, mode === 'copy' ? 10000 : 12000);
      } catch (err) {
        cleanupSession(session);
        if (mode === 'copy') {
          mode = 'transcode';
          session = startSession(raw, mode, null);
          try {
            await waitPlaylist(session, 12000);
          } catch (err2) {
            cleanupSession(session);
            res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end(err2.message);
            return;
          }
        } else {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(err.message);
          return;
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({
        id: session.id,
        mode,
        url: `http://127.0.0.1:${server.address().port}/rtsp/${session.id}/index.m3u8?t=${token}`
      }));
      return;
    }

    const session = getSession(id);
    if (!session) { res.writeHead(404); res.end('Session not found'); return; }
    const file = parts.slice(2).join('/');
    const full = path.join(session.dir, file);
    if (!full.startsWith(session.dir) || !fs.existsSync(full)) { res.writeHead(404); res.end('Not Found'); return; }
    if (/\.m3u8$/i.test(full)) {
      // hls.js 解析相对分片地址时会丢掉播放列表 URL 上的 query，需把 token 写进每个分片地址
      const withToken = (uri) => {
        if (!uri || /^https?:\/\//i.test(uri)) return uri;
        return uri + (uri.includes('?') ? '&' : '?') + 't=' + encodeURIComponent(token);
      };
      const body = fs.readFileSync(full, 'utf8').split(/\r?\n/).map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return line;
        if (trimmed.startsWith('#')) {
          return line.replace(/URI="([^"]+)"/g, (m, uri) => 'URI="' + withToken(uri) + '"');
        }
        return withToken(line);
      }).join('\n');
      res.writeHead(200, {
        'Content-Type': mime(full),
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-cache'
      });
      res.end(body);
      return;
    }
    res.writeHead(200, {
      'Content-Type': mime(full),
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache'
    });
    fs.createReadStream(full).pipe(res);
  } catch (e) {
    try { res.writeHead(500); res.end(String((e && e.message) || e)); } catch (err) {}
  }
}

function start() {
  if (server) return Promise.resolve({ port: server.address().port, token, base: `http://127.0.0.1:${server.address().port}` });
  token = crypto.randomBytes(16).toString('hex');
  return new Promise((resolve, reject) => {
    server = http.createServer((req, res) => { handler(req, res); });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({ port: server.address().port, token, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function stop() {
  sessions.forEach((s) => {
    try { s.proc.kill(); } catch (e) {}
    try { fs.rmSync(s.dir, { recursive: true, force: true }); } catch (e) {}
  });
  sessions.clear();
  if (server) { try { server.close(); } catch (e) {} server = null; }
}

setInterval(() => {
  const now = Date.now();
  sessions.forEach((s, id) => {
    if (now - s.lastAccess > 5 * 60 * 1000) {
      try { s.proc.kill(); } catch (e) {}
      try { fs.rmSync(s.dir, { recursive: true, force: true }); } catch (e) {}
      sessions.delete(id);
    }
  });
}, 60000).unref();

module.exports = { isAvailable, start, stop };
