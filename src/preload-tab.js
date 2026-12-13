'use strict';

/*
 * Preload de cada pestaña.
 *  1. En páginas internas (komet://) expone una API mínima para ajustes.
 *  2. En YouTube agrega una segunda capa anti-anuncios: oculta espacios
 *     publicitarios y, si algún anuncio de video logra colarse, lo silencia,
 *     lo adelanta al final y pulsa "Omitir".
 * La primera capa (la principal) es el motor de filtros de src/adblock.js.
 */

const { contextBridge, ipcRenderer } = require('electron');

if (location.protocol === 'komet:') {
  contextBridge.exposeInMainWorld('kometInternal', {
    getSettings: () => ipcRenderer.invoke('internal:get-settings'),
    setSettings: (patch) => ipcRenderer.invoke('internal:set-settings', patch),
    getStats: () => ipcRenderer.invoke('internal:stats'),
    updateLists: () => ipcRenderer.invoke('internal:update-lists'),
    clearData: (what) => ipcRenderer.invoke('internal:clear-data', what),
    chooseDownloadDir: () => ipcRenderer.invoke('internal:choose-download-dir'),
    navigate: (text, newTab) => ipcRenderer.send('internal:navigate', String(text || ''), !!newTab),
    open: (page) => ipcRenderer.send('internal:open', String(page || '')),
    openSettings: () => ipcRenderer.send('internal:open', 'settings'),
    onSettings: (cb) => {
      if (typeof cb === 'function') ipcRenderer.on('settings:changed', (_e, s) => cb(s));
    },
    onStore: (cb) => {
      if (typeof cb === 'function') ipcRenderer.on('store:changed', (_e, kind) => cb(kind));
    },
    history: {
      search: (q, offset) => ipcRenderer.invoke('internal:history-search', String(q || ''), Number(offset) || 0),
      remove: (url) => ipcRenderer.invoke('internal:history-remove', String(url)),
      clear: (range) => ipcRenderer.invoke('internal:history-clear', String(range || 'all')),
    },
    bookmarks: {
      list: () => ipcRenderer.invoke('internal:bookmarks-list'),
      add: (b) => ipcRenderer.invoke('internal:bookmarks-add', b),
      update: (id, patch) => ipcRenderer.invoke('internal:bookmarks-update', id, patch),
      remove: (id) => ipcRenderer.invoke('internal:bookmarks-remove', id),
      move: (id, targetId, after) => ipcRenderer.invoke('internal:bookmarks-move', id, targetId, after),
      import: (browser) => ipcRenderer.invoke('internal:bookmarks-import', browser),
    },
    downloads: {
      list: () => ipcRenderer.invoke('internal:downloads-list'),
      action: (id, action) => ipcRenderer.invoke('internal:downloads-action', id, action),
      clear: () => ipcRenderer.invoke('internal:downloads-clear'),
    },
  });
}

const IS_WEB = location.protocol === 'https:' || location.protocol === 'http:';
const IS_YOUTUBE = /(^|\.)youtube\.com$/i.test(location.hostname);

if (IS_WEB) {
  let prefs = { youtubeSkipper: true, maxVideoQuality: true };
  const arg = (process.argv || []).find((x) => x.startsWith('--komet-prefs='));
  if (arg) {
    try { prefs = Object.assign(prefs, JSON.parse(atob(arg.slice('--komet-prefs='.length)))); } catch { /* valores por defecto */ }
  } else {
    try { prefs = Object.assign(prefs, ipcRenderer.sendSync('internal:page-prefs')); } catch { /* valores por defecto */ }
  }
  if (prefs.maxVideoQuality) runInMainWorld(maxQualityMainWorld, [location.hostname]);
  if (IS_YOUTUBE && prefs.youtubeSkipper) setupYouTube();
}

// Ejecuta una función en el mundo de la página (antes que sus scripts y sin
// que el CSP del sitio lo bloquee).
function runInMainWorld(fn, args) {
  try {
    if (typeof contextBridge.executeInMainWorld === 'function') {
      contextBridge.executeInMainWorld({ func: fn, args });
      return;
    }
  } catch { /* usar el método alternativo */ }
  try {
    const { webFrame } = require('electron');
    webFrame.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`);
  } catch { /* nada */ }
}

/*
 * Calidad máxima de video. Corre dentro de la página, así que no puede usar
 * nada de fuera de esta función.
 *  - hls.js (lo usan muchos sitios de video): quita el límite por tamaño del
 *    reproductor y fija el nivel más alto disponible.
 *  - video.js / VHS: desactiva el límite por tamaño y arranca con ancho de banda alto.
 *  - Sitios de video conocidos: los reproductores eligen calidad según el tamaño
 *    en pantalla y la velocidad estimada; aquí se les reporta una pantalla de
 *    alta densidad y conexión rápida para que pidan la mejor versión.
 *  - YouTube: usa la API del reproductor para pedir la calidad más alta.
 */
function maxQualityMainWorld(host) {
  if (window.__kometMaxQuality) return;
  window.__kometMaxQuality = true;

  // Tope = resolución física de la pantalla. Pedir más (p. ej. 4K en una
  // pantalla 1080p) no se ve mejor, pero tarda más en cargar y traba al
  // cambiar de video.
  const screenH = Math.round(Math.max(window.screen.height, window.screen.width * 9 / 16) * (window.devicePixelRatio || 1));
  const cap = Math.max(720, screenH);

  const hookGlobal = (name, wrap) => {
    let value;
    try {
      Object.defineProperty(window, name, {
        configurable: true,
        enumerable: true,
        get() { return value; },
        set(v) { value = wrap(v); },
      });
    } catch { /* la página ya lo definió */ }
  };

  // --- hls.js ---
  hookGlobal('Hls', (Hls) => {
    if (typeof Hls !== 'function' || Hls.__komet) return Hls;
    function KometHls(config) {
      const cfg = Object.assign({}, config, {
        capLevelToPlayerSize: false,
        abrEwmaDefaultEstimate: 20000000,
      });
      const hls = new Hls(cfg);
      try {
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          try {
            // El nivel más alto que no supere la pantalla; el adaptativo sigue
            // activo para bajar si la conexión no alcanza.
            let best = -1;
            hls.levels.forEach((l, i) => { if ((l.height || 0) <= cap && (best < 0 || (l.height || 0) >= (hls.levels[best].height || 0))) best = i; });
            if (best >= 0) { hls.autoLevelCapping = best; hls.startLevel = best; }
          } catch { /* nada */ }
        });
      } catch { /* nada */ }
      return hls;
    }
    Object.setPrototypeOf(KometHls, Hls);
    KometHls.prototype = Hls.prototype;
    KometHls.__komet = true;
    return KometHls;
  });

  // --- video.js (VHS) ---
  hookGlobal('videojs', (vjs) => {
    try {
      if (vjs && vjs.options) {
        const html5 = vjs.options.html5 || {};
        vjs.options.html5 = Object.assign({}, html5, {
          vhs: Object.assign({}, html5.vhs, { limitRenditionByPlayerDimensions: false, bandwidth: 50000000 }),
        });
      }
    } catch { /* nada */ }
    return vjs;
  });

  // --- Sitios de video conocidos ---
  // Sitios de video: se reporta conexión rápida para que el reproductor no
  // empiece en baja calidad. (Ya no se falsea la densidad de pantalla: hacía que
  // sitios como X descargaran imágenes 3 veces más grandes.)
  const VIDEO_SITES = /(^|\.)(pornhub|xvideos|xnxx|xhamster\d*|redtube|youporn|spankbang|eporner|tube8|vimeo|dailymotion)\.(com|net|org|tv|desi)$/i;
  if (VIDEO_SITES.test(host)) {
    try {
      const proto = window.NetworkInformation && window.NetworkInformation.prototype;
      if (proto) {
        Object.defineProperty(proto, 'downlink', { configurable: true, get: () => 100 });
        Object.defineProperty(proto, 'effectiveType', { configurable: true, get: () => '4g' });
        Object.defineProperty(proto, 'saveData', { configurable: true, get: () => false });
      }
    } catch { /* nada */ }
  }

  // --- YouTube ---
  // Pide la mejor calidad que no supere la pantalla (una sola vez por video;
  // si eliges otra calidad a mano, se respeta).
  if (/(^|\.)youtube\.com$/i.test(host)) {
    const HEIGHTS = { tiny: 144, small: 240, medium: 360, large: 480, hd720: 720, hd1080: 1080, hd1440: 1440, hd2160: 2160, highres: 4320 };
    let lastKey = '';
    setInterval(() => {
      if (document.hidden) return;
      const p = document.getElementById('movie_player');
      if (!p || typeof p.getAvailableQualityLevels !== 'function') return;
      if (p.classList.contains('ad-showing')) return;
      let levels;
      let id;
      try {
        levels = p.getAvailableQualityLevels();
        id = p.getVideoData && p.getVideoData().video_id;
      } catch { return; }
      if (!id || !levels || !levels.length) return;
      const best = levels.find((q) => HEIGHTS[q] && HEIGHTS[q] <= cap);
      if (!best) return;
      const key = `${id}|${best}`;
      if (key === lastKey) return;
      lastKey = key;
      try { p.setPlaybackQualityRange(best, best); } catch { /* nada */ }
    }, 1500);
  }
}

function setupYouTube() {
  const css = `
    ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-banner-promo-renderer,
    ytd-statement-banner-renderer, ytd-promoted-sparkles-web-renderer, ytd-promoted-video-renderer,
    ytd-display-ad-renderer, ytd-compact-promoted-video-renderer, ytd-player-legacy-desktop-watch-ads-renderer,
    ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"],
    ytd-ads-engagement-panel-content-renderer, ytd-merch-shelf-renderer, ytd-brand-video-singleton-renderer,
    #player-ads, #masthead-ad, .ytp-ad-overlay-container, .ytp-ad-overlay-slot, .ytp-featured-product,
    .ytp-ad-image-overlay, .ytp-paid-content-overlay,
    ytd-rich-item-renderer:has(ytd-ad-slot-renderer), ytd-rich-section-renderer:has(ytd-statement-banner-renderer),
    ytd-reel-video-renderer:has(ytd-ad-slot-renderer),
    ytmusic-mealbar-promo-renderer, ytmusic-statement-banner-renderer
    { display: none !important; }
  `;

  const addStyle = () => {
    const root = document.head || document.documentElement;
    if (!root) return false;
    const style = document.createElement('style');
    style.id = 'komet-shields-yt';
    style.textContent = css;
    root.appendChild(style);
    return true;
  };
  if (!addStyle()) document.addEventListener('DOMContentLoaded', addStyle, { once: true });

  const SKIP_SELECTORS = [
    '.ytp-skip-ad-button',
    '.ytp-ad-skip-button',
    '.ytp-ad-skip-button-modern',
    '.ytp-ad-skip-button-container button',
    'button[id^="skip-button"]',
  ].join(',');

  let mutedByUs = false;
  let savedRate = 1;
  let inAd = false;

  const tick = () => {
    const player = document.querySelector('#movie_player, .html5-video-player');
    if (!player) return;
    const video = player.querySelector('video');
    const ad = player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting');

    if (ad && video) {
      if (!inAd) {
        inAd = true;
        savedRate = video.playbackRate && video.playbackRate !== 16 ? video.playbackRate : 1;
      }
      if (!video.muted) { video.muted = true; mutedByUs = true; }
      try { video.playbackRate = 16; } catch { /* nada */ }
      if (Number.isFinite(video.duration) && video.duration > 0 && video.currentTime < video.duration - 0.2) {
        try { video.currentTime = video.duration - 0.1; } catch { /* nada */ }
      }
      const skip = player.querySelector(SKIP_SELECTORS) || document.querySelector(SKIP_SELECTORS);
      if (skip) skip.click();
    } else if (inAd) {
      inAd = false;
      if (video) {
        if (mutedByUs) video.muted = false;
        try { video.playbackRate = savedRate; } catch { /* nada */ }
      }
      mutedByUs = false;
    }
  };

  setInterval(tick, 250);
}
