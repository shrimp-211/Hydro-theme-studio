// This file runs on every page in @hydrooj/ui-default.
(() => {
  const key = Symbol.for('hydro.theme-studio.dispose');
  const previous = Reflect.get(window, key);
  if (typeof previous === 'function') previous();
  let ui = Reflect.get(window, 'UiContext');
  if (typeof ui === 'string') {
    try { ui = JSON.parse(ui); } catch { ui = null; }
  }
  const first = ui?.themeStudio;
  const url = first?.url || '/theme-studio/current';
  const style = document.createElement('style');
  style.id = 'hydro-theme-studio-theme';
  // The control panel always renders native styling so a broken theme cannot hide recovery.
  const protectCss = /(?:^|\/)manage(?:\/|$)/i.test(location.pathname || '');
  let timer = 0, disposed = false, lastSync = 0, latest = null;
  let pending = null;

  function renderThemeMenu() {
    const list = document.getElementById('menu-footer-theme');
    if (!list || !latest || !Array.isArray(latest.themes)) return;
    const items = [];
    for (const item of latest.themes) {
      if (!item || typeof item.id !== 'string' || typeof item.name !== 'string') continue;
      const li = document.createElement('li');
      li.className = 'menu__item';
      const a = document.createElement('a');
      const template = typeof latest.setThemeUrl === 'string' && latest.setThemeUrl.includes('__THEME__')
        ? latest.setThemeUrl
        : `/set_theme/${encodeURIComponent(item.id)}`;
      a.className = 'menu__link';
      a.href = template.replace('__THEME__', encodeURIComponent(item.id));
      a.textContent = `${item.name}${item.limited ? ' · 限定' : ''}${item.id === latest.effective ? ' ✓' : ''}`;
      if (item.id === latest.effective) {
        li.className = 'menu__item menu__item--active';
        if (typeof a.setAttribute === 'function') a.setAttribute('aria-current', 'true');
      }
      li.appendChild(a);
      items.push(li);
    }
    list.replaceChildren(...items);
  }
  function menuReady() { renderThemeMenu(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', menuReady, { once: true });
  else menuReady();

  function apply(data) {
    if (!['light', 'dark'].includes(data.theme) || typeof data.css !== 'string' || !Number.isFinite(data.refreshIn)) {
      throw new Error('Invalid theme studio response');
    }
    latest = data;
    // Hydro sets these during server rendering. Keep an already-open page in sync
    // without reloading a submission editor or calling the account write endpoint.
    const html = document.documentElement;
    if (!html.classList.contains(`theme--${data.theme}`)) {
      html.classList.remove('theme--light', 'theme--dark', 'theme--default');
      html.classList.add(`theme--${data.theme}`);
    }
    html.dataset.mantineColorScheme = data.theme;
    const user = Reflect.get(window, 'UserContext');
    if (user && typeof user === 'object') Reflect.set(user, 'theme', data.theme);
    if (!data.css || protectCss) style.remove();
    else {
      if (style.textContent !== data.css) style.textContent = data.css;
      if (!style.isConnected) document.head.appendChild(style);
    }
    renderThemeMenu();
    lastSync = Date.now();
    window.clearTimeout(timer);
    timer = window.setTimeout(sync, Math.max(50, Math.min(60000, data.refreshIn)));
  }
  async function sync() {
    if (disposed || document.hidden || pending) return;
    window.clearTimeout(timer);
    const request = new AbortController();
    pending = request;
    const timeout = window.setTimeout(() => request.abort(), 10000);
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json' }, cache: 'no-store', mode: 'same-origin', signal: request.signal,
      });
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json();
      if (!disposed) apply(data);
    } catch {
      if (!disposed) {
        style.remove();
        timer = window.setTimeout(sync, 30000);
      }
    } finally {
      window.clearTimeout(timeout);
      pending = null;
    }
  }
  function resume() {
    if (Date.now() - lastSync > 1000) void sync();
  }
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pageshow', resume);
  window.addEventListener('focus', resume);
  window.addEventListener('hydro-theme-studio-saved', sync);
  Reflect.set(window, key, () => {
    disposed = true;
    pending?.abort();
    window.clearTimeout(timer);
    document.removeEventListener('DOMContentLoaded', menuReady);
    document.removeEventListener('visibilitychange', sync);
    window.removeEventListener('pageshow', resume);
    window.removeEventListener('focus', resume);
    window.removeEventListener('hydro-theme-studio-saved', sync);
    style.remove();
    Reflect.deleteProperty(window, key);
  });
  if (first) apply(first);
  else void sync();
})();
