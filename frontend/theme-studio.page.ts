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

  const triggerSelector = '[data-dropdown-target="#menu-footer-theme"]';
  let fallback = null, observer = null;
  const rendered = new WeakMap();

  function renderThemeMenu() {
    if (!latest || !Array.isArray(latest.themes)) return;
    const list = document.getElementById('menu-footer-theme');
    const left = document.querySelector('.footer__extra-left');
    const host = left?.querySelector(':scope > ol, :scope > ul') || left || document.querySelector('.footer__extra-link');
    const trigger = host?.querySelector(triggerSelector);
    // Tether parks the menu outside the document until the first hover.
    // A visible, initialized trigger is sufficient even while the list is detached.
    const label = trigger?.querySelector('span') || trigger;
    const native = trigger?.classList.contains('dropdown') && label.getBoundingClientRect().width > 0
      && getComputedStyle(label).visibility === 'visible' && getComputedStyle(trigger).opacity !== '0';
    if (fallback && (native || fallback.parentNode !== host)) {
      fallback.remove();
      fallback = null;
    }
    if (host && !native && !fallback) {
      fallback = document.createElement(host.matches('ol, ul') ? 'li' : 'span');
      fallback.id = 'hts-footer-theme';
      fallback.className = 'footer__extra-link-item';
      const rules = document.createElement('style');
      rules.textContent = `
        .footer ${triggerSelector}:not(.dropdown) { display: none !important }
        #hts-footer-theme { display: inline-block !important; visibility: visible !important }
        #hts-footer-theme select { display: inline-block; width: auto; max-width: 14em;
          margin: 0; padding: 0 4px; height: 2em; font: inherit; cursor: pointer;
          color: inherit; background: transparent; border: 1px solid currentColor; border-radius: 4px }
        #hts-footer-theme option { color: CanvasText; background: Canvas }
      `;
      const select = document.createElement('select');
      select.setAttribute('aria-label', '切换主题');
      select.onchange = () => location.assign(select.value);
      fallback.append(rules, '主题 ', select);
      host.appendChild(fallback);
    }
    const select = fallback?.querySelector('select');
    if (!list && !select) return;
    const template = typeof latest.setThemeUrl === 'string' && latest.setThemeUrl.includes('__THEME__')
      ? latest.setThemeUrl : '/set_theme/__THEME__';
    const signature = JSON.stringify([latest.themes, latest.effective, template]);
    for (const target of [list, select]) {
      if (!target || rendered.get(target) === signature) continue;
      const items = [];
      for (const item of latest.themes) {
        if (!item || typeof item.id !== 'string' || typeof item.name !== 'string') continue;
        const href = template.replace('__THEME__', encodeURIComponent(item.id));
        const active = item.id === latest.effective;
        const name = `${item.name}${item.limited ? ' · 限定' : ''}`;
        if (target === select) {
          items.push(new Option(name, href, active, active));
          continue;
        }
        const li = document.createElement('li');
        li.className = active ? 'menu__item menu__item--active' : 'menu__item';
        const a = document.createElement('a');
        a.className = 'menu__link';
        a.href = href;
        a.textContent = name + (active ? ' ✓' : '');
        if (active) a.setAttribute('aria-current', 'true');
        li.appendChild(a);
        items.push(li);
      }
      target.replaceChildren(...items);
      rendered.set(target, signature);
    }
  }

  function observeFooter() {
    // Hydro attaches dropdowns to body and replaces the footer under #panel.
    // Avoid watching editor or problem content inside the main page.
    observer.disconnect();
    observer.observe(document.body, { childList: true });
    const panel = document.getElementById('panel');
    if (panel) observer.observe(panel, { childList: true });
    const footer = document.querySelector('.footer');
    if (footer) observer.observe(footer, {
      childList: true, subtree: true, attributeFilter: ['class', 'style', 'hidden'],
    });
  }
  function menuReady() {
    observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'attributes') {
          if (record.target.matches(triggerSelector)) return renderThemeMenu();
          continue;
        }
        for (const node of [...record.addedNodes, ...record.removedNodes]) {
          if (node.nodeType !== 1) continue;
          if (node.matches('#panel, .footer')) {
            observeFooter();
            return renderThemeMenu();
          }
          if (node.matches(triggerSelector + ', .footer__extra-left, .footer__extra-link, #menu-footer-theme')
            || node.querySelector('#menu-footer-theme')) return renderThemeMenu();
        }
      }
    });
    observeFooter();
    renderThemeMenu();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', menuReady, { once: true });
  else menuReady();
  window.addEventListener('resize', renderThemeMenu);
  window.addEventListener('load', renderThemeMenu);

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
        renderThemeMenu();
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
    observer?.disconnect();
    fallback?.remove();
    window.removeEventListener('resize', renderThemeMenu);
    window.removeEventListener('load', renderThemeMenu);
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
