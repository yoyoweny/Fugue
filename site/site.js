/* Fugue Official Portal — Theme, Bilingual Switcher & Live Release Hydration
 * Pure zero-build ES module / classic script compatible.
 */
(() => {
  'use strict';

  const THEME_KEY = 'fugue-color-scheme';
  const LANG_KEY = 'fugue-lang';
  const RELEASES_API = 'https://api.github.com/repos/yoyoweny/Fugue/releases/latest';
  const RELEASES_PAGE = 'https://github.com/yoyoweny/Fugue/releases/latest';

  const root = document.documentElement;
  const schemeMeta = document.querySelector('meta[name="color-scheme"]');
  const darkMql = window.matchMedia('(prefers-color-scheme: dark)');

  function readStorage(key) {
    try { return window.localStorage.getItem(key); } catch { return null; }
  }
  function writeStorage(key, val) {
    try {
      if (val === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, val);
    } catch { /* ignore blocked storage */ }
  }
  function queryParam(name) {
    try { return new URLSearchParams(window.location.search).get(name); } catch { return null; }
  }

  /* 1. Color Scheme (Modern Web Guidance 2-state toggle over system default) */
  function getExplicitScheme() {
    const q = queryParam('theme');
    if (q === 'dark' || q === 'light') return q;
    const saved = readStorage(THEME_KEY);
    return (saved === 'dark' || saved === 'light') ? saved : null;
  }

  function getRenderedScheme() {
    return getExplicitScheme() ?? (darkMql.matches ? 'dark' : 'light');
  }

  function applyScheme(explicit) {
    const metaVal = (explicit === 'dark' || explicit === 'light') ? explicit : 'light dark';
    if (schemeMeta) schemeMeta.setAttribute('content', metaVal);
    if (explicit === 'dark' || explicit === 'light') root.setAttribute('data-theme', explicit);
    else root.removeAttribute('data-theme');
    updateThemeButton();
  }

  function updateThemeButton() {
    const btn = document.querySelector('[data-theme-toggle]');
    if (!btn) return;
    const isDark = getRenderedScheme() === 'dark';
    const isZh = root.getAttribute('data-lang') !== 'en';
    const label = isDark
      ? (isZh ? '切换为浅色主题' : 'Switch to light theme')
      : (isZh ? '切换为深色主题' : 'Switch to dark theme');
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
  }

  function toggleTheme() {
    const current = getRenderedScheme();
    const target = current === 'dark' ? 'light' : 'dark';
    const system = darkMql.matches ? 'dark' : 'light';
    if (target === system) {
      writeStorage(THEME_KEY, null);
      applyScheme(null);
    } else {
      writeStorage(THEME_KEY, target);
      applyScheme(target);
    }
  }

  /* 2. Bilingual Language Switcher (zh / en) */
  function resolveInitialLang() {
    const q = queryParam('lang');
    if (q === 'en' || q === 'zh') return q;
    const saved = readStorage(LANG_KEY);
    if (saved === 'en' || saved === 'zh') return saved;
    const navLang = (navigator.language || 'zh').toLowerCase();
    return navLang.startsWith('zh') ? 'zh' : 'en';
  }

  function applyLang(lang, persist) {
    const normalized = lang === 'en' ? 'en' : 'zh';
    root.setAttribute('data-lang', normalized);
    root.setAttribute('lang', normalized === 'en' ? 'en' : 'zh-CN');
    const titleAttr = normalized === 'en' ? 'data-title-en' : 'data-title-zh';
    const nextTitle = root.getAttribute(titleAttr);
    if (nextTitle) document.title = nextTitle;

    document.querySelectorAll('[data-lang-block]').forEach((el) => {
      const match = el.getAttribute('data-lang-block') === normalized;
      el.hidden = !match;
    });

    const langBtn = document.querySelector('[data-lang-toggle]');
    if (langBtn) {
      langBtn.textContent = normalized === 'en' ? '中文' : 'EN';
      langBtn.setAttribute(
        'aria-label',
        normalized === 'en' ? '切换为简体中文' : 'Switch language to English'
      );
    }

    if (persist) writeStorage(LANG_KEY, normalized);
    updateThemeButton();
  }

  /* 3. Dynamic GitHub Releases Hydration (index.html only) */
  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '';
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function detectVisitorPlatform() {
    const ua = (navigator.userAgent || '').toLowerCase();
    const plat = (navigator.platform || '').toLowerCase();
    if (/android/.test(ua)) return 'android-apk';
    if (/iphone|ipad|ipod/.test(ua)) return 'ios';
    if (/win/.test(plat) || /windows/.test(ua)) return 'win-x64';
    if (/mac/.test(plat) || /macintosh/.test(ua)) return 'mac-arm64';
    return 'mac-arm64';
  }

  function pickReleaseAssets(assets) {
    const list = Array.isArray(assets) ? assets : [];
    const byName = (re) => list.find((a) => a && typeof a.name === 'string' && re.test(a.name));
    const dmgs = list.filter((a) => a && typeof a.name === 'string' && /\.dmg$/i.test(a.name));
    const macArm = dmgs.find((a) => /arm64|aarch64|apple/i.test(a.name))
      || dmgs.find((a) => !/x64|intel|amd64/i.test(a.name))
      || dmgs[0]
      || null;
    const macIntel = dmgs.find((a) => /x64|intel|amd64/i.test(a.name)) || null;
    const winExe = byName(/(setup|installer|x64|win).*\.exe$/i) || byName(/\.exe$/i) || null;
    const androidApk = byName(/\.apk$/i) || null;
    return { 'mac-arm64': macArm, 'mac-intel': macIntel, 'win-x64': winExe, 'android-apk': androidApk };
  }

  function bindAssetLink(slot, asset, releaseUrl) {
    const link = document.querySelector(`[data-asset-link="${slot}"]`);
    if (!link) return;
    if (asset && asset.browser_download_url) {
      link.setAttribute('href', asset.browser_download_url);
      const sizeEl = document.querySelector(`[data-asset-size="${slot}"]`);
      if (sizeEl && asset.size) {
        sizeEl.textContent = formatBytes(asset.size);
        sizeEl.hidden = false;
      }
    } else {
      link.setAttribute('href', releaseUrl || RELEASES_PAGE);
    }
  }

  async function hydrateLatestRelease() {
    if (!document.querySelector('[data-release-version]')) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(RELEASES_API, {
        headers: { Accept: 'application/vnd.github+json' },
        signal: controller.signal,
      });
      if (!res.ok) return;
      const data = await res.json();
      const tag = typeof data.tag_name === 'string' && data.tag_name.trim() ? data.tag_name.trim() : '';
      const releaseUrl = typeof data.html_url === 'string' && data.html_url.startsWith('https://')
        ? data.html_url
        : RELEASES_PAGE;

      if (tag) {
        document.querySelectorAll('[data-release-version]').forEach((el) => {
          el.textContent = tag;
        });
      }
      if (typeof data.published_at === 'string' && data.published_at.length >= 10) {
        const dateStr = data.published_at.slice(0, 10);
        document.querySelectorAll('[data-release-date]').forEach((el) => {
          el.textContent = dateStr;
          el.hidden = false;
        });
      }
      document.querySelectorAll('[data-release-notes]').forEach((el) => {
        el.setAttribute('href', releaseUrl);
      });

      const picked = pickReleaseAssets(data.assets);
      bindAssetLink('mac-arm64', picked['mac-arm64'], releaseUrl);
      bindAssetLink('win-x64', picked['win-x64'], releaseUrl);
      bindAssetLink('android-apk', picked['android-apk'], releaseUrl);

      const intelLink = document.querySelector('[data-asset-link="mac-intel"]');
      if (intelLink && picked['mac-intel'] && picked['mac-intel'].browser_download_url) {
        intelLink.setAttribute('href', picked['mac-intel'].browser_download_url);
        intelLink.hidden = false;
      }

      const visitorSlot = detectVisitorPlatform();
      const heroCta = document.querySelector('[data-hero-download]');
      if (heroCta && picked[visitorSlot] && picked[visitorSlot].browser_download_url) {
        heroCta.setAttribute('href', picked[visitorSlot].browser_download_url);
      }
    } catch {
      /* Graceful silent fallback to GitHub Releases homepage already set in HTML */
    } finally {
      window.clearTimeout(timer);
    }
  }

  /* 4. Multi-Device Showcase Tab Switcher (Accessible ARIA Tablist) */
  function initShowcaseTabs() {
    const tabs = Array.from(document.querySelectorAll('[data-showcase-tab]'));
    const panels = Array.from(document.querySelectorAll('[data-showcase-panel]'));
    if (tabs.length === 0 || panels.length === 0) return;

    function selectView(viewId, moveFocus) {
      tabs.forEach((tab) => {
        const active = tab.getAttribute('data-showcase-tab') === viewId;
        tab.setAttribute('aria-selected', active ? 'true' : 'false');
        tab.setAttribute('tabindex', active ? '0' : '-1');
        if (active && moveFocus) tab.focus();
      });
      panels.forEach((panel) => {
        panel.hidden = panel.getAttribute('data-showcase-panel') !== viewId;
      });
    }

    tabs.forEach((tab, idx) => {
      tab.addEventListener('click', () => {
        selectView(tab.getAttribute('data-showcase-tab') || 'desktop', false);
      });
      tab.addEventListener('keydown', (ev) => {
        if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft' && ev.key !== 'Home' && ev.key !== 'End') return;
        ev.preventDefault();
        const nextIdx = ev.key === 'Home' ? 0
          : ev.key === 'End' ? tabs.length - 1
          : (idx + (ev.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        selectView(tabs[nextIdx].getAttribute('data-showcase-tab') || 'desktop', true);
      });
    });

    const qView = queryParam('view');
    if (qView === 'desktop' || qView === 'ipad' || qView === 'iphone') {
      selectView(qView, false);
    }
  }

  /* 5. Bind Events & Initial Sync */
  applyScheme(getExplicitScheme());
  applyLang(resolveInitialLang(), false);
  initShowcaseTabs();

  document.querySelector('[data-theme-toggle]')?.addEventListener('click', toggleTheme);
  document.querySelector('[data-lang-toggle]')?.addEventListener('click', () => {
    const next = root.getAttribute('data-lang') === 'en' ? 'zh' : 'en';
    applyLang(next, true);
  });

  darkMql.addEventListener('change', () => updateThemeButton());
  window.addEventListener('storage', (ev) => {
    if (ev.key === THEME_KEY) applyScheme(getExplicitScheme());
    if (ev.key === LANG_KEY) applyLang(resolveInitialLang(), false);
  });

  hydrateLatestRelease();
})();
