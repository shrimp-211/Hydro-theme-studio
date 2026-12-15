(() => {
  'use strict';
  const root = document.getElementById('hts-admin');
  const api = window.HydroThemeStudio;
  const offline = root.hasAttribute('data-demo');
  const url = root.dataset.url;
  // Preserve the chosen input mode while a date is incomplete and rows are reordered.
  const annualMode = new WeakMap();
  const $ = selector => root.querySelector(selector);
  let draft, revision, selected, timeOffset, dirty = false, busy = false;
  const now = () => api.beijing(Date.now() + timeOffset);
  const chosen = () => draft.themes.find(t => t.id === selected);
  const esc = value => String(value).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  async function request(target, action, payload) {
    const headers = { Accept: 'application/json' };
    const options = { mode: 'same-origin', cache: 'no-store', headers };
    if (action) {
      options.method = 'POST';
      headers[api.adminHeader] = action;
      if (action === 'upload') {
        // The browser supplies the multipart boundary.
        options.body = payload;
      } else {
        headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify(payload);
      }
    }
    const res = await fetch(target, options);
    const result = await res.json().catch(() => null);
    const valid = action === 'upload' ? result?.theme : Number.isSafeInteger(result?.revision);
    if (!res.ok || !valid) {
      if (result?.message) throw new Error(result.message);
      if (res.status === 413) throw new Error('提交内容过大，请检查文件大小和服务器上传限制。');
      throw new Error(`请求失败（HTTP ${res.status}），请检查登录状态和系统编辑权限。`);
    }
    return result;
  }
  async function uploadPackage(file) {
    const form = new FormData();
    form.append('file', file, file.name);
    const result = await request(root.dataset.upload, 'upload', form);
    return api.theme(result.theme);
  }
  function setBusy(value) {
    busy = value;
    $('#hts-form').disabled = busy;
    $('#hts-save').disabled = busy || !dirty;
  }
  async function emergencyRestore() {
    const warning = dirty && !offline ? '当前未保存的草稿将被丢弃。' : '';
    if (busy || !confirm(`${warning}立即恢复 Hydro 原生浅色并关闭限定主题？已保存的主题库和规则会保留，所有用户当前的主题选择会重置。`)) return;
    setBusy(true);
    try {
      if (offline) {
        draft = { ...draft, enabled: false, defaultTheme: 'native:light' };
        dirty = false;
        render();
        message('模拟恢复成功：原生浅色、限定主题关闭；刷新后重置。');
      } else {
        message('正在恢复原生主题…');
        const result = await request(root.dataset.emergency, 'emergency', { confirm: 'native' });
        revision = result.revision;
        timeOffset = result.now - Date.now();
        draft = api.config(result.config);
        if (!draft.themes.some(t => t.id === selected)) selected = draft.themes[0].id;
        dirty = false;
        render();
        window.dispatchEvent(new Event('hydro-theme-studio-saved'));
        message('已恢复 Hydro 原生浅色，限定主题已关闭；主题库和规则已保留。');
      }
    } catch (e) {
      message(`紧急恢复失败：${e.message}。请直接打开独立恢复页：${offline ? '/manage/theme-studio/emergency' : root.dataset.emergency}`, true);
    } finally {
      setBusy(false);
    }
  }

  function message(text, error = false) {
    $('#hts-message').textContent = text;
    $('#hts-message').classList.toggle('hts-error', error);
  }
  function changed() {
    dirty = true;
    $('#hts-save').disabled = busy;
    message('有未保存的更改');
    simulate();
  }
  function options(select, id) {
    select.replaceChildren();
    if (select.id !== 'hts-theme') {
      for (const t of api.nativeThemes) select.add(new Option(t.name, t.id));
    }
    for (const t of draft.themes) {
      const kind = t.kind === 'css' ? 'CSS' : '配色';
      const base = t.base === 'dark' ? '深色' : '浅色';
      const limited = draft.schedule.some(r => r.theme === t.id);
      const tag = limited ? ' · 限定' : t.id === draft.defaultTheme ? ' · 默认' : '';
      const option = new Option(`${t.name} · ${kind} · ${base}${tag} · ${t.id}`, t.id);
      if (select.id === 'hts-default') option.disabled = limited;
      else if (select.dataset.key === 'theme') option.disabled = t.id === draft.defaultTheme;
      select.add(option);
    }
    select.value = id;
  }
  function updateChoices() {
    for (const select of root.querySelectorAll('select')) options(select, select.value);
  }
  function redrawSchedule() {
    options($('#hts-default'), draft.defaultTheme);
    options($('#hts-theme'), selected);
    drawRules();
  }
  function cssInfo(t) {
    const bytes = new TextEncoder().encode(t.css || '').length;
    return `${(bytes / 1024).toFixed(1)} KiB CSS · ${t.assets.length} 个素材`;
  }
  function drawCssInfo(t) {
    $('#hts-css-meta').textContent = `${cssInfo(t)} · 使用 Hydro 原生${t.base === 'dark' ? '深色' : '浅色'}作为底色`;
    $('#hts-assets').textContent = t.assets.length
      ? t.assets.map(a => `${a.path.slice(7)} (${Math.max(1, Math.ceil(a.size / 1024))} KB)`).join('、')
      : '此主题不引用图片素材。';
  }
  function drawTheme() {
    const t = chosen();
    options($('#hts-theme'), selected);
    $('#hts-name').value = t.name;
    $('#hts-id').textContent = `${t.id} · ${t.kind === 'css' ? 'CSS 主题' : '配色主题'}`;
    $('#hts-dark').checked = t.base === 'dark';
    const cssMode = t.kind === 'css';
    $('#hts-palette-fields').hidden = cssMode;
    $('#hts-css-fields').hidden = !cssMode;
    if (cssMode) {
      $('#hts-css').value = t.css;
      drawCssInfo(t);
    } else {
      for (const key of ['accent', 'deep', 'gold', 'glow']) $(`#hts-${key}`).value = t[key].slice(0, 7);
      $('#hts-alpha').value = parseInt(t.glow.slice(7), 16);
    }
    preview();
  }
  function preview() {
    const t = chosen();
    if (t.kind !== 'css') {
      for (const key of ['accent', 'deep', 'gold', 'glow']) $(`#hts-${key}-val`).textContent = t[key];
    }
    miniature($('#hts-sample'), t.base, t);
  }
  function miniature(frame, base, theme) {
    const dark = base === 'dark';
    let style = '';
    if (theme) {
      try { style = api.css({ ...theme, name: 'Preview' }); } catch (e) {
        frame.srcdoc = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>body{margin:0;padding:24px;font:14px/1.6 system-ui;color:#a12833;background:#fff}</style><body>预览失败：${esc(e.message)}</body></html>`;
        return;
      }
    }
    const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>
      body{margin:0;color:${dark ? '#ebf3fc' : '#27334a'};background:${dark ? '#132032' : '#f0f4f8'};font:14px/1.5 system-ui;min-height:100vh}
      .nav,.button{background:#1768ad;color:white} .nav{display:flex;align-items:center;gap:20px;padding:0 16px}
      .nav__logo{font-size:20px}.nav__item{padding:12px 0}.section{margin:14px;padding:14px;background:${dark ? '#233145' : 'white'};border-radius:5px}
      .section__title{margin:0 0 14px;font-size:16px}footer{display:flex;align-items:center;justify-content:space-between;gap:6px}
      .button{font:inherit;padding:5px 12px;border:0;border-radius:4px} ${style.replace(/<\/style/gi, '<\\/style')}</style>
      <div class="nav"><strong class="nav__logo">Hydro</strong><span class="nav__item nav__item--active">题库</span><span>比赛</span></div>
      <div class="section"><h2 class="section__title">P1001　A + B Problem</h2><footer>时间限制 1 秒<button class="button primary">提交代码</button></footer></div></html>`;
    if (frame.srcdoc !== html) frame.srcdoc = html;
  }
  function simulate() {
    const at = $('#hts-at').value || now();
    const output = $('#hts-result');
    try {
      const config = api.config(draft);
      const { rule, base, palette, name } = api.resolveTheme(config, at);
      const source = rule ? '限定主题自动生效（用户可自行换回，结束后恢复原选择）'
        : (config.enabled ? '用户未选择时的默认主题' : '限定主题已关闭，使用默认主题');
      output.textContent = `${at.replace('T', ' ')} · ${source}「${name}」`;
      output.classList.remove('hts-error');
      $('#hts-simulation').hidden = false;
      miniature($('#hts-simulation'), base, palette);
    } catch (e) {
      output.textContent = e.message;
      output.classList.add('hts-error');
      $('#hts-simulation').hidden = true;
    }
  }
  function render() {
    $('#hts-enabled').checked = draft.enabled;
    options($('#hts-default'), draft.defaultTheme);
    drawTheme();
    drawRules();
    simulate();
  }
  function drawRules() {
    const list = $('#hts-rules');
    list.replaceChildren();
    if (!draft.schedule.length) list.textContent = '还没有限定规则。主题库中的常规主题长期对用户开放。';
    draft.schedule.forEach((rule, i) => {
      const row = document.createElement('div');
      row.className = 'hts-rule';
      row.innerHTML = `
        <div class="hts-line"><strong>限定规则 ${i + 1}</strong>
          <label><input type="checkbox" data-key="enabled"> 启用</label>
          <label><input type="checkbox" data-key="annual"> 每年重复</label>
          <div class="hts-actions"><button type="button" data-move="-1">上移</button><button type="button" data-move="1">下移</button><button type="button" class="hts-danger" data-delete>删除</button></div>
        </div>
        <div class="hts-fields">
          <label>主题<select data-key="theme"></select></label>
          <label>优先级<input type="number" min="-9999" max="9999" step="1" data-key="priority"></label>
          <label>开始日期<input data-key="start"></label><label>开始时间<input type="time" data-key="startTime"></label>
          <label>结束日期<input data-key="end"></label><label>结束时间<input type="time" data-key="endTime"></label>
        </div>`;
      const field = key => row.querySelector(`[data-key="${key}"]`);
      field('enabled').checked = rule.enabled;
      if (!annualMode.has(rule)) annualMode.set(rule, rule.start.length === 5);
      field('annual').checked = annualMode.get(rule);
      options(field('theme'), rule.theme);
      function dateInputs() {
        for (const key of ['start', 'end']) {
          const input = field(key);
          input.type = field('annual').checked ? 'text' : 'date';
          input.placeholder = 'MM-DD';
          input.maxLength = 5;
          input.value = rule[key];
        }
      }
      dateInputs();
      field('priority').value = rule.priority;
      field('startTime').value = rule.startTime;
      field('endTime').value = rule.endTime;
      row.oninput = event => {
        const el = event.target, key = el.dataset.key;
        if (key === 'annual') {
          annualMode.set(rule, el.checked);
          if (el.checked) {
            rule.start = rule.start.slice(-5);
            rule.end = rule.end.slice(-5);
          } else {
            const year = Number(now().slice(0, 4));
            const nextYear = year + Number(rule.end < rule.start);
            rule.start = `${year}-${rule.start}`;
            rule.end = `${nextYear}-${rule.end}`;
          }
          dateInputs();
        } else if (key === 'priority') rule.priority = el.valueAsNumber;
        else if (key === 'enabled') rule.enabled = el.checked;
        else if (key) rule[key] = el.value;
        if (key === 'theme') updateChoices();
        changed();
      };
      for (const btn of row.querySelectorAll('[data-move]')) {
        const j = i + Number(btn.dataset.move);
        btn.disabled = !draft.schedule[j];
        btn.onclick = () => {
          [draft.schedule[j], draft.schedule[i]] = [rule, draft.schedule[j]];
          drawRules();
          changed();
        };
      }
      row.querySelector('[data-delete]').onclick = () => {
        if (!confirm(`删除限定规则 ${i + 1}？保存后生效。`)) return;
        draft.schedule.splice(i, 1);
        redrawSchedule();
        changed();
      };
      list.append(row);
    });
  }

  function downloadBlob(name, blob) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  function download(name, data) {
    downloadBlob(name, new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  }
  async function downloadTheme() {
    try {
      const theme = api.theme(chosen());
      if (theme.kind !== 'css') {
        download(`${theme.id}.json`, theme);
        return;
      }
      if (offline) throw new Error('离线演示不提供 CSS 主题包下载。');
      const target = root.dataset.download.replace('THEME', encodeURIComponent(theme.id));
      const res = await fetch(target, { mode: 'same-origin', cache: 'no-store', headers: { Accept: 'application/zip' } });
      if (!res.ok) {
        const result = await res.json().catch(() => ({}));
        throw new Error(result.message || '下载失败，请先保存并发布此主题。');
      }
      downloadBlob(`${theme.id}.zip`, await res.blob());
    } catch (e) { message(`下载失败：${e.message}`, true); }
  }
  function addTheme(t) {
    if (draft.themes.length >= api.maxThemes) throw new Error(`最多 ${api.maxThemes} 个主题。`);
    const base = t.id;
    let n = 2;
    while (draft.themes.some(item => item.id === t.id)) t.id = `${base.slice(0, 28)}-${n++}`;
    const name = t.name;
    let suffix = 2;
    while (draft.themes.some(item => item.name === t.name)) t.name = `${name.slice(0, 25)} (${suffix++})`;
    draft.themes.push(t);
    selected = t.id;
    render();
    changed();
    message(`${t.kind === 'css' ? 'CSS 主题包' : '配色主题'}已加入草稿。常规主题会对用户开放；添加限定规则后仅在指定日期开放并默认生效。`);
  }
  function bindFile(selector, restore) {
    const input = $(selector);
    input.onchange = async () => {
      const file = input.files[0];
      input.value = '';
      if (!file || busy) return;
      setBusy(true);
      try {
        if (restore) {
          if (file.size > 2 * 1024 * 1024 || !/\.json$/i.test(file.name)) throw new Error('请选择不超过 2 MiB 的 JSON 备份。');
          const data = api.config(JSON.parse((await file.text()).trim()));
          if (!confirm('用备份替换当前草稿的全部主题、开关和限定规则？点击保存后才会发布。')) return;
          draft = data;
          selected = draft.themes[0].id;
          render();
          changed();
          return;
        }
        if (/\.zip$/i.test(file.name)) {
          if (offline) throw new Error('离线演示不支持 ZIP 上传，请在 Hydro 控制面板中操作。');
          if (file.size > 5 * 1024 * 1024) throw new Error('ZIP 主题包不能超过 5 MiB。');
          message('正在校验并上传主题包…');
          const theme = await uploadPackage(file);
          addTheme(theme);
        } else if (/\.css$/i.test(file.name)) {
          if (file.size > api.maxCssBytes) throw new Error('CSS 文件不能超过 256 KiB。');
          const css = await file.text();
          const name = file.name.slice(0, -4).trim().slice(0, 32);
          const t = api.theme({ kind: 'css', schemaVersion: 1, id: 'custom', name, base: 'light', css, assets: [] });
          addTheme(t);
        } else if (/\.json$/i.test(file.name)) {
          if (file.size > 16 * 1024) throw new Error('配色 JSON 不能超过 16 KiB。');
          const raw = JSON.parse((await file.text()).trim());
          const t = api.theme({ id: 'custom', name: file.name.slice(0, -5), ...raw });
          if (t.kind === 'css') throw new Error('CSS 主题请使用标准 ZIP 主题包上传。');
          addTheme(t);
        } else throw new Error('请选择 .zip 主题包、.css 文件或 .json 配色文件。');
      } catch (e) { message(`导入失败：${e.message}`, true); }
      finally { setBusy(false); }
    };
  }
  async function save() {
    if (busy) return;
    setBusy(true);
    try {
      const config = api.config(draft);
      message('正在保存…');
      if (!offline) {
        const result = await request(url, 'save', { revision, config });
        revision = result.revision;
        timeOffset = result.now - Date.now();
        window.dispatchEvent(new Event('hydro-theme-studio-saved'));
      }
      draft = config;
      dirty = false;
      render();
      message(offline ? '模拟保存成功，刷新后重置。' : '已保存，前台将自动更新。');
    } catch (e) { message(`未保存：${e.message}`, true); }
    finally {
      setBusy(false);
    }
  }

  function bind() {
    $('#hts-enabled').onchange = e => { draft.enabled = e.target.checked; changed(); };
    $('#hts-default').onchange = e => { draft.defaultTheme = e.target.value; updateChoices(); changed(); };
    $('#hts-theme').onchange = e => { selected = e.target.value; drawTheme(); };
    $('#hts-name').oninput = e => {
      chosen().name = e.target.value;
      updateChoices();
      changed();
    };
    for (const key of ['accent', 'deep', 'gold', 'glow', 'alpha']) {
      $(`#hts-${key}`).oninput = e => {
        const t = chosen();
        if (key === 'alpha' || key === 'glow') t.glow = $('#hts-glow').value + Number($('#hts-alpha').value).toString(16).padStart(2, '0');
        else t[key] = e.target.value;
        preview();
        changed();
      };
    }
    $('#hts-css').oninput = e => {
      chosen().css = e.target.value;
      drawCssInfo(chosen());
      preview();
      changed();
    };
    $('#hts-dark').onchange = e => {
      chosen().base = e.target.checked ? 'dark' : 'light';
      if (chosen().kind === 'css') drawCssInfo(chosen());
      updateChoices();
      preview();
      changed();
    };
    $('#hts-copy').onclick = () => {
      try { addTheme({ ...api.theme(chosen()), id: 'custom', name: `${chosen().name.slice(0, 26)} 副本` }); }
      catch (e) { message(e.message, true); }
    };
    $('#hts-remove').onclick = () => {
      if (draft.defaultTheme === selected) return message('请先将默认主题切换为其他主题。', true);
      if (draft.themes.length === 1) return message('请至少保留一个主题。', true);
      if (draft.schedule.some(r => r.theme === selected)) return message('仍有限定规则引用此主题，请先更换或删除相关规则（包括停用的规则）。', true);
      if (!confirm(`删除主题「${chosen().name}」？保存后生效。`)) return;
      draft.themes = draft.themes.filter(t => t.id !== selected);
      selected = draft.themes[0].id;
      render();
      changed();
    };
    $('#hts-upload').onclick = () => $('#hts-file').click();
    $('#hts-download').onclick = downloadTheme;
    $('#hts-backup').onclick = () => {
      try { download('hydro-theme-studio.json', api.config(draft)); } catch (e) { message(e.message, true); }
    };
    $('#hts-restore').onclick = () => $('#hts-backup-file').click();
    bindFile('#hts-file', false);
    bindFile('#hts-backup-file', true);
    $('#hts-add').onclick = () => {
      if (draft.schedule.length >= api.maxRules) return message(`最多 ${api.maxRules} 条限定规则。`, true);
      if (selected === draft.defaultTheme) return message('当前编辑的主题已设为默认。请先更换默认主题或选择其他主题再添加限定规则。', true);
      const today = now().slice(0, 10);
      draft.schedule.push({ enabled: true, theme: selected, start: today, end: today, startTime: '00:00', endTime: '23:59', priority: 0 });
      redrawSchedule();
      changed();
      $('#hts-rules').lastElementChild.scrollIntoView({ block: 'nearest' });
    };
    $('#hts-at').oninput = simulate;
    $('#hts-now').onclick = () => { $('#hts-at').value = ''; simulate(); };
    $('#hts-save').onclick = save;
    $('#hts-emergency').onclick = emergencyRestore;
    window.addEventListener('beforeunload', e => {
      if (!dirty || offline) return;
      e.preventDefault();
      e.returnValue = '';
    });
    setInterval(() => { if (!$('#hts-at').value) simulate(); }, 15000);
  }

  async function init() {
    const demoTheme = offline && window.HYDRO_THEME_STUDIO_DEMO_THEME ? api.theme(window.HYDRO_THEME_STUDIO_DEMO_THEME) : null;
    const demoConfig = demoTheme ? { ...api.defaults, themes: [...api.defaults.themes, demoTheme] } : api.defaults;
    const data = offline ? { revision: 0, config: demoConfig, now: Date.now() } : await request(url);
    timeOffset = data.now - Date.now();
    draft = api.config(data.config);
    revision = data.revision;
    selected = draft.themes[0].id;
    root.innerHTML = `
      <fieldset id="hts-form">
        <div class="section hts-section">
          <div class="hts-line"><h1>全站主题管理${offline ? ' · 离线演示' : ''}</h1>
            <div class="hts-actions hts-right"><label><input id="hts-enabled" type="checkbox"> 启用限定主题</label><button type="button" id="hts-emergency" class="hts-danger">紧急恢复原生主题</button></div></div>
          <p>${offline ? '演示不会连接 Hydro，也不会保存到服务器。' : '主题库作为用户可选主题列表。用户可在页脚“主题”菜单自行切换，选择保存在插件私有数据中，不写入 Hydro 用户数据库。限定主题只在指定日期出现在列表并自动生效，用户可手动换回，结束后恢复原选择。控制面板不加载自定义 CSS。'}</p>
          <label>默认主题（用户未选择时）<select id="hts-default"></select></label>
          <p>用户未手动选择时使用默认主题。常规主题长期对用户开放；限定主题由下方规则控制，不能同时设为默认主题。</p>
        </div>
        <div class="section hts-section">
          <div class="hts-line"><h2>主题库</h2><div class="hts-actions"><button type="button" id="hts-copy">复制新建</button><button type="button" id="hts-upload">上传主题</button><button type="button" id="hts-download">下载主题</button><button type="button" class="hts-danger" id="hts-remove">删除</button></div></div>
          <input id="hts-file" type="file" accept=".zip,.css,.json,application/zip,text/css,application/json" hidden>
          <p>上传 ZIP 主题包（theme.json + style.css + 可选 assets/ 图片）、单个 .css（≤ 256 KiB，不支持图片引用）或配色 JSON。同 ID 自动另存；完整标准见插件说明。</p>
          <div class="hts-pair"><label>编辑主题<select id="hts-theme"></select></label><label>名称 · <span id="hts-id"></span><input id="hts-name" type="text" maxlength="32"></label></div>
          <div id="hts-palette-fields">
            <div class="hts-palette">
              ${[['accent','主色'],['deep','深色'],['gold','点缀'],['glow','光晕']].map(([key, label]) => `<label>${label}<input type="color" id="hts-${key}"><code id="hts-${key}-val"></code></label>`).join('')}
            </div>
            <label class="hts-line">光晕不透明度<input id="hts-alpha" type="range" min="0" max="255"></label>
          </div>
          <div id="hts-css-fields" hidden>
            <p id="hts-css-meta"></p>
            <label>style.css<textarea id="hts-css" class="hts-css" spellcheck="false" aria-label="CSS 源代码"></textarea></label>
            <p id="hts-assets"></p>
            <p>仅允许 url("assets/文件名") 或内联 data:image/svg+xml,<svg...>（无脚本）引用素材，不支持外部资源、@import、脚本或字体文件。</p>
          </div>
          <div class="hts-line"><strong>实时预览</strong><label class="hts-right"><input type="checkbox" id="hts-dark"> 使用 Hydro 原生深色底（默认浅色）</label></div>
          <iframe sandbox title="选中主题预览" id="hts-sample"></iframe>
        </div>
        <div class="section hts-section">
          <div class="hts-line"><h2>限定主题日期</h2><button type="button" id="hts-add" class="hts-right">＋ 添加限定规则</button></div>
          <p>北京时间，含结束分钟。规则生效期间主题只在这段时间出现在用户可选列表，并默认应用；用户可自行换回，结束后自动恢复用户之前的配置。每年重复填 MM-DD，可跨年。优先级越大越优先，同分取靠前项。</p>
          <div id="hts-rules"></div>
        </div>
        <div class="section hts-section">
          <h2>按时间预览草稿</h2><p>留空时跟随当前北京时间，按未手动选择的访客视角预览，不会影响线上用户。</p>
          <div class="hts-line"><input type="datetime-local" id="hts-at" aria-label="模拟北京时间"><button type="button" id="hts-now">回到现在</button></div>
          <p id="hts-result" aria-live="polite"></p><iframe sandbox title="限定主题预览" id="hts-simulation"></iframe>
        </div>
        <div class="section hts-section hts-line"><h2>配置备份</h2><div class="hts-actions"><button type="button" id="hts-backup">导出草稿</button><button type="button" id="hts-restore">导入备份</button></div>
          <input id="hts-backup-file" type="file" accept=".json,application/json" hidden>
        </div>
      </fieldset>
      <div class="hts-bar hts-line"><span id="hts-message" role="status">${offline ? '仅供演示' : '已加载线上配置'}</span><button type="button" class="hts-right" id="hts-save" disabled>${offline ? '模拟保存' : '保存并发布'}</button></div>`;
    render();
    bind();
  }
  init().catch(e => { root.textContent = `全站主题管理加载失败：${e.message} 请刷新重试。`; });
})();
