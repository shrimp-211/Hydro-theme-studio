'use strict';
const crypto = require('node:crypto');
const themeCore = require('../public/hydro-theme-studio/core');
const { readZip, writeZip } = require('./zip');

const limits = {
  packageBytes: 5 * 1024 * 1024,
  manifestBytes: 8 * 1024,
  maxEntries: 48,
  maxFileBytes: themeCore.maxAssetBytes,
  maxTotalBytes: 6 * 1024 * 1024,
};
const decoder = new TextDecoder('utf-8', { fatal: true });
function decode(buffer, label) {
  try { return decoder.decode(buffer).replace(/^﻿/, ''); } catch { throw new Error(`${label} 不是有效的 UTF-8 文本。`); }
}
function safePath(raw) {
  if (!raw || raw.length > 100 || raw.includes('\\') || raw.startsWith('/') || raw.includes('//')) {
    throw new Error(`主题包路径无效：${raw}`);
  }
  for (const part of raw.split('/')) {
    if (!part || part === '.' || part === '..') throw new Error(`主题包路径无效：${raw}`);
  }
}
function imageType(path, data) {
  const ext = path.slice(path.lastIndexOf('.') + 1);
  const ascii = (start, length) => data.subarray(start, start + length).toString('latin1');
  const valid = ext === 'png' ? data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    : ext === 'jpg' || ext === 'jpeg' ? data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
      : ext === 'gif' ? data.length >= 6 && ['GIF87a', 'GIF89a'].includes(ascii(0, 6))
        : ext === 'webp' ? data.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP' : false;
  if (!valid) throw new Error(`素材内容与扩展名不符或文件损坏：${path}`);
  return themeCore.mimeByExt[ext];
}

function parsePackage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length > limits.packageBytes) throw new Error('主题包不能超过 5 MiB。');
  const raw = readZip(buffer, limits);
  if (!raw.length) throw new Error('主题包为空。');
  for (const entry of raw) safePath(entry.name);
  // A single wrapper directory (from compressing a folder) is allowed.
  let prefix = '';
  if (!raw.some(entry => entry.name === 'theme.json')) {
    const tops = new Set(raw.map(entry => entry.name.split('/')[0]));
    const top = [...tops][0];
    if (tops.size !== 1 || !raw.every(entry => entry.name.startsWith(`${top}/`))) {
      throw new Error('主题包缺少根目录 theme.json，或包含多个顶级目录。');
    }
    prefix = `${top}/`;
  }
  const files = new Map();
  for (const entry of raw) {
    if (prefix) {
      if (!entry.name.startsWith(prefix)) throw new Error('主题包混用了根目录文件和包装目录。');
      entry.name = entry.name.slice(prefix.length);
    }
    if (files.has(entry.name)) throw new Error(`主题包存在重复文件：${entry.name}`);
    if (!['theme.json', 'style.css'].includes(entry.name) && !/^assets\/[a-z0-9][a-z0-9._-]{0,63}\.(png|jpe?g|webp|gif)$/.test(entry.name)) {
      throw new Error(`主题包包含标准之外的文件：${entry.name}`);
    }
    files.set(entry.name, entry.data);
  }
  if (!files.has('theme.json')) throw new Error('主题包缺少 theme.json。');
  if (!files.has('style.css')) throw new Error('主题包缺少 style.css。');
  if (files.get('theme.json').length > limits.manifestBytes) throw new Error('theme.json 不能超过 8 KiB。');
  let rawManifest;
  try { rawManifest = JSON.parse(decode(files.get('theme.json'), 'theme.json')); } catch (err) {
    if (err instanceof SyntaxError) throw new Error('theme.json 不是有效的 JSON。');
    throw err;
  }
  const info = themeCore.manifest(rawManifest);
  const css = decode(files.get('style.css'), 'style.css');
  const assets = [], blobs = [];
  for (const name of [...files.keys()].filter(key => key.startsWith('assets/')).sort()) {
    const data = files.get(name);
    const mime = imageType(name, data);
    const sha256 = crypto.createHash('sha256').update(data).digest('hex');
    assets.push({ path: name, sha256, size: data.length, mime });
    blobs.push({ sha256, mime, size: data.length, data });
  }
  const theme = themeCore.theme({ kind: 'css', ...info, css, assets });
  return { theme, blobs };
}

function buildPackage(theme, blobsByHash) {
  const clean = themeCore.theme(theme);
  if (clean.kind !== 'css') throw new Error('只能打包 CSS 主题。');
  const manifest = { schemaVersion: 1, id: clean.id, name: clean.name, base: clean.base };
  for (const key of ['version', 'author', 'description']) if (clean[key] !== undefined) manifest[key] = clean[key];
  const files = [
    { name: 'theme.json', data: `${JSON.stringify(manifest, null, 2)}\n` },
    { name: 'style.css', data: clean.css },
  ];
  for (const item of clean.assets) {
    const data = blobsByHash[item.sha256];
    if (!Buffer.isBuffer(data) || data.length !== item.size
        || crypto.createHash('sha256').update(data).digest('hex') !== item.sha256) {
      throw new Error(`主题素材缺失或校验失败：${item.path}`);
    }
    files.push({ name: item.path, data, compress: false });
  }
  return writeZip(files);
}

module.exports = { limits, parsePackage, buildPackage };
