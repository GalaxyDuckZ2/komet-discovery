'use strict';

/*
 * Komet Shields — bloqueador de anuncios y rastreadores.
 *
 * Funciona como Brave Shields:
 *  - Usa las mismas listas de filtros que Brave (EasyList, EasyPrivacy,
 *    uBlock Origin, Peter Lowe y la lista regional en español).
 *  - Bloquea peticiones de red antes de que salgan, oculta elementos con
 *    filtros cosméticos e inyecta scriptlets (así se quitan los anuncios
 *    de YouTube del JSON del reproductor).
 *  - Motor: @ghostery/adblocker, compatible con la sintaxis de uBlock Origin.
 *
 * El motor compilado se guarda en caché (arranque en milisegundos) y las
 * listas se actualizan solas cada 24 h.
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const UBO = 'https://ublockorigin.github.io/uAssets/filters/';
const STANDARD = [
  'https://easylist.to/easylist/easylist.txt',
  'https://easylist.to/easylist/easyprivacy.txt',
  `${UBO}filters.txt`,
  `${UBO}quick-fixes.txt`, // arreglos rápidos (aquí llegan primero los de YouTube)
  `${UBO}privacy.txt`,
  `${UBO}badware.txt`,
  `${UBO}unbreak.txt`,
  `${UBO}resource-abuse.txt`,
  'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=0&mimetype=plaintext',
  'https://easylist-downloads.adblockplus.org/easylistspanish.txt',
];
const LISTS = {
  standard: STANDARD,
  aggressive: [
    ...STANDARD,
    `${UBO}annoyances-cookies.txt`,
    `${UBO}annoyances-others.txt`,
    'https://easylist.to/easylist/fanboy-social.txt',
  ],
};

const LISTS_VERSION = 2; // 2: sin filtros cosméticos genéricos
const MAX_AGE = 24 * 60 * 60 * 1000;
const CHECK_EVERY = 3 * 60 * 60 * 1000;

let Blocker = null;
let RequestCls = null;
const sessions = new Set();
let mode = 'off';
let blocker = null;
let enabled = false;
let hooks = {};
let seq = 0;
const state = { ready: false, updating: false, lastUpdate: 0, source: '', lists: 0, total: 0, error: '' };

async function lib() {
  if (Blocker) return Blocker;
  let mod;
  try {
    mod = require('@ghostery/adblocker-electron');
  } catch (err) {
    mod = await import('@ghostery/adblocker-electron');
  }
  Blocker = mod.ElectronBlocker || (mod.default && mod.default.ElectronBlocker);
  RequestCls = mod.Request || (mod.default && mod.default.Request) || null;
  if (!Blocker) throw new Error('No se encontró ElectronBlocker');
  return Blocker;
}

const cacheFile = (m) => path.join(app.getPath('userData'), `shields-${m}-v${LISTS_VERSION}.bin`);
const emit = () => { if (hooks.onStatus) hooks.onStatus(status()); };

// fetch que nunca rompe la compilación por una lista caída: la omite y sigue.
function tolerantFetch(listUrls, counter) {
  return async (url, init) => {
    const isList = listUrls.has(url);
    try {
      const res = await fetch(url, init);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (isList) counter.ok += 1;
      return res;
    } catch (err) {
      if (!isList) throw err; // si fallan los recursos (scriptlets), usamos el motor precompilado
      counter.failed += 1;
      console.warn(`[shields] lista omitida ${url}: ${err.message}`);
      return new Response('', { status: 200 });
    }
  };
}

// Compila en un proceso aparte (ver shields-builder.js); si no se puede, en este.
function buildInUtility(m) {
  let utilityProcess;
  try { ({ utilityProcess } = require('electron')); } catch { return Promise.reject(new Error('sin utilityProcess')); }
  if (!utilityProcess) return Promise.reject(new Error('sin utilityProcess'));
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(path.join(__dirname, 'shields-builder.js'), [], { serviceName: 'Komet Shields (compilando listas)' });
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; try { child.kill(); } catch { /* nada */ } reject(new Error('tiempo agotado')); } }, 180000);
    child.once('message', (msg) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (msg && msg.ok) resolve(msg);
      else reject(new Error((msg && msg.error) || 'error desconocido'));
    });
    child.once('exit', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(new Error(`el compilador terminó (${code})`));
    });
    child.postMessage({ mode: m, urls: LISTS[m] || LISTS.standard });
  });
}

async function buildFresh(m) {
  const E = await lib();
  try {
    const r = await buildInUtility(m);
    const buf = Buffer.from(r.buf);
    try { await fs.promises.writeFile(cacheFile(m), buf); } catch (err) { console.warn('[shields] no se pudo guardar la caché:', err.message); }
    return { engine: E.deserialize(buf), source: r.source, lists: r.lists, total: r.total };
  } catch (err) {
    console.warn('[shields] compilando en el proceso principal:', err.message);
  }
  return buildFreshInProcess(m);
}

async function buildFreshInProcess(m) {
  const E = await lib();
  const urls = LISTS[m] || LISTS.standard;
  const counter = { ok: 0, failed: 0 };
  let engine = null;
  let source = '';

  try {
    engine = await E.fromLists(tolerantFetch(new Set(urls), counter), urls, { enableCompression: true, loadGenericCosmeticsFilters: false, enableMutationObserver: false });
    if (counter.ok < Math.ceil(urls.length / 2)) throw new Error('Se descargaron muy pocas listas');
    source = 'listas';
  } catch (err) {
    console.warn('[shields] usando motor precompilado:', err.message);
    engine = null;
  }

  if (!engine) {
    const loader = m === 'aggressive' ? E.fromPrebuiltFull : E.fromPrebuiltAdsAndTracking;
    engine = await loader.call(E, fetch);
    source = 'precompilado';
  }

  // El motor recién compilado guarda cada filtro como objeto (mucha memoria).
  // Su versión serializada es compacta y se consulta sin desempacarla, así que
  // la guardamos en caché y trabajamos siempre con ella (~200 MB menos).
  const buf = engine.serialize();
  try {
    await fs.promises.writeFile(cacheFile(m), buf);
  } catch (err) {
    console.warn('[shields] no se pudo guardar la caché:', err.message);
  }
  try {
    engine = E.deserialize(buf);
  } catch (err) {
    console.warn('[shields] no se pudo compactar el motor:', err.message);
  }
  return { engine, source, lists: counter.ok, total: urls.length };
}

async function loadCached(m) {
  const E = await lib();
  try {
    const file = cacheFile(m);
    const st = await fs.promises.stat(file);
    const buf = await fs.promises.readFile(file);
    return { engine: E.deserialize(buf), mtime: st.mtimeMs };
  } catch {
    return null;
  }
}

function enableIn(engine, ses) {
  try { engine.enableBlockingInSession(ses); } catch (err) { console.warn('[shields] enable:', err.message); }
}
function disableIn(engine, ses) {
  try { engine.disableBlockingInSession(ses); } catch { /* no estaba activo */ }
}

// Configuración de rendimiento del motor (se aplica también a cachés antiguas):
// sin MutationObserver, Shields no vigila cada cambio de la página (YouTube, X…
// cambian sin parar y eso trababa la navegación). Los anuncios se siguen quitando
// por red, scriptlets y reglas específicas de cada sitio.
function tune(engine) {
  try {
    if (engine && engine.config) {
      engine.config.enableMutationObserver = false;
      engine.config.loadGenericCosmeticsFilters = false;
    }
  } catch { /* nada */ }
}

function attach(engine) {
  tune(engine);
  if (blocker && enabled) {
    for (const s of sessions) disableIn(blocker, s);
    enabled = false;
  }
  blocker = engine;
  if (!engine.__kometHooked) {
    const report = (req) => { if (hooks.onBlocked) hooks.onBlocked(req); };
    engine.on('request-blocked', report);
    engine.on('request-redirected', report);
    engine.__kometHooked = true;
  }
  if (mode !== 'off') {
    for (const s of sessions) enableIn(engine, s);
    enabled = true;
  }
}

async function load(m, force) {
  const mySeq = ++seq;

  if (!force) {
    const cached = await loadCached(m);
    if (cached && mySeq === seq) {
      attach(cached.engine);
      Object.assign(state, { ready: true, lastUpdate: cached.mtime, source: 'caché', error: '' });
      emit();
      if (Date.now() - cached.mtime > MAX_AGE) setTimeout(() => update(), 15000);
      return;
    }
  }

  state.updating = true;
  emit();
  try {
    const r = await buildFresh(m);
    if (mySeq !== seq) return;
    attach(r.engine);
    Object.assign(state, { ready: true, lastUpdate: Date.now(), source: r.source, lists: r.lists, total: r.total, error: '' });
    releaseMemorySoon();
  } catch (err) {
    if (mySeq === seq) state.error = String((err && err.message) || err);
    console.error('[shields] error al compilar:', err);
  } finally {
    if (mySeq === seq) {
      state.updating = false;
      emit();
    }
  }
}

// Tras compilar las listas queda mucha memoria temporal; la liberamos de inmediato
// en lugar de esperar a que el recolector de basura decida hacerlo.
let forceGc = null;
function releaseMemorySoon() {
  try {
    if (!forceGc) {
      require('v8').setFlagsFromString('--expose-gc');
      forceGc = require('vm').runInNewContext('gc');
    }
    setTimeout(() => { try { forceGc(); } catch { /* nada */ } }, 1500);
  } catch { /* sin acceso al recolector: se liberará solo */ }
}

function status() {
  return { ...state, mode };
}

async function init(session, initialMode, h) {
  sessions.add(session);
  hooks = h || {};
  mode = initialMode;
  setInterval(() => {
    if (mode !== 'off' && !state.updating && Date.now() - state.lastUpdate > MAX_AGE) update();
  }, CHECK_EVERY);
  if (mode === 'off') return;
  try { await load(mode, false); } catch (err) { console.error('[shields]', err); }
}

async function setMode(m) {
  const prev = mode;
  mode = m;
  if (m === 'off') {
    seq += 1; // cancela compilaciones en curso
    if (blocker && enabled) {
      for (const s of sessions) disableIn(blocker, s);
    }
    enabled = false;
    blocker = null;
    Object.assign(state, { ready: false, updating: false });
    emit();
    return;
  }
  if (prev !== m || !blocker) await load(m, false);
}

async function update() {
  if (mode === 'off' || state.updating) return;
  await load(mode, true);
}

// Sesiones extra (ventanas privadas).
function addSession(ses) {
  if (sessions.has(ses)) return;
  sessions.add(ses);
  if (blocker && enabled) enableIn(blocker, ses);
}
function removeSession(ses) {
  if (!sessions.delete(ses)) return;
  if (blocker && enabled) disableIn(blocker, ses);
}

// ¿Es una dirección de anuncios? (para el bloqueador de pop-ups)
function isAdUrl(url, sourceUrl) {
  if (!blocker || !enabled || !RequestCls) return false;
  try {
    const req = RequestCls.fromRawDetails({ url, sourceUrl: sourceUrl || '', type: 'main_frame' });
    const res = blocker.match(req);
    return !!(res && (res.match || res.redirect));
  } catch {
    return false;
  }
}

module.exports = { init, setMode, update, status, addSession, removeSession, isAdUrl, LISTS };
