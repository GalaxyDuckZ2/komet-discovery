'use strict';

/*
 * Datos del usuario: historial, favoritos y descargas.
 * Se guardan como JSON en la carpeta de datos de Komet.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { app } = require('electron');

const MAX_HISTORY = 20000;
const MAX_DOWNLOADS = 200;

let dir = null;
const history = new Map(); // url -> { url, title, favicon, time, visits }
let bookmarks = []; // { id, title, url, folder }
let downloads = []; // { id, url, filename, path, state, received, total, time }
let listeners = [];
const timers = {};

// ---------------------------------------------------------------------------
// Persistencia
// ---------------------------------------------------------------------------

function readJson(name, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { return fallback; }
}

function writeJson(name, data) {
  try {
    const file = path.join(dir, name);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(data));
    fs.renameSync(`${file}.tmp`, file);
  } catch (err) {
    console.error(`[store] no se pudo guardar ${name}:`, err.message);
  }
}

const SAVERS = {
  history: () => writeJson('history.json', [...history.values()]),
  bookmarks: () => writeJson('bookmarks.json', bookmarks),
  downloads: () => writeJson('downloads.json', downloads.map((d) => ({ ...d, state: d.state === 'progressing' ? 'interrupted' : d.state }))),
};

function saveSoon(kind, ms = 2000) {
  clearTimeout(timers[kind]);
  timers[kind] = setTimeout(SAVERS[kind], ms);
}

function flush() {
  for (const kind of Object.keys(SAVERS)) {
    clearTimeout(timers[kind]);
    SAVERS[kind]();
  }
}

function changed(kind) {
  saveSoon(kind);
  for (const fn of listeners) { try { fn(kind); } catch { /* nada */ } }
}

function onChange(fn) { listeners.push(fn); }

function load() {
  dir = app.getPath('userData');
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ya existe */ }
  for (const e of readJson('history.json', [])) {
    if (e && typeof e.url === 'string') history.set(e.url, e);
  }
  bookmarks = readJson('bookmarks.json', null);
  if (!Array.isArray(bookmarks)) {
    bookmarks = [
      { id: newId(), title: 'YouTube', url: 'https://www.youtube.com/', folder: '' },
      { id: newId(), title: 'Wikipedia', url: 'https://es.wikipedia.org/', folder: '' },
      { id: newId(), title: 'GitHub', url: 'https://github.com/', folder: '' },
    ];
  }
  downloads = readJson('downloads.json', []).filter((d) => d && d.id);
}

let idCounter = 0;
function newId() {
  idCounter += 1;
  return `${Date.now().toString(36)}${idCounter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

const recordable = (url) => /^https?:\/\//i.test(url || '');

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

function normUrl(url) {
  try { return new URL(url).toString(); } catch { return String(url || ''); }
}

// ---------------------------------------------------------------------------
// Historial
// ---------------------------------------------------------------------------

function addVisit(url, title) {
  if (!recordable(url)) return;
  const prev = history.get(url);
  const entry = {
    url,
    title: title || (prev && prev.title) || '',
    favicon: (prev && prev.favicon) || null,
    time: Date.now(),
    visits: ((prev && prev.visits) || 0) + 1,
  };
  history.delete(url); // reinsertar al final = orden por recencia
  history.set(url, entry);
  if (history.size > MAX_HISTORY) {
    const extra = history.size - MAX_HISTORY;
    let i = 0;
    for (const key of history.keys()) { if (i++ >= extra) break; history.delete(key); }
  }
  changed('history');
}

function updatePage(url, { title, favicon }) {
  const e = history.get(url);
  if (e) {
    if (title) e.title = title;
    if (favicon) e.favicon = favicon;
    saveSoon('history');
  }
  if (favicon) {
    let touched = false;
    for (const b of bookmarks) {
      if (b.url === url && b.favicon !== favicon) { b.favicon = favicon; touched = true; }
    }
    if (touched) saveSoon('bookmarks');
  }
}

function searchHistory(query, offset = 0, limit = 200) {
  const q = String(query || '').trim().toLowerCase();
  const all = [...history.values()].reverse();
  const filtered = q
    ? all.filter((e) => e.url.toLowerCase().includes(q) || (e.title || '').toLowerCase().includes(q))
    : all;
  return { items: filtered.slice(offset, offset + limit), total: filtered.length };
}

function removeHistory(url) {
  if (history.delete(url)) changed('history');
}

function clearHistory(range) {
  const ms = { hour: 3600e3, day: 86400e3, week: 7 * 86400e3 }[range];
  if (!ms) {
    history.clear();
  } else {
    const since = Date.now() - ms;
    for (const [k, e] of history) if (e.time >= since) history.delete(k);
  }
  changed('history');
}

// ---------------------------------------------------------------------------
// Favoritos
// ---------------------------------------------------------------------------

const listBookmarks = () => bookmarks.map((b) => ({ ...b }));
const findBookmark = (url) => bookmarks.find((b) => b.url === url || b.url === normUrl(url));
const isBookmarked = (url) => !!findBookmark(url);

function addBookmark({ url, title, folder = '', favicon = null }) {
  if (!recordable(url) || isBookmarked(url)) return null;
  const b = { id: newId(), url, title: String(title || hostOf(url)).slice(0, 200), folder: String(folder || '').slice(0, 80), favicon };
  bookmarks.push(b);
  changed('bookmarks');
  return b;
}

function updateBookmark(id, patch) {
  const b = bookmarks.find((x) => x.id === id);
  if (!b) return null;
  if (typeof patch.title === 'string') b.title = patch.title.slice(0, 200);
  if (typeof patch.url === 'string' && recordable(patch.url)) b.url = patch.url;
  if (typeof patch.folder === 'string') b.folder = patch.folder.slice(0, 80);
  changed('bookmarks');
  return { ...b };
}

function removeBookmark(id) {
  const n = bookmarks.length;
  bookmarks = bookmarks.filter((b) => b.id !== id);
  if (bookmarks.length !== n) changed('bookmarks');
}

function toggleBookmark(url, title, favicon) {
  const b = findBookmark(url);
  if (b) { removeBookmark(b.id); return false; }
  addBookmark({ url, title, favicon });
  return true;
}

function moveBookmark(id, targetId, after) {
  const from = bookmarks.findIndex((b) => b.id === id);
  if (from < 0 || id === targetId) return;
  const [b] = bookmarks.splice(from, 1);
  let to = bookmarks.findIndex((x) => x.id === targetId);
  if (to < 0) to = bookmarks.length;
  else if (after) to += 1;
  bookmarks.splice(to, 0, b);
  changed('bookmarks');
}

// Importa favoritos de Chrome, Edge o Brave (mismo formato JSON).
const BROWSER_PATHS = {
  chrome: ['Google', 'Chrome', 'User Data'],
  edge: ['Microsoft', 'Edge', 'User Data'],
  brave: ['BraveSoftware', 'Brave-Browser', 'User Data'],
};
const BROWSER_NAMES = { chrome: 'Chrome', edge: 'Edge', brave: 'Brave' };

function bookmarksFileFor(browser) {
  const parts = BROWSER_PATHS[browser];
  if (!parts) return null;
  const base = process.platform === 'win32'
    ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    : process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : path.join(os.homedir(), '.config');
  const sub = process.platform === 'win32' ? parts : parts.filter((p) => p !== 'User Data');
  return path.join(base, ...sub, 'Default', 'Bookmarks');
}

function availableImports() {
  return Object.keys(BROWSER_PATHS)
    .filter((b) => { try { return fs.existsSync(bookmarksFileFor(b)); } catch { return false; } })
    .map((b) => ({ id: b, name: BROWSER_NAMES[b] }));
}

function importFrom(browser) {
  const file = bookmarksFileFor(browser);
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {
    return { ok: false, error: `No se encontraron favoritos de ${BROWSER_NAMES[browser] || browser}.` };
  }
  const known = new Set(bookmarks.map((b) => b.url));
  let added = 0;
  const walk = (node, folder) => {
    if (!node) return;
    if (node.type === 'url' && recordable(node.url) && !known.has(node.url)) {
      known.add(node.url);
      bookmarks.push({ id: newId(), title: String(node.name || hostOf(node.url)).slice(0, 200), url: node.url, folder });
      added += 1;
    } else if (Array.isArray(node.children)) {
      const name = node.type === 'folder' && folder !== null ? node.name : '';
      for (const c of node.children) walk(c, name ? (folder ? `${folder} / ${name}` : name) : folder);
    }
  };
  const roots = data.roots || {};
  const label = `Importados de ${BROWSER_NAMES[browser]}`;
  // La barra de favoritos del otro navegador va a la barra; lo demás a una carpeta.
  if (roots.bookmark_bar) for (const c of roots.bookmark_bar.children || []) walk(c, '');
  if (roots.other) for (const c of roots.other.children || []) walk(c, label);
  if (roots.synced) for (const c of roots.synced.children || []) walk(c, label);
  if (added) changed('bookmarks');
  return { ok: true, added };
}

// ---------------------------------------------------------------------------
// Descargas
// ---------------------------------------------------------------------------

function addDownload(d) {
  downloads.unshift(d);
  if (downloads.length > MAX_DOWNLOADS) downloads.length = MAX_DOWNLOADS;
  changed('downloads');
}

function updateDownload(id, patch, quiet) {
  const d = downloads.find((x) => x.id === id);
  if (!d) return;
  Object.assign(d, patch);
  if (quiet) { for (const fn of listeners) { try { fn('downloads-progress'); } catch { /* nada */ } } } else changed('downloads');
}

function removeDownload(id) {
  downloads = downloads.filter((d) => d.id !== id);
  changed('downloads');
}

function clearDownloads() {
  downloads = downloads.filter((d) => d.state === 'progressing');
  changed('downloads');
}

const listDownloads = () => downloads.map((d) => ({ ...d }));

// ---------------------------------------------------------------------------
// Sugerencias para la barra de dirección
// ---------------------------------------------------------------------------

function suggest(query, limit = 6) {
  const t = String(query || '').trim().toLowerCase();
  if (!t) return [];
  const best = new Map();
  const now = Date.now();

  const consider = (url, title, favicon, kind, base) => {
    const u = url.toLowerCase();
    const stripped = u.replace(/^https?:\/\/(www\.)?/, '');
    const host = hostOf(url).toLowerCase();
    const tl = (title || '').toLowerCase();
    let s;
    if (stripped.startsWith(t)) s = 100;
    else if (host.split('.').some((p) => p.startsWith(t))) s = 70;
    else if (tl.split(/\s+/).some((w) => w.startsWith(t))) s = 45;
    else if (tl.includes(t)) s = 30;
    else if (u.includes(t)) s = 15;
    else return;
    s += base - Math.min(stripped.length, 120) / 12;
    const prev = best.get(url);
    if (!prev || prev.score < s) best.set(url, { url, title: title || hostOf(url), favicon, kind, score: s });
  };

  for (const b of bookmarks) consider(b.url, b.title, b.favicon, 'bookmark', 35);
  for (const e of history.values()) {
    const recent = now - e.time < 7 * 86400e3 ? 10 : 0;
    consider(e.url, e.title, e.favicon, 'history', Math.min(e.visits * 3, 30) + recent);
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

module.exports = {
  load, flush, onChange,
  addVisit, updatePage, searchHistory, removeHistory, clearHistory,
  listBookmarks, isBookmarked, findBookmark, addBookmark, updateBookmark, removeBookmark, toggleBookmark, moveBookmark,
  availableImports, importFrom,
  addDownload, updateDownload, removeDownload, clearDownloads, listDownloads,
  suggest, newId,
};
