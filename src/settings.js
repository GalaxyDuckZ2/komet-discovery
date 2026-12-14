'use strict';

// Ajustes persistentes de Komet Discovery (userData/settings.json).

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const ENGINES = {
  google: { name: 'Google', url: 'https://www.google.com/search?q=' },
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=' },
  startpage: { name: 'Startpage', url: 'https://www.startpage.com/do/search?q=' },
};

const WALLPAPERS = ['aurora', 'ocean', 'sunset', 'graphite', 'glass', 'custom'];

const DEFAULTS = {
  theme: 'system',
  accent: '#0a84ff',
  glass: 'acrylic',
  searchEngine: 'google',
  adblock: 'aggressive',
  youtubeSkipper: true,
  maxVideoQuality: true,
  discardMinutes: 15,
  restoreTabs: true,
  alwaysShowTabs: false,
  showBookmarksBar: true,
  showFullUrl: false,
  effects: 'max',
  fontWeight: 'bold',
  videoFullscreen: 'window',
  windowControls: 'safari',
  tintToolbar: true,
  blockPopups: true,
  askDownload: false,
  downloadDir: '',
  hardwareAcceleration: true,
  newtab: {
    wallpaper: 'aurora',
    wallpaperUrl: '',
    showClock: true,
    showStats: true,
    favorites: [
      { title: 'YouTube', url: 'https://www.youtube.com' },
      { title: 'Google', url: 'https://www.google.com' },
      { title: 'Wikipedia', url: 'https://es.wikipedia.org' },
      { title: 'GitHub', url: 'https://github.com' },
      { title: 'Reddit', url: 'https://www.reddit.com' },
      { title: 'X', url: 'https://x.com' },
    ],
  },
  // Datos internos (no editables desde las páginas)
  stats: { totalBlocked: 0 },
  permissions: {},
  session: null,
  windowBounds: null,
  windowMaximized: false,
};

const PUBLIC_KEYS = [
  'theme', 'accent', 'glass', 'searchEngine', 'adblock', 'youtubeSkipper', 'maxVideoQuality', 'discardMinutes',
  'restoreTabs', 'alwaysShowTabs', 'showBookmarksBar', 'showFullUrl', 'effects', 'fontWeight', 'videoFullscreen', 'tintToolbar', 'windowControls', 'blockPopups', 'askDownload', 'downloadDir',
  'hardwareAcceleration', 'newtab',
];

const isBool = (v) => typeof v === 'boolean';
const VALIDATORS = {
  theme: (v) => ['system', 'light', 'dark'].includes(v),
  accent: (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v),
  glass: (v) => ['acrylic', 'mica', 'none'].includes(v),
  searchEngine: (v) => Object.prototype.hasOwnProperty.call(ENGINES, v),
  adblock: (v) => ['aggressive', 'standard', 'off'].includes(v),
  youtubeSkipper: isBool,
  maxVideoQuality: isBool,
  discardMinutes: (v) => Number.isInteger(v) && v >= 0 && v <= 240,
  restoreTabs: isBool,
  alwaysShowTabs: isBool,
  showBookmarksBar: isBool,
  effects: (v) => ['max', 'balanced', 'min'].includes(v),
  tintToolbar: isBool,
  fontWeight: (v) => ['regular', 'semibold', 'bold'].includes(v),
  videoFullscreen: (v) => ['window', 'screen'].includes(v),
  windowControls: (v) => ['safari', 'windows'].includes(v),
  blockPopups: isBool,
  askDownload: isBool,
  showFullUrl: isBool,
  hardwareAcceleration: isBool,
};

let data = null;
let file = null;
let saveTimer = null;

const clone = (o) => JSON.parse(JSON.stringify(o));
const isPlain = (o) => o && typeof o === 'object' && !Array.isArray(o);

function merge(base, patch) {
  const out = isPlain(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(patch || {})) {
    out[k] = isPlain(v) && isPlain(out[k]) ? merge(out[k], v) : v;
  }
  return out;
}

function isWebUrl(u) {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' || x.protocol === 'http:';
  } catch {
    return false;
  }
}

function sanitizeNewtab(nt) {
  const out = {};
  if (!isPlain(nt)) return out;
  if (WALLPAPERS.includes(nt.wallpaper)) out.wallpaper = nt.wallpaper;
  if (typeof nt.wallpaperUrl === 'string' && nt.wallpaperUrl.length <= 2000 &&
      (nt.wallpaperUrl === '' || isWebUrl(nt.wallpaperUrl))) out.wallpaperUrl = nt.wallpaperUrl;
  if (isBool(nt.showClock)) out.showClock = nt.showClock;
  if (isBool(nt.showStats)) out.showStats = nt.showStats;
  if (Array.isArray(nt.favorites)) {
    out.favorites = nt.favorites
      .filter((f) => isPlain(f) && typeof f.url === 'string' && f.url.length <= 2000 && isWebUrl(f.url))
      .slice(0, 24)
      .map((f) => ({ title: String(f.title || '').slice(0, 40), url: f.url }));
  }
  return out;
}

// Solo deja pasar claves conocidas con valores válidos.
function sanitize(patch) {
  const out = {};
  if (!isPlain(patch)) return out;
  for (const [k, ok] of Object.entries(VALIDATORS)) {
    if (k in patch && ok(patch[k])) out[k] = patch[k];
  }
  if ('newtab' in patch) out.newtab = sanitizeNewtab(patch.newtab);
  return out;
}

function load() {
  const dir = app.getPath('userData');
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ya existe */ }
  file = path.join(dir, 'settings.json');
  try {
    data = merge(clone(DEFAULTS), JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    data = clone(DEFAULTS);
  }
  if (!isPlain(data.stats)) data.stats = { totalBlocked: 0 };
  if (!isPlain(data.permissions)) data.permissions = {};
  return data;
}

function get() {
  return data;
}

function getPublic() {
  const out = {};
  for (const k of PUBLIC_KEYS) out[k] = clone(data[k]);
  return out;
}

// Cambios que vienen de la interfaz (validados).
function set(patch) {
  const prev = clone(data);
  data = merge(data, sanitize(patch));
  saveSoon();
  return { prev, next: data };
}

// Cambios internos del proceso principal (sin validar).
function setInternal(patch) {
  data = merge(data, patch);
  saveSoon();
}

let pending = false;
let writingSettings = false;
function saveSoon() {
  pending = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (writingSettings) { saveSoon(); return; }
    writingSettings = true;
    pending = false;
    try {
      const tmp = `${file}.tmp`;
      await fs.promises.writeFile(tmp, JSON.stringify(data, null, 2));
      await fs.promises.rename(tmp, file);
    } catch (err) {
      console.error('[settings] no se pudo guardar:', err.message);
    } finally {
      writingSettings = false;
    }
  }, 1500);
}

function saveNow() {
  clearTimeout(saveTimer);
  if (!file || !data) return;
  try {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  } catch (err) {
    console.error('[settings] no se pudo guardar:', err);
  }
}

module.exports = { ENGINES, DEFAULTS, load, get, getPublic, set, setInternal, saveSoon, saveNow };
