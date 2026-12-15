'use strict';
// Minimal, bounded ZIP reader/writer for theme packages. No filesystem paths are extracted.
const zlib = require('node:zlib');

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function fail(message) {
  throw new Error(`ZIP 无效：${message}`);
}
function decodeName(buffer, utf8) {
  if (utf8) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); } catch { fail('文件名不是有效的 UTF-8。'); }
  }
  if (buffer.some(b => b > 0x7f)) fail('文件名须为 ASCII，或设置 UTF-8 标志。');
  return buffer.toString('latin1');
}

function readZip(buffer, options = {}) {
  const { maxEntries = 48, maxFileBytes = 1024 * 1024, maxTotalBytes = 6 * 1024 * 1024 } = options;
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) fail('文件过短。');
  let eocd = -1;
  for (let p = buffer.length - 22; p >= Math.max(0, buffer.length - 65557); p--) {
    if (buffer.readUInt32LE(p) === 0x06054b50 && p + 22 + buffer.readUInt16LE(p + 20) === buffer.length) { eocd = p; break; }
  }
  if (eocd < 0) fail('找不到中央目录结束记录。');
  const disk = buffer.readUInt16LE(eocd + 4), cdDisk = buffer.readUInt16LE(eocd + 6);
  const diskEntries = buffer.readUInt16LE(eocd + 8), count = buffer.readUInt16LE(eocd + 10);
  const cdSize = buffer.readUInt32LE(eocd + 12), cdOffset = buffer.readUInt32LE(eocd + 16);
  if (disk !== 0 || cdDisk !== 0 || diskEntries !== count) fail('不支持分卷 ZIP。');
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) fail('不支持 ZIP64。');
  if (count > maxEntries) fail(`文件数超过 ${maxEntries} 个。`);
  if (cdOffset + cdSize > eocd) fail('中央目录超出文件范围。');

  let p = cdOffset, total = 0;
  const entries = [], names = new Set(), ranges = [];
  for (let index = 0; index < count; index++) {
    if (p + 46 > cdOffset + cdSize || buffer.readUInt32LE(p) !== 0x02014b50) fail('中央目录记录损坏。');
    const flags = buffer.readUInt16LE(p + 8), method = buffer.readUInt16LE(p + 10);
    const crc = buffer.readUInt32LE(p + 16), compressedSize = buffer.readUInt32LE(p + 20), size = buffer.readUInt32LE(p + 24);
    const nameLength = buffer.readUInt16LE(p + 28), extraLength = buffer.readUInt16LE(p + 30);
    const commentLength = buffer.readUInt16LE(p + 32), diskStart = buffer.readUInt16LE(p + 34);
    const localOffset = buffer.readUInt32LE(p + 42);
    const next = p + 46 + nameLength + extraLength + commentLength;
    if (next > cdOffset + cdSize) fail('条目名称超过中央目录范围。');
    if (diskStart !== 0) fail('不支持分卷 ZIP。');
    if (flags & ~(0x800 | 0x08 | 0x06)) fail('不支持加密或其他特殊 ZIP 标志。');
    if (method !== 0 && method !== 8) fail('仅支持存储或 Deflate 压缩。');
    if (nameLength === 0 || nameLength > 200) fail('文件名长度无效。');
    const name = decodeName(buffer.subarray(p + 46, p + 46 + nameLength), !!(flags & 0x800));
    if (!name || name.includes('\0')) fail('文件名为空或包含空字符。');
    if (names.has(name)) fail(`存在重复条目：${name}`);
    names.add(name);
    const isDirectory = name.endsWith('/');
    if (isDirectory) {
      if (size !== 0 || compressedSize !== 0) fail('目录条目不能包含数据。');
    } else {
      total += size;
      if (compressedSize > maxTotalBytes || size > maxFileBytes || total > maxTotalBytes) fail('解压后的大小超过主题包限制。');
      if (localOffset + 30 > cdOffset || buffer.readUInt32LE(localOffset) !== 0x04034b50) fail('本地文件头损坏。');
      const localFlags = buffer.readUInt16LE(localOffset + 6), localMethod = buffer.readUInt16LE(localOffset + 8);
      const localNameLength = buffer.readUInt16LE(localOffset + 26), localExtraLength = buffer.readUInt16LE(localOffset + 28);
      if (localMethod !== method || (localFlags & ~(0x800 | 0x08 | 0x06)) !== 0) fail('本地文件头与中央目录不一致。');
      const nameStart = localOffset + 30;
      if (nameStart + localNameLength > cdOffset || !buffer.subarray(nameStart, nameStart + localNameLength).equals(buffer.subarray(p + 46, p + 46 + nameLength))) {
        fail('本地文件名与中央目录不一致。');
      }
      const start = nameStart + localNameLength + localExtraLength;
      const end = start + compressedSize;
      if (end > cdOffset) fail('条目数据超出文件范围。');
      let data;
      if (method === 0) {
        if (compressedSize !== size) fail('存储条目的长度不一致。');
        data = buffer.subarray(start, end);
      } else {
        try {
          data = zlib.inflateRawSync(buffer.subarray(start, end), { maxOutputLength: Math.max(1, size) });
        } catch (err) {
          fail(`无法解压 ${name}（可能损坏或超过声明大小）。`);
        }
        if (data.length !== size) fail(`解压长度不一致：${name}`);
      }
      if (crc32(data) !== crc) fail(`CRC 校验失败：${name}`);
      entries.push({ name, data: Buffer.from(data) });
      ranges.push([localOffset, end]);
    }
    p = next;
  }
  if (p !== cdOffset + cdSize) fail('中央目录长度不一致。');
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) if (ranges[i][0] < ranges[i - 1][1]) fail('ZIP 条目数据重叠。');
  return entries;
}

function writeZip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8'), data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data);
    if (data.length > 0xfffffffe || name.length > 0xffff) throw new Error('ZIP entry too large');
    const deflated = file.compress === false ? null : zlib.deflateRawSync(data);
    const method = deflated && deflated.length < data.length ? 8 : 0;
    const body = method === 8 ? deflated : data;
    const crc = crc32(data), flags = 0x800;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8); local.writeUInt16LE(0, 10); local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8); central.writeUInt16LE(method, 10); central.writeUInt16LE(0, 12); central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt16LE(0, 30); central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34); central.writeUInt16LE(0, 36); central.writeUInt32LE(0, 38); central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  if (offset > 0xffffffff || centralSize > 0xffffffff || files.length > 0xfffe) throw new Error('ZIP too large');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

module.exports = { crc32, readZip, writeZip };
