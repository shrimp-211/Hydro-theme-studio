'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { File } = require('node:buffer');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const api = require('./public/hydro-theme-studio/core');
const { readZip, writeZip, crc32 } = require('./lib/zip');
const packages = require('./lib/theme-package');
const defaults = () => api.config(api.defaults);
const DEFAULT_NOW = Date.parse('2026-12-16T02:00:00Z');
const fixtureDirs = new Set();
test.after(() => { for (const dir of fixtureDirs) fs.rmSync(dir, { recursive: true, force: true }); });

test('defaults: supplied Christmas and New Year themes replace lantern/frost', () => {
  const cfg = defaults();
  assert.deepEqual(cfg.themes.map(t => t.id), ['xmas-night', 'xmas-newyear']);
  assert.deepEqual(cfg.themes.map(t => t.name), ['暗夜·圣诞', '2027 元旦']);
  assert.ok(cfg.themes.every(t => t.kind === 'css' && t.base === 'dark' && t.assets.length === 0));
  assert.match(cfg.themes[0].css, /暗夜圣诞皮肤/);
  assert.match(cfg.themes[1].css, /2027 元旦皮肤/);
  assert.ok(!cfg.themes.some(t => ['lantern', 'frost'].includes(t.id)));
  assert.equal(cfg.defaultTheme, 'native:light');
  assert.ok(cfg.enabled);
  assert.equal(cfg.schedule.length, 2);
  assert.match(api.css(cfg.themes[0]), /forced-colors: none/);
  assert.match(api.css(cfg.themes[0]), /data:image\/svg\+xml/);
  assert.deepEqual(api.availableThemes(cfg, '2026-12-16T10:00').map(t => t.id), ['light', 'dark']);
  assert.deepEqual(api.availableThemes(cfg, '2026-12-24T10:00').map(t => t.id), ['light', 'dark', 'xmas-night']);
  assert.deepEqual(api.availableThemes(cfg, '2027-01-01T10:00').map(t => t.id), ['light', 'dark', 'xmas-newyear']);
  const resolved = api.resolveUserTheme(cfg, '2026-12-24T10:00', null);
  assert.equal(resolved.id, 'xmas-night');
  assert.equal(resolved.base, 'dark');
  assert.equal(resolved.autoLimited, true);
  assert.equal(resolved.palette.id, 'xmas-night');
});

test('user preference, limited auto-default, opt-out and revert', () => {
  const cfg = defaults();
  const normal = '2026-12-16T10:00', night = '2026-12-24T10:00', afterNight = '2026-12-26T10:00';
  const newyear = '2027-01-01T10:00', afterNewyear = '2027-01-04T10:00';
  const pref = { theme: 'dark' };
  assert.equal(api.resolveUserTheme(cfg, normal, pref).id, 'dark');
  let resolved = api.resolveUserTheme(cfg, night, pref);
  assert.equal(resolved.id, 'xmas-night');
  assert.equal(resolved.autoLimited, true);
  assert.equal(api.resolveUserTheme(cfg, afterNight, pref).id, 'dark');

  // Manual switch-back during a limited period overrides the automatic default and persists.
  let next = api.selectUserTheme(cfg, night, pref, 'dark');
  assert.deepEqual(next.theme, 'dark');
  assert.equal(next.override.theme, 'dark');
  resolved = api.resolveUserTheme(cfg, night, next);
  assert.equal(resolved.id, 'dark');
  assert.equal(resolved.autoLimited, false);
  assert.equal(api.resolveUserTheme(cfg, afterNight, next).id, 'dark');

  // Explicitly choosing the limited theme does not destroy the user's normal preference.
  next = api.selectUserTheme(cfg, night, { theme: 'light' }, 'xmas-night');
  assert.equal(next.theme, 'light');
  assert.equal(api.resolveUserTheme(cfg, night, next).id, 'xmas-night');
  assert.equal(api.resolveUserTheme(cfg, afterNight, next).id, 'light');

  // Choosing a regular theme during a limited period updates the preference used afterwards.
  next = api.selectUserTheme(cfg, newyear, { theme: 'light' }, 'dark');
  assert.equal(next.theme, 'dark');
  assert.equal(api.resolveUserTheme(cfg, newyear, next).id, 'dark');
  assert.equal(api.resolveUserTheme(cfg, afterNewyear, next).id, 'dark');

  // Limited themes cannot be selected outside their windows.
  assert.throws(() => api.selectUserTheme(cfg, normal, pref, 'xmas-night'), /不可选择|尚未开放/);
  assert.throws(() => api.selectUserTheme(cfg, afterNewyear, pref, 'xmas-newyear'), /不可选择|尚未开放/);
  assert.equal(api.selectUserTheme(cfg, normal, pref, 'native:dark').theme, 'dark');

  // An opt-out key belongs to one annual occurrence and does not leak into next year.
  const optOut = api.selectUserTheme(cfg, '2026-12-24T10:00', pref, 'dark');
  assert.notEqual(api.ruleKey(cfg.schedule[0], '2026-12-24T10:00'), api.ruleKey(cfg.schedule[0], '2027-12-24T10:00'));
  assert.equal(api.resolveUserTheme(cfg, '2027-12-24T10:00', optOut).id, 'xmas-night');

  // Guests without a preference get the default or the active limited theme.
  assert.equal(api.resolveUserTheme(cfg, normal, null).id, 'light');
  assert.equal(api.resolveUserTheme(cfg, night, null).id, 'xmas-night');
  assert.equal(api.resolveTheme(cfg, night).id, 'xmas-night');
});

test('cross-year recurrence, minute boundaries, negative priorities, ties and fallback', () => {
  const cfg = defaults();
  cfg.schedule = [
    { enabled: true, theme: 'xmas-night', start: '12-24', end: '01-02', startTime: '00:00', endTime: '23:59', priority: -2 },
    { enabled: true, theme: 'xmas-newyear', start: '2027-01-01', end: '2027-01-01', startTime: '09:30', endTime: '10:00', priority: -2 },
  ];
  const pick = t => api.select(api.config(cfg), t)?.theme;
  assert.equal(pick('2026-12-23T23:59'), undefined);
  assert.equal(pick('2026-12-24T00:00'), 'xmas-night');
  assert.equal(pick('2027-01-01T09:29'), 'xmas-night');
  assert.equal(pick('2027-01-01T09:30'), 'xmas-night');
  assert.equal(pick('2027-01-01T10:00'), 'xmas-night');
  assert.equal(pick('2027-01-01T10:01'), 'xmas-night');
  assert.equal(pick('2028-01-02T23:59'), 'xmas-night');
  assert.equal(pick('2028-01-03T00:00'), undefined);
  cfg.schedule.reverse();
  assert.equal(pick('2027-01-01T09:30'), 'xmas-newyear');
  cfg.schedule[0].priority++;
  assert.equal(pick('2027-01-01T09:30'), 'xmas-newyear');
  cfg.schedule[1].priority = 0;
  assert.equal(pick('2027-01-01T09:30'), 'xmas-night');
});

test('leap day single-minute recurrence', () => {
  const cfg = defaults();
  cfg.schedule = [{ enabled: true, theme: 'xmas-night', start: '02-29', end: '02-29', startTime: '07:12', endTime: '07:12', priority: 0 }];
  assert.equal(active(api.config(cfg), '2028-02-29T07:12:59+08:00'), 'xmas-night');
  assert.equal(active(api.config(cfg), '2028-02-29T07:13:00+08:00'), undefined);
  assert.equal(active(api.config(cfg), '2027-03-01T07:12:00+08:00'), undefined);
});

test('reject invalid rules, references and configuration sizes', () => {
  for (const changes of [
    { start: '2027-02-29' }, { start: '2027-01-01', end: '12-25' },
    { start: '02-30', end: '03-01' }, { endTime: '24:00' }, { startTime: '9:00' },
    { start: '12-25', end: '12-25', startTime: '09:00', endTime: '08:00' },
    { enabled: 'true' }, { priority: 1.5 }, { priority: null }, { theme: 'unknown' },
  ]) {
    const cfg = defaults();
    Object.assign(cfg.schedule[0], changes);
    assert.throws(() => api.config(cfg));
  }
  const cfg = defaults();
  assert.throws(() => api.config({ ...cfg, defaultTheme: 'xmas-night' }), /默认主题/);
  assert.throws(() => api.config({ ...cfg, themes: [...cfg.themes, ...cfg.themes] }));
  assert.throws(() => api.config({ ...cfg, schedule: Array(api.maxRules + 1).fill(cfg.schedule[0]) }));
  assert.throws(() => api.config({ ...cfg, themes: [] }));
  assert.deepEqual(api.config({ ...cfg, schedule: [] }).schedule, []);
});

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const sha = data => crypto.createHash('sha256').update(data).digest('hex');
const pngAsset = { path: 'assets/bg.png', sha256: sha(png), size: png.length, mime: 'image/png' };
const cssSource = 'body .nav { background-image: url("assets/bg.png") !important; }\n@keyframes fade { from { opacity: 0 } to { opacity: 1 } }\n';
const cssTheme = (overrides = {}) => api.theme({
  kind: 'css', schemaVersion: 1, id: 'spring', name: '春山 CSS', base: 'light',
  version: '1.0.0', author: 'Hydro', description: '示例 CSS 主题', css: cssSource, assets: [pngAsset], ...overrides,
});

test('palette validation, sample imports and round trips', () => {
  const sample = require('./examples/spring.json');
  assert.deepEqual(api.theme(sample), sample);
  assert.ok(api.css(sample).includes(sample.deep));
  for (const bad of [{ name: '<b>' }, { id: '__proto__' }, { extra: 'body{}' }, { script: 'hello' },
    { accent: 'red' }, { glow: '#fff' }, { deep: '#000000;display:none' }, { gold: ['#123456'] }]) {
    assert.throws(() => api.css({ ...sample, ...bad }));
  }
  const cfg = defaults();
  cfg.themes.push(sample);
  assert.deepEqual(api.config(JSON.parse(JSON.stringify(cfg))), cfg);
  for (const id of ['light', 'dark', 'default']) {
    assert.throws(() => api.theme({ ...sample, id }), /不能使用/);
  }
});

test('CSS themes: local assets, inline SVG limits, safe wrapping, metadata and caps', () => {
  const theme = cssTheme();
  assert.equal(theme.kind, 'css');
  assert.equal(theme.css, cssSource.trim());
  const rendered = api.css(theme);
  assert.match(rendered, /forced-colors: none/);
  assert.ok(rendered.includes(`/theme-studio/asset/spring/bg.png?v=${sha(png).slice(0, 12)}`));
  assert.ok(!rendered.includes('assets/bg.png'));
  assert.ok(rendered.includes('@keyframes fade'));
  assert.deepEqual(api.config({ ...defaults(), schedule: [], themes: [theme] }).themes[0], theme);
  assert.equal(api.assetHashes({ themes: [theme] })[0], sha(png));
  assert.equal(cssTheme({ css: '/* url("assets/missing.png") */ body { content: "}{"; color: red; }' }).id, 'spring');
  const safeSvg = 'body{background-image:url("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\'><circle r=\'2\'/></svg>")}';
  assert.equal(cssTheme({ css: safeSvg, assets: [] }).css, safeSvg);
  assert.ok(api.css(cssTheme({ css: safeSvg, assets: [] })).includes('data:image/svg+xml,'));
  assert.equal(cssTheme({ css: '@charset "utf-8";\nbody { color: red; }', assets: [] }).css, 'body { color: red; }');
  assert.equal(cssTheme({ css: '﻿@charset "utf-8";\nbody { color: red; }', assets: [] }).css, 'body { color: red; }');
  for (const css of [
    '@import url("assets/bg.png");', 'body{background:url("https://example.com/x.png")}',
    'body{background:url(assets/bg.png)}', "body{background:url('assets/bg.png')}",
    'body{background:url("data:image/png;base64,AAAA")}', 'body{background:url("assets/missing.png")}',
    'body{background:url("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\' onload=\'alert(1)\'></svg>")}',
    'body{background:url("data:image/svg+xml,<svg><script>alert(1)</script></svg>")}',
    'body{background:url("data:image/svg+xml,%3Csvg%3E%3Cscript%3Ealert(1)%3C/script%3E%3C/svg%3E")}',
    'body{background:url("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\'><image href=\'https://example.com/a.png\'/></svg>")}',
    'body{background:url("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\'><use href=\'#x\'/></svg>")}',
    '@font-face{src:url("assets/bg.png")}', 'body{background:image-set("https://x")}',
    'body{background:-webkit-image-set("https://x" 1x)}', 'body{width:expression(1)}',
    'body{-moz-binding:url("assets/bg.png")}', 'body{color:red\\;}', 'body{color:red', 'body{color:red}}',
    '/* open', 'body{content:"open}', '   ', 'body{} @charset "utf-8";', 'x'.repeat(api.maxCssBytes + 1),
  ]) assert.throws(() => cssTheme({ css }), css.slice(0, 50));
  assert.throws(() => cssTheme({ schemaVersion: 2 }));
  assert.throws(() => cssTheme({ base: 'auto' }));
  assert.throws(() => cssTheme({ version: '' }));
  assert.throws(() => cssTheme({ author: '<script>' }));
  assert.throws(() => cssTheme({ unknown: true }));
  assert.throws(() => api.manifest({ schemaVersion: 1, id: 'spring', name: 'ok', extra: 1 }));
  assert.throws(() => api.manifest({ schemaVersion: 2, id: 'spring', name: 'ok' }));
  for (const bad of [
    { path: 'assets/../bg.png' }, { path: 'assets/sub/bg.png' }, { path: 'assets/BG.png' },
    { path: 'assets/icon.svg' }, { path: 'assets/a.exe' }, { mime: 'text/html' },
    { sha256: 'xyz' }, { sha256: sha(png).toUpperCase() }, { size: 0 }, { size: api.maxAssetBytes + 1 },
    { size: 1.5 }, { extra: 1 },
  ]) assert.throws(() => cssTheme({ assets: [{ ...pngAsset, ...bad }] }), JSON.stringify(bad));
  assert.throws(() => cssTheme({ assets: [pngAsset, pngAsset] }));
  assert.throws(() => cssTheme({ assets: Array.from({ length: api.maxAssets + 1 }, (_, i) => ({ ...pngAsset, path: `assets/a${i}.png` })) }));
  const paddedCss = '.a{color:red}\n/*' + 'x'.repeat(230 * 1024) + '*/';
  const big = Array.from({ length: 5 }, (_, i) => cssTheme({ id: `big${i}`, assets: [], css: paddedCss }));
  assert.throws(() => api.config({ ...defaults(), schedule: [], themes: big }), /1 MiB/);
});

function manifest(overrides = {}) {
  return { schemaVersion: 1, id: 'spring', name: '春山 CSS', base: 'dark', version: '1.0.0', author: 'Hydro', description: 'ZIP 测试', ...overrides };
}
function makePackage({ header = manifest(), css = cssSource, assets = [{ name: 'assets/bg.png', data: png }], prefix = '', extra = [] } = {}) {
  return writeZip([
    { name: `${prefix}theme.json`, data: JSON.stringify(header) },
    { name: `${prefix}style.css`, data: css },
    ...assets.map(item => ({ name: `${prefix}${item.name}`, data: item.data, compress: false })),
    ...extra,
  ]);
}

test('ZIP reader/writer and CSS theme package standard', () => {
  const zip = makePackage();
  const { theme, blobs } = packages.parsePackage(zip);
  assert.equal(theme.kind, 'css');
  assert.equal(theme.id, 'spring');
  assert.equal(theme.base, 'dark');
  assert.equal(theme.version, '1.0.0');
  assert.deepEqual(theme.assets, [pngAsset]);
  assert.deepEqual(blobs[0].data, png);
  assert.equal(blobs[0].sha256, sha(png));
  const rebuilt = packages.buildPackage(theme, { [sha(png)]: png });
  assert.deepEqual(packages.parsePackage(rebuilt).theme, theme);
  assert.equal(packages.parsePackage(makePackage({ prefix: 'spring-package/' })).theme.id, 'spring');
  assert.equal(packages.parsePackage(makePackage({ css: '﻿body{color:red}' })).theme.css, 'body{color:red}');
  assert.equal(packages.parsePackage(makePackage({ css: 'body{color:red}', assets: [] })).theme.assets.length, 0);
  const stored = Buffer.from('hello'); const storedZip = writeZip([{ name: 'a/b.txt', data: stored }]);
  assert.deepEqual(readZip(storedZip)[0], { name: 'a/b.txt', data: stored });
  assert.equal(crc32(stored), crc32(Buffer.from('hello')));
  const compressible = Buffer.alloc(2000, 97), compressedZip = writeZip([{ name: 'a.txt', data: compressible }]);
  assert.deepEqual(readZip(compressedZip)[0].data, compressible);
  assert.ok(compressedZip.length < compressible.length);
  const sample = packages.parsePackage(fs.readFileSync(path.join(__dirname, 'examples/spring-css.zip')));
  assert.equal(sample.theme.id, 'spring-css');
  assert.deepEqual(sample.theme.assets.map(item => item.path), ['assets/pattern.png']);
  assert.ok(api.css(sample.theme).includes('/theme-studio/asset/spring-css/pattern.png?v='));
});

test('ZIP/package rejects traversal, extras, bad manifests, unsafe CSS and corrupt archives', () => {
  const badPackage = (options, pattern) => assert.throws(() => packages.parsePackage(makePackage(options)), pattern);
  badPackage({ header: manifest({ schemaVersion: 2 }) }, /schemaVersion/);
  badPackage({ header: manifest({ unknown: 1 }) }, /仅支持字段/);
  badPackage({ extra: [{ name: 'README.txt', data: 'hi' }] }, /标准之外/);
  badPackage({ extra: [{ name: 'assets/sub/x.png', data: png }] }, /标准之外/);
  badPackage({ extra: [{ name: 'assets/icon.svg', data: '<svg/>' }] }, /标准之外/);
  badPackage({ extra: [{ name: 'assets/BG.PNG', data: png }] }, /标准之外/);
  badPackage({ extra: [{ name: '../theme.json', data: '{}' }] }, /路径无效/);
  badPackage({ extra: [{ name: 'assets//x.png', data: png }] }, /路径无效/);
  badPackage({ assets: [{ name: 'assets/bg.png', data: Buffer.from('not a png') }] }, /扩展名不符/);
  badPackage({ css: 'body{background:url("https://evil.example/a.png")}' }, /不存在|只允许/);
  badPackage({ css: '@import "x.css";' }, /不允许/);
  assert.throws(() => packages.parsePackage(makePackage({ header: manifest({ id: 'Bad ID' }) })), /主题 ID/);
  assert.throws(() => packages.parsePackage(makePackage({ css: 'body{background:url("assets/bg.png")}', assets: [] })), /不存在/);
  assert.throws(() => packages.parsePackage(writeZip([{ name: 'theme.json', data: '{}' }])), /style.css/);
  assert.throws(() => packages.parsePackage(writeZip([{ name: 'style.css', data: 'x' }])), /theme.json/);
  assert.throws(() => packages.parsePackage(writeZip([{ name: 'theme.json', data: '{bad' }, { name: 'style.css', data: 'x' }])), /JSON/);
  assert.throws(() => packages.parsePackage(Buffer.alloc(packages.limits.packageBytes + 1)), /5 MiB/);
  const mixed = writeZip([{ name: 'wrap/theme.json', data: '{}' }, { name: 'wrap/style.css', data: 'x' }, { name: 'README', data: 'x' }]);
  assert.throws(() => packages.parsePackage(mixed), /theme\.json|顶级目录/);
  assert.throws(() => readZip(writeZip([{ name: 'theme.json', data: '{}' }, { name: 'theme.json', data: '{}' }])), /重复/);
  const base = makePackage();

  let buf = Buffer.from(base);
  let eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let cd = buf.readUInt32LE(eocd + 16);
  buf.writeUInt16LE(1, cd + 8);
  assert.throws(() => readZip(buf), /加密/);
  buf = Buffer.from(base); buf.writeUInt16LE(99, cd + 10);
  assert.throws(() => readZip(buf), /Deflate/);
  buf = Buffer.from(base); buf.writeUInt32LE(0xffffffff, cd + 20);
  assert.throws(() => readZip(buf), /ZIP64|限制/);
  const bomb = Buffer.from(base);
  bomb.writeUInt32LE(0x7fffffff, cd + 24);
  assert.throws(() => readZip(bomb), /限制/);
  const corrupt = Buffer.from(base);
  const local = corrupt.readUInt32LE(cd + 42);
  const nameLen = corrupt.readUInt16LE(cd + 28), extraLen = corrupt.readUInt16LE(cd + 30);
  const pngOffset = local + 30 + corrupt.readUInt16LE(local + 26) + corrupt.readUInt16LE(local + 28);
  assert.ok(nameLen > 0 && extraLen >= 0);
  corrupt[pngOffset + png.length - 1] ^= 1;
  assert.throws(() => readZip(corrupt), /CRC/);
  assert.throws(() => readZip(Buffer.from('not a zip')), /ZIP/);
});

// Exercise the plugin against small stand-ins for Hydro routes and a real plugin-private data directory.
// No ctx.db is supplied: any database access would fail these tests.
function fixture(options = {}) {
  const routes = {}, hooks = {}, menu = [];
  const clock = { value: options.now ?? DEFAULT_NOW, set(value) { this.value = value; }, now() { return this.value; } };
  const dataDir = options.dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'hts-plugin-data-'));
  fixtureDirs.add(dataDir);
  const storePath = path.join(dataDir, 'store.json');
  const usersPath = path.join(dataDir, 'users.json');
  function routeUrl(name, kwargs = {}) {
    if (name === 'manage_theme_studio') return '/manage/theme-studio';
    if (name === 'theme_studio_current') return '/theme-studio/current';
    if (name === 'set_theme') return `/set_theme/${kwargs.theme ?? ''}`;
    return `/${name}`;
  }
  class Handler {
    response = { status: undefined, body: undefined, type: undefined, headers: {}, addHeader(k, v) { this.headers[k] = v; } };
    request = { method: 'get', headers: {}, body: undefined, files: undefined, path: '/manage/theme-studio', json: false };
    checkPriv(p) { if (!this.admin || p !== 42) throw new Error('forbidden'); }
    binary(data, name) { this.response.body = data; this.response.type = 'application/octet-stream'; this.binaryName = name; }
    url(name, kwargs) { return routeUrl(name, kwargs); }
  }
  const exports = {};
  const source = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  vm.runInNewContext(source, {
    exports, console, Date: { now: () => clock.now() }, Buffer, setTimeout, __dirname,
    process: { env: { HYDRO_THEME_STUDIO_DATA: dataDir } },
    require: name => name === 'hydrooj'
      ? { Handler, PRIV: { PRIV_EDIT_SYSTEM: 42 } } : require(name),
  });
  exports.apply({
    Route: (name, url, Type, priv) => { routes[name] = { Type, priv, url }; },
    injectUI: (...args) => menu.push(args),
    on: (name, hook) => { hooks[name] = hook; },
  });
  function create(name, options = {}) {
    const h = new routes[name].Type();
    h.admin = options.admin !== false;
    h.user = options.user || { _id: 0, theme: 'default' };
    h.request = {
      method: options.method || 'get', headers: options.headers || {}, body: options.body,
      files: options.files, path: options.path || '/manage/theme-studio', json: !!options.json,
    };
    return h;
  }
  async function admin(body, headers, allowed = true) {
    const h = create('manage_theme_studio', {
      admin: allowed, method: body ? 'post' : 'get', body,
      headers: headers || (body ? { 'x-hydro-theme-studio': 'save', 'content-type': 'application/json' } : {}),
    });
    await h.prepare();
    if (body) await h.post(); else await h.get();
    return h.response;
  }
  async function setTheme(uid, theme, referer = '/') {
    const h = {
      user: { _id: uid, theme: 'default' }, args: { theme },
      request: { method: 'get', path: `/set_theme/${theme}`, headers: { referer } },
      response: {},
    };
    await hooks['handler/before/SetTheme'](h);
    return h.response;
  }
  function page(user, requestPath = '/') {
    return {
      user, request: { method: 'get', path: requestPath }, response: { template: 'main.html' },
      UiContext: {}, url: routeUrl,
    };
  }
  const getDoc = () => fs.existsSync(storePath) ? JSON.parse(fs.readFileSync(storePath, 'utf8')) : null;
  const setDoc = value => {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(storePath, JSON.stringify(value));
  };
  const getUsers = () => fs.existsSync(usersPath) ? (JSON.parse(fs.readFileSync(usersPath, 'utf8')).users || {}) : {};
  const putAsset = (hash, data) => {
    fs.mkdirSync(path.join(dataDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'assets', hash), data);
  };
  return { routes, menu, hooks, admin, create, setTheme, page, clock, dataDir, getDoc, setDoc, getUsers, putAsset };
}

test('control panel registration, GET/POST permission and request validation', async () => {
  const { admin, menu, routes } = fixture();
  assert.equal(menu[0][0], 'ControlPanel');
  assert.equal(menu[0][1], 'manage_theme_studio');
  assert.equal(routes.manage_theme_studio.url, '/manage/theme-studio');
  assert.equal(routes.manage_theme_studio.priv, 42);
  for (const name of ['manage_theme_studio_upload', 'manage_theme_studio_download', 'manage_theme_studio_emergency']) assert.equal(routes[name].priv, 42);
  await assert.rejects(admin(null, null, false), /forbidden/);
  await assert.rejects(admin({}, null, false), /forbidden/);
  assert.equal((await admin({}, {})).status, 403);
  const headers = { 'x-hydro-theme-studio': 'save', 'content-type': 'application/json' };
  for (const invalid of [{ 'sec-fetch-site': 'cross-site' }, { 'content-type': 'text/plain' }, { 'x-hydro-theme-studio': 'upload' }]) {
    assert.equal((await admin({ revision: 0, config: defaults() }, { ...headers, ...invalid })).status, 403);
  }
  assert.equal((await admin({ revision: 0, config: {} })).status, 400);
  assert.equal((await admin()).template, 'manage_theme_studio.html');
});

test('control panel sends browser requests accepted by save, ZIP upload and emergency handlers', async () => {
  const fx = fixture();
  fx.setDoc({ revision: 0, config: { ...defaults(), schedule: [] } });
  const nodes = new Map();
  function field(selector) {
    if (!nodes.has(selector)) nodes.set(selector, {
      id: selector.slice(1), dataset: {}, value: '', classList: { add() {}, remove() {}, toggle() {} },
      replaceChildren() {}, add() {},
    });
    return nodes.get(selector);
  }
  const root = {
    dataset: { url: '/manage/theme-studio', upload: '/manage/theme-studio/upload', emergency: '/manage/theme-studio/emergency' },
    hasAttribute: () => false, querySelector: field, querySelectorAll: () => [],
  };
  const initial = await fx.admin();
  let rejectSave = true;
  const fetch = async (url, options) => {
    // Let Fetch normalize header names and generate the multipart boundary, as in a browser.
    const req = new Request(new URL(url, 'https://hydro.test'), options);
    const headers = Object.fromEntries(req.headers);
    headers['sec-fetch-site'] = 'same-origin';
    const route = Object.keys(fx.routes).find(name => fx.routes[name].url === url);
    const method = req.method.toLowerCase();
    if (method === 'get') return Response.json(initial.body);
    if (rejectSave && url === root.dataset.url) return new Response('<html>Too large</html>', { status: 413 });
    const request = { method, headers };
    if (method === 'post' && url === root.dataset.upload) {
      const file = (await req.formData()).get('file');
      const filepath = path.join(fx.dataDir, 'upload.zip');
      fs.writeFileSync(filepath, Buffer.from(await file.arrayBuffer()));
      request.files = { file: { filepath, originalFilename: file.name, size: file.size } };
    } else if (method === 'post') request.body = await req.json();
    const h = fx.create(route, request);
    await h.prepare();
    await h[method]();
    return Response.json(h.response.body, { status: h.response.status || 200 });
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'public/hydro-theme-studio/admin.js'), 'utf8'), {
    window: { HydroThemeStudio: api, addEventListener() {}, dispatchEvent() {} },
    document: { getElementById: () => root }, fetch, FormData, TextEncoder, Event,
    Option: class {}, confirm: () => true, setInterval() {},
  });
  await new Promise(resolve => setImmediate(resolve));
  const message = () => field('#hts-message').textContent;
  const save = field('#hts-save');
  assert.equal(typeof save.onclick, 'function', root.textContent);
  field('#hts-default').onchange({ target: { value: 'native:dark' } });
  await save.onclick();
  assert.match(message(), /提交内容过大/);
  assert.equal(save.disabled, false);
  assert.equal(fx.getDoc().revision, 0);
  rejectSave = false;
  await save.onclick();
  assert.equal(fx.getDoc().config.defaultTheme, 'native:dark', message());
  assert.equal(fx.getDoc().revision, 1);

  const input = field('#hts-file');
  input.files = [new File([makePackage()], 'spring.zip')];
  field('#hts-enabled').onchange({ target: { checked: false } });
  const pending = input.onchange();
  assert.equal(field('#hts-form').disabled, true);
  assert.equal(save.disabled, true);
  await pending;
  assert.equal(save.disabled, false, message());
  await save.onclick();
  assert.equal(fx.getDoc().config.themes.length, 3, message());
  assert.equal(fx.getDoc().config.enabled, false);
  assert.equal(fx.getDoc().revision, 2);

  await field('#hts-emergency').onclick();
  assert.equal(fx.getDoc().config.defaultTheme, 'native:light', message());
  assert.equal(fx.getDoc().revision, 3);
  assert.equal(save.disabled, true);
});

test('users choose their own theme; limited theme auto-applies, can be overridden and reverts', async () => {
  const fx = fixture();
  const { hooks } = fx;
  assert.equal((await fx.setTheme(1, 'dark', '/')).redirect, '/');
  assert.deepEqual(fx.getUsers()['1'], { theme: 'dark' });
  let page = fx.page({ _id: 1 });
  await hooks['handler/after'](page);
  assert.equal(page.user.theme, 'dark');
  assert.equal(page.UiContext.themeStudio.effective, 'dark');
  assert.equal(page.UiContext.themeStudio.css, '');
  assert.equal(page.UiContext.themeStudio.setThemeUrl, '/set_theme/__THEME__');
  assert.ok(page.UiContext.themeStudio.themes.some(t => t.id === 'dark'));

  let guest = fx.page({ _id: 0 });
  await hooks['handler/after'](guest);
  assert.equal(guest.UiContext.themeStudio.effective, 'light');
  assert.equal(guest.user.theme, 'light');
  let other = fx.page({ _id: 2 });
  await hooks['handler/after'](other);
  assert.equal(other.UiContext.themeStudio.effective, 'light');

  // Christmas window starts: everyone is auto-switched, but saved preferences are untouched.
  fx.clock.set(Date.parse('2026-12-24T02:00:00Z'));
  page = fx.page({ _id: 1 });
  await hooks['handler/after'](page);
  assert.equal(page.UiContext.themeStudio.effective, 'xmas-night');
  assert.equal(page.user.theme, 'dark');
  assert.equal(page.UiContext.themeStudio.limited.auto, true);
  assert.ok(page.UiContext.themeStudio.themes.some(t => t.id === 'xmas-night'));
  assert.match(page.UiContext.themeStudio.css, /data:image\/svg\+xml/);
  other = fx.page({ _id: 2 });
  await hooks['handler/after'](other);
  assert.equal(other.UiContext.themeStudio.effective, 'xmas-night');

  // User 1 switches back during the window; that preference persists after the window.
  const res = await fx.setTheme(1, 'light', '/problems');
  assert.equal(res.redirect, '/problems');
  assert.equal(fx.getUsers()['1'].theme, 'light');
  assert.ok(fx.getUsers()['1'].override);
  page = fx.page({ _id: 1 });
  await hooks['handler/after'](page);
  assert.equal(page.UiContext.themeStudio.effective, 'light');
  assert.equal(page.UiContext.themeStudio.css, '');
  fx.clock.set(Date.parse('2026-12-26T02:00:00Z'));
  page = fx.page({ _id: 1 });
  await hooks['handler/after'](page);
  assert.equal(page.UiContext.themeStudio.effective, 'light');

  // User 3 chooses dark before New Year, gets the limited theme automatically, then gets dark back.
  fx.clock.set(DEFAULT_NOW);
  await fx.setTheme(3, 'dark', '/');
  fx.clock.set(Date.parse('2027-01-01T02:00:00Z'));
  page = fx.page({ _id: 3 });
  await hooks['handler/after'](page);
  assert.equal(page.UiContext.themeStudio.effective, 'xmas-newyear');
  assert.equal(page.UiContext.themeStudio.limited.auto, true);
  fx.clock.set(Date.parse('2027-01-04T02:00:00Z'));
  page = fx.page({ _id: 3 });
  await hooks['handler/after'](page);
  assert.equal(page.UiContext.themeStudio.effective, 'dark');
  assert.equal(page.user.theme, 'dark');

  // Limited themes are rejected outside their dates; guests cannot save a theme.
  fx.clock.set(DEFAULT_NOW);
  const before = JSON.stringify(fx.getUsers());
  const rejected = await fx.setTheme(3, 'xmas-newyear', '/');
  assert.equal(rejected.status, 403);
  assert.equal(JSON.stringify(fx.getUsers()), before);
  assert.equal((await fx.setTheme(0, 'dark', '/')).status, 403);
});

test('home settings still ignore the native theme preference; only private storage changes', async () => {
  const fx = fixture();
  const req = { user: { _id: 1 }, response: {}, args: { theme: 'dark', viewLang: 'zh', booleanKeys: { theme: true, rounded: true } } };
  await fx.hooks['handler/before/HomeSettings#post'](req);
  assert.deepEqual(req.args, { viewLang: 'zh', booleanKeys: { rounded: true } });
  const settings = [{ key: 'theme' }, { key: 'viewLang' }];
  req.response.body = { settings, category: 'preference' };
  await fx.hooks['handler/after/HomeSettings#get'](req);
  assert.equal(settings.length, 2);
  assert.deepEqual(req.response.body.settings, [{ key: 'viewLang' }]);
  assert.deepEqual(fx.getUsers(), {});
});

test('persist, prevent stale writes, expose per-user state in JSON and UiContext', async () => {
  const fx = fixture();
  const { admin, hooks, create } = fx;
  const config = defaults();
  config.enabled = false;
  assert.equal((await admin({ revision: 0, config })).body.revision, 1);
  assert.equal((await admin({ revision: 0, config })).status, 409);
  assert.deepEqual((await admin()).body.config, config);
  await fx.setTheme(1, 'dark', '/');
  const h = create('theme_studio_current', { user: { _id: 1 } });
  await h.get();
  assert.equal(h.response.body.theme, 'dark');
  assert.equal(h.response.body.effective, 'dark');
  assert.ok(Array.isArray(h.response.body.themes));
  assert.equal(h.response.body.setThemeUrl, '/set_theme/__THEME__');
  assert.deepEqual(Object.keys(h.response.body).sort(), ['css', 'effective', 'limited', 'name', 'refreshIn', 'setThemeUrl', 'theme', 'themes']);
  const page = fx.page({ _id: 1 });
  await hooks['handler/after'](page);
  assert.equal(page.UiContext.themeStudio.css, h.response.body.css);
  assert.equal(page.UiContext.themeStudio.effective, 'dark');
  // Control panel pages keep their native palette but never receive custom CSS.
  for (const p of ['/manage/theme-studio', '/d/system/manage/dashboard']) {
    const panel = fx.page({ _id: 1 }, p);
    await hooks['handler/after'](panel);
    assert.equal(panel.UiContext.themeStudio.css, '');
    assert.equal(panel.user.theme, 'dark');
  }
  const unknown = create('theme_studio_current', { user: { _id: 99 } });
  await unknown.get();
  assert.equal(unknown.response.body.effective, 'light');
});

test('ZIP upload stores assets, save verifies them, asset endpoint and download are bounded', async t => {
  const fx = fixture();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hts-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const zip = makePackage();
  const filepath = path.join(dir, 'spring.zip');
  fs.writeFileSync(filepath, zip);
  const upload = (opts = {}) => fx.create('manage_theme_studio_upload', {
    admin: opts.admin !== false, method: 'post',
    headers: opts.headers || { 'x-hydro-theme-studio': 'upload', 'content-type': 'multipart/form-data; boundary=x' },
    files: 'files' in opts ? opts.files : { file: { filepath, originalFilename: 'spring.zip', size: zip.length } },
  });
  await assert.rejects(async () => { const h = upload({ admin: false }); await h.prepare(); await h.post(); }, /forbidden/);
  let h = upload({ headers: {} }); await h.prepare(); await h.post(); assert.equal(h.response.status, 403);
  h = upload({ files: {} }); await h.prepare(); await h.post(); assert.equal(h.response.status, 400);
  h = upload({ files: { file: { filepath, originalFilename: 'spring.rar', size: zip.length } } }); await h.prepare(); await h.post(); assert.equal(h.response.status, 400);
  h = upload({ files: { file: { filepath, originalFilename: 'spring.zip', size: packages.limits.packageBytes + 1 } } }); await h.prepare(); await h.post(); assert.equal(h.response.status, 413);
  const badPath = path.join(dir, 'bad.zip'); fs.writeFileSync(badPath, 'not a zip');
  h = upload({ files: { file: { filepath: badPath, originalFilename: 'bad.zip', size: 8 } } }); await h.prepare(); await h.post();
  assert.equal(h.response.status, 400); assert.match(h.response.body.message, /ZIP/);
  h = upload({ headers: { 'x-hydro-theme-studio': 'save', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' } });
  await h.prepare(); await h.post(); assert.equal(h.response.status, 403);

  h = upload(); await h.prepare(); await h.post();
  assert.equal(h.response.status, undefined);
  const theme = h.response.body.theme;
  assert.equal(theme.kind, 'css');
  assert.equal(theme.id, 'spring');
  const stored = path.join(fx.dataDir, 'assets', sha(png));
  assert.deepEqual(fs.readdirSync(path.join(fx.dataDir, 'assets')), [sha(png)]);
  assert.deepEqual(fs.readFileSync(stored), png);
  assert.equal(fs.existsSync(path.join(fx.dataDir, 'store.json')), false);
  let asset = fx.create('theme_studio_asset');
  await asset.get({ theme: 'spring', file: 'bg.png' });
  assert.equal(asset.response.status, 404);

  const config = api.config({ ...defaults(), schedule: [], enabled: false, defaultTheme: 'spring', themes: [...defaults().themes, theme] });
  assert.equal((await fx.admin({ revision: 0, config })).body.revision, 1);
  asset = fx.create('theme_studio_asset'); await asset.get({ theme: 'spring', file: 'bg.png' });
  assert.deepEqual(asset.response.body, png); assert.equal(asset.response.type, 'image/png');
  assert.match(asset.response.headers['Cache-Control'], /immutable/);
  assert.equal(asset.response.headers['X-Content-Type-Options'], 'nosniff');
  for (const args of [{ theme: 'spring', file: 'nope.png' }, { theme: 'spring', file: '../bg.png' }, { theme: 'lantern', file: 'bg.png' }, { theme: 'spring', file: 'bg.svg' }]) {
    const bad = fx.create('theme_studio_asset'); await bad.get(args); assert.equal(bad.response.status, 404, JSON.stringify(args));
  }
  await fx.setTheme(1, 'spring', '/');
  const current = fx.create('theme_studio_current', { user: { _id: 1 } }); await current.get();
  assert.equal(current.response.body.theme, 'dark');
  assert.equal(current.response.body.effective, 'spring');
  assert.ok(current.response.body.css.includes(`/theme-studio/asset/spring/bg.png?v=${sha(png).slice(0, 12)}`));
  const page = fx.page({ _id: 1 }, '/theme-studio/asset/spring/bg.png');
  await fx.hooks['handler/after'](page);
  assert.equal(page.UiContext.themeStudio.css, current.response.body.css);

  const download = fx.create('manage_theme_studio_download'); await download.prepare(); await download.get({ id: 'spring' });
  assert.equal(download.binaryName, 'spring.zip');
  assert.equal(download.response.type, 'application/octet-stream');
  assert.deepEqual(packages.parsePackage(download.response.body).theme, theme);
  const paletteDownload = fx.create('manage_theme_studio_download'); await paletteDownload.prepare();
  await paletteDownload.get({ id: 'no-such-theme' }); assert.equal(paletteDownload.response.status, 404);

  const fake = cssTheme({ id: 'fake', assets: [{ ...pngAsset, sha256: 'b'.repeat(64) }] });
  const missing = api.config({ ...config, themes: [...config.themes, fake] });
  const rejected = await fx.admin({ revision: 1, config: missing });
  assert.equal(rejected.status, 400); assert.match(rejected.body.message, /素材缺失/);
  assert.equal(fx.getDoc().revision, 1);
});

test('plugin-private storage survives reload and deleting it restores untouched defaults', async () => {
  const fx = fixture();
  const config = { ...defaults(), enabled: false, defaultTheme: 'native:dark' };
  assert.equal((await fx.admin({ revision: 0, config })).body.revision, 1);
  await fx.setTheme(1, 'dark', '/');
  const stored = fx.getDoc();
  assert.equal(stored.revision, 1);
  assert.equal(stored.config.defaultTheme, 'native:dark');
  const reloaded = fixture({ dataDir: fx.dataDir, now: fx.clock.now() });
  assert.deepEqual((await reloaded.admin()).body.config, config);
  const page = reloaded.page({ _id: 1 });
  await reloaded.hooks['handler/after'](page);
  assert.equal(page.UiContext.themeStudio.effective, 'dark');
  // Removing the plugin directory removes its data directory and every user preference with it.
  fs.rmSync(fx.dataDir, { recursive: true, force: true });
  const clean = fixture({ dataDir: fx.dataDir });
  const initial = await clean.admin();
  assert.equal(initial.body.revision, 0);
  assert.equal(initial.body.config.defaultTheme, 'native:light');
  assert.equal(initial.body.config.enabled, true);
  const current = clean.create('theme_studio_current', { user: { _id: 1 } });
  await current.get();
  assert.equal(current.response.body.theme, 'light');
  assert.equal(current.response.body.css, '');
});

test('emergency restore selects native light, pauses limited themes, preserves definitions and resets users', async () => {
  const fx = fixture();
  const config = defaults();
  config.defaultTheme = 'native:dark';
  await fx.admin({ revision: 0, config });
  await fx.setTheme(1, 'dark', '/');
  fx.clock.set(Date.parse('2027-01-01T02:00:00Z'));
  let page = fx.page({ _id: 1 });
  await fx.hooks['handler/after'](page);
  assert.equal(page.UiContext.themeStudio.effective, 'xmas-newyear');
  assert.deepEqual(Object.keys(fx.getUsers()), ['1']);
  const emergency = (body, headers) => fx.create('manage_theme_studio_emergency', { method: 'post', body, headers });
  let h = emergency({ confirm: 'native' }, { 'content-type': 'application/json' }); await h.prepare(); await h.post(); assert.equal(h.response.status, 403);
  h = emergency({ confirm: 'wrong' }, { 'content-type': 'application/x-www-form-urlencoded' }); await h.prepare(); await h.post(); assert.equal(h.response.status, 403);
  h = emergency({ confirm: 'native' }, { 'content-type': 'application/json', 'x-hydro-theme-studio': 'emergency', 'sec-fetch-site': 'cross-site' });
  await h.prepare(); await h.post(); assert.equal(h.response.status, 403);
  h = emergency({ confirm: 'native' }, { 'content-type': 'application/json', 'x-hydro-theme-studio': 'emergency' });
  await h.prepare(); await h.post();
  assert.equal(h.response.body.config.enabled, false);
  assert.equal(h.response.body.config.defaultTheme, 'native:light');
  assert.deepEqual(h.response.body.config.themes, config.themes);
  assert.deepEqual(h.response.body.config.schedule, config.schedule);
  assert.deepEqual(fx.getUsers(), {});
  const current = fx.create('theme_studio_current', { user: { _id: 1 } }); await current.get();
  assert.equal(current.response.body.theme, 'light');
  assert.equal(current.response.body.css, '');
  page = fx.page({ _id: 1 });
  await fx.hooks['handler/after'](page);
  assert.equal(page.UiContext.themeStudio.effective, 'light');
  const emergPage = fx.create('manage_theme_studio_emergency'); await emergPage.prepare(); await emergPage.get();
  assert.equal(emergPage.response.template, 'manage_theme_studio_emergency.html');
  assert.ok(fs.readFileSync(path.join(__dirname, 'templates/manage_theme_studio_emergency.html'), 'utf8').includes('name="confirm" value="native"'));
  h = emergency({ confirm: 'native' }, { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' });
  await h.prepare(); await h.post();
  assert.equal(h.response.redirect, '/manage/theme-studio');
  fx.setDoc({ revision: 7, config: { broken: true } });
  h = emergency({ confirm: 'native' }, { 'content-type': 'application/json', 'x-hydro-theme-studio': 'emergency' });
  await h.prepare(); await h.post();
  assert.equal(h.response.body.revision, 8);
  assert.equal(h.response.body.config.defaultTheme, 'native:light');
  assert.equal(h.response.body.config.enabled, false);
  assert.ok(Array.isArray(h.response.body.config.themes) && h.response.body.config.themes.length === 2);
});

test('frontend: first paint, native classes, theme menu, refresh on save, expiry, hidden tab, protected manage page', async () => {
  const timers = new Map(), events = new Map(), nodes = new Set();
  const listeners = { addEventListener(k, f) { events.set(k, f); }, removeEventListener(k) { events.delete(k); } };
  const menu = { children: [], replaceChildren(...items) { this.children = items; } };
  let observerCallback, disconnected = false;
  class MutationObserver {
    constructor(callback) { observerCallback = callback; }
    observe() { disconnected = false; }
    disconnect() { disconnected = true; }
  }
  const makeElement = tag => {
    const el = {
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      querySelector(selector) { return this.children.find(child => child.tagName === selector); },
      tagName: tag, className: '', textContent: '', href: '', attrs: {}, children: [], isConnected: false,
      appendChild(child) { this.children.push(child); return child; },
      setAttribute(k, v) { this.attrs[k] = v; },
      remove() { this.isConnected = false; nodes.delete(this); if (this.parentNode) this.parentNode.children = []; },
    };
    return el;
  };
  const window = {
    ...listeners, UserContext: {},
    UiContext: JSON.stringify({ themeStudio: {
      url: '/current', setThemeUrl: '/set_theme/__THEME__', theme: 'dark', css: 'active', refreshIn: 250,
      effective: 'xmas-night', themes: [
        { id: 'light', name: 'Hydro 原生浅色' }, { id: 'dark', name: 'Hydro 原生深色' },
        { id: 'xmas-night', name: '暗夜·圣诞', limited: true },
      ],
    } }),
    setTimeout(f, ms) { timers.set(f, ms); return f; }, clearTimeout(f) { timers.delete(f); },
  };
  const classes = new Set(['theme--dark', 'layout--basic']);
  const document = {
    readyState: 'complete',
    documentElement: { dataset: {}, classList: {
      contains: k => classes.has(k), add: k => classes.add(k), remove: (...keys) => keys.forEach(k => classes.delete(k)),
    } },
    querySelector: () => null,
    getElementById: id => id === 'menu-footer-theme' ? menu : null,
    createElement: makeElement,
    ...listeners, head: { appendChild(n) { n.isConnected = true; nodes.add(n); } },
  };
  let response = { theme: 'light', css: '', refreshIn: 60000, effective: 'light', themes: [
    { id: 'light', name: 'Hydro 原生浅色' }, { id: 'dark', name: 'Hydro 原生深色' },
  ] };
  const location = { pathname: '/', assign(href) { this.href = href; } };
  const env = vm.createContext({ window, document, location, AbortController, MutationObserver,
    Option: class { constructor(text, value, _, selected) { Object.assign(this, { text, value, selected }); } },
    getComputedStyle: () => ({ visibility: 'visible', opacity: '1' }), fetch: async url => {
    assert.equal(url, '/current');
    return { ok: true, json: async () => response };
  } });
  const source = fs.readFileSync(path.join(__dirname, 'frontend/theme-studio.page.ts'), 'utf8');
  vm.runInContext(source, env);
  assert.equal(nodes.size, 1);
  assert.equal([...timers.values()][0], 250);
  assert.equal(menu.children.length, 3);
  assert.equal(menu.children[2].children[0].href, '/set_theme/xmas-night');
  assert.match(menu.children[2].children[0].textContent, /暗夜·圣诞.*限定.*✓/);
  // A desktop footer without a theme trigger still provides a working selector.
  const host = {
    children: [], matches: () => true, querySelector: () => null,
    appendChild(child) { child.parentNode = this; this.children.push(child); },
  };
  document.querySelector = selector => selector === '.footer__extra-left' ? host : null;
  document.getElementById = () => null;
  events.get('resize')();
  events.get('resize')();
  assert.equal(host.children.length, 1);
  const select = host.children[0].querySelector('select');
  assert.equal(select.children[2].selected, true);
  assert.match(select.children[2].text, /限定/);
  select.value = select.children[1].value;
  select.onchange();
  assert.equal(location.href, '/set_theme/dark');
  // Tether first detaches the list, then adds it to body on hover.
  host.querySelector = selector => selector.startsWith(':scope') ? null : {
    classList: { contains: () => true }, querySelector: () => null, getBoundingClientRect: () => ({ width: 70 }),
  };
  observerCallback([{ type: 'attributes', target: { matches: () => true } }]);
  assert.equal(host.children.length, 0);
  const moved = makeElement('ol');
  document.getElementById = id => id === 'menu-footer-theme' ? moved : null;
  observerCallback([{ addedNodes: [{ nodeType: 1, matches: () => false, querySelector: () => moved }], removedNodes: [] }]);
  assert.equal(moved.children.length, 3);
  document.getElementById = id => id === 'menu-footer-theme' ? menu : null;
  assert.equal(window.UserContext.theme, 'dark');
  await events.get('hydro-theme-studio-saved')();
  assert.equal(window.UserContext.theme, 'light');
  assert.equal(document.documentElement.dataset.mantineColorScheme, 'light');
  assert.deepEqual(classes, new Set(['theme--light', 'layout--basic']));
  assert.equal(nodes.size, 0);
  assert.equal(menu.children.length, 2);
  assert.equal(menu.children[0].children[0].href, '/set_theme/light');
  response = { theme: 'dark', css: 'new', refreshIn: 60000, effective: 'dark', themes: [{ id: 'dark', name: 'Hydro 原生深色' }] };
  document.hidden = true;
  await events.get('visibilitychange')();
  assert.equal(nodes.size, 0);
  document.hidden = false;
  await events.get('visibilitychange')();
  assert.equal([...nodes][0].textContent, 'new');
  assert.equal(menu.children.length, 1);
  window[Symbol.for('hydro.theme-studio.dispose')]();
  // Even if an older server sends CSS, control panel paths never inject it.
  location.pathname = '/manage/theme-studio';
  window.UiContext = JSON.stringify({ themeStudio: {
    url: '/current', setThemeUrl: '/set_theme/__THEME__', theme: 'dark', css: 'dangerous', refreshIn: 60000,
    effective: 'xmas-night', themes: [{ id: 'xmas-night', name: '暗夜·圣诞', limited: true }],
  } });
  vm.runInContext(source, env);
  assert.equal(nodes.size, 0);
  assert.equal(window.UserContext.theme, 'dark');
  assert.equal(menu.children.length, 1);
  window[Symbol.for('hydro.theme-studio.dispose')]();
  assert.equal(timers.size + nodes.size + events.size, 0);
  assert.equal(disconnected, true);
});

function active(data, when) {
  return api.select(data, api.beijing(Date.parse(when)))?.theme;
}
