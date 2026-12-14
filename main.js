'use strict';

/*
 * Komet Discovery — proceso principal.
 * Arranque, sesiones (normal y privadas), descargas, IPC y ciclo de vida.
 * Cada ventana del navegador es una instancia de KometWindow (src/window.js).
 */

const {
  app, ipcMain, protocol, net, nativeTheme, shell, dialog, session, BrowserWindow,
} = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const settings = require('./src/settings');
const store = require('./src/store');
const adblock = require('./src/adblock');

// ---------------------------------------------------------------------------
// Arranque temprano (antes de "ready")
// ---------------------------------------------------------------------------

protocol.registerSchemesAsPrivileged([
  { scheme: 'komet', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// Promesas rechazadas sin manejar: se registran en vez de ensuciar la consola.
// El motor de Shields (Ghostery) inyecta scriptlets sin capturar sus errores;
// si una página rechaza uno, no es grave, así que solo se cuenta.
let scriptletFailures = 0;
process.on('unhandledRejection', (reason) => {
  const msg = String((reason && reason.message) || reason);
  if (/Script failed to execute/i.test(msg)) return; // ya registrado en scriptletLog
  console.error('[komet] promesa rechazada sin manejar:', reason);
});

// Los scriptlets de Shields (motor de Ghostery) se inyectan uno por uno con
// executeJavaScript en el mismo contexto de la página. Varios scriptlets de
// uBlock Origin declaran clases con el mismo nombre (p. ej. JSONPath), así que
// a partir del segundo fallaban con "Identifier has already been declared"
// —justo los que quitan los anuncios de YouTube—. Aquí cada scriptlet se aísla
// en su propia función y además se registra cualquier fallo.
//
// Además, el motor vuelve a inyectar los mismos scriptlets y estilos cada vez que
// la página (o cualquiera de sus marcos internos) se lo pide. En YouTube eso los
// apilaba: cada respuesta de datos pasaba por varias capas de scriptlets y todo
// se volvía lento. Ahora cada scriptlet y cada hoja de estilos se aplica UNA vez
// por documento; al cargar una página nueva se reinicia.
const crypto = require('crypto');
const SCRIPTLET_PREFIX = "if (typeof scriptletGlobals === 'undefined')";
const SCRIPTLET_GLOBALS_DECL = /^if \(typeof scriptletGlobals === 'undefined'\) \{ var scriptletGlobals = \{\}; \};?/;
// Los scriptlets de uBlock Origin esperan compartir un mismo "scriptletGlobals"
// (ahí guardan las funciones originales del navegador ANTES de modificarlas).
// Si cada uno tiene el suyo, los posteriores toman como "original" la versión
// ya modificada por otro y se llaman en cadena (congelaba YouTube varios
// segundos: "Maximum call stack size exceeded"). Les damos un objeto común,
// oculto en la página bajo una clave aleatoria.
const GLOBALS_KEY = `__k${crypto.randomBytes(6).toString('hex')}`;
const SHARED_GLOBALS = `var scriptletGlobals = (function () { var k = '${GLOBALS_KEY}'; if (!Object.prototype.hasOwnProperty.call(window, k)) { Object.defineProperty(window, k, { value: {}, enumerable: false }); } return window[k]; })();`;
const scriptletLog = [];
const injectionStats = { scriptletRuns: 0, scriptletDupes: 0, cssRuns: 0, cssDupes: 0, sharedGlobals: 0 };
const digest = (text) => crypto.createHash('sha1').update(text).digest('base64');

app.on('web-contents-created', (_e, wc) => {
  const seenScripts = new Set();
  const seenCss = new Set();
  wc.on('did-start-navigation', (e, legacyUrl, legacyInPlace, legacyMain) => {
    const isMain = e && typeof e.isMainFrame === 'boolean' ? e.isMainFrame : legacyMain;
    const same = e && typeof e.isSameDocument === 'boolean' ? e.isSameDocument : legacyInPlace;
    if (isMain && !same) { seenScripts.clear(); seenCss.clear(); }
  });

  const originalCss = wc.insertCSS.bind(wc);
  wc.insertCSS = (css, opts) => {
    if (typeof css === 'string' && opts && opts.cssOrigin === 'user') {
      const key = digest(css);
      if (seenCss.has(key)) { injectionStats.cssDupes += 1; return Promise.resolve(''); }
      seenCss.add(key);
      injectionStats.cssRuns += 1;
    }
    return originalCss(css, opts);
  };

  const original = wc.executeJavaScript.bind(wc);
  wc.executeJavaScript = (code, gesture) => {
    let src = code;
    if (typeof src === 'string' && src.startsWith(SCRIPTLET_PREFIX)) {
      const key = digest(src);
      if (seenScripts.has(key)) { injectionStats.scriptletDupes += 1; return Promise.resolve(undefined); }
      seenScripts.add(key);
      injectionStats.scriptletRuns += 1;
      if (SCRIPTLET_GLOBALS_DECL.test(src)) injectionStats.sharedGlobals += 1;
      src = `(function () {\n${src.replace(SCRIPTLET_GLOBALS_DECL, SHARED_GLOBALS)}\n})();`;
    }
    const p = original(src, gesture);
    p.catch((err) => {
      let host = '';
      try { host = new URL(wc.getURL()).hostname; } catch { /* nada */ }
      scriptletFailures += 1;
      if (scriptletLog.length < 50) scriptletLog.push({ host, error: String((err && err.message) || err).slice(0, 120), code: String(code).slice(0, 80) });
    });
    return p;
  };
});

// Pruebas automáticas: carpeta de datos aislada (no toca los datos del usuario).
if (process.env.KOMET_USER_DATA) app.setPath('userData', process.env.KOMET_USER_DATA);

settings.load();
store.load();

if (!settings.get().hardwareAcceleration) app.disableHardwareAcceleration();
// (Sin forzar opciones de GPU: Chromium elige lo mejor para cada tarjeta, igual que Chrome.)
// HTTP/3 (QUIC), como Chrome: conexiones más rápidas con Google, YouTube, X…
app.commandLine.appendSwitch('enable-quic');
// Decodificación de video por GPU, incluida H.265/HEVC (usada en algunos videos 4K) si tu tarjeta la soporta.
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport');

// User-Agent idéntico a Chrome (sin "Electron/…") para máxima compatibilidad.
const CHROME_MAJOR = String(process.versions.chrome || '130').split('.')[0];
const UA_PLATFORM = process.platform === 'darwin'
  ? 'Macintosh; Intel Mac OS X 10_15_7'
  : process.platform === 'linux' ? 'X11; Linux x86_64' : 'Windows NT 10.0; Win64; x64';
const USER_AGENT = `Mozilla/5.0 (${UA_PLATFORM}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_MAJOR}.0.0.0 Safari/537.36`;
app.userAgentFallback = USER_AGENT;

if (process.platform === 'win32') app.setAppUserModelId('com.komet.discovery');

// KometWindow necesita estas piezas; se cargan después de configurar lo anterior.
const { KometWindow, resolveInput } = require('./src/window');

const PAGES_DIR = path.join(__dirname, 'src', 'pages');
const FONTS_DIR = path.join(__dirname, 'src', 'fonts');
const INTERNAL_PAGES = new Set(['newtab', 'settings', 'error', 'history', 'bookmarks', 'downloads']);

const windows = new Set();
// Acceso de solo prueba al estado interno (solo existe con KOMET_TEST=1).
if (process.env.KOMET_TEST === '1') {
  global.__komet = { windows, store, settings, adblock, session: () => session.defaultSession, scriptletFailures: () => scriptletFailures, scriptletLog: () => scriptletLog, injectionStats: () => injectionStats };
}
const liveDownloads = new Map(); // id -> DownloadItem
let privateCounter = 0;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Sesiones
// ---------------------------------------------------------------------------

function internalProtocolHandler(request) {
  let url;
  try { url = new URL(request.url); } catch { return new Response('Bad request', { status: 400 }); }
  let file;
  if (url.hostname === 'assets') {
    const rel = path.normalize(decodeURIComponent(url.pathname)).replace(/^[/\\]+/, '');
    if (/^fonts[/\\]/.test(rel)) {
      file = path.join(FONTS_DIR, rel.slice(6));
      if (!file.startsWith(FONTS_DIR + path.sep)) return new Response('Not found', { status: 404 });
      return net.fetch(pathToFileURL(file).toString());
    }
    file = path.join(PAGES_DIR, rel);
    if (!file.startsWith(PAGES_DIR + path.sep)) return new Response('Not found', { status: 404 });
  } else if (INTERNAL_PAGES.has(url.hostname)) {
    file = path.join(PAGES_DIR, `${url.hostname}.html`);
  } else {
    return new Response('Not found', { status: 404 });
  }
  return net.fetch(pathToFileURL(file).toString());
}

const permissionDecisions = new Map(Object.entries(settings.get().permissions || {}));

const PERMISSION_ICONS = { media: 'camera', geolocation: 'pin', notifications: 'bell' };

function setupPermissions(ses, isPrivate) {
  const ALWAYS = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock', 'keyboardLock']);
  const ASK = {
    media: 'usar tu cámara o micrófono',
    geolocation: 'conocer tu ubicación',
    notifications: 'mostrarte notificaciones',
    'clipboard-read': 'leer tu portapapeles',
    midi: 'usar dispositivos MIDI',
    midiSysex: 'usar dispositivos MIDI',
    'idle-detection': 'saber cuándo estás inactivo',
  };
  // En ventanas privadas las decisiones solo duran mientras la ventana esté abierta.
  const decisions = isPrivate ? new Map() : permissionDecisions;
  const keyFor = (origin, perm) => `${origin}|${perm}`;

  ses.setPermissionRequestHandler(async (wc, permission, callback, details) => {
    if (ALWAYS.has(permission)) return callback(true);
    const label = ASK[permission];
    const reqUrl = (details && details.requestingUrl) || '';
    if (!label || reqUrl.startsWith('komet://')) return callback(false);
    let origin;
    let host;
    try { const u = new URL(reqUrl); origin = u.origin; host = u.hostname; } catch { return callback(false); }
    const key = keyFor(origin, permission);
    if (decisions.has(key)) return callback(decisions.get(key));
    const owner = [...windows].find((w) => w.ownsWebContents(wc)) || focusedWindow();
    const opts = {
      type: 'question',
      icon: PERMISSION_ICONS[permission] || 'shield',
      buttons: ['Permitir', 'Bloquear'],
      defaultId: 1,
      cancelId: 1,
      message: `${host} quiere ${label}`,
      checkboxLabel: 'Recordar mi decisión para este sitio',
      checkboxChecked: true,
    };
    const { response, checkboxChecked } = owner
      ? await owner.overlayDialog(opts)
      : await dialog.showMessageBox(opts);
    const ok = response === 0;
    if (checkboxChecked) {
      decisions.set(key, ok);
      if (!isPrivate) settings.setInternal({ permissions: Object.fromEntries(permissionDecisions) });
    }
    callback(ok);
  });

  ses.setPermissionCheckHandler((_wc, permission, origin) => {
    if (ALWAYS.has(permission)) return true;
    if (!ASK[permission]) return true;
    return decisions.get(keyFor(origin, permission)) === true;
  });
}

function uniquePath(dir, name) {
  const safe = String(name || 'descarga').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 180) || 'descarga';
  const ext = path.extname(safe);
  const base = safe.slice(0, safe.length - ext.length);
  let candidate = path.join(dir, safe);
  for (let i = 1; fs.existsSync(candidate) && i < 1000; i += 1) {
    candidate = path.join(dir, `${base} (${i})${ext}`);
  }
  return candidate;
}

function setupDownloads(ses) {
  ses.on('will-download', (_e, item, webContents) => {
    const s = settings.get();
    if (!s.askDownload) {
      let dir = s.downloadDir;
      if (!dir || !fs.existsSync(dir)) dir = app.getPath('downloads');
      item.setSavePath(uniquePath(dir, item.getFilename()));
    }
    const id = store.newId();
    liveDownloads.set(id, item);
    const owner = [...windows].find((w) => w.ownsWebContents(webContents)) || focusedWindow();
    if (owner) owner.toast('Descargando…', 'download');
    store.addDownload({
      id,
      url: item.getURL(),
      filename: item.getFilename(),
      path: item.getSavePath(),
      state: 'progressing',
      received: 0,
      total: item.getTotalBytes(),
      time: Date.now(),
    });

    let last = 0;
    item.on('updated', (_ev, st) => {
      const now = Date.now();
      if (now - last < 250) return; // máx. 4 actualizaciones por segundo
      last = now;
      const savePath = item.getSavePath();
      store.updateDownload(id, {
        received: item.getReceivedBytes(),
        total: item.getTotalBytes(),
        path: savePath,
        filename: savePath ? path.basename(savePath) : item.getFilename(),
        state: st === 'interrupted' ? 'interrupted' : item.isPaused() ? 'paused' : 'progressing',
      }, true);
    });
    item.once('done', (_ev, st) => {
      liveDownloads.delete(id);
      if (st === 'completed' && owner && !owner.win.isDestroyed()) owner.toast('Descarga completa', 'check');
      const savePath = item.getSavePath();
      store.updateDownload(id, {
        state: st,
        received: item.getReceivedBytes(),
        path: savePath,
        filename: savePath ? path.basename(savePath) : item.getFilename(),
      });
    });
  });
}

const configured = new WeakSet();
function setupSession(ses, isPrivate) {
  if (configured.has(ses)) return ses;
  configured.add(ses);
  ses.setUserAgent(USER_AGENT);
  setupPermissions(ses, isPrivate);
  setupDownloads(ses);
  try { ses.setSpellCheckerLanguages(['es-MX', 'en-US']); } catch { /* Windows usa el corrector del sistema */ }
  if (ses !== session.defaultSession) {
    ses.protocol.handle('komet', internalProtocolHandler);
    adblock.addSession(ses);
  }
  return ses;
}

// ---------------------------------------------------------------------------
// Ventanas
// ---------------------------------------------------------------------------

function focusedWindow() {
  const fw = BrowserWindow.getFocusedWindow();
  return [...windows].find((w) => w.win === fw) || [...windows].pop() || null;
}

function openWindow({ isPrivate = false, urls = [], active = 0, bounds = null, maximized = false, lazy = true } = {}) {
  let ses = session.defaultSession;
  if (isPrivate) {
    privateCounter += 1;
    ses = session.fromPartition(`komet-private-${privateCounter}`);
  }
  setupSession(ses, isPrivate);

  const kw = new KometWindow({ ses, isPrivate, bounds, maximized, hooks: windowHooks });
  windows.add(kw);
  kw.win.on('closed', () => {
    windows.delete(kw);
    if (isPrivate) {
      adblock.removeSession(ses);
      ses.clearStorageData().catch(() => {});
      ses.clearCache().catch(() => {});
    }
  });

  if (urls.length) {
    urls.forEach((u) => kw.createTab(u, { activate: false, lazy }));
    kw.activateTab(kw.tabs[Math.min(Math.max(0, active), kw.tabs.length - 1)].id);
  } else {
    kw.newTab();
  }
  return kw;
}

// Funciones que cada ventana necesita del proceso principal.
const windowHooks = {
  openWindow: (opts) => openWindow(opts),
  windowCount: () => windows.size,
  applyPatch: (patch) => applyPatch(patch),
  saveSession: () => saveSessionSoon(),
  beforeClose: (kw) => {
    // La última ventana normal que se cierra guarda la sesión.
    if (!kw.isPrivate) {
      const normals = [...windows].filter((w) => !w.isPrivate);
      if (normals.length === 1) {
        settings.setInternal({ windowBounds: kw.win.getNormalBounds(), windowMaximized: kw.win.isMaximized() });
        saveSession();
      }
    }
  },
};

// ---------------------------------------------------------------------------
// Sesión (restaurar pestañas)
// ---------------------------------------------------------------------------

let sessionTimer = null;
function saveSessionSoon() {
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(saveSession, 1500);
}

function saveSession() {
  clearTimeout(sessionTimer);
  const list = [...windows]
    .filter((w) => !w.isPrivate && w.tabs.length)
    .map((w) => w.serializeSession());
  if (!list.length) return;
  settings.setInternal({ session: { windows: list } });
}

function savedWindows() {
  const s = settings.get().session;
  if (!s) return [];
  if (Array.isArray(s.windows)) return s.windows.filter((w) => w && Array.isArray(w.tabs) && w.tabs.length);
  if (Array.isArray(s.tabs) && s.tabs.length) return [{ tabs: s.tabs, active: s.active || 0 }]; // formato 1.0
  return [];
}

function urlFromArgv(argv) {
  return (argv || []).slice(1).reverse().find((a) => /^https?:\/\//i.test(a)) || null;
}

function restoreOrOpen(extraUrl) {
  const s = settings.get();
  const saved = s.restoreTabs ? savedWindows() : [];
  if (saved.length) {
    saved.forEach((w, i) => openWindow({
      urls: w.tabs.filter((u) => typeof u === 'string' && u),
      active: w.active,
      bounds: i === 0 ? s.windowBounds : null,
      maximized: i === 0 && s.windowMaximized,
    }));
    if (extraUrl) focusedWindow().createTab(extraUrl);
  } else {
    openWindow({ urls: extraUrl ? [extraUrl] : [], bounds: s.windowBounds, maximized: s.windowMaximized, lazy: false });
  }
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

function windowForSender(sender) {
  return [...windows].find((w) => w.ownsWebContents(sender)) || null;
}

function isInternalSender(e) {
  try {
    const u = (e.senderFrame && e.senderFrame.url) || e.sender.getURL();
    return typeof u === 'string' && u.startsWith('komet://');
  } catch {
    return false;
  }
}

function broadcast(channel, payload) {
  for (const w of windows) w.sendToInternal(channel, payload);
}

function applyPatch(patch) {
  const { prev, next } = settings.set(patch);
  if (prev.theme !== next.theme) nativeTheme.themeSource = next.theme;
  if (prev.glass !== next.glass) for (const w of windows) w.applyGlass();
  if (prev.adblock !== next.adblock) {
    adblock.setMode(next.adblock).then(() => {
      for (const w of windows) w.reloadActiveWeb();
      for (const w of windows) w.sendState();
    });
  }
  for (const w of windows) w.sendState();
  broadcast('settings:changed', settings.getPublic());
  return settings.getPublic();
}

function downloadAction(id, action) {
  const item = liveDownloads.get(id);
  const rec = store.listDownloads().find((d) => d.id === id);
  switch (action) {
    case 'open': if (rec && rec.path) shell.openPath(rec.path); break;
    case 'show': if (rec && rec.path) shell.showItemInFolder(rec.path); break;
    case 'cancel': if (item) item.cancel(); break;
    case 'pause': if (item) { item.pause(); store.updateDownload(id, { state: 'paused' }); } break;
    case 'resume': if (item && item.canResume()) { item.resume(); store.updateDownload(id, { state: 'progressing' }); } break;
    case 'retry': {
      if (!rec) break;
      store.removeDownload(id);
      try { session.defaultSession.downloadURL(rec.url); } catch {
        const w = focusedWindow();
        if (w) w.createTab(rec.url);
      }
      break;
    }
    case 'remove': if (!item) store.removeDownload(id); break;
    default:
  }
}

function setupIpc() {
  ipcMain.on('ui:cmd', (e, msg) => {
    if (!msg || typeof msg.type !== 'string') return;
    const w = windowForSender(e.sender);
    if (w && (e.sender === w.win.webContents || w.isSuggestView(e.sender) || w.isOverlayView(e.sender))) w.handleUiCmd(msg);
  });

  // --- páginas internas (komet://) ---
  const handle = (name, fn) => ipcMain.handle(name, (e, ...args) => (isInternalSender(e) ? fn(e, ...args) : null));

  handle('internal:get-settings', () => settings.getPublic());
  handle('internal:set-settings', (_e, patch) => applyPatch(patch));
  handle('internal:stats', () => ({
    shields: adblock.status(),
    totalBlocked: settings.get().stats.totalBlocked,
    glassSupported: KometWindow.isWin11(),
    engines: Object.fromEntries(Object.entries(settings.ENGINES).map(([k, v]) => [k, v.name])),
    versions: { app: app.getVersion(), chrome: process.versions.chrome, electron: process.versions.electron },
    downloadDir: settings.get().downloadDir || app.getPath('downloads'),
    imports: store.availableImports(),
  }));
  handle('internal:update-lists', async () => { await adblock.update(); return adblock.status(); });
  handle('internal:clear-data', async (_e, what) => {
    const opts = what || { cookies: true, cache: true, history: true, permissions: true };
    const ses = session.defaultSession;
    if (opts.cookies) await ses.clearStorageData();
    if (opts.cache) await ses.clearCache();
    if (opts.history) store.clearHistory('all');
    if (opts.permissions) { permissionDecisions.clear(); settings.setInternal({ permissions: {} }); }
    return true;
  });
  handle('internal:choose-download-dir', async (e) => {
    const w = windowForSender(e.sender);
    const opts = { title: 'Carpeta de descargas', properties: ['openDirectory', 'createDirectory'] };
    const r = w ? await dialog.showOpenDialog(w.win, opts) : await dialog.showOpenDialog(opts);
    if (r.canceled || !r.filePaths[0]) return null;
    settings.setInternal({ downloadDir: r.filePaths[0] });
    broadcast('settings:changed', settings.getPublic());
    return r.filePaths[0];
  });

  handle('internal:history-search', (_e, q, offset) => store.searchHistory(q, Number(offset) || 0));
  handle('internal:history-remove', (_e, url) => { store.removeHistory(String(url)); return true; });
  handle('internal:history-clear', (_e, range) => { store.clearHistory(range); return true; });

  handle('internal:bookmarks-list', () => store.listBookmarks());
  handle('internal:bookmarks-add', (_e, b) => store.addBookmark(b || {}));
  handle('internal:bookmarks-update', (_e, id, patch) => store.updateBookmark(String(id), patch || {}));
  handle('internal:bookmarks-remove', (_e, id) => { store.removeBookmark(String(id)); return true; });
  handle('internal:bookmarks-move', (_e, id, targetId, after) => { store.moveBookmark(String(id), String(targetId), !!after); return true; });
  handle('internal:bookmarks-import', (_e, browser) => store.importFrom(String(browser)));

  handle('internal:downloads-list', () => store.listDownloads());
  handle('internal:downloads-action', (_e, id, action) => { downloadAction(String(id), String(action)); return true; });
  handle('internal:downloads-clear', () => { store.clearDownloads(); return true; });

  ipcMain.on('internal:navigate', (e, text, newTab) => {
    if (!isInternalSender(e)) return;
    const w = windowForSender(e.sender);
    const url = resolveInput(String(text || ''));
    if (!url) return;
    if (newTab && w) w.createTab(url, { activate: false });
    else e.sender.loadURL(url).catch(() => {});
  });
  ipcMain.on('internal:open', (e, page) => {
    if (!isInternalSender(e)) return;
    const w = windowForSender(e.sender);
    if (w && INTERNAL_PAGES.has(String(page))) w.openInternal(String(page));
  });

  // Preferencias que el preload de cada pestaña necesita al cargar.
  ipcMain.on('internal:page-prefs', (e) => {
    const s = settings.get();
    e.returnValue = { youtubeSkipper: s.youtubeSkipper !== false, maxVideoQuality: s.maxVideoQuality !== false };
  });
}

// Cambios en historial/favoritos/descargas → ventanas y páginas internas.
let progressQueued = false;
store.onChange((kind) => {
  if (kind === 'bookmarks') {
    for (const w of windows) { w.sendBookmarks(); w.sendState(); }
    broadcast('store:changed', 'bookmarks');
  } else if (kind === 'history') {
    broadcast('store:changed', 'history');
  } else if (kind === 'downloads' || kind === 'downloads-progress') {
    if (kind === 'downloads-progress') {
      if (progressQueued) return;
      progressQueued = true;
      setTimeout(() => {
        progressQueued = false;
        for (const w of windows) w.sendDownloads();
        broadcast('store:changed', 'downloads');
      }, 250);
      return;
    }
    for (const w of windows) w.sendDownloads();
    broadcast('store:changed', 'downloads');
  }
});

// ---------------------------------------------------------------------------
// Contador de bloqueos
// ---------------------------------------------------------------------------

function onBlocked(request) {
  const id = request && request.tabId;
  for (const w of windows) if (w.countBlocked(id)) break;
  settings.get().stats.totalBlocked += 1;
  settings.saveSoon();
}

// ---------------------------------------------------------------------------
// Ciclo de vida
// ---------------------------------------------------------------------------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const w = focusedWindow();
    const url = urlFromArgv(argv);
    if (!w) { openWindow({ urls: url ? [url] : [] }); return; }
    if (w.win.isMinimized()) w.win.restore();
    w.win.focus();
    if (url) w.createTab(url);
  });

  app.whenReady().then(async () => {
    const { Menu } = require('electron');
    Menu.setApplicationMenu(null);
    protocol.handle('komet', internalProtocolHandler);
    setupIpc();
    setupSession(session.defaultSession, false);

    nativeTheme.themeSource = settings.get().theme;
    nativeTheme.on('updated', () => { for (const w of windows) w.onThemeUpdated(); });

    const shieldsReady = adblock.init(session.defaultSession, settings.get().adblock, {
      onBlocked,
      onStatus: () => { for (const w of windows) w.sendState(); },
    });

    // Esperamos al bloqueador (desde caché tarda milisegundos) para que la
    // primera página ya cargue sin anuncios.
    await Promise.race([shieldsReady, delay(8000)]);
    restoreOrOpen(urlFromArgv(process.argv));

    setInterval(() => { for (const w of windows) w.discardInactiveTabs(); }, 30 * 1000);
  });

  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    saveSession();
    settings.saveNow();
    store.flush();
  });
}

