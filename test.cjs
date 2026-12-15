'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const api = require('./public/hydro-theme-studio/core');
const { readZip, writeZip, crc32 } = require('./lib/zip');
const packages = require('./lib/theme-package');
const defaults = () => api.config(api.defaults);
const fixtureDirs = new Set();
test.after(() => { for (const dir of fixtureDirs) fs.rmSync(dir, { recursive: true, force: true }); });

test('defaults: Beijing inclusive days, disabled frost, original colors', () => {
  const cfg = defaults();
  assert.equal(active(cfg, '2026-12-31T15:59:59Z'), undefined);
  assert.equal(active(cfg, '2026-12-31T16:00:00Z'), 'lantern');
  assert.equal(active(cfg, '2027-01-03T15:59:59Z'), 'lantern');
  assert.equal(active(cfg, '2027-01-03T16:00:00Z'), undefined);
  assert.match(api.css(cfg.themes[0]), /#ac2537/);
  assert.match(api.css(cfg.themes[1]), /forced-colors: none/);
  cfg.enabled = false;
  assert.equal(active(cfg, '2027-01-02T00:00:00Z'), undefined);
});

test('cross-year recurrence, minute boundaries, negative priorities, ties and fallback', () => {
  const cfg = defaults();
  Object.assign(cfg.schedule[1], { enabled: true, priority: -2 });
  Object.assign(cfg.schedule[0], { startTime: '09:30', end: '2027-01-01', endTime: '10:00', priority: -2 });
  const pick = t => api.select(api.config(cfg), t)?.theme;
  assert.equal(pick('2026-12-23T23:59'), undefined);
  assert.equal(pick('2026-12-24T00:00'), 'frost');
  assert.equal(pick('2027-01-01T09:29'), 'frost');
  assert.equal(pick('2027-01-01T09:30'), 'lantern');
  assert.equal(pick('2027-01-01T10:00'), 'lantern');
  assert.equal(pick('2027-01-01T10:01'), 'frost');
  assert.equal(pick('2028-01-02T23:59'), 'frost');
  assert.equal(pick('2028-01-03T00:00'), undefined);
  cfg.schedule.reverse();
  assert.equal(pick('2027-01-01T09:30'), 'frost');
  cfg.schedule[1].priority++;
  assert.equal(pick('2027-01-01T09:30'), 'lantern');
});

test('leap day single-minute recurrence', () => {
  const cfg = defaults();
  Object.assign(cfg.schedule[0], { start: '02-29', end: '02-29', startTime: '07:12', endTime: '07:12' });
  assert.equal(active(api.config(cfg), '2028-02-29T07:12:59+08:00'), 'lantern');
  assert.equal(active(cfg, '2028-02-29T07:13:00+08:00'), undefined);
  assert.equal(active(cfg, '2027-03-01T07:12:00+08:00'), undefined);
});

test('reject invalid schedules, references and configuration sizes', () => {
  for (const changes of [
    { start: '2027-02-29' }, { start: '12-25' }, { start: '2027-01-04' },
    { start: '02-30', end: '03-01' }, { endTime: '24:00' }, { startTime: '9:00' },
    { start: '01-01', end: '01-01', startTime: '09:00', endTime: '08:00' },
    { enabled: 'true' }, { priority: 1.5 }, { priority: null }, { theme: 'unknown' },
  ]) {
    const cfg = defaults();
    Object.assign(cfg.schedule[0], changes);
    assert.throws(() => api.config(cfg));
  }
  const cfg = defaults();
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
});

test('CSS themes: local assets only, safe wrapping, strict metadata and size caps', () => {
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
  for (const css of [
    '@import url("assets/bg.png");', 'body{background:url("https://example.com/x.png")}',
    'body{background:url(assets/bg.png)}', "body{background:url('assets/bg.png')}",
    'body{background:url("data:image/png;base64,AAAA")}', 'body{background:url("assets/missing.png")}',
    '@font-face{src:url("assets/bg.png")}', 'body{background:image-set("https://x")}',
    'body{background:-webkit-image-set("https://x" 1x)}', 'body{width:expression(1)}',
    'body{-moz-binding:url("assets/bg.png")}', 'body{color:red\\;}', 'body{color:red', 'body{color:red}}',
    '/* open', 'body{content:"open}', '   ', 'x'.repeat(api.maxCssBytes + 1),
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
  // The single wrapping directory must be shared by every file.
  const mixed = writeZip([{ name: 'wrap/theme.json', data: '{}' }, { name: 'wrap/style.css', data: 'x' }, { name: 'README', data: 'x' }]);
  assert.throws(() => packages.parsePackage(mixed), /theme\.json|顶级目录/);
  // Duplicate entries and invalid UTF-8 names.
  assert.throws(() => readZip(writeZip([{ name: 'theme.json', data: '{}' }, { name: 'theme.json', data: '{}' }])), /重复/);
  const base = makePackage();

  // Flag encryption on the first central directory entry.
  let buf = Buffer.from(base);
  let eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let cd = buf.readUInt32LE(eocd + 16);
  buf.writeUInt16LE(1, cd + 8);
  assert.throws(() => readZip(buf), /加密/);
  // Unsupported compression method.
  buf = Buffer.from(base); buf.writeUInt16LE(99, cd + 10);
  assert.throws(() => readZip(buf), /Deflate/);
  // Declared ZIP64 sentinel.
  buf = Buffer.from(base); buf.writeUInt32LE(0xffffffff, cd + 20);
  assert.throws(() => readZip(buf), /ZIP64|限制/);
  // Declared uncompressed size exceeds caps (zip bomb guard).
  const bomb = Buffer.from(base);
  bomb.writeUInt32LE(0x7fffffff, cd + 24);
  assert.throws(() => readZip(bomb), /限制/);
  // Corrupt stored PNG payload -> CRC mismatch.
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
  const dataDir = options.dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'hts-plugin-data-'));
  fixtureDirs.add(dataDir);
  const storePath = path.join(dataDir, 'store.json');
  class Handler {
    response = { status: undefined, body: undefined, type: undefined, headers: {}, addHeader(k, v) { this.headers[k] = v; } };
    request = { method: 'get', headers: {}, body: undefined, files: undefined, path: '/manage/theme-studio', json: false };
    checkPriv(p) { if (!this.admin || p !== 42) throw new Error('forbidden'); }
    binary(data, name) { this.response.body = data; this.response.type = 'application/octet-stream'; this.binaryName = name; }
    url(name) { return `/${name}`; }
  }
  const exports = {};
  const source = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  vm.runInNewContext(source, {
    exports, console, Date, Buffer, setTimeout, __dirname,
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
  const getDoc = () => fs.existsSync(storePath) ? JSON.parse(fs.readFileSync(storePath, 'utf8')) : null;
  const setDoc = value => {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(storePath, JSON.stringify(value));
  };
  const putAsset = (hash, data) => {
    fs.mkdirSync(path.join(dataDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'assets', hash), data);
  };
  return { routes, menu, hooks, admin, create, dataDir, getDoc, setDoc, putAsset };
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
  assert.equal((await admin({ revision: 0, config: {} })).status, 400);
  assert.equal((await admin()).template, 'manage_theme_studio.html');
});

test('native defaults, scheduled switch and legacy config migration', () => {
  const cfg = defaults();
  assert.equal(cfg.defaultTheme, 'native:light');
  cfg.defaultTheme = 'native:dark';
  cfg.schedule[0].theme = 'native:light';
  const selected = minute => api.resolveTheme(api.config(cfg), minute);
  assert.equal(selected('2026-12-31T23:59').base, 'dark');
  assert.equal(selected('2027-01-01T00:00').base, 'light');
  assert.equal(selected('2027-01-01T00:00').palette, undefined);
  assert.equal(selected('2027-01-04T00:00').base, 'dark');
  cfg.enabled = false;
  assert.equal(selected('2027-01-01T00:00').base, 'dark');
  cfg.defaultTheme = 'frost';
  cfg.themes[1].base = 'dark';
  assert.equal(selected('2027-01-01T00:00').palette.id, 'frost');
  assert.equal(selected('2027-01-01T00:00').base, 'dark');
  assert.throws(() => api.config({ ...cfg, defaultTheme: 'native:invalid' }));
  assert.throws(() => api.theme({ ...cfg.themes[0], base: 'anything' }));
  delete cfg.defaultTheme;
  delete cfg.themes[1].base;
  assert.equal(api.config(cfg).defaultTheme, 'native:light');
  assert.equal(api.config(cfg).themes[1].base, 'light');
});

test('site theme is request-only for guests and accounts; personal writes are blocked', async () => {
  const { admin, hooks } = fixture();
  const config = { ...defaults(), enabled: false, defaultTheme: 'native:dark' };
  await admin({ revision: 0, config });
  for (const uid of [0, 1, 42]) {
    const profile = Object.freeze({ theme: 'light' });
    const h = { user: { _id: uid, theme: profile.theme, _udoc: profile }, request: { method: 'get' },
      response: { template: 'main.html' }, UiContext: {}, url: () => '/current' };
    await hooks['handler/after'](h);
    assert.equal(h.user.theme, 'dark');
    assert.equal(h.UiContext.themeStudio.theme, 'dark');
    assert.equal(h.UiContext.themeStudio.css, '');
    assert.equal(profile.theme, 'light');
  }
  const req = { response: {}, args: { theme: 'light', viewLang: 'zh', booleanKeys: { theme: true, rounded: true } } };
  assert.equal(await hooks['handler/before/SetTheme'](req), 'cleanup');
  assert.equal(req.response.status, 403);
  await hooks['handler/before/HomeSettings#post'](req);
  assert.deepEqual(req.args, { viewLang: 'zh', booleanKeys: { rounded: true } });
  const settings = [{ key: 'theme' }, { key: 'viewLang' }];
  req.response.body = { settings, category: 'preference' };
  await hooks['handler/after/HomeSettings#get'](req);
  assert.equal(settings.length, 2);
  assert.deepEqual(req.response.body.settings, [{ key: 'viewLang' }]);
});

test('persist, prevent stale writes, expose only active style in JSON and UiContext', async () => {
  const { admin, routes, hooks, create } = fixture();
  const config = defaults();
  Object.assign(config.schedule[0], { start: '01-01', end: '12-31' });
  assert.equal((await admin({ revision: 0, config })).body.revision, 1);
  assert.equal((await admin({ revision: 0, config })).status, 409);
  assert.deepEqual((await admin()).body.config, config);
  const h = create('theme_studio_current');
  await h.get();
  assert.deepEqual(Object.keys(h.response.body).sort(), ['css', 'refreshIn', 'theme']);
  assert.match(h.response.body.css, /#ac2537/);
  const page = { user: {}, request: { method: 'get' }, response: { template: 'main.html' }, UiContext: {}, url: () => '/current' };
  await hooks['handler/after'](page);
  assert.equal(page.UiContext.themeStudio.css, h.response.body.css);
  // Control panel pages keep their native palette but never receive custom CSS.
  for (const p of ['/manage/theme-studio', '/d/system/manage/dashboard']) {
    const panel = { ...page, user: {}, UiContext: {}, request: { method: 'get', path: p } };
    await hooks['handler/after'](panel);
    assert.equal(panel.UiContext.themeStudio.css, '');
    assert.equal(panel.user.theme, 'light');
  }
  config.enabled = false;
  assert.equal((await admin({ revision: 1, config })).body.revision, 2);
  assert.equal((await admin({ revision: 1, config })).status, 409);
  await h.get();
  assert.equal(h.response.body.css, '');
  assert.equal(h.response.body.theme, 'light');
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
  // Uploaded but unpublished assets are not publicly reachable.
  let asset = fx.create('theme_studio_asset');
  await asset.get({ theme: 'spring', file: 'bg.png' });
  assert.equal(asset.response.status, 404);

  const config = api.config({ ...defaults(), enabled: false, defaultTheme: 'spring', themes: [...defaults().themes, theme] });
  assert.equal((await fx.admin({ revision: 0, config })).body.revision, 1);
  asset = fx.create('theme_studio_asset'); await asset.get({ theme: 'spring', file: 'bg.png' });
  assert.deepEqual(asset.response.body, png); assert.equal(asset.response.type, 'image/png');
  assert.match(asset.response.headers['Cache-Control'], /immutable/);
  assert.equal(asset.response.headers['X-Content-Type-Options'], 'nosniff');
  for (const args of [{ theme: 'spring', file: 'nope.png' }, { theme: 'spring', file: '../bg.png' }, { theme: 'lantern', file: 'bg.png' }, { theme: 'spring', file: 'bg.svg' }]) {
    const bad = fx.create('theme_studio_asset'); await bad.get(args); assert.equal(bad.response.status, 404, JSON.stringify(args));
  }
  const current = fx.create('theme_studio_current'); await current.get();
  assert.equal(current.response.body.theme, 'dark');
  assert.ok(current.response.body.css.includes(`/theme-studio/asset/spring/bg.png?v=${sha(png).slice(0, 12)}`));
  const page = { user: {}, request: { method: 'get', path: '/theme-studio/asset/spring/bg.png' }, response: { template: 'main.html' }, UiContext: {}, url: () => '/current' };
  await fx.hooks['handler/after'](page);
  assert.equal(page.UiContext.themeStudio.css, current.response.body.css);

  const download = fx.create('manage_theme_studio_download'); await download.prepare(); await download.get({ id: 'spring' });
  assert.equal(download.binaryName, 'spring.zip');
  assert.equal(download.response.type, 'application/octet-stream');
  assert.deepEqual(packages.parsePackage(download.response.body).theme, theme);
  const paletteDownload = fx.create('manage_theme_studio_download'); await paletteDownload.prepare();
  await paletteDownload.get({ id: 'lantern' }); assert.equal(paletteDownload.response.status, 404);

  // A draft referencing an asset that was never uploaded is rejected on save.
  const fake = cssTheme({ id: 'fake', assets: [{ ...pngAsset, sha256: 'b'.repeat(64) }] });
  const missing = api.config({ ...config, themes: [...config.themes, fake] });
  const rejected = await fx.admin({ revision: 1, config: missing });
  assert.equal(rejected.status, 400); assert.match(rejected.body.message, /素材缺失/);
  // Existing revision was not consumed by the rejected save.
  assert.equal(fx.getDoc().revision, 1);
});

test('plugin-private storage survives reload and deleting it restores untouched defaults', async () => {
  const fx = fixture();
  const config = { ...defaults(), enabled: false, defaultTheme: 'native:dark' };
  assert.equal((await fx.admin({ revision: 0, config })).body.revision, 1);
  const stored = fx.getDoc();
  assert.equal(stored.revision, 1);
  assert.equal(stored.config.defaultTheme, 'native:dark');
  const reloaded = fixture({ dataDir: fx.dataDir });
  assert.deepEqual((await reloaded.admin()).body.config, config);
  // Removing the plugin directory removes its data directory with it: no external state remains.
  fs.rmSync(fx.dataDir, { recursive: true, force: true });
  const clean = fixture({ dataDir: fx.dataDir });
  const initial = await clean.admin();
  assert.equal(initial.body.revision, 0);
  assert.equal(initial.body.config.defaultTheme, 'native:light');
  assert.equal(initial.body.config.enabled, true);
  const current = clean.create('theme_studio_current');
  await current.get();
  assert.equal(current.response.body.theme, 'light');
  assert.equal(current.response.body.css, '');
});

test('emergency restore immediately selects native light, pauses schedule and preserves definitions', async () => {
  const fx = fixture();
  const config = defaults();
  config.defaultTheme = 'native:dark';
  config.themes.push(cssTheme());
  fx.putAsset(sha(png), png);
  await fx.admin({ revision: 0, config });
  assert.equal((await fx.admin()).body.config.defaultTheme, 'native:dark');
  const emergency = (body, headers) => fx.create('manage_theme_studio_emergency', { method: 'post', body, headers });
  let h = emergency({ confirm: 'native' }, { 'content-type': 'application/json' }); await h.prepare(); await h.post(); assert.equal(h.response.status, 403);
  h = emergency({ confirm: 'wrong' }, { 'content-type': 'application/x-www-form-urlencoded' }); await h.prepare(); await h.post(); assert.equal(h.response.status, 403);
  h = emergency({ confirm: 'native' }, { 'content-type': 'application/json', 'x-hydro-theme-studio': 'emergency', 'sec-fetch-site': 'cross-site' });
  await h.prepare(); await h.post(); assert.equal(h.response.status, 403);
  h = emergency({ confirm: 'native' }, { 'content-type': 'application/json', 'x-hydro-theme-studio': 'emergency' });
  await h.prepare(); await h.post();
  assert.equal(h.response.body.revision, 2);
  assert.equal(h.response.body.config.enabled, false);
  assert.equal(h.response.body.config.defaultTheme, 'native:light');
  assert.deepEqual(h.response.body.config.themes, config.themes);
  assert.deepEqual(h.response.body.config.schedule, config.schedule);
  const current = fx.create('theme_studio_current'); await current.get();
  assert.equal(current.response.body.theme, 'light');
  assert.equal(current.response.body.css, '');
  // Native HTML fallback page and one-click form endpoint.
  const page = fx.create('manage_theme_studio_emergency'); await page.prepare(); await page.get();
  assert.equal(page.response.template, 'manage_theme_studio_emergency.html');
  assert.ok(fs.readFileSync(path.join(__dirname, 'templates/manage_theme_studio_emergency.html'), 'utf8').includes('name="confirm" value="native"'));
  h = emergency({ confirm: 'native' }, { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' });
  await h.prepare(); await h.post();
  assert.equal(h.response.redirect, '/manage_theme_studio');
  // Corrupt stored configuration must not prevent recovery.
  fx.setDoc({ revision: 7, config: { broken: true } });
  h = emergency({ confirm: 'native' }, { 'content-type': 'application/json', 'x-hydro-theme-studio': 'emergency' });
  await h.prepare(); await h.post();
  assert.equal(h.response.body.revision, 8);
  assert.equal(h.response.body.config.defaultTheme, 'native:light');
  assert.equal(h.response.body.config.enabled, false);
  assert.ok(Array.isArray(h.response.body.config.themes) && h.response.body.config.themes.length >= 1);
  await current.get();
  assert.equal(current.response.body.theme, 'light');
  assert.equal(current.response.body.css, '');
});

test('frontend: first paint, native classes, refresh on save, expiry, hidden tab, protected manage page', async () => {
  const timers = new Map(), events = new Map(), nodes = new Set();
  const listeners = { addEventListener(k, f) { events.set(k, f); }, removeEventListener(k) { events.delete(k); } };
  const window = {
    ...listeners, UserContext: {}, UiContext: JSON.stringify({ themeStudio: { theme: 'dark', css: 'active', refreshIn: 250, url: '/current' } }),
    setTimeout(f, ms) { timers.set(f, ms); return f; }, clearTimeout(f) { timers.delete(f); },
  };
  const classes = new Set(['theme--dark', 'layout--basic']);
  let menu = true;
  const document = {
    documentElement: { dataset: {}, classList: {
      contains: k => classes.has(k), add: k => classes.add(k), remove: (...keys) => keys.forEach(k => classes.delete(k)),
    } },
    querySelector: s => s === '[data-dropdown-target="#menu-footer-theme"]' && menu ? { remove() { menu = false; } } : null,
    getElementById: () => null,
    ...listeners, head: { appendChild(n) { n.isConnected = true; nodes.add(n); } },
    createElement() { return { remove() { this.isConnected = false; nodes.delete(this); } }; },
  };
  let css = '';
  const location = { pathname: '/' };
  const env = vm.createContext({ window, document, location, AbortController, fetch: async url => {
    assert.equal(url, '/current');
    return { ok: true, json: async () => ({ theme: 'light', css, refreshIn: 60000 }) };
  } });
  const source = fs.readFileSync(path.join(__dirname, 'frontend/theme-studio.page.ts'), 'utf8');
  vm.runInContext(source, env);
  assert.equal(nodes.size, 1);
  assert.equal([...timers.values()][0], 250);
  assert.equal(menu, false);
  assert.equal(window.UserContext.theme, 'dark');
  await events.get('hydro-theme-studio-saved')();
  assert.equal(window.UserContext.theme, 'light');
  assert.equal(document.documentElement.dataset.mantineColorScheme, 'light');
  assert.deepEqual(classes, new Set(['theme--light', 'layout--basic']));
  assert.equal(nodes.size, 0);
  css = 'new';
  document.hidden = true;
  await events.get('visibilitychange')();
  assert.equal(nodes.size, 0);
  document.hidden = false;
  await events.get('visibilitychange')();
  assert.equal([...nodes][0].textContent, 'new');
  window[Symbol.for('hydro.theme-studio.dispose')]();
  // Even if an older server sends CSS, control panel paths never inject it.
  location.pathname = '/manage/theme-studio';
  window.UiContext = JSON.stringify({ themeStudio: { theme: 'dark', css: 'dangerous', refreshIn: 60000, url: '/current' } });
  vm.runInContext(source, env);
  assert.equal(nodes.size, 0);
  assert.equal(window.UserContext.theme, 'dark');
  window[Symbol.for('hydro.theme-studio.dispose')]();
  assert.equal(timers.size + nodes.size + events.size, 0);
});

function active(data, when) {
  return api.select(data, api.beijing(Date.parse(when)))?.theme;
}
