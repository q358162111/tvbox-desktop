'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const RUNTIME_DIR = app && app.isPackaged
  ? path.join(process.resourcesPath, 'app.asar.unpacked', 'java-runtime')
  : path.join(__dirname, '..', 'java-runtime');
const CLASSES_DIR = path.join(RUNTIME_DIR, 'classes');
const JSON_JAR = path.join(RUNTIME_DIR, 'lib', 'json.jar');
const TIMEOUT_MS = 90000;

let proc = null;
let nextId = 1;
let buffer = '';
let available = null;
const pending = new Map();

function findJava() {
  const candidates = [];
  if (process.env.JAVA_HOME) candidates.push(path.join(process.env.JAVA_HOME, 'bin', 'java'));
  candidates.push('java');
  for (const c of candidates) {
    try {
      const { spawnSync } = require('child_process');
      const r = spawnSync(c, ['-version'], { windowsHide: true, encoding: 'utf8' });
      if (r && r.status === 0) return c;
    } catch (e) {}
  }
  return null;
}

function isAvailable() {
  if (available !== null) return available;
  available = !!(findJava() && fs.existsSync(path.join(CLASSES_DIR, 'SpiderBridge.class')) && fs.existsSync(JSON_JAR));
  return available;
}

function javaError() {
  return new Error('未检测到 Java 运行环境，无法使用 jar 爬虫。请安装 JRE 8+ 或设置 JAVA_HOME。');
}

function start() {
  if (proc) return true;
  const java = findJava();
  if (!java || !isAvailable()) return false;
  const cp = CLASSES_DIR + path.delimiter + JSON_JAR;
  proc = spawn(java, ['-Dfile.encoding=UTF-8', '-cp', cp, 'SpiderBridge'], {
    cwd: RUNTIME_DIR,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe']
  });

  proc.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    lines.forEach((line) => {
      const text = line.trim();
      if (!text) return;
      let resp;
      try { resp = JSON.parse(text); } catch (e) { return; }
      const item = pending.get(resp.id);
      if (!item) return;
      pending.delete(resp.id);
      clearTimeout(item.timer);
      if (resp.ok) item.resolve(resp.data);
      else item.reject(new Error(resp.error || 'Java 爬虫调用失败'));
    });
  });

  proc.stderr.on('data', (chunk) => {
    const text = chunk.toString('utf8').trim();
    if (text) console.error('[java-spider]', text);
  });

  proc.on('exit', () => {
    proc = null;
    pending.forEach((item) => {
      clearTimeout(item.timer);
      item.reject(new Error('Java 爬虫进程已退出'));
    });
    pending.clear();
  });

  proc.on('error', () => {
    proc = null;
    pending.forEach((item) => {
      clearTimeout(item.timer);
      item.reject(new Error('Java 爬虫进程启动失败'));
    });
    pending.clear();
  });

  return true;
}

function normalizeExt(ext) {
  if (ext === undefined || ext === null) return '';
  if (typeof ext === 'string') return ext;
  try { return JSON.stringify(ext); } catch (e) { return ''; }
}

function call(cls, method, args, ext) {
  if (!start()) return Promise.reject(javaError());
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error('Java 爬虫调用超时：' + method));
      }
    }, TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    const req = JSON.stringify({ id, cmd: 'call', class: cls, method, ext: normalizeExt(ext), args: args || [] }) + '\n';
    proc.stdin.write(req, 'utf8', (err) => {
      if (err) {
        const item = pending.get(id);
        if (item) { pending.delete(id); clearTimeout(item.timer); reject(err); }
      }
    });
  });
}

function parseResult(raw, method) {
  if (typeof raw !== 'string') return raw || {};
  try { return JSON.parse(raw.replace(/^\uFEFF/, '').trim()); }
  catch (e) { throw new Error(method + ' 返回内容不是有效 JSON'); }
}

function stop() {
  if (!proc) return;
  try { proc.stdin.write(JSON.stringify({ id: 0, cmd: 'shutdown' }) + '\n'); } catch (e) {}
  try { proc.kill(); } catch (e) {}
  proc = null;
}

module.exports = { isAvailable, call, parseResult, stop, normalizeExt };
