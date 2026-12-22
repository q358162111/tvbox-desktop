'use strict';

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

let baseDir = null;

function dir() {
  if (!baseDir) {
    baseDir = app.getPath('userData');
    if (!fs.existsSync(baseDir)) fs.mkdirSync(baseDir, { recursive: true });
  }
  return baseDir;
}

function file(name) {
  return path.join(dir(), name);
}

function readJson(name, fallback) {
  try {
    const p = file(name);
    if (!fs.existsSync(p)) return fallback;
    const text = fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '').trim();
    return text ? JSON.parse(text) : fallback;
  } catch (e) {
    return fallback;
  }
}

function writeJson(name, data) {
  const p = file(name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, p);
}

function readText(name) {
  try {
    const p = file(name);
    if (!fs.existsSync(p)) return null;
    return fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '');
  } catch (e) {
    return null;
  }
}

function writeText(name, text) {
  const p = file(name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, 'utf8');
}

function ensureDir(p) {
  if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
  return p;
}

function cacheDir() {
  return ensureDir(path.join(dir(), 'spider-cache'));
}

module.exports = { dir, file, readJson, writeJson, readText, writeText, ensureDir, cacheDir };
