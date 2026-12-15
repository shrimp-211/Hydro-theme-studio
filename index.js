'use strict';
const path = require('node:path');
const { readFile } = require('node:fs/promises');
const { Handler, PRIV } = require('hydrooj');
const themeCore = require('./public/hydro-theme-studio/core');
const packages = require('./lib/theme-package');
const { createStore } = require('./lib/file-store');

const initial = { revision: 0, config: themeCore.config(themeCore.defaults) };

function stateFor(config, preference, now, setThemeUrl) {
  const minute = themeCore.beijing(now);
  const resolved = themeCore.resolveUserTheme(config, minute, preference);
  const next = themeCore.resolveUserTheme(config, themeCore.beijing(now + 60000), preference);
  const state = {
    theme: resolved.base,
    css: themeCore.css(resolved.palette),
    refreshIn: resolved.id === next.id ? 60000 : 60000 - now % 60000,
    effective: resolved.id,
    name: resolved.name,
    themes: resolved.available,
    limited: resolved.rule ? { id: themeCore.toChoiceId(resolved.rule.theme), auto: resolved.autoLimited } : null,
  };
  if (setThemeUrl) state.setThemeUrl = setThemeUrl;
  return state;
}
function setThemeUrl(h) {
  return h.url('set_theme', { theme: '__THEME__' });
}
function isManagePath(pathname) {
  return /(?:^|\/)manage(?:\/|$)/i.test(pathname || '');
}
function sameSite(headers) {
  const site = headers['sec-fetch-site'];
  return !site || site === 'same-origin';
}
function jsonType(headers) {
  return /^application\/json(?:;|$)/i.test(headers['content-type'] || '');
}

// Runtime-only hooks, routes and private files: no Hydro source or database writes.
exports.inject = ['server'];
exports.apply = function apply(ctx) {
  const store = createStore(process.env.HYDRO_THEME_STUDIO_DATA || path.join(__dirname, 'data'), themeCore, themeCore.defaults);
  const read = fresh => store.read(fresh);
  async function missAssets(config) {
    return store.missingAssets(themeCore.assetHashes(config));
  }
  async function preferenceFor(user) {
    if (!user || !Number.isSafeInteger(user._id) || user._id <= 0) return null;
    try { return await store.getUserTheme(user._id); } catch { return null; }
  }

  class ThemeStudioManageHandler extends Handler {
    async prepare() {
      this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
      this.response.addHeader('Cache-Control', 'private, no-store');
    }
    async get() {
      this.response.template = 'manage_theme_studio.html';
      this.response.body = { ...await read(true), now: Date.now() };
    }
    async post() {
      const { headers, body } = this.request;
      if (headers['x-hydro-theme-studio'] !== 'save' || !jsonType(headers) || !sameSite(headers)) {
        this.response.status = 403;
        this.response.body = { message: '请从本站控制面板提交。' };
        return;
      }
      const revision = body?.revision;
      let config;
      try {
        if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('版本无效，请刷新页面。');
        config = themeCore.config(body.config);
        if ((await missAssets(config)).length) throw new Error('主题包素材缺失，请重新上传对应 ZIP 文件。');
      } catch (err) {
        this.response.status = 400;
        this.response.body = { message: err.message };
        return;
      }
      let saved;
      try { saved = await store.save(revision, config); } catch (err) {
        this.response.status = 500;
        this.response.body = { message: `保存失败：${err.message}` };
        return;
      }
      if (!saved) {
        this.response.status = 409;
        this.response.body = { message: '配置已被其他页面修改。请先导出你的草稿备份，刷新后再编辑。' };
        return;
      }
      this.response.body = { revision: saved.revision, now: Date.now() };
    }
  }

  class ThemeStudioUploadHandler extends Handler {
    async prepare() {
      this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
      this.response.addHeader('Cache-Control', 'private, no-store');
    }
    async post() {
      const { headers } = this.request;
      if (headers['x-hydro-theme-studio'] !== 'upload' || !/^multipart\/form-data(?:;|$)/i.test(headers['content-type'] || '') || !sameSite(headers)) {
        this.response.status = 403;
        this.response.body = { message: '请从本站控制面板上传主题包。' };
        return;
      }
      let file = this.request.files?.file;
      if (Array.isArray(file)) file = file[0];
      if (!file?.filepath) {
        this.response.status = 400;
        this.response.body = { message: '请选择一个 ZIP 主题包。' };
        return;
      }
      if (!/\.zip$/i.test(file.originalFilename || '') || file.size > packages.limits.packageBytes) {
        this.response.status = file.size > packages.limits.packageBytes ? 413 : 400;
        this.response.body = { message: '请上传扩展名为 .zip、不超过 5 MiB 的主题包。' };
        return;
      }
      let parsed;
      try {
        const buffer = await readFile(file.filepath);
        if (buffer.length > packages.limits.packageBytes) throw new Error('主题包不能超过 5 MiB。');
        parsed = packages.parsePackage(buffer);
      } catch (err) {
        this.response.status = 400;
        this.response.body = { message: err.message };
        return;
      }
      try {
        await store.putAssets(parsed.blobs);
      } catch (err) {
        console.warn('[Hydro Theme Studio]', err.message);
        this.response.status = 500;
        this.response.body = { message: '无法保存主题素材，请检查插件目录的写入权限。' };
        return;
      }
      this.response.body = { theme: parsed.theme, now: Date.now() };
    }
  }

  class ThemeStudioDownloadHandler extends Handler {
    async prepare() {
      this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
      this.response.addHeader('Cache-Control', 'private, no-store');
    }
    async get({ id }) {
      const { config } = await read(true);
      const theme = config.themes.find(item => item.id === id);
      if (!theme || theme.kind !== 'css') {
        this.response.status = 404;
        this.response.body = { message: '未找到已发布且已保存的 CSS 主题。' };
        return;
      }
      try {
        const blobs = await store.getAssets(theme.assets.map(item => item.sha256));
        this.binary(packages.buildPackage(theme, blobs), `${theme.id}.zip`);
      } catch (err) {
        this.response.status = 409;
        this.response.body = { message: err.message };
      }
    }
  }

  class ThemeStudioEmergencyHandler extends Handler {
    async prepare() {
      this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
      this.response.addHeader('Cache-Control', 'private, no-store');
    }
    async get() {
      this.response.template = 'manage_theme_studio_emergency.html';
    }
    async post() {
      const { headers, body } = this.request;
      const ajax = headers['x-hydro-theme-studio'] === 'emergency' && jsonType(headers) && sameSite(headers);
      const form = /^application\/(?:x-www-form-urlencoded|multipart\/form-data)(?:;|$)/i.test(headers['content-type'] || '')
        && body?.confirm === 'native' && sameSite(headers);
      if (!ajax && !form) {
        this.response.status = 403;
        this.response.body = { message: '请从本站紧急恢复页面操作。' };
        return;
      }
      let saved;
      try { saved = await store.emergency(); } catch (err) {
        this.response.status = 500;
        this.response.body = { message: `紧急恢复失败：${err.message}` };
        return;
      }
      if (ajax) this.response.body = { ...saved, now: Date.now() };
      else this.response.redirect = this.url('manage_theme_studio');
    }
  }

  class ThemeStudioCurrentHandler extends Handler {
    noCheckPermView = true;
    async get() {
      this.response.addHeader('Cache-Control', 'no-store');
      try {
        const { config } = await read();
        const preference = await preferenceFor(this.user);
        this.response.body = stateFor(config, preference, Date.now(), setThemeUrl(this));
      } catch (err) {
        console.warn('[Hydro Theme Studio]', err.message);
        this.response.body = stateFor(initial.config, null, Date.now(), setThemeUrl(this));
      }
    }
  }

  class ThemeStudioAssetHandler extends Handler {
    noCheckPermView = true;
    async get({ theme: id, file }) {
      const missing = () => {
        this.response.status = 404;
        this.response.type = 'text/plain';
        this.response.body = 'Not found';
      };
      if (!/^[a-z][a-z0-9_-]{0,31}$/.test(id) || !/^[a-z0-9][a-z0-9._-]{0,63}\.(png|jpe?g|webp|gif)$/.test(file)) return missing();
      let config;
      try { ({ config } = await read()); } catch { return missing(); }
      const theme = config.themes.find(item => item.id === id);
      const item = theme?.kind === 'css' && theme.assets.find(asset => asset.path === `assets/${file}`);
      if (!item) return missing();
      const data = await store.getAsset(item.sha256);
      if (!data) return missing();
      this.response.type = item.mime;
      this.response.body = data;
      this.response.addHeader('X-Content-Type-Options', 'nosniff');
      this.response.addHeader('Cache-Control', 'public, max-age=31536000, immutable');
      this.response.addHeader('ETag', `"${item.sha256.slice(0, 24)}"`);
    }
  }

  ctx.Route('manage_theme_studio', '/manage/theme-studio', ThemeStudioManageHandler, PRIV.PRIV_EDIT_SYSTEM);
  ctx.injectUI('ControlPanel', 'manage_theme_studio', {}, PRIV.PRIV_EDIT_SYSTEM);
  ctx.Route('manage_theme_studio_upload', '/manage/theme-studio/upload', ThemeStudioUploadHandler, PRIV.PRIV_EDIT_SYSTEM);
  ctx.Route('manage_theme_studio_download', '/manage/theme-studio/download/:id', ThemeStudioDownloadHandler, PRIV.PRIV_EDIT_SYSTEM);
  ctx.Route('manage_theme_studio_emergency', '/manage/theme-studio/emergency', ThemeStudioEmergencyHandler, PRIV.PRIV_EDIT_SYSTEM);
  ctx.Route('theme_studio_current', '/theme-studio/current', ThemeStudioCurrentHandler);
  ctx.Route('theme_studio_asset', '/theme-studio/asset/:theme/:file', ThemeStudioAssetHandler);

  // Use the native /set_theme/:theme action, but keep the choice in plugin-private data
  // so removing the plugin leaves every Hydro user record exactly as it was.
  ctx.on('handler/before/SetTheme', async (h) => {
    if (!h.user || !Number.isSafeInteger(h.user._id) || h.user._id <= 0) {
      h.response.status = 403;
      h.response.body = { message: '请先登录后再切换主题。' };
      return 'cleanup';
    }
    try {
      const { config } = await read();
      const preference = await store.getUserTheme(h.user._id);
      const next = themeCore.selectUserTheme(config, themeCore.beijing(Date.now()), preference, h.args?.theme);
      await store.setUserTheme(h.user._id, next);
      h.response.redirect = h.request?.headers?.referer || '/';
      h.response.body = {};
    } catch (err) {
      const unavailable = /不可选择|尚未开放/.test(err.message || '');
      h.response.status = unavailable ? 403 : 500;
      h.response.body = { message: unavailable ? err.message : '保存主题选择失败，请稍后重试。' };
      if (!unavailable) console.warn('[Hydro Theme Studio]', err.message);
    }
    return 'cleanup';
  });
  ctx.on('handler/before/HomeSettings#post', (h) => {
    // Hydro's settings handler consumes the merged args and booleanKeys separately.
    delete h.args.theme;
    if (h.args.booleanKeys && typeof h.args.booleanKeys === 'object') delete h.args.booleanKeys.theme;
  });
  ctx.on('handler/after/HomeSettings#get', (h) => {
    const body = h.response.body;
    if (body.category === 'preference' && Array.isArray(body.settings)) {
      body.settings = body.settings.filter(s => s.key !== 'theme');
    }
  });

  async function applySiteTheme(h) {
    if (!h.user || h.request?.json || h.response.redirect) return;
    let state;
    try {
      const { config } = await read();
      const preference = await preferenceFor(h.user);
      state = stateFor(config, preference, Date.now(), setThemeUrl(h));
    } catch (err) {
      console.warn('[Hydro Theme Studio]', err.message);
      let fallback = initial.config;
      try { fallback = themeCore.config(themeCore.defaults); } catch { /* defaults are static */ }
      state = stateFor(fallback, null, Date.now(), setThemeUrl(h));
    }
    // Keep custom CSS away from control panel pages so it cannot hide recovery controls.
    if (isManagePath(h.request?.path)) state.css = '';
    // Hydro builds a private User per request. layout/html5.html reads this field
    // for theme--light/dark, Mantine and UserContext. Never mutate _udoc or save it.
    h.user.theme = state.theme;
    h.UiContext.themeStudio = { url: h.url('theme_studio_current'), ...state };
  }
  ctx.on('handler/after', async (h) => {
    if (!h.response.template) return;
    await applySiteTheme(h);
  });
  ctx.on('handler/error', applySiteTheme);
};
