'use strict';

/*
 * KometWindow: una ventana del navegador con su barra (src/ui), sus pestañas
 * (cada una un WebContentsView) y el desplegable de sugerencias.
 */

const {
  app, BrowserWindow, WebContentsView, nativeTheme, shell, dialog, clipboard, screen,
} = require('electron');
const path = require('path');
const os = require('os');
const settings = require('./settings');
const store = require('./store');
const adblock = require('./adblock');

const NEWTAB_URL = 'komet://newtab/';
const TAB_PRELOAD = path.join(__dirname, 'preload-tab.js');
const UI_PRELOAD = path.join(__dirname, 'preload-ui.js');
const ICON = path.join(__dirname, '..', 'build', 'icon.png');

// Deben coincidir con las alturas de src/ui/ui.css
const TOOLBAR_H = 52;
const BOOKMARKS_H = 34;
const TABBAR_H = 40;
const FINDBAR_H = 44;
const GAP = 8;
const RADIUS = 12;

const closedStack = []; // pestañas cerradas (todas las ventanas normales)

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

function isWin11() {
  if (process.platform !== 'win32') return false;
  const build = parseInt(os.release().split('.')[2] || '0', 10);
  return build >= 22621; // Windows 11 22H2: necesario para acrílico/mica
}

function glassMaterial() {
  const g = settings.get().glass;
  return isWin11() && (g === 'acrylic' || g === 'mica') ? g : null;
}

const solidBg = () => (nativeTheme.shouldUseDarkColors ? '#1e1e20' : '#ececf0');
const symbolColor = () => (nativeTheme.shouldUseDarkColors ? '#f5f5f7' : '#1d1d1f');

function searchUrl(text) {
  const engine = settings.ENGINES[settings.get().searchEngine] || settings.ENGINES.google;
  return engine.url + encodeURIComponent(text);
}

function resolveInput(input) {
  const t = String(input || '').trim();
  if (!t) return null;
  if (/^(https?|komet|file|view-source):/i.test(t) || /^about:blank$/i.test(t)) return t;
  if (/^localhost(:\d+)?(\/.*)?$/i.test(t) || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/.*)?$/.test(t)) return `http://${t}`;
  if (!/\s/.test(t) && /^[^\s/?#]+\.[a-z]{2,}(:\d+)?([/?#].*)?$/i.test(t)) return `https://${t}`;
  return searchUrl(t);
}

function displayUrl(url) {
  if (!url) return '';
  if (url.startsWith('komet://newtab')) return '';
  if (url.startsWith('komet://error')) {
    try { return new URL(url).searchParams.get('url') || url; } catch { return url; }
  }
  return url;
}

const INTERNAL_TITLES = {
  newtab: 'Nueva pestaña',
  settings: 'Configuración',
  error: 'No se pudo abrir',
  history: 'Historial',
  bookmarks: 'Favoritos',
  downloads: 'Descargas',
};

function defaultTitle(url) {
  if (!url) return 'Nueva pestaña';
  const m = /^komet:\/\/([a-z]+)/.exec(url);
  if (m) return INTERNAL_TITLES[m[1]] || 'Komet';
  try { return new URL(url).hostname.replace(/^www\./, '') || url; } catch { return url; }
}

function canGo(wc, dir) {
  try {
    const h = wc.navigationHistory;
    if (h) return dir < 0 ? h.canGoBack() : h.canGoForward();
    return dir < 0 ? wc.canGoBack() : wc.canGoForward();
  } catch {
    return false;
  }
}

function go(wc, dir) {
  const h = wc.navigationHistory;
  if (h) { if (dir < 0) h.goBack(); else h.goForward(); } else if (dir < 0) wc.goBack(); else wc.goForward();
}

function zoom(wc, dir) {
  wc.setZoomLevel(Math.max(-3, Math.min(4, wc.getZoomLevel() + dir * 0.5)));
}

const EXTERNAL_SAFE = new Set(['http', 'https', 'komet', 'about', 'data', 'blob', 'file', 'view-source', 'chrome', 'devtools', 'javascript']);
function isExternalProtocol(url) {
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(url || '');
  return !!m && !EXTERNAL_SAFE.has(m[1].toLowerCase());
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}

// ---------------------------------------------------------------------------
// KometWindow
// ---------------------------------------------------------------------------

class KometWindow {
  static isWin11() { return isWin11(); }

  constructor({ ses, isPrivate, bounds, maximized, hooks }) {
    this.ses = ses;
    this.isPrivate = !!isPrivate;
    this.hooks = hooks;
    this.tabs = [];
    this.activeId = null;
    this.nextTabId = 1;
    this.findOpen = false;
    this.htmlFullscreen = false;
    this.userFullscreen = false;
    this.stateQueued = false;
    this.suggestView = null;
    this.suggestVisible = false;
    this.overlayView = null;
    this.overlayVisible = false;
    this.overlayKind = null;
    this.overlayCb = null;
    this.overlayHideTimer = null;
    this.closing = false;

    const material = glassMaterial();
    const b = bounds || {};
    const offset = hooks.windowCount() * 28;
    // Botones de ventana: "safari" (puntos de colores propios) o "windows" (nativos).
    this.controls = settings.get().windowControls === 'windows' ? 'windows' : 'safari';
    this.win = new BrowserWindow({
      width: b.width || 1280,
      height: b.height || 820,
      x: Number.isFinite(b.x) ? b.x : undefined,
      y: Number.isFinite(b.y) ? b.y : undefined,
      minWidth: 560,
      minHeight: 420,
      show: false,
      title: this.isPrivate ? 'Komet Discovery — Privada' : 'Komet Discovery',
      icon: ICON,
      titleBarStyle: 'hidden',
      ...(this.controls === 'windows'
        ? { titleBarOverlay: { color: '#00000000', symbolColor: symbolColor(), height: TOOLBAR_H } }
        : {}),
      backgroundColor: material ? '#00000000' : solidBg(),
      ...(material ? { backgroundMaterial: material } : {}),
      webPreferences: {
        preload: UI_PRELOAD,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });
    if (!bounds && offset) {
      const [x, y] = this.win.getPosition();
      this.win.setPosition(x + offset, y + offset);
    }
    if (maximized) this.win.maximize();
    this.win.once('ready-to-show', () => this.win.show());
    this.win.loadFile(path.join(__dirname, 'ui', 'index.html'), {
      query: { private: this.isPrivate ? '1' : '0', controls: this.controls },
    });

    const ui = this.win.webContents;
    ui.on('did-finish-load', () => { this.pushState(); this.sendBookmarks(); this.sendDownloads(); });
    ui.on('will-navigate', (e) => e.preventDefault());
    ui.setWindowOpenHandler(() => ({ action: 'deny' }));
    ui.on('before-input-event', (e, input) => { if (this.handleShortcut(input)) e.preventDefault(); });

    this.win.on('resize', () => {
      this.hideSuggest();
      if (this.overlayVisible) {
        if (this.overlayKind === 'menu') this.onOverlayResult({ type: 'dismiss' });
        else this.fitOverlay();
      }
      this.layout();
    });
    for (const ev of ['maximize', 'unmaximize', 'restore', 'resized', 'enter-full-screen']) {
      this.win.on(ev, () => { if (this.overlayVisible) this.fitOverlay(); this.relayout(); });
    }
    this.win.on('leave-full-screen', () => {
      this.userFullscreen = false;
      if (this.htmlFullscreen && this.fullscreenByPage) {
        this.fullscreenByPage = false;
        this.exitPageFullscreen();
      }
      this.relayout();
    });
    this.win.on('moved', () => this.relayout()); // p. ej. al pasar a otro monitor
    this.win.on('focus', () => { if (!this.win.isDestroyed()) this.win.webContents.send('win:focus', true); });
    this.win.on('blur', () => {
      if (!this.win.isDestroyed()) this.win.webContents.send('win:focus', false);
      this.hideSuggest();
      if (this.overlayVisible && this.overlayKind === 'menu') this.onOverlayResult({ type: 'dismiss' });
    });
    this.win.on('close', () => { this.closing = true; this.hooks.beforeClose(this); });
  }

  // ---------- helpers ----------

  get activeTab() { return this.tabs.find((t) => t.id === this.activeId); }
  tabById(id) { return this.tabs.find((t) => t.id === id); }
  activeWc() {
    const t = this.activeTab;
    return t && t.view && !t.view.webContents.isDestroyed() ? t.view.webContents : null;
  }

  ownsWebContents(wc) {
    if (!wc || this.win.isDestroyed()) return false;
    if (wc === this.win.webContents) return true;
    if (this.isSuggestView(wc) || this.isOverlayView(wc)) return true;
    return this.tabs.some((t) => t.view && t.view.webContents === wc);
  }

  isSuggestView(wc) {
    return !!(this.suggestView && this.suggestView.webContents === wc);
  }

  isOverlayView(wc) {
    return !!(this.overlayView && this.overlayView.webContents === wc);
  }

  tabForWc(wc) { return this.tabs.find((t) => t.view && t.view.webContents === wc); }

  // ---------- apariencia ----------

  applyGlass() {
    if (this.win.isDestroyed()) return;
    const material = glassMaterial();
    try { this.win.setBackgroundMaterial(material || 'none'); } catch { /* sin soporte */ }
    this.win.setBackgroundColor(material ? '#00000000' : solidBg());
    this.updateOverlay();
  }

  updateOverlay() {
    if (this.controls !== 'windows') return;
    try {
      this.win.setTitleBarOverlay({ color: '#00000000', symbolColor: symbolColor(), height: TOOLBAR_H });
    } catch { /* sin overlay en esta plataforma */ }
  }

  onThemeUpdated() {
    this.updateOverlay();
    if (!glassMaterial()) this.win.setBackgroundColor(solidBg());
    this.sendState();
  }

  // ---------- geometría ----------

  bookmarksVisible() { return settings.get().showBookmarksBar !== false; }
  tabsVisible() { return this.tabs.length > 1 || settings.get().alwaysShowTabs; }
  topHeight() {
    return TOOLBAR_H
      + (this.bookmarksVisible() ? BOOKMARKS_H : 0)
      + (this.tabsVisible() ? TABBAR_H : 0)
      + (this.findOpen ? FINDBAR_H : 0);
  }

  // Si la ventana maximizada se sale del área visible (pasa con ventanas sin
  // marco en Windows), calculamos cuánto para no dibujar nada fuera de pantalla.
  computeInsets() {
    const zero = { l: 0, t: 0, r: 0, b: 0 };
    if (!this.win.isMaximized() || this.win.isFullScreen()) return zero;
    try {
      const b = this.win.getContentBounds();
      const wa = screen.getDisplayMatching(b).workArea;
      return {
        l: Math.max(0, wa.x - b.x),
        t: Math.max(0, wa.y - b.y),
        r: Math.max(0, (b.x + b.width) - (wa.x + wa.width)),
        b: Math.max(0, (b.y + b.height) - (wa.y + wa.height)),
      };
    } catch {
      return zero;
    }
  }

  layout() {
    if (this.win.isDestroyed()) return;
    const ins = this.computeInsets();
    const key = `${ins.l},${ins.t},${ins.r},${ins.b}`;
    if (key !== this.lastInsets) {
      this.lastInsets = key;
      this.win.webContents.send('win:insets', ins);
    }
    const tab = this.activeTab;
    if (!tab || !tab.view) return;
    const [w, h] = this.win.getContentSize();
    const full = this.htmlFullscreen;
    const bounds = full
      ? (this.win.isFullScreen()
        ? { x: 0, y: 0, width: w, height: h }
        : { x: ins.l, y: ins.t, width: Math.max(0, w - ins.l - ins.r), height: Math.max(0, h - ins.t - ins.b) })
      : (() => {
        const top = ins.t + this.topHeight();
        return {
          x: GAP + ins.l,
          y: top,
          width: Math.max(0, w - GAP * 2 - ins.l - ins.r),
          height: Math.max(0, h - top - GAP - ins.b),
        };
      })();
    const bkey = `${bounds.x},${bounds.y},${bounds.width},${bounds.height},${full}`;
    if (tab.lastBounds === bkey && tab.boundsView === tab.view) return; // nada cambió: no tocar la vista
    tab.lastBounds = bkey;
    tab.boundsView = tab.view;
    tab.view.setBounds(bounds);
    if (typeof tab.view.setBorderRadius === 'function') tab.view.setBorderRadius(full ? 0 : RADIUS);
  }

  // Tras maximizar/restaurar, Windows informa el tamaño final con un poco de
  // retraso: repetimos el ajuste para que la página siempre ocupe todo el espacio.
  relayout() {
    for (const t of this.tabs) t.lastBounds = null;
    this.layout();
    clearTimeout(this.relayoutTimer1);
    clearTimeout(this.relayoutTimer2);
    this.relayoutTimer1 = setTimeout(() => { const t = this.activeTab; if (t) t.lastBounds = null; this.layout(); }, 60);
    this.relayoutTimer2 = setTimeout(() => {
      const t = this.activeTab;
      if (t) t.lastBounds = null;
      this.layout();
      const wc = this.activeWc();
      if (wc) { try { wc.invalidate(); } catch { /* nada */ } }
    }, 250);
  }

  // ---------- estado hacia la barra ----------

  sendState() {
    if (this.stateQueued) return;
    this.stateQueued = true;
    setTimeout(() => { this.stateQueued = false; this.pushState(); }, 16);
  }

  pushState() {
    if (this.win.isDestroyed()) return;
    const t = this.activeTab;
    const wc = this.activeWc();
    const s = settings.get();
    const rawUrl = t ? (wc ? wc.getURL() || t.url : t.url) : '';
    const url = displayUrl(rawUrl);

    this.win.webContents.send('state', {
      tabs: this.tabs.map((x) => ({
        id: x.id,
        title: x.title || defaultTitle(x.url),
        favicon: x.favicon,
        loading: !!x.loading,
        audible: !!x.audible,
        muted: !!x.muted,
        internal: (x.url || '').startsWith('komet://'),
        crashed: !!x.crashed,
      })),
      activeId: this.activeId,
      url,
      loading: !!(t && t.loading),
      canGoBack: wc ? canGo(wc, -1) : false,
      canGoForward: wc ? canGo(wc, 1) : false,
      blocked: t ? t.blocked : 0,
      bookmarked: /^https?:/.test(url) && store.isBookmarked(url),
      adblock: s.adblock,
      tabsVisible: this.tabsVisible(),
      bookmarksVisible: this.bookmarksVisible(),
      findOpen: this.findOpen,
      glass: !!glassMaterial(),
      accent: s.accent,
      showFullUrl: s.showFullUrl,
      isPrivate: this.isPrivate,
      effects: s.effects || 'max',
      fontWeight: s.fontWeight || 'bold',
      themeColor: t && s.tintToolbar !== false && !(t.url || '').startsWith('komet://') ? t.themeColor || null : null,
      zoom: wc ? Math.round(100 * Math.pow(1.2, wc.getZoomLevel())) : 100,
    });
    if (t) {
      const title = `${t.title || defaultTitle(t.url)} — Komet Discovery${this.isPrivate ? ' (Privada)' : ''}`;
      if (title !== this.lastTitle) { this.lastTitle = title; this.win.setTitle(title); }
    }
    this.layout();
  }

  sendBookmarks() {
    if (this.win.isDestroyed()) return;
    this.win.webContents.send('bookmarks', store.listBookmarks());
  }

  sendDownloads() {
    if (this.win.isDestroyed()) return;
    const day = Date.now() - 86400e3;
    const list = store.listDownloads();
    const active = list.filter((d) => d.state === 'progressing' || d.state === 'paused');
    const total = active.reduce((a, d) => a + (d.total || 0), 0);
    const received = active.reduce((a, d) => a + (d.received || 0), 0);
    this.win.webContents.send('downloads', {
      active: active.length,
      progress: total ? received / total : active.length ? -1 : 1,
      recent: list.filter((d) => d.time > day).length,
    });
  }

  sendToInternal(channel, payload) {
    for (const t of this.tabs) {
      if (t.view && !t.view.webContents.isDestroyed() && t.view.webContents.getURL().startsWith('komet://')) {
        t.view.webContents.send(channel, payload);
      }
    }
  }

  serializeSession() {
    const tabs = this.tabs.map((t) => {
      const u = t.view && !t.view.webContents.isDestroyed() ? t.view.webContents.getURL() || t.url : t.url;
      return u.startsWith('komet://error') ? displayUrl(u) : u;
    });
    return { tabs: tabs.slice(0, 100), active: Math.max(0, this.tabs.findIndex((t) => t.id === this.activeId)) };
  }

  countBlocked(wcId) {
    const t = this.tabs.find((x) => x.view && !x.view.webContents.isDestroyed() && x.view.webContents.id === wcId);
    if (!t) return false;
    t.blocked += 1;
    // El contador no necesita actualizarse 60 veces por segundo: como mucho 3.
    if (t.id === this.activeId && !this.blockedTimer) {
      this.blockedTimer = setTimeout(() => { this.blockedTimer = null; this.sendState(); }, 330);
    }
    return true;
  }

  // ---------- pestañas ----------

  createTab(url, { activate = true, lazy = false, index } = {}) {
    const tab = {
      id: this.nextTabId++,
      view: null,
      url: url || NEWTAB_URL,
      title: '',
      favicon: null,
      loading: false,
      audible: false,
      muted: false,
      crashed: false,
      blocked: 0,
      lastActive: Date.now(),
      history: null,
    };
    if (Number.isInteger(index) && index >= 0 && index <= this.tabs.length) this.tabs.splice(index, 0, tab);
    else this.tabs.push(tab);
    if (!lazy) this.ensureView(tab);
    if (activate) this.activateTab(tab.id);
    else this.sendState();
    this.hooks.saveSession();
    return tab;
  }

  setViewBackground(tab) {
    if (!tab.view) return;
    tab.view.setBackgroundColor((tab.url || '').startsWith('komet://') ? '#00000000' : '#ffffff');
  }

  ensureView(tab) {
    if (tab.view) return tab.view;
    // Preferencias que el preload necesita al instante: van como argumento del
    // proceso (sin consulta síncrona al proceso principal al cargar cada página).
    const sp = settings.get();
    const prefs = Buffer.from(JSON.stringify({
      youtubeSkipper: sp.youtubeSkipper !== false,
      maxVideoQuality: sp.maxVideoQuality !== false,
    })).toString('base64');
    const view = new WebContentsView({
      webPreferences: {
        preload: TAB_PRELOAD,
        additionalArguments: [`--komet-prefs=${prefs}`],
        // La pantalla completa de una página (p. ej. YouTube) no cambia la ventana
        // por sí sola: Komet decide si es "en la ventana" o "pantalla completa".
        disableHtmlFullscreenWindowResize: true,
        session: this.ses,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: true,
        spellcheck: true,
        safeDialogs: true,
      },
    });
    tab.view = view;
    this.setViewBackground(tab);
    const wc = view.webContents;
    this.wireTab(tab, wc);
    if (tab.muted) wc.setAudioMuted(true);

    const hist = tab.history;
    tab.history = null;
    if (hist && wc.navigationHistory && typeof wc.navigationHistory.restore === 'function') {
      wc.navigationHistory.restore({ entries: hist.entries, index: hist.index })
        .catch(() => wc.loadURL(tab.url).catch(() => {}));
    } else {
      wc.loadURL(tab.url).catch(() => {});
    }
    return view;
  }

  destroyView(tab) {
    const view = tab.view;
    if (!view) return;
    tab.view = null;
    if (!this.win.isDestroyed()) { try { this.win.contentView.removeChildView(view); } catch { /* ya removida */ } }
    const wc = view.webContents;
    try {
      if (!wc.isDestroyed()) {
        if (typeof wc.close === 'function') wc.close();
        else if (typeof wc.destroy === 'function') wc.destroy();
      }
    } catch { /* nada */ }
  }

  activateTab(id) {
    const tab = this.tabById(id);
    if (!tab || this.win.isDestroyed()) return;
    const prev = this.activeTab;
    if (prev && prev !== tab) {
      prev.lastActive = Date.now();
      if (this.htmlFullscreen) this.exitPageFullscreen(prev);
      if (prev.view) {
        if (this.findOpen) prev.view.webContents.stopFindInPage('clearSelection');
        // La vista anterior se queda debajo un instante para capturar su miniatura
        // (para la vista de todas las pestañas) y luego se retira.
        const pv = prev.view;
        this.captureThumb(prev).finally(() => {
          if (this.activeTab !== prev && prev.view === pv && !this.win.isDestroyed()) {
            try { this.win.contentView.removeChildView(pv); } catch { /* nada */ }
          }
        });
      }
      this.findOpen = false;
    }
    this.hideSuggest();
    this.activeId = id;
    tab.lastActive = Date.now();
    const view = this.ensureView(tab);
    this.win.contentView.addChildView(view);
    tab.lastBounds = null;
    this.layout();
    if (!tab.url.startsWith('komet://newtab')) view.webContents.focus();
    this.sendState();
    this.hooks.saveSession();
  }

  closeTab(id) {
    const i = this.tabs.findIndex((t) => t.id === id);
    if (i < 0) return;
    const tab = this.tabs[i];
    const url = tab.view && !tab.view.webContents.isDestroyed() ? tab.view.webContents.getURL() : tab.url;
    if (!this.isPrivate && url && !url.startsWith('komet://newtab')) {
      closedStack.push({ url: displayUrl(url) || url, index: i });
      if (closedStack.length > 25) closedStack.shift();
    }
    this.destroyView(tab);
    this.tabs.splice(i, 1);

    if (!this.tabs.length) {
      this.activeId = null;
      if (!this.win.isDestroyed()) this.win.close();
      return;
    }
    if (this.activeId === id) {
      this.activeId = null;
      this.activateTab(this.tabs[Math.min(i, this.tabs.length - 1)].id);
    } else {
      this.sendState();
    }
    this.hooks.saveSession();
  }

  reopenClosed() {
    const last = closedStack.pop();
    if (last) this.createTab(last.url, { index: Math.min(last.index, this.tabs.length) });
  }

  cycleTabs(dir) {
    if (this.tabs.length < 2) return;
    const i = this.tabs.findIndex((t) => t.id === this.activeId);
    this.activateTab(this.tabs[(i + dir + this.tabs.length) % this.tabs.length].id);
  }

  moveTab(id, targetId, after) {
    const from = this.tabs.findIndex((t) => t.id === id);
    if (from < 0 || id === targetId) return;
    const [tab] = this.tabs.splice(from, 1);
    let to = this.tabs.findIndex((t) => t.id === targetId);
    if (to < 0) to = this.tabs.length;
    else if (after) to += 1;
    this.tabs.splice(to, 0, tab);
    this.sendState();
    this.hooks.saveSession();
  }

  newTab() {
    this.createTab(NEWTAB_URL);
    this.focusAddress();
  }

  openInternal(page) {
    const prefix = `komet://${page}`;
    const existing = this.tabs.find((t) => (t.url || '').startsWith(prefix));
    if (existing) this.activateTab(existing.id);
    else this.createTab(`${prefix}/`);
  }

  openUrl(url, { newTab = false, background = false } = {}) {
    const target = resolveInput(url);
    if (!target) return;
    const t = this.activeTab;
    if (newTab || !t) {
      this.createTab(target, { activate: !background, index: t ? this.tabs.indexOf(t) + 1 : undefined });
      return;
    }
    const view = this.ensureView(t);
    view.webContents.loadURL(target).catch(() => {});
    view.webContents.focus();
  }

  focusAddress() {
    if (this.win.isDestroyed()) return;
    this.win.webContents.focus();
    this.win.webContents.send('focus-address');
  }

  reload(hard) {
    const t = this.activeTab;
    if (!t) return;
    if (!t.view) { this.ensureView(t); return; }
    const wc = t.view.webContents;
    const url = wc.getURL();
    if (url.startsWith('komet://error')) {
      const orig = displayUrl(url);
      if (orig) { wc.loadURL(orig).catch(() => {}); return; }
    }
    t.crashed = false;
    if (hard) wc.reloadIgnoringCache(); else wc.reload();
  }

  reloadActiveWeb() {
    const t = this.activeTab;
    if (t && t.view && !t.url.startsWith('komet://')) t.view.webContents.reload();
  }

  toggleMute(id) {
    const t = this.tabById(id);
    if (!t) return;
    t.muted = !t.muted;
    if (t.view) t.view.webContents.setAudioMuted(t.muted);
    this.sendState();
  }

  toggleBookmark() {
    const t = this.activeTab;
    const wc = this.activeWc();
    if (!t || !wc) return;
    const url = wc.getURL();
    if (!/^https?:/.test(url)) return;
    const added = store.toggleBookmark(url, t.title || defaultTitle(url), t.favicon);
    this.toast(added ? 'Agregado a favoritos' : 'Quitado de favoritos', 'star');
    this.sendState();
  }

  // Libera la memoria de pestañas inactivas.
  discardTab(tab) {
    if (!tab.view || tab.id === this.activeId) return;
    const wc = tab.view.webContents;
    if (wc.isDestroyed() || wc.isCurrentlyAudible()) return;
    try {
      const h = wc.navigationHistory;
      if (h && typeof h.getAllEntries === 'function') tab.history = { entries: h.getAllEntries(), index: h.getActiveIndex() };
    } catch { tab.history = null; }
    tab.url = wc.getURL() || tab.url;
    tab.loading = false;
    this.destroyView(tab);
    this.sendState();
  }

  discardInactiveTabs() {
    const minutes = settings.get().discardMinutes;
    if (!minutes) return;
    const now = Date.now();
    const limit = now - minutes * 60 * 1000;
    // Las páginas internas (nueva pestaña, configuración…) se recargan al instante,
    // así que se liberan tras 1 minuto sin usarse.
    const internalLimit = now - 60 * 1000;
    for (const t of this.tabs) {
      if (t.id === this.activeId || !t.view) continue;
      const internal = (t.url || '').startsWith('komet://');
      if (t.lastActive < (internal ? internalLimit : limit)) this.discardTab(t);
    }
  }

  // ---------- eventos de cada pestaña ----------

  wireTab(tab, wc) {
    const alive = () => tab.view && tab.view.webContents === wc;
    const record = !this.isPrivate;

    wc.on('page-title-updated', (_e, title) => {
      if (!alive()) return;
      tab.title = title;
      if (record) store.updatePage(wc.getURL(), { title });
      this.sendState();
    });
    wc.on('page-favicon-updated', (_e, icons) => {
      if (!alive()) return;
      tab.favicon = (icons && icons[0]) || null;
      if (record && tab.favicon) store.updatePage(wc.getURL(), { favicon: tab.favicon });
      this.sendState();
    });
    wc.on('did-start-loading', () => { if (alive()) { tab.loading = true; this.sendState(); } });
    wc.on('did-stop-loading', () => {
      if (!alive()) return;
      tab.loading = false;
      this.sendState();
      clearTimeout(tab.thumbTimer);
      tab.thumbTimer = setTimeout(() => { if (tab.id === this.activeId) this.captureThumb(tab); }, 900);
    });

    wc.on('did-start-navigation', (e, legacyUrl, legacyInPlace, legacyMain) => {
      const isMain = e && typeof e.isMainFrame === 'boolean' ? e.isMainFrame : legacyMain;
      const same = e && typeof e.isSameDocument === 'boolean' ? e.isSameDocument : legacyInPlace;
      if (alive() && isMain && !same) tab.blocked = 0;
    });

    const onNavigated = (url) => {
      if (!alive()) return;
      tab.url = url;
      tab.crashed = false;
      this.setViewBackground(tab);
      if (record) store.addVisit(url, tab.title);
      this.sendState();
      this.hooks.saveSession();
    };
    wc.on('did-navigate', (_e, url) => { tab.favicon = null; tab.title = ''; onNavigated(url); });
    wc.on('did-navigate-in-page', (_e, url, isMain) => { if (isMain) onNavigated(url); });

    wc.on('did-fail-load', (_e, code, desc, url, isMain) => {
      if (!alive() || !isMain || code === -3 || !url || url.startsWith('komet://')) return;
      const q = new URLSearchParams({ code: String(code), desc: String(desc || ''), url });
      wc.loadURL(`komet://error/?${q}`).catch(() => {});
    });

    wc.on('did-change-theme-color', (_e, color) => {
      if (!alive()) return;
      tab.themeColor = typeof color === 'string' && color ? color : null;
      if (tab.id === this.activeId) this.sendState();
    });

    wc.on('audio-state-changed', () => {
      if (!alive()) return;
      tab.audible = wc.isCurrentlyAudible();
      this.sendState();
    });

    wc.on('enter-html-full-screen', () => {
      if (tab.id !== this.activeId) return;
      this.htmlFullscreen = true;
      this.hideSuggest();
      // "window": el video ocupa toda la ventana, sin cambiar su tamaño.
      // "screen": pantalla completa real, como F11.
      this.htmlFullscreenMode = settings.get().videoFullscreen === 'screen' ? 'screen' : 'window';
      if (this.htmlFullscreenMode === 'screen' && !this.win.isFullScreen()) {
        this.fullscreenByPage = true;
        this.win.setFullScreen(true);
      }
      this.relayout();
    });
    wc.on('leave-html-full-screen', () => {
      this.htmlFullscreen = false;
      if (this.fullscreenByPage && !this.userFullscreen && !this.win.isDestroyed()) this.win.setFullScreen(false);
      this.fullscreenByPage = false;
      this.relayout();
    });

    wc.on('render-process-gone', (_e, details) => {
      if (!alive() || (details && details.reason === 'clean-exit')) return;
      tab.crashed = true;
      tab.loading = false;
      tab.title = 'La página dejó de responder';
      this.sendState();
    });

    wc.on('found-in-page', (_e, r) => {
      if (tab.id === this.activeId && !this.win.isDestroyed()) {
        this.win.webContents.send('find:result', { active: r.activeMatchOrdinal, matches: r.matches });
      }
    });

    wc.on('context-menu', (_e, params) => this.showContextMenu(tab, wc, params));
    wc.on('before-input-event', (e, input) => { if (this.handleShortcut(input)) e.preventDefault(); });
    wc.on('zoom-changed', (_e, dir) => { zoom(wc, dir === 'in' ? 1 : -1); this.sendState(); });

    wc.on('will-navigate', (e, legacyUrl) => {
      const url = (e && e.url) || legacyUrl;
      if (isExternalProtocol(url)) { e.preventDefault(); this.openExternal(url); }
    });

    wc.setWindowOpenHandler(({ url, disposition, features }) => {
      if (isExternalProtocol(url)) { this.openExternal(url); return { action: 'deny' }; }
      // Bloqueador de pop-ups: ventanas/pestañas hacia dominios de anuncios.
      if (settings.get().blockPopups && settings.get().adblock !== 'off'
          && hostOf(url) !== hostOf(wc.getURL()) && adblock.isAdUrl(url, wc.getURL())) {
        tab.blocked += 1;
        settings.get().stats.totalBlocked += 1;
        settings.saveSoon();
        if (tab.id === this.activeId) { this.sendState(); this.toast('Pop-up bloqueado', 'block'); }
        return { action: 'deny' };
      }
      // Ventanas emergentes reales (inicios de sesión, pagos): ventana pequeña.
      if (disposition === 'new-window' && features) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 520,
            height: 700,
            autoHideMenuBar: true,
            parent: this.win,
            backgroundColor: '#ffffff',
            webPreferences: { session: this.ses, sandbox: true, contextIsolation: true, nodeIntegration: false },
          },
        };
      }
      this.createTab(url, { activate: disposition !== 'background-tab', index: this.tabs.indexOf(tab) + 1 });
      return { action: 'deny' };
    });
  }

  async openExternal(url) {
    const proto = url.split(':')[0];
    const { response } = await this.overlayDialog({
      icon: 'link',
      buttons: ['Abrir', 'Cancelar'],
      defaultId: 0,
      cancelId: 1,
      message: `¿Abrir la aplicación para enlaces "${proto}:"?`,
      detail: url.slice(0, 200),
    });
    if (response === 0) shell.openExternal(url);
  }

  // Miniatura JPEG pequeña de la pestaña (solo se usa en la vista de pestañas).
  async captureThumb(tab) {
    const wc = tab.view && tab.view.webContents;
    if (!wc || wc.isDestroyed()) return;
    try {
      const img = await wc.capturePage();
      if (img && !img.isEmpty()) {
        tab.thumb = `data:image/jpeg;base64,${img.resize({ width: 480, quality: 'good' }).toJPEG(72).toString('base64')}`;
      }
    } catch { /* la pestaña se cerró mientras tanto */ }
  }

  async showTabOverview() {
    const t = this.activeTab;
    if (t) await this.captureThumb(t);
    const tabs = this.tabs.map((x) => {
      let host = '';
      try { host = new URL(x.url).hostname.replace(/^www\./, ''); } catch { /* nada */ }
      return {
        id: x.id,
        title: x.title || defaultTitle(x.url),
        host: (x.url || '').startsWith('komet://') ? 'Komet' : host,
        favicon: x.favicon,
        thumb: x.thumb || null,
        active: x.id === this.activeId,
      };
    });
    this.showOverlay({ kind: 'tabs', tabs, background: t && t.thumb, isPrivate: this.isPrivate }, (res) => {
      if (!res) return;
      if (res.type === 'pick' && this.tabById(res.id)) this.activateTab(res.id);
      else if (res.type === 'new') this.newTab();
    });
    this.overlayAction = (a) => {
      if (a && a.action === 'close-tab') this.closeTab(a.id);
    };
  }

  showSidebar() {
    const bookmarks = store.listBookmarks().slice(0, 60).map((b) => ({ title: b.title, url: b.url, favicon: b.favicon || null, folder: b.folder }));
    const seen = new Set();
    const history = this.isPrivate ? [] : store.searchHistory('', 0, 80).items.filter((e) => {
      if (seen.has(e.url)) return false;
      seen.add(e.url);
      return true;
    }).slice(0, 30).map((e) => ({ title: e.title, url: e.url, favicon: e.favicon || null, time: e.time }));
    const top = this.topHeight();
    this.showOverlay({ kind: 'sidebar', bookmarks, history, top: TOOLBAR_H, height: top }, (res) => {
      if (res && res.type === 'open') this.openUrl(res.url, { newTab: !!res.newTab });
      else if (res && res.type === 'page') this.openInternal(res.page);
    });
  }

  toast(text, icon) {
    if (!this.win.isDestroyed()) this.win.webContents.send('toast', { text, icon });
  }

  // ---------- capa de menús y diálogos de vidrio ----------

  ensureOverlay() {
    if (this.overlayView && !this.overlayView.webContents.isDestroyed()) return this.overlayView;
    this.overlayView = new WebContentsView({
      webPreferences: { preload: UI_PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    this.overlayView.setBackgroundColor('#00000000');
    this.overlayView.webContents.loadFile(path.join(__dirname, 'ui', 'overlay.html'));
    this.overlayView.webContents.on('will-navigate', (e) => e.preventDefault());
    return this.overlayView;
  }

  fitOverlay() {
    if (!this.overlayView) return;
    const [w, h] = this.win.getContentSize();
    this.overlayView.setBounds({ x: 0, y: 0, width: w, height: h });
  }

  showOverlay(data, cb) {
    if (this.win.isDestroyed()) return;
    this.hideSuggest();
    const view = this.ensureOverlay();
    if (this.overlayCb) {
      const prev = this.overlayCb;
      this.overlayCb = null;
      prev({ type: 'dismiss' });
    }
    clearTimeout(this.overlayHideTimer);
    clearTimeout(this.overlayIdleTimer);
    this.overlayCb = cb;
    this.overlayKind = data.kind;
    this.fitOverlay();
    this.win.contentView.addChildView(view); // siempre encima
    this.overlayVisible = true;
    const payload = { ...data, accent: settings.get().accent, fontWeight: settings.get().fontWeight || 'bold' };
    const send = () => { view.webContents.send('overlay:show', payload); view.webContents.focus(); };
    if (view.webContents.isLoading()) view.webContents.once('did-finish-load', send); else send();
  }

  onOverlayResult(res) {
    const cb = this.overlayCb;
    this.overlayCb = null;
    this.overlayAction = null;
    clearTimeout(this.overlayHideTimer);
    this.overlayHideTimer = setTimeout(() => this.hideOverlay(), 150); // deja terminar la animación de salida
    if (cb) cb(res || { type: 'dismiss' });
  }

  hideOverlay() {
    if (!this.overlayVisible || !this.overlayView) return;
    this.overlayVisible = false;
    this.overlayKind = null;
    try { this.win.contentView.removeChildView(this.overlayView); } catch { /* nada */ }
    this.scheduleIdleClose('overlay');
    const wc = this.activeWc();
    if (wc && !this.win.webContents.isFocused()) wc.focus();
  }

  // Igual que dialog.showMessageBox, pero de vidrio y dentro de la ventana.
  overlayDialog(opts) {
    const cancel = Number.isInteger(opts.cancelId) ? opts.cancelId : Math.max(0, (opts.buttons || []).length - 1);
    return new Promise((resolve) => {
      this.showOverlay({ kind: 'dialog', ...opts }, (res) => {
        if (res && res.type === 'dialog') resolve({ response: res.response, checkboxChecked: !!res.checkboxChecked });
        else resolve({ response: cancel, checkboxChecked: false });
      });
    });
  }

  // ---------- menús ----------

  // Menú de vidrio (reemplaza a los menús nativos de Windows).
  popup(items, x, y) {
    const actions = new Map();
    let n = 0;
    const ser = (list) => {
      const out = [];
      for (const it of list) {
        if (it.visible === false) continue;
        if (it.type === 'separator') {
          if (out.length && out[out.length - 1].type !== 'separator') out.push({ type: 'separator' });
          continue;
        }
        n += 1;
        if (it.click) actions.set(n, it.click);
        out.push({
          id: n,
          label: it.label || '',
          accelerator: it.accelerator || '',
          enabled: it.enabled !== false,
          type: it.type || 'normal',
          checked: !!it.checked,
          info: it.enabled === false && !it.click && !it.submenu,
          submenu: it.submenu ? ser(it.submenu) : undefined,
        });
      }
      while (out.length && out[out.length - 1].type === 'separator') out.pop();
      return out;
    };
    const model = ser(items);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      const p = screen.getCursorScreenPoint();
      const b = this.win.getContentBounds();
      x = p.x - b.x;
      y = p.y - b.y;
    }
    this.showOverlay({ kind: 'menu', items: model, x: Math.round(x), y: Math.round(y) }, (res) => {
      if (res && res.type === 'pick') {
        const fn = actions.get(res.id);
        if (fn) setTimeout(() => { try { fn(); } catch (err) { console.error(err); } }, 0);
      }
    });
  }

  showContextMenu(tab, wc, p) {
    const idx = this.tabs.indexOf(tab) + 1;
    const items = [];

    if (p.misspelledWord && p.dictionarySuggestions && p.dictionarySuggestions.length) {
      for (const s of p.dictionarySuggestions.slice(0, 5)) items.push({ label: s, click: () => wc.replaceMisspelling(s) });
      items.push({ type: 'separator' });
    }
    if (p.linkURL) {
      items.push(
        { label: 'Abrir enlace en pestaña nueva', click: () => this.createTab(p.linkURL, { activate: false, index: idx }) },
        { label: 'Abrir enlace en ventana nueva', click: () => this.hooks.openWindow({ urls: [p.linkURL], lazy: false }) },
        { label: 'Abrir enlace en ventana privada', click: () => this.hooks.openWindow({ isPrivate: true, urls: [p.linkURL], lazy: false }) },
        { label: 'Copiar dirección del enlace', click: () => clipboard.writeText(p.linkURL) },
        { type: 'separator' },
      );
    }
    if (p.mediaType === 'image' && p.srcURL) {
      items.push(
        { label: 'Abrir imagen en pestaña nueva', click: () => this.createTab(p.srcURL, { activate: false, index: idx }) },
        { label: 'Guardar imagen como…', click: () => wc.downloadURL(p.srcURL) },
        { label: 'Copiar imagen', click: () => wc.copyImageAt(p.x, p.y) },
        { type: 'separator' },
      );
    }
    if (p.mediaType === 'video') {
      const x = Math.round(p.x);
      const y = Math.round(p.y);
      items.push({
        label: 'Imagen en imagen',
        click: () => wc.executeJavaScript(`(() => {
          const el = document.elementFromPoint(${x}, ${y});
          const v = (el && el.closest && el.closest('video')) || document.querySelector('video');
          if (v && document.pictureInPictureEnabled) v.requestPictureInPicture().catch(() => {});
        })()`, true).catch(() => {}),
      });
      if (p.srcURL && /^https?:/.test(p.srcURL)) items.push({ label: 'Guardar video como…', click: () => wc.downloadURL(p.srcURL) });
      items.push({ type: 'separator' });
    }
    if (p.isEditable) {
      const f = p.editFlags || {};
      items.push(
        { label: 'Deshacer', accelerator: 'Ctrl+Z', enabled: f.canUndo !== false, click: () => wc.undo() },
        { label: 'Rehacer', accelerator: 'Ctrl+Y', enabled: f.canRedo !== false, click: () => wc.redo() },
        { type: 'separator' },
        { label: 'Cortar', accelerator: 'Ctrl+X', enabled: f.canCut !== false, click: () => wc.cut() },
        { label: 'Copiar', accelerator: 'Ctrl+C', enabled: f.canCopy !== false, click: () => wc.copy() },
        { label: 'Pegar', accelerator: 'Ctrl+V', enabled: f.canPaste !== false, click: () => wc.paste() },
        { label: 'Seleccionar todo', accelerator: 'Ctrl+A', click: () => wc.selectAll() },
        { type: 'separator' },
      );
    } else if (p.selectionText && p.selectionText.trim()) {
      const sel = p.selectionText.trim();
      const short = sel.length > 30 ? `${sel.slice(0, 30)}…` : sel;
      items.push(
        { label: 'Copiar', accelerator: 'Ctrl+C', click: () => wc.copy() },
        { label: `Buscar “${short}”`, click: () => this.createTab(searchUrl(sel), { index: idx }) },
        { type: 'separator' },
      );
    }
    if (!p.linkURL && !p.isEditable && !(p.selectionText && p.selectionText.trim()) && !p.mediaType.match(/image|video/)) {
      items.push(
        { label: 'Atrás', enabled: canGo(wc, -1), click: () => go(wc, -1) },
        { label: 'Adelante', enabled: canGo(wc, 1), click: () => go(wc, 1) },
        { label: 'Recargar', click: () => wc.reload() },
        { type: 'separator' },
        { label: store.isBookmarked(wc.getURL()) ? 'Quitar de favoritos' : 'Agregar a favoritos', enabled: /^https?:/.test(wc.getURL()), click: () => this.toggleBookmark() },
        { label: 'Imprimir…', click: () => wc.print() },
        { type: 'separator' },
      );
    }
    items.push({ label: 'Inspeccionar', click: () => wc.inspectElement(p.x, p.y) });
    this.popup(items);
  }

  showMainMenu(x, y) {
    const wc = this.activeWc();
    const s = settings.get();
    const items = [
      { label: 'Nueva pestaña', accelerator: 'Ctrl+T', click: () => this.newTab() },
      { label: 'Nueva ventana', accelerator: 'Ctrl+N', click: () => this.hooks.openWindow({ lazy: false }) },
      { label: 'Nueva ventana privada', accelerator: 'Ctrl+Shift+N', click: () => this.hooks.openWindow({ isPrivate: true, lazy: false }) },
      { label: 'Reabrir pestaña cerrada', accelerator: 'Ctrl+Shift+T', enabled: closedStack.length > 0, click: () => this.reopenClosed() },
      { type: 'separator' },
      { label: 'Mostrar todas las pestañas', accelerator: 'Ctrl+Shift+\\', click: () => this.showTabOverview() },
      { label: 'Barra lateral', accelerator: 'Ctrl+Shift+L', click: () => this.showSidebar() },
      { type: 'separator' },
      { label: 'Historial', accelerator: 'Ctrl+H', click: () => this.openInternal('history') },
      { label: 'Descargas', accelerator: 'Ctrl+J', click: () => this.openInternal('downloads') },
      {
        label: 'Favoritos',
        submenu: [
          { label: 'Agregar esta página', accelerator: 'Ctrl+D', enabled: !!wc && /^https?:/.test(wc.getURL()), click: () => this.toggleBookmark() },
          { label: 'Administrar favoritos', accelerator: 'Ctrl+Shift+O', click: () => this.openInternal('bookmarks') },
          { label: 'Mostrar barra de favoritos', type: 'checkbox', accelerator: 'Ctrl+Shift+B', checked: s.showBookmarksBar !== false, click: () => this.toggleBookmarksBar() },
        ],
      },
      { type: 'separator' },
      { label: 'Buscar en la página…', accelerator: 'Ctrl+F', enabled: !!wc, click: () => this.openFind() },
      {
        label: `Zoom (${wc ? Math.round(100 * Math.pow(1.2, wc.getZoomLevel())) : 100}%)`,
        enabled: !!wc,
        submenu: [
          { label: 'Acercar', accelerator: 'Ctrl+=', click: () => { if (wc) { zoom(wc, 1); this.sendState(); } } },
          { label: 'Alejar', accelerator: 'Ctrl+-', click: () => { if (wc) { zoom(wc, -1); this.sendState(); } } },
          { label: 'Tamaño real', accelerator: 'Ctrl+0', click: () => { if (wc) { wc.setZoomLevel(0); this.sendState(); } } },
        ],
      },
      { label: 'Imprimir…', accelerator: 'Ctrl+P', enabled: !!wc, click: () => wc && wc.print() },
      { label: 'Guardar página como…', accelerator: 'Ctrl+S', enabled: !!wc, click: () => this.savePage() },
      { label: 'Pantalla completa', accelerator: 'F11', click: () => this.toggleFullscreen() },
      {
        label: 'Videos en pantalla completa',
        submenu: [
          { label: 'Dentro de la ventana', type: 'radio', checked: s.videoFullscreen !== 'screen', click: () => this.hooks.applyPatch({ videoFullscreen: 'window' }) },
          { label: 'Todo el monitor (como F11)', type: 'radio', checked: s.videoFullscreen === 'screen', click: () => this.hooks.applyPatch({ videoFullscreen: 'screen' }) },
        ],
      },
      { type: 'separator' },
      { label: 'Configuración', accelerator: 'Ctrl+,', click: () => this.openInternal('settings') },
      { label: 'Herramientas de desarrollador', accelerator: 'F12', enabled: !!wc, click: () => wc && wc.toggleDevTools() },
      { type: 'separator' },
      {
        label: 'Acerca de Komet Discovery',
        click: () => this.overlayDialog({
          icon: 'komet',
          buttons: ['Listo'],
          message: `Komet Discovery ${app.getVersion()}`,
          detail: `Motor Chromium ${process.versions.chrome} · Electron ${process.versions.electron}`,
        }),
      },
      { label: 'Cerrar ventana', accelerator: 'Ctrl+Shift+W', click: () => this.win.close() },
    ];
    this.popup(items, x, y);
  }

  showShieldMenu(x, y) {
    const t = this.activeTab;
    const st = adblock.status();
    const s = settings.get();
    const fmt = (n) => Number(n || 0).toLocaleString('es-MX');
    const setMode = (m) => this.hooks.applyPatch({ adblock: m });
    const updated = st.lastUpdate ? new Date(st.lastUpdate).toLocaleString('es-MX') : 'nunca';
    this.popup([
      { label: `Komet Shields: ${fmt(t ? t.blocked : 0)} bloqueados en esta página`, enabled: false },
      { label: `Total bloqueado: ${fmt(s.stats.totalBlocked)}`, enabled: false },
      { type: 'separator' },
      { label: 'Agresivo (anuncios, rastreadores, cookies y molestias)', type: 'radio', checked: s.adblock === 'aggressive', click: () => setMode('aggressive') },
      { label: 'Estándar (anuncios y rastreadores)', type: 'radio', checked: s.adblock === 'standard', click: () => setMode('standard') },
      { label: 'Desactivado', type: 'radio', checked: s.adblock === 'off', click: () => setMode('off') },
      { type: 'separator' },
      { label: 'Bloquear pop-ups de anuncios', type: 'checkbox', checked: s.blockPopups !== false, click: () => this.hooks.applyPatch({ blockPopups: !(s.blockPopups !== false) }) },
      { type: 'separator' },
      { label: st.updating ? 'Actualizando listas…' : `Listas actualizadas: ${updated}`, enabled: false },
      { label: 'Actualizar listas ahora', enabled: !st.updating && s.adblock !== 'off', click: () => adblock.update() },
    ], x, y);
  }

  showTabMenu(id, x, y) {
    const t = this.tabById(id);
    if (!t) return;
    const url = t.view ? t.view.webContents.getURL() : t.url;
    this.popup([
      { label: 'Nueva pestaña a la derecha', click: () => this.createTab(NEWTAB_URL, { index: this.tabs.indexOf(t) + 1 }) },
      { label: 'Recargar', click: () => { this.activateTab(id); this.reload(false); } },
      { label: 'Duplicar', click: () => this.createTab(url, { index: this.tabs.indexOf(t) + 1 }) },
      { label: t.muted ? 'Activar sonido' : 'Silenciar pestaña', click: () => this.toggleMute(id) },
      { label: 'Mover a ventana nueva', enabled: this.tabs.length > 1, click: () => { this.hooks.openWindow({ isPrivate: this.isPrivate, urls: [url], lazy: false }); this.closeTab(id); } },
      { type: 'separator' },
      { label: 'Cerrar otras pestañas', enabled: this.tabs.length > 1, click: () => this.tabs.filter((x2) => x2.id !== id).map((x2) => x2.id).forEach((tid) => this.closeTab(tid)) },
      { label: 'Cerrar pestañas a la derecha', enabled: this.tabs.indexOf(t) < this.tabs.length - 1, click: () => this.tabs.slice(this.tabs.indexOf(t) + 1).map((x2) => x2.id).forEach((tid) => this.closeTab(tid)) },
      { label: 'Cerrar pestaña', click: () => this.closeTab(id) },
    ], x, y);
  }

  bookmarkItems(list) {
    return list.map((b) => ({
      label: (b.title || b.url).slice(0, 60),
      click: () => this.openUrl(b.url),
    }));
  }

  showBookmarkFolder(folder, x, y) {
    const list = store.listBookmarks().filter((b) => b.folder === folder);
    if (!list.length) return;
    this.popup([
      ...this.bookmarkItems(list),
      { type: 'separator' },
      { label: 'Abrir todos en pestañas nuevas', click: () => list.forEach((b) => this.createTab(b.url, { activate: false })) },
    ], x, y);
  }

  showBookmarkOverflow(ids, x, y) {
    const all = store.listBookmarks();
    const list = (ids || []).map((id) => all.find((b) => b.id === id)).filter(Boolean);
    if (list.length) this.popup(this.bookmarkItems(list), x, y);
  }

  showBookmarkMenu(id, x, y) {
    const b = store.listBookmarks().find((x2) => x2.id === id);
    if (!b) return;
    this.popup([
      { label: 'Abrir', click: () => this.openUrl(b.url) },
      { label: 'Abrir en pestaña nueva', click: () => this.openUrl(b.url, { newTab: true }) },
      { label: 'Abrir en ventana privada', click: () => this.hooks.openWindow({ isPrivate: true, urls: [b.url], lazy: false }) },
      { type: 'separator' },
      { label: 'Editar…', click: () => this.openInternal('bookmarks') },
      { label: 'Eliminar', click: () => store.removeBookmark(id) },
    ], x, y);
  }

  toggleBookmarksBar() {
    this.hooks.applyPatch({ showBookmarksBar: !(settings.get().showBookmarksBar !== false) });
  }

  toggleFullscreen() {
    // Video en pantalla completa dentro de la ventana + F11 = todo el monitor.
    if (this.htmlFullscreen && !this.win.isFullScreen()) {
      this.fullscreenByPage = true;
      this.win.setFullScreen(true);
      return;
    }
    if (this.htmlFullscreen && this.fullscreenByPage) {
      // Volver a "en la ventana" sin salir del video.
      this.fullscreenByPage = false;
      this.win.setFullScreen(false);
      return;
    }
    this.userFullscreen = !this.win.isFullScreen();
    this.win.setFullScreen(this.userFullscreen);
  }

  exitPageFullscreen(tab) {
    const t = tab || this.activeTab;
    const wc = t && t.view && !t.view.webContents.isDestroyed() ? t.view.webContents : null;
    if (wc) wc.executeJavaScript('document.fullscreenElement && document.exitFullscreen().catch(() => {})', true).catch(() => {});
  }

  async savePage() {
    const wc = this.activeWc();
    if (!wc) return;
    const title = (this.activeTab.title || 'pagina').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 100);
    const r = await dialog.showSaveDialog(this.win, {
      defaultPath: path.join(app.getPath('downloads'), `${title}.html`),
      filters: [{ name: 'Página web completa', extensions: ['html'] }],
    });
    if (!r.canceled && r.filePath) wc.savePage(r.filePath, 'HTMLComplete').catch(() => {});
  }

  // ---------- atajos ----------

  handleShortcut(input) {
    if (input.type !== 'keyDown') return false;
    const k = input.key || '';
    const lk = k.length === 1 ? k.toLowerCase() : k;
    const ctrl = input.control || input.meta;
    const t = this.activeTab;
    const wc = this.activeWc();

    if (ctrl && !input.alt) {
      if (lk === 't' && input.shift) { this.reopenClosed(); return true; }
      if (lk === 't') { this.newTab(); return true; }
      if (lk === 'n' && input.shift) { this.hooks.openWindow({ isPrivate: true, lazy: false }); return true; }
      if (lk === 'n') { this.hooks.openWindow({ lazy: false }); return true; }
      if (lk === 'w' && input.shift) { this.win.close(); return true; }
      if (lk === 'w') { if (t) this.closeTab(t.id); return true; }
      if (lk === 'l' && !input.shift) { this.focusAddress(); return true; }
      if (lk === 'r' || k === 'F5') { this.reload(input.shift || k === 'F5'); return true; }
      if (lk === 'f') { this.openFind(); return true; }
      if (lk === 'p') { if (wc) wc.print(); return true; }
      if (lk === 's') { this.savePage(); return true; }
      if (lk === 'h') { this.openInternal('history'); return true; }
      if (lk === 'j') { this.openInternal('downloads'); return true; }
      if (lk === 'd') { this.toggleBookmark(); return true; }
      if (lk === 'b' && input.shift) { this.toggleBookmarksBar(); return true; }
      if (lk === 'o' && input.shift) { this.openInternal('bookmarks'); return true; }
      if (lk === 'i' && input.shift) { if (wc) wc.toggleDevTools(); return true; }
      if ((k === '\\' || k === '|') && input.shift) { this.showTabOverview(); return true; }
      if (lk === 'l' && input.shift) { this.showSidebar(); return true; }
      if (k === 'Delete' && input.shift) { this.openInternal('settings'); return true; }
      if (k === ',') { this.openInternal('settings'); return true; }
      if (k === 'Tab') { this.cycleTabs(input.shift ? -1 : 1); return true; }
      if (k === 'PageDown') { this.cycleTabs(1); return true; }
      if (k === 'PageUp') { this.cycleTabs(-1); return true; }
      if (/^[1-9]$/.test(k)) {
        const i = k === '9' ? this.tabs.length - 1 : Number(k) - 1;
        if (this.tabs[i]) this.activateTab(this.tabs[i].id);
        return true;
      }
      if (k === '+' || k === '=') { if (wc) { zoom(wc, 1); this.sendState(); } return true; }
      if (k === '-') { if (wc) { zoom(wc, -1); this.sendState(); } return true; }
      if (k === '0') { if (wc) { wc.setZoomLevel(0); this.sendState(); } return true; }
    }
    if (input.alt && !ctrl) {
      if (k === 'ArrowLeft') { if (wc) go(wc, -1); return true; }
      if (k === 'ArrowRight') { if (wc) go(wc, 1); return true; }
      if (k === 'Home') { if (wc) wc.loadURL(NEWTAB_URL).catch(() => {}); return true; }
    }
    if (!ctrl && !input.alt) {
      if (k === 'F5') { this.reload(input.shift); return true; }
      if (k === 'F6') { this.focusAddress(); return true; }
      if (k === 'F11') { this.toggleFullscreen(); return true; }
      if (k === 'F12') { if (wc) wc.toggleDevTools(); return true; }
    }
    return false;
  }

  // ---------- buscar en la página ----------

  openFind() {
    if (!this.activeTab) return;
    this.findOpen = true;
    this.layout();
    this.win.webContents.focus();
    this.win.webContents.send('find:open');
    this.sendState();
  }

  closeFind() {
    const wc = this.activeWc();
    this.findOpen = false;
    if (wc) { wc.stopFindInPage('clearSelection'); wc.focus(); }
    this.layout();
    this.sendState();
  }

  // ---------- sugerencias ----------

  ensureSuggestView() {
    if (this.suggestView && !this.suggestView.webContents.isDestroyed()) return this.suggestView;
    this.suggestView = new WebContentsView({
      webPreferences: { preload: UI_PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    this.suggestView.setBackgroundColor('#00000000');
    this.suggestView.webContents.loadFile(path.join(__dirname, 'ui', 'suggest.html'));
    this.suggestView.webContents.on('will-navigate', (e) => e.preventDefault());
    return this.suggestView;
  }

  showSuggest(text, rect) {
    const t = String(text || '').trim();
    if (!t || !rect) { this.hideSuggest(); return; }
    const items = [];
    const resolved = resolveInput(t);
    const looksUrl = resolved && !resolved.startsWith(searchUrl(''));
    const engine = (settings.ENGINES[settings.get().searchEngine] || settings.ENGINES.google).name;
    if (looksUrl) items.push({ kind: 'url', url: resolved, title: resolved });
    items.push({ kind: 'search', url: searchUrl(t), title: t, detail: `Buscar con ${engine}` });
    for (const s of store.suggest(t, 6)) {
      if (!items.some((i) => i.url === s.url)) items.push({ kind: s.kind, url: s.url, title: s.title, favicon: s.favicon });
    }
    this.suggestItems = items.slice(0, 7);

    clearTimeout(this.suggestIdleTimer);
    const view = this.ensureSuggestView();
    const height = 12 + this.suggestItems.length * 42;
    view.setBounds({
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(Math.max(rect.width, 320)),
      height,
    });
    if (typeof view.setBorderRadius === 'function') view.setBorderRadius(16);
    const fresh = !this.suggestVisible;
    this.win.contentView.addChildView(view); // siempre encima
    this.suggestVisible = true;
    const payload = { items: this.suggestItems, selected: -1, accent: settings.get().accent, fresh, fontWeight: settings.get().fontWeight || 'bold' };
    const send = () => view.webContents.send('suggest:data', payload);
    if (view.webContents.isLoading()) view.webContents.once('did-finish-load', send); else send();
    this.win.webContents.send('suggest:items', this.suggestItems);
  }

  selectSuggest(index) {
    if (this.suggestView && this.suggestVisible) {
      this.suggestView.webContents.send('suggest:data', { items: this.suggestItems, selected: index, accent: settings.get().accent });
    }
  }

  hideSuggest() {
    if (!this.suggestVisible || !this.suggestView) return;
    this.suggestVisible = false;
    try { this.win.contentView.removeChildView(this.suggestView); } catch { /* nada */ }
    this.scheduleIdleClose('suggest');
  }

  // Ahorro de memoria: el desplegable y la capa de menús son procesos aparte;
  // si no se usan durante un rato se cierran y se vuelven a crear al necesitarlos.
  scheduleIdleClose(which) {
    const key = which === 'suggest' ? 'suggestIdleTimer' : 'overlayIdleTimer';
    clearTimeout(this[key]);
    this[key] = setTimeout(() => {
      if (this.win.isDestroyed()) return;
      if (which === 'suggest' && !this.suggestVisible && this.suggestView) {
        const wc = this.suggestView.webContents;
        this.suggestView = null;
        try { if (!wc.isDestroyed()) wc.close(); } catch { /* nada */ }
      }
      if (which === 'overlay' && !this.overlayVisible && this.overlayView) {
        const wc = this.overlayView.webContents;
        this.overlayView = null;
        try { if (!wc.isDestroyed()) wc.close(); } catch { /* nada */ }
      }
    }, 90 * 1000);
  }

  pickSuggest(index) {
    const item = this.suggestItems && this.suggestItems[index];
    this.hideSuggest();
    if (!item) return;
    this.win.webContents.send('address:done');
    this.openUrl(item.url);
  }

  // ---------- comandos desde la barra ----------

  handleUiCmd(msg) {
    const wc = this.activeWc();
    switch (msg.type) {
      case 'navigate': this.hideSuggest(); this.openUrl(String(msg.text || ''), { newTab: !!msg.newTab }); return;
      case 'open-url': this.openUrl(String(msg.url || ''), { newTab: !!msg.newTab, background: !!msg.background }); return;
      case 'back': if (wc) go(wc, -1); return;
      case 'forward': if (wc) go(wc, 1); return;
      case 'reload': this.reload(!!msg.hard); return;
      case 'stop': if (wc) wc.stop(); return;
      case 'new-tab': this.newTab(); return;
      case 'close-tab': this.closeTab(msg.id); return;
      case 'activate': this.activateTab(msg.id); return;
      case 'move-tab': this.moveTab(msg.id, msg.targetId, !!msg.after); return;
      case 'mute': this.toggleMute(msg.id); return;
      case 'menu': this.showMainMenu(msg.x, msg.y); return;
      case 'shield': this.showShieldMenu(msg.x, msg.y); return;
      case 'tab-menu': this.showTabMenu(msg.id, msg.x, msg.y); return;
      case 'bookmark-toggle': this.toggleBookmark(); return;
      case 'bookmark-menu': this.showBookmarkMenu(String(msg.id), msg.x, msg.y); return;
      case 'bookmark-folder': this.showBookmarkFolder(String(msg.folder || ''), msg.x, msg.y); return;
      case 'bookmark-overflow': this.showBookmarkOverflow(msg.ids, msg.x, msg.y); return;
      case 'move-bookmark': store.moveBookmark(String(msg.id), String(msg.targetId), !!msg.after); return;
      case 'open-downloads': this.openInternal('downloads'); return;
      case 'suggest': this.showSuggest(msg.text, msg.rect); return;
      case 'suggest-select': this.selectSuggest(Number(msg.index)); return;
      case 'suggest-pick': this.pickSuggest(Number(msg.index)); return;
      case 'suggest-hide': this.hideSuggest(); return;
      case 'overlay-result': this.onOverlayResult(msg.result); return;
      case 'overlay-action': if (this.overlayAction) this.overlayAction(msg.action); return;
      case 'tab-overview': this.showTabOverview(); return;
      case 'sidebar': this.showSidebar(); return;
      case 'win-close': this.win.close(); return;
      case 'win-minimize': this.win.minimize(); return;
      case 'win-maximize':
        if (msg.fullscreen) this.toggleFullscreen();
        else if (this.win.isMaximized()) this.win.unmaximize();
        else this.win.maximize();
        return;
      case 'find': {
        if (!wc) return;
        const text = String(msg.text || '');
        if (!text) {
          wc.stopFindInPage('clearSelection');
          this.win.webContents.send('find:result', { active: 0, matches: 0 });
          return;
        }
        wc.findInPage(text, { forward: msg.forward !== false, findNext: !!msg.isNew });
        return;
      }
      case 'find-close': this.closeFind(); return;
      case 'focus-page': if (wc) wc.focus(); return;
      // Respaldo: atajos que llegan como tecla a la barra (si before-input-event no los vio).
      case 'shortcut':
        this.handleShortcut({
          type: 'keyDown', key: String(msg.key || ''), control: !!msg.control, shift: !!msg.shift, alt: !!msg.alt, meta: !!msg.meta,
        });
        return;
      default:
    }
  }
}

module.exports = { KometWindow, resolveInput, displayUrl, searchUrl };
