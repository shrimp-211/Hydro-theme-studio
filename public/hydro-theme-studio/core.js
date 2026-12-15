// Shared by the Hydro handler, the control panel and the offline preview.
(() => {
  'use strict';
  const adminHeader = 'x-hydro-theme-studio';
  const maxThemes = 64, maxRules = 200;
  const maxCssBytes = 256 * 1024, maxTotalCssBytes = 1024 * 1024;
  const maxAssets = 24, maxAssetBytes = 1024 * 1024, maxTotalAssetBytes = 4 * 1024 * 1024;
  const offset = 8 * 3600000;
  const presets = typeof module !== 'undefined' && module.exports
    ? require('./presets')
    : window.HydroThemeStudioPresets;
  // The colon separates Hydro's two native choices from any uploaded theme ID.
  const nativeThemes = [
    { id: 'native:light', choiceId: 'light', name: 'Hydro 原生浅色', base: 'light' },
    { id: 'native:dark', choiceId: 'dark', name: 'Hydro 原生深色', base: 'dark' },
  ];
  const reservedThemeIds = ['light', 'dark', 'default'];
  const defaults = {
    enabled: true,
    defaultTheme: 'native:light',
    themes: presets,
    schedule: [
      { enabled: true, theme: 'xmas-night', start: '12-24', end: '12-25', startTime: '00:00', endTime: '23:59', priority: 5 },
      { enabled: true, theme: 'xmas-newyear', start: '2026-12-31', end: '2027-01-03', startTime: '00:00', endTime: '23:59', priority: 10 },
    ],
  };
  const mimeByExt = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
  const assetPattern = /^assets\/([a-z0-9][a-z0-9._-]{0,63})\.(png|jpe?g|webp|gif)$/;

  function check(condition, message) {
    if (!condition) throw new Error(message);
  }
  function fields(obj, allowed) {
    check(obj && typeof obj === 'object' && !Array.isArray(obj), '需要 JSON 对象。');
    check(Object.keys(obj).every(k => allowed.includes(k)), `仅支持字段：${allowed.join('、')}。`);
  }
  function text(value, min, max, label) {
    check(typeof value === 'string' && value.trim().length >= min && value.length <= max && !/[\x00-\x1f\x7f<>]/.test(value),
      `${label}应为 ${min}–${max} 个字符，不能包含尖括号或控制字符。`);
    return value.trim();
  }
  function meta(input) {
    const { id, name, base = 'light' } = input;
    check(typeof id === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(id), '主题 ID 需以小写字母开头，限 32 位小写字母、数字、- 或 _。');
    check(!reservedThemeIds.includes(id), '主题 ID 不能使用 light、dark 或 default。');
    text(name, 1, 32, '主题名称');
    check(base === 'light' || base === 'dark', '原生主题只能为 light 或 dark。');
    return { id, name: name.trim(), base };
  }
  function optionalMeta(input, result) {
    if (input.version !== undefined) {
      check(typeof input.version === 'string' && /^[0-9A-Za-z][0-9A-Za-z._+-]{0,23}$/.test(input.version), '版本号需为 1–24 位字母、数字、点、加号、减号或下划线。');
      result.version = input.version;
    }
    if (input.author !== undefined) result.author = text(input.author, 1, 40, '作者');
    if (input.description !== undefined) result.description = text(input.description, 1, 160, '简介');
    return result;
  }
  function manifest(input) {
    fields(input, ['schemaVersion', 'id', 'name', 'base', 'version', 'author', 'description']);
    check(input.schemaVersion === 1, 'theme.json 的 schemaVersion 必须为数字 1。');
    return optionalMeta(input, { schemaVersion: 1, ...meta(input) });
  }
  function asset(input) {
    fields(input, ['path', 'sha256', 'size', 'mime']);
    const match = typeof input.path === 'string' && assetPattern.exec(input.path);
    check(match, '素材路径须为 assets/小写文件名.(png|jpg|jpeg|webp|gif)。');
    const mime = mimeByExt[match[2]];
    check(input.mime === mime, '素材 MIME 类型与扩展名不匹配。');
    check(typeof input.sha256 === 'string' && /^[0-9a-f]{64}$/.test(input.sha256), '素材 SHA-256 无效。');
    check(Number.isInteger(input.size) && input.size > 0 && input.size <= maxAssetBytes, '单个素材须大于 0 且不超过 1 MiB。');
    return { path: input.path, sha256: input.sha256, size: input.size, mime };
  }
  function normalizeCss(source) {
    check(typeof source === 'string', 'CSS 需要文本。');
    return source.replace(/^﻿/, '').replace(/^\s*@charset\s+"utf-8"\s*;/i, '').trim();
  }
  function safeSvgDataUri(value) {
    if (!value.startsWith('data:image/svg+xml,') || value.length > 96 * 1024) return false;
    const payload = value.slice('data:image/svg+xml,'.length);
    let decoded;
    try { decoded = decodeURIComponent(payload); } catch { return false; }
    if (!/^<\s*svg(?:\s|>)/i.test(decoded.trim())) return false;
    for (const sample of [payload.toLowerCase(), decoded.toLowerCase()]) {
      if (/<\s*script\b|<\s*!|<\s*(?:foreignobject|iframe|object|embed|image|use|animate)\b|javascript\s*:|@import|url\s*\(|href\s*=|on[a-z]+\s*=/.test(sample)) return false;
    }
    return true;
  }
  // Returns a safe CSS string whose asset references point at immutable local routes.
  function processCss(input, assets, themeId) {
    const source = normalizeCss(input);
    check(utf8Length(source) <= maxCssBytes, 'style.css 不能超过 256 KiB。');
    check(!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(source), 'CSS 不能包含控制字符。');
    check(!source.includes('\\'), 'CSS 不允许反斜杠转义。');
    // Remove comments while leaving quoted strings intact.
    let css = '';
    for (let i = 0; i < source.length;) {
      const c = source[i];
      if (c === '"' || c === "'") {
        let end = i + 1;
        while (end < source.length && source[end] !== c) {
          check(source[end] !== '\n' && source[end] !== '\r', 'CSS 字符串未闭合。');
          end++;
        }
        check(end < source.length, 'CSS 字符串未闭合。');
        css += source.slice(i, end + 1);
        i = end + 1;
      } else if (c === '/' && source[i + 1] === '*') {
        const end = source.indexOf('*/', i + 2);
        check(end !== -1, 'CSS 注释未闭合。');
        css += ' ';
        i = end + 2;
      } else css += source[i++];
    }
    // Mask strings and check bracket balance on actual code.
    let masked = '', braces = 0, parens = 0, brackets = 0;
    for (let i = 0; i < css.length; i++) {
      const c = css[i];
      if (c === '"' || c === "'") {
        let j = i + 1;
        while (j < css.length && css[j] !== c) {
          check(css[j] !== '\n' && css[j] !== '\r', 'CSS 字符串未闭合。');
          j++;
        }
        check(j < css.length, 'CSS 字符串未闭合。');
        masked += c + 'x'.repeat(j - i - 1) + c;
        i = j;
      } else {
        masked += c;
        if (c === '{') braces++;
        else if (c === '}') check(--braces >= 0, 'CSS 花括号不平衡。');
        else if (c === '(') parens++;
        else if (c === ')') check(--parens >= 0, 'CSS 圆括号不平衡。');
        else if (c === '[') brackets++;
        else if (c === ']') check(--brackets >= 0, 'CSS 方括号不平衡。');
      }
    }
    check(braces === 0 && parens === 0 && brackets === 0, 'CSS 括号不平衡。');
    const lower = masked.toLowerCase();
    check(!/@(?:import|charset|namespace|document|-moz-document|font-face)\b/.test(lower), 'CSS 不允许 @import、@charset、@namespace、@document 或 @font-face。');
    check(!/(?:\b(?:expression|image-set|cross-fade|element|paint|src)\b|-webkit-image-set)\s*\(/.test(lower), 'CSS 包含不支持的外部资源函数。');
    check(!/-moz-binding\s*:/.test(lower), 'CSS 不允许 -moz-binding。');
    const byPath = new Map(assets.map(item => [item.path, item]));
    let output = '';
    for (let i = 0; i < css.length;) {
      const c = css[i];
      if (c === '"' || c === "'") {
        const end = css.indexOf(c, i + 1);
        output += css.slice(i, end + 1);
        i = end + 1;
        continue;
      }
      if (lower.slice(i, i + 3) !== 'url' || /[a-z0-9_-]/.test(lower[i - 1] || '')) {
        output += c;
        i++;
        continue;
      }
      let j = i + 3;
      while (/\s/.test(css[j] || '')) j++;
      if (css[j] !== '(') {
        output += c;
        i++;
        continue;
      }
      j++;
      while (/\s/.test(css[j] || '')) j++;
      check(css[j] === '"', 'CSS 中 url() 只允许 url("assets/文件名") 或内联 data:image/svg+xml。');
      const end = css.indexOf('"', j + 1);
      check(end !== -1, 'CSS 中 url() 未闭合。');
      const path = css.slice(j + 1, end);
      let k = end + 1;
      while (/\s/.test(css[k] || '')) k++;
      check(css[k] === ')', 'CSS 中 url() 只允许 url("assets/文件名") 或内联 data:image/svg+xml。');
      if (safeSvgDataUri(path)) {
        output += `url("${path}")`;
      } else {
        const item = byPath.get(path);
        check(item, `CSS 引用了主题包中不存在的素材：${path}`);
        const filename = path.slice('assets/'.length);
        output += `url("/theme-studio/asset/${encodeURIComponent(themeId)}/${encodeURIComponent(filename)}?v=${item.sha256.slice(0, 12)}")`;
      }
      i = k + 1;
    }
    const wrapped = `@media screen and (forced-colors: none) {\n${output}\n}`;
    check(output.trim().length > 0, 'style.css 不能为空。');
    return wrapped;
  }
  function utf8Length(value) {
    if (typeof Buffer !== 'undefined') return Buffer.byteLength(value, 'utf8');
    return new TextEncoder().encode(value).length;
  }
  function theme(input) {
    if (input && typeof input === 'object' && input.kind === 'css') {
      fields(input, ['kind', 'schemaVersion', 'id', 'name', 'base', 'version', 'author', 'description', 'css', 'assets']);
      check(input.schemaVersion === 1, 'CSS 主题的 schemaVersion 必须为 1。');
      const result = optionalMeta(input, { kind: 'css', schemaVersion: 1, ...meta(input) });
      check(Array.isArray(input.assets) && input.assets.length <= maxAssets, `CSS 主题最多包含 ${maxAssets} 个素材。`);
      const assets = input.assets.map(asset);
      check(new Set(assets.map(item => item.path)).size === assets.length, '素材路径重复。');
      check(assets.reduce((sum, item) => sum + item.size, 0) <= maxTotalAssetBytes, '主题包素材解压后总大小不能超过 4 MiB。');
      check(typeof input.css === 'string', 'CSS 需要文本。');
      const css = normalizeCss(input.css);
      processCss(css, assets, result.id);
      result.css = css;
      result.assets = assets;
      return result;
    }
    fields(input, ['id', 'name', 'base', 'accent', 'deep', 'gold', 'glow', 'extra']);
    const { accent, deep, gold, glow, extra = '' } = input;
    const result = meta(input);
    check(extra === '', '配色主题不能包含自定义 CSS；请使用 CSS 主题。');
    check([accent, deep, gold].every(c => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)), 'accent、deep、gold 应为 #RRGGBB。');
    check(typeof glow === 'string' && /^#[0-9a-f]{8}$/i.test(glow), 'glow 应为带透明度的 #RRGGBBAA。');
    return { ...result, accent, deep, gold, glow };
  }
  function validDate(value) {
    if (typeof value !== 'string' || !/^(?:\d{4}-)?\d\d-\d\d$/.test(value)) return false;
    const date = value.length === 5 ? `2000-${value}` : value;
    const d = new Date(`${date}T00:00:00Z`);
    return !date.startsWith('0000') && Number.isFinite(+d) && d.toISOString().slice(0, 10) === date;
  }
  function validTime(s) {
    return typeof s === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s);
  }
  function toConfigId(id) {
    if (id === 'light' || id === 'native:light') return 'native:light';
    if (id === 'dark' || id === 'native:dark') return 'native:dark';
    return id;
  }
  function toChoiceId(id) {
    if (id === 'native:light' || id === 'light') return 'light';
    if (id === 'native:dark' || id === 'dark') return 'dark';
    return id;
  }
  function normalizeThemeChoice(value) {
    if (value === 'light' || value === 'native:light') return 'light';
    if (value === 'dark' || value === 'native:dark') return 'dark';
    return typeof value === 'string' ? value : null;
  }
  function config(input) {
    fields(input, ['enabled', 'defaultTheme', 'themes', 'schedule']);
    const { enabled, themes, schedule } = input;
    const defaultTheme = toConfigId(input.defaultTheme === undefined ? defaults.defaultTheme : input.defaultTheme);
    check(typeof enabled === 'boolean', '限定主题开关无效。');
    check(Array.isArray(themes) && themes.length >= 1 && themes.length <= maxThemes, `请保留 1–${maxThemes} 个主题。`);
    const clean = themes.map(theme);
    const ids = new Set(clean.map(t => t.id));
    check(ids.size === clean.length, '主题 ID 重复。');
    check(clean.reduce((sum, t) => sum + (t.kind === 'css' ? utf8Length(t.css) : 0), 0) <= maxTotalCssBytes, '全部 CSS 主题合计不能超过 1 MiB。');
    for (const t of nativeThemes) ids.add(t.id);
    check(ids.has(defaultTheme), '默认主题不存在。');
    check(Array.isArray(schedule) && schedule.length <= maxRules, `最多 ${maxRules} 条限定规则。`);
    const rules = schedule.map((item, i) => {
      fields(item, ['enabled', 'theme', 'start', 'end', 'startTime', 'endTime', 'priority']);
      const { enabled: on = true, theme: name, start, end, startTime = '00:00', endTime = '23:59', priority } = item;
      const label = `限定规则 ${i + 1}：`;
      check(typeof on === 'boolean' && ids.has(name), label + '开关或所选主题无效。');
      check(validDate(start) && validDate(end) && start.length === end.length, label + '请填写有效且格式一致的日期。');
      check(validTime(startTime) && validTime(endTime), label + '请填写有效的时、分。');
      check((start.length === 5 || start <= end) && (start !== end || startTime <= endTime), label + '结束时间不能早于开始时间。');
      check(Number.isInteger(priority) && Math.abs(priority) <= 9999, label + '优先级应为 -9999 至 9999 的整数。');
      return { enabled: on, theme: name, start, end, startTime, endTime, priority };
    });
    const limited = new Set(rules.map(r => r.theme).filter(id => !nativeThemes.some(t => t.id === id)));
    check(!limited.has(defaultTheme), '默认主题不能同时是限定主题；请为限定规则选择其他主题。');
    return { enabled, defaultTheme, themes: clean, schedule: rules };
  }
  function assetHashes(data) {
    const hashes = new Set();
    for (const item of data.themes) {
      if (item.kind === 'css') for (const file of item.assets) hashes.add(file.sha256);
    }
    return [...hashes];
  }

  function beijing(ms) {
    return new Date(ms + offset).toISOString().slice(0, 16);
  }
  function ruleMatches(rule, minute) {
    const key = rule.start.length === 5 ? minute.slice(5) : minute;
    const start = `${rule.start}T${rule.startTime}`, end = `${rule.end}T${rule.endTime}`;
    return start <= end ? start <= key && key <= end : key >= start || key <= end;
  }
  // Compare wall-clock minutes. Both endpoints are inclusive, including 23:59.
  function select(data, minute) {
    if (!data.enabled) return null;
    let winner = null;
    for (const r of data.schedule) {
      if (!r.enabled || (winner && r.priority <= winner.priority)) continue;
      if (ruleMatches(r, minute)) winner = r;
    }
    return winner;
  }
  function ruleKey(rule, minute) {
    let occurrenceYear;
    if (rule.start.length === 10) occurrenceYear = rule.start.slice(0, 4);
    else {
      const year = Number(minute.slice(0, 4));
      const md = minute.slice(5, 10);
      occurrenceYear = rule.start <= rule.end ? year : (md >= rule.start ? year : year - 1);
    }
    return [rule.theme, rule.start, rule.end, rule.startTime, rule.endTime, rule.priority, occurrenceYear].join('|');
  }
  function activeLimitedSet(data, minute) {
    const result = new Set();
    if (!data.enabled) return result;
    for (const rule of data.schedule) {
      if (rule.enabled && ruleMatches(rule, minute)) result.add(rule.theme);
    }
    return result;
  }
  function isLimitedTheme(data, id) {
    const configId = toConfigId(id);
    return !nativeThemes.some(t => t.id === configId)
      && data.themes.some(t => t.id === configId) && data.schedule.some(r => r.theme === configId);
  }
  function availableThemes(data, minute) {
    const active = activeLimitedSet(data, minute);
    const result = nativeThemes.map(t => ({ id: t.choiceId, name: t.name, base: t.base, kind: 'native', limited: false }));
    for (const t of data.themes) {
      const limited = isLimitedTheme(data, t.id);
      if (limited && !active.has(t.id)) continue;
      result.push({ id: t.id, name: t.name, base: t.base, kind: t.kind || 'palette', limited });
    }
    return result;
  }
  function themeByConfigId(data, id) {
    const configId = toConfigId(id);
    const native = nativeThemes.find(t => t.id === configId);
    if (native) return { configId: native.id, id: native.choiceId, name: native.name, base: native.base, custom: null };
    const custom = data.themes.find(t => t.id === configId);
    if (custom) return { configId: custom.id, id: custom.id, name: custom.name, base: custom.base, custom };
    return null;
  }
  function preferenceTheme(value, label) {
    check(typeof value === 'string' && (value === 'light' || value === 'dark' || /^[a-z][a-z0-9_-]{0,31}$/.test(value)), `${label}无效。`);
    return value;
  }
  function userPreference(input) {
    if (input === null || input === undefined) return {};
    fields(input, ['theme', 'override']);
    const result = {};
    if (input.theme !== undefined) result.theme = preferenceTheme(input.theme, '用户主题');
    if (input.override !== undefined) {
      fields(input.override, ['key', 'theme']);
      check(typeof input.override.key === 'string' && input.override.key.length >= 1 && input.override.key.length <= 200
        && !/[\x00-\x1f\x7f<>]/.test(input.override.key), '限定主题状态无效。');
      result.override = { key: input.override.key, theme: preferenceTheme(input.override.theme, '限定主题选择') };
    }
    return result;
  }
  function resolveUserTheme(data, minute, input) {
    const preference = userPreference(input);
    const available = availableThemes(data, minute);
    const active = select(data, minute);
    let chosen;
    let autoLimited = false;
    if (active) {
      const key = ruleKey(active, minute);
      if (preference.override && preference.override.key === key
        && available.some(t => t.id === preference.override.theme)) {
        chosen = preference.override.theme;
      } else {
        chosen = toChoiceId(active.theme);
        autoLimited = true;
      }
    } else {
      const preferred = preference.theme;
      if (preferred && available.some(t => t.id === preferred)) chosen = preferred;
      else {
        const fallback = toChoiceId(data.defaultTheme);
        chosen = available.some(t => t.id === fallback) ? fallback : 'light';
      }
    }
    const picked = themeByConfigId(data, chosen) || themeByConfigId(data, 'light');
    return {
      id: picked.id,
      name: picked.name,
      base: picked.base,
      palette: picked.custom || null,
      rule: active || null,
      autoLimited,
      available,
      preference,
    };
  }
  function resolveTheme(data, minute, preference) {
    return resolveUserTheme(data, minute, preference);
  }
  function selectUserTheme(data, minute, input, requested) {
    const preference = userPreference(input);
    const requestedChoice = normalizeThemeChoice(requested);
    const available = availableThemes(data, minute);
    check(requestedChoice && available.some(t => t.id === requestedChoice), '该主题当前不可选择或尚未开放。');
    const active = select(data, minute);
    const next = {};
    if (preference.theme !== undefined) next.theme = preference.theme;
    if (active) {
      next.override = { key: ruleKey(active, minute), theme: requestedChoice };
      if (!isLimitedTheme(data, requestedChoice)) next.theme = requestedChoice;
    } else {
      next.theme = requestedChoice;
    }
    return next;
  }
  function css(input) {
    if (!input) return '';
    if (input.kind === 'css') {
      const clean = theme(input);
      return processCss(clean.css, clean.assets, clean.id);
    }
    const { accent, deep, gold, glow } = theme(input);
    return `@media screen and (forced-colors: none) {
      body {
        background-image: radial-gradient(ellipse at 10% 0%, ${glow}, transparent 55%),
          radial-gradient(ellipse at 96% 30%, ${glow}, transparent 46%) !important;
      }
      body .nav {
        background: radial-gradient(circle at 85% -60px, transparent 86px, ${gold}55 87px 88px, transparent 89px 103px, ${gold}33 104px 105px, transparent 106px),
          linear-gradient(115deg, ${deep}, ${accent} 62%, ${deep}) !important;
        box-shadow: inset 0 -2px ${gold} !important;
      }
      body .nav .nav__item, body .nav .nav__item > a, body .nav .nav__logo {
        color: white !important; background-color: transparent !important;
      }
      body .nav .nav__item:hover, body .nav .nav__item--active { box-shadow: inset 0 -4px ${gold} !important; }
      body .section { box-shadow: 0 2px 14px ${glow}, inset 0 2px ${accent}99 !important; }
      body .section__title { border-inline-start: 3px solid ${accent}; padding-inline-start: .55em; }
      body .button.primary:not(:disabled):not(.disabled) {
        background: linear-gradient(115deg, ${accent}, ${deep}) !important;
        color: white !important; border-color: ${accent} !important;
      }
      body .button.primary:not(:disabled):not(.disabled):hover { background: ${deep} !important; }
    }`;
  }
  const api = {
    adminHeader, defaults, nativeThemes, mimeByExt, maxThemes, maxRules, maxCssBytes, maxTotalCssBytes, maxAssets,
    maxAssetBytes, maxTotalAssetBytes, config, theme, manifest, asset, processCss, normalizeCss,
    beijing, ruleMatches, ruleKey, select, isLimitedTheme, availableThemes, resolveTheme,
    resolveUserTheme, selectUserTheme, userPreference, toConfigId, toChoiceId, css, assetHashes,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.HydroThemeStudio = api;
})();
