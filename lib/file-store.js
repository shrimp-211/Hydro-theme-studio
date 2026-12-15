'use strict';
// Plugin-private storage. Nothing is written to Hydro's database or user records.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

function createStore(dataDir, themeCore, defaults) {
  const root = path.resolve(dataDir);
  const storePath = path.join(root, 'store.json');
  const lockPath = path.join(root, '.write.lock');
  const usersPath = path.join(root, 'users.json');
  const usersLockPath = path.join(root, '.users.lock');
  const assetsDir = path.join(root, 'assets');
  const initial = { revision: 0, config: themeCore.config(defaults) };
  let cache, expires = 0, usersCache = null, usersExpires = 0;
  const hashPattern = /^[0-9a-f]{64}$/;
  const assetPath = hash => path.join(assetsDir, hash);

  async function ensure() {
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    await fs.mkdir(assetsDir, { recursive: true, mode: 0o700 });
  }
  async function readRaw() {
    try {
      const parsed = JSON.parse(await fs.readFile(storePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object') throw new Error('配置文件格式无效');
      return parsed;
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }
  async function read(fresh = false) {
    const now = Date.now();
    if (!fresh && cache && now < expires) return cache;
    const row = await readRaw();
    if (row && (!Number.isSafeInteger(row.revision) || row.revision < 0)) throw new Error('配置版本号无效');
    const result = row ? { revision: row.revision, config: themeCore.config(row.config) } : {
      revision: initial.revision, config: themeCore.config(initial.config),
    };
    if (!cache || result.revision >= cache.revision) {
      cache = result;
      expires = now + 3000;
    }
    return cache;
  }
  async function writeAtomic(saved) {
    await ensure();
    const tmp = `${storePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      await fs.writeFile(tmp, `${JSON.stringify(saved, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      await fs.rename(tmp, storePath);
    } catch (err) {
      await fs.unlink(tmp).catch(() => {});
      throw err;
    }
    cache = saved;
    expires = Date.now() + 3000;
  }
  async function usersRaw() {
    try {
      const parsed = JSON.parse(await fs.readFile(usersPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const users = parsed.users;
      if (!users || typeof users !== 'object' || Array.isArray(users)) return {};
      const result = {};
      for (const [uid, value] of Object.entries(users)) {
        if (!/^[1-9]\d*$/.test(uid)) continue;
        try { result[uid] = themeCore.userPreference(value); } catch { /* ignore invalid rows */ }
      }
      return result;
    } catch (err) {
      if (err.code === 'ENOENT') return {};
      return {};
    }
  }
  async function loadUsers(fresh = false) {
    const now = Date.now();
    if (!fresh && usersCache && now < usersExpires) return usersCache;
    usersCache = await usersRaw();
    usersExpires = now + 1000;
    return usersCache;
  }
  async function writeUsersAtomic(users) {
    await ensure();
    const tmp = `${usersPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      await fs.writeFile(tmp, `${JSON.stringify({ version: 1, users }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      await fs.rename(tmp, usersPath);
    } catch (err) {
      await fs.unlink(tmp).catch(() => {});
      throw err;
    }
    usersCache = users;
    usersExpires = Date.now() + 1000;
  }
  function uidKey(uid) {
    return Number.isSafeInteger(uid) && uid > 0 ? String(uid) : null;
  }
  async function getUserTheme(uid) {
    const key = uidKey(uid);
    if (!key) return null;
    const users = await loadUsers();
    return users[key] || null;
  }
  async function setUserTheme(uid, pref) {
    const key = uidKey(uid);
    if (!key) throw new Error('用户标识无效。');
    const clean = themeCore.userPreference(pref);
    return withLock(usersLockPath, async () => {
      const users = await usersRaw();
      if (Object.keys(clean).length) users[key] = clean;
      else delete users[key];
      await writeUsersAtomic(users);
      return clean;
    });
  }
  async function clearUserThemes() {
    return withLock(usersLockPath, async () => {
      await writeUsersAtomic({});
    });
  }
  // Short exclusive lock prevents two admin saves/workers from overwriting each other.
  async function withLock(lockFile, task) {
    await ensure();
    const deadline = Date.now() + 4000;
    for (;;) {
      try {
        const handle = await fs.open(lockFile, 'wx', 0o600);
        await handle.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() }));
        await handle.close();
        break;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        try {
          const stat = await fs.stat(lockFile);
          if (Date.now() - stat.mtimeMs > 30000) {
            await fs.unlink(lockFile).catch(() => {});
            continue;
          }
        } catch { /* lock was just released */ }
        if (Date.now() > deadline) throw new Error('配置正在被其他保存操作写入，请稍后重试。');
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    }
    try {
      return await task();
    } finally {
      await fs.unlink(lockFile).catch(() => {});
    }
  }
  async function save(revision, config) {
    return withLock(lockPath, async () => {
      const row = await readRaw();
      const current = row ? row.revision : 0;
      if (current !== revision) return null;
      const saved = { revision: revision + 1, config };
      await writeAtomic(saved);
      return saved;
    });
  }
  async function emergency() {
    const saved = await withLock(lockPath, async () => {
      let row = null;
      try { row = await readRaw(); } catch { row = null; }
      let base;
      try {
        base = row ? themeCore.config(row.config) : themeCore.config(defaults);
      } catch {
        base = { ...themeCore.config(defaults), schedule: [] };
      }
      const config = { ...base, enabled: false, defaultTheme: 'native:light' };
      const revision = row && Number.isSafeInteger(row.revision) && row.revision >= 0 ? row.revision : 0;
      const next = { revision: revision + 1, config };
      await writeAtomic(next);
      return next;
    });
    await clearUserThemes();
    return saved;
  }
  async function putAssets(blobs) {
    await ensure();
    for (const blob of blobs) {
      if (!hashPattern.test(blob.sha256)) throw new Error('素材哈希无效。');
      try {
        await fs.writeFile(assetPath(blob.sha256), blob.data, { flag: 'wx', mode: 0o600 });
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
      }
    }
  }
  async function getAsset(hash) {
    if (!hashPattern.test(hash)) return null;
    try { return await fs.readFile(assetPath(hash)); } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }
  async function getAssets(hashes) {
    const result = {};
    for (const hash of hashes) {
      const data = await getAsset(hash);
      if (data) result[hash] = data;
    }
    return result;
  }
  async function hasAsset(hash) {
    if (!hashPattern.test(hash)) return false;
    try { await fs.access(assetPath(hash)); return true; } catch (err) {
      if (err.code === 'ENOENT') return false;
      throw err;
    }
  }
  async function missingAssets(hashes) {
    const missing = [];
    for (const hash of hashes) if (!(await hasAsset(hash))) missing.push(hash);
    return missing;
  }
  return {
    root, read, save, emergency, putAssets, getAsset, getAssets, missingAssets,
    getUserTheme, setUserTheme, clearUserThemes,
  };
}

module.exports = { createStore };
