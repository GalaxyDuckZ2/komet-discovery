'use strict';

/* Komet Discovery — lógica de la barra (sin dependencias). */

const $ = (id) => document.getElementById(id);
const api = window.komet;

const el = {
  back: $('back'),
  forward: $('forward'),
  reload: $('reload'),
  address: $('address'),
  siteIcon: $('site-icon'),
  shield: $('shield'),
  shieldCount: $('shield-count'),
  newtab: $('newtab'),
  menu: $('menu'),
  tabbar: $('tabbar'),
  tabs: $('tabs'),
  tabList: $('tab-list'),
  indicator: $('tab-indicator'),
  island: $('island'),
  findbar: $('findbar'),
  findInput: $('find-input'),
  findCount: $('find-count'),
  findPrev: $('find-prev'),
  findNext: $('find-next'),
  findClose: $('find-close'),
  star: $('star'),
  privateBadge: $('private-badge'),
  zoomBadge: $('zoom-badge'),
  omnibox: $('omnibox'),
  downloads: $('downloads'),
  dlProgress: $('dl-progress'),
  bookmarkbar: $('bookmarkbar'),
  bookmarks: $('bookmarks'),
  bmOverflow: $('bm-overflow'),
};

const QUERY = new URLSearchParams(location.search);
const IS_PRIVATE = QUERY.get('private') === '1';
const CONTROLS = QUERY.get('controls') === 'windows' ? 'windows' : 'safari';
if (IS_PRIVATE) document.body.classList.add('private');
document.body.classList.add(`controls-${CONTROLS}`);
if (CONTROLS === 'safari') $('traffic').hidden = false;

// Botones de ventana (puntos de colores)
$('tl-close').addEventListener('click', () => api.cmd('win-close'));
$('tl-min').addEventListener('click', () => api.cmd('win-minimize'));
$('tl-max').addEventListener('click', (e) => api.cmd('win-maximize', { fullscreen: e.altKey }));
$('sidebar-btn').addEventListener('click', () => api.cmd('sidebar'));
$('overview').addEventListener('click', () => api.cmd('tab-overview'));

let state = null;
let editing = false;
let lastBump = 0;
let lastStarUrl = '';

// Reinicia una animación CSS (clase) sin forzar trabajo extra.
function restartAnim(node, cls) {
  node.classList.remove(cls);
  requestAnimationFrame(() => node.classList.add(cls));
  clearTimeout(node._anim);
  node._anim = setTimeout(() => node.classList.remove(cls), 700);
}

// ---------- Utilidades ----------

const icon = (name) => {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.appendChild(use);
  return svg;
};

function prettyUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.hostname.replace(/^www\./, '');
  } catch { /* no es URL */ }
  return url;
}

function anchorPoint(button) {
  const r = button.getBoundingClientRect();
  return { x: r.left, y: r.bottom + 6 };
}

// ---------- Render ----------

function setAddressDisplay() {
  const url = (state && state.url) || '';
  el.address.value = state && state.showFullUrl ? url : prettyUrl(url);
}

function renderSiteIcon(url) {
  const box = el.siteIcon;
  let kind = 'search';
  let cls = '';
  if (url.startsWith('https:')) { kind = 'lock'; cls = 'secure'; }
  else if (url.startsWith('http:')) { kind = 'warn'; cls = 'insecure'; }
  else if (url.startsWith('komet:')) { kind = 'komet'; cls = 'internal'; }
  if (box.dataset.kind === kind) return;
  box.dataset.kind = kind;
  box.className = `site-icon ${cls}`;
  box.replaceChildren(icon(kind));
  box.title = cls === 'secure' ? 'Conexión segura' : cls === 'insecure' ? 'Conexión no segura' : '';
}

function render() {
  if (!state) return;
  document.documentElement.style.setProperty('--accent', state.accent || '#0a84ff');
  document.body.classList.toggle('solid', !state.glass);
  for (const fx of ['fx-max', 'fx-balanced', 'fx-min']) document.body.classList.toggle(fx, `fx-${state.effects || 'max'}` === fx);
  for (const fw of ['regular', 'semibold']) document.documentElement.classList.toggle(`fw-${fw}`, state.fontWeight === fw);
  document.body.style.setProperty('--site-tint', state.themeColor || 'rgba(0,0,0,0)');
  document.body.classList.toggle('loading', !!state.loading);

  el.back.disabled = !state.canGoBack;
  el.forward.disabled = !state.canGoForward;
  el.reload.title = state.loading ? 'Detener' : 'Recargar (Ctrl+R)';

  if (!editing) setAddressDisplay();
  renderSiteIcon(state.url || '');

  const off = state.adblock === 'off';
  el.shield.classList.toggle('off', off);
  const count = off || !state.blocked ? '' : state.blocked > 99 ? '99+' : String(state.blocked);
  if (count !== el.shieldCount.textContent) {
    el.shieldCount.textContent = count;
    const now = performance.now();
    if (count && now - lastBump > 350) { lastBump = now; restartAnim(el.shieldCount, 'bump'); }
  }
  el.shield.title = off ? 'Komet Shields desactivado' : `Komet Shields: ${state.blocked || 0} bloqueados`;

  el.tabbar.hidden = !state.tabsVisible;
  el.findbar.hidden = !state.findOpen;
  el.privateBadge.hidden = !state.isPrivate;

  const web = /^https?:/.test(state.url || '');
  el.star.hidden = !web;
  if (!!state.bookmarked !== el.star.classList.contains('on') && state.bookmarked && lastStarUrl === state.url) restartAnim(el.star, 'pop');
  lastStarUrl = state.url;
  el.star.classList.toggle('on', !!state.bookmarked);
  el.star.title = state.bookmarked ? 'Quitar de favoritos (Ctrl+D)' : 'Agregar a favoritos (Ctrl+D)';
  el.zoomBadge.hidden = !state.zoom || state.zoom === 100;
  el.zoomBadge.textContent = `${state.zoom}%`;

  const bmWasHidden = el.bookmarkbar.hidden;
  el.bookmarkbar.hidden = !state.bookmarksVisible;
  if (bmWasHidden && state.bookmarksVisible) layoutBookmarks();

  renderTabs();
}

const tabEls = new Map();

function makeTab(id) {
  const tab = document.createElement('div');
  tab.className = 'tab';
  tab.draggable = true;
  tab.dataset.id = String(id);

  const fav = document.createElement('span');
  fav.className = 'fav';
  const spinner = document.createElement('span');
  spinner.className = 'spinner';
  fav.appendChild(spinner);

  const title = document.createElement('span');
  title.className = 'title';

  const audio = document.createElement('button');
  audio.className = 'icon audio';
  audio.title = 'Silenciar';
  audio.addEventListener('click', (e) => { e.stopPropagation(); api.cmd('mute', { id }); });

  const close = document.createElement('button');
  close.className = 'icon close';
  close.title = 'Cerrar (Ctrl+W)';
  close.appendChild(icon('close'));
  close.addEventListener('click', (e) => { e.stopPropagation(); api.cmd('close-tab', { id }); });

  tab.append(fav, title, audio, close);
  for (const b of [audio, close]) b.addEventListener('mousedown', (e) => e.stopPropagation());

  tab.addEventListener('mousedown', (e) => { if (e.button === 0) api.cmd('activate', { id }); });
  tab.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); api.cmd('close-tab', { id }); } });
  tab.addEventListener('contextmenu', (e) => { e.preventDefault(); api.cmd('tab-menu', { id, x: e.clientX, y: e.clientY }); });

  // Reordenar arrastrando
  tab.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('text/komet-tab', String(id));
    e.dataTransfer.effectAllowed = 'move';
    tab.classList.add('dragging');
  });
  tab.addEventListener('dragend', () => {
    tab.classList.remove('dragging');
    document.querySelectorAll('.drop-before,.drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
  });
  tab.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes('text/komet-tab')) return;
    e.preventDefault();
    const r = tab.getBoundingClientRect();
    const after = e.clientX > r.left + r.width / 2;
    tab.classList.toggle('drop-after', after);
    tab.classList.toggle('drop-before', !after);
  });
  tab.addEventListener('dragleave', () => tab.classList.remove('drop-before', 'drop-after'));
  tab.addEventListener('drop', (e) => {
    const src = Number(e.dataTransfer.getData('text/komet-tab'));
    if (!src) return;
    e.preventDefault();
    const after = tab.classList.contains('drop-after');
    tab.classList.remove('drop-before', 'drop-after');
    api.cmd('move-tab', { id: src, targetId: id, after });
  });

  return tab;
}

function updateTab(node, t) {
  node.classList.toggle('active', t.id === state.activeId);
  node.classList.toggle('loading', !!t.loading);
  node.classList.toggle('audible', !!t.audible);
  node.classList.toggle('muted', !!t.muted);
  node.classList.toggle('internal', !!t.internal);
  node.classList.toggle('crashed', !!t.crashed);
  node.title = t.title;

  const title = node.querySelector('.title');
  if (title.textContent !== t.title) title.textContent = t.title;

  const fav = node.querySelector('.fav');
  const favKey = t.internal ? 'internal' : t.favicon || 'globe';
  if (fav.dataset.key !== favKey) {
    fav.dataset.key = favKey;
    fav.querySelectorAll('img,svg').forEach((n) => n.remove());
    if (t.internal) {
      fav.appendChild(icon('komet'));
    } else if (t.favicon) {
      const img = document.createElement('img');
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => { img.remove(); fav.appendChild(icon('globe')); }, { once: true });
      img.src = t.favicon;
      fav.appendChild(img);
    } else {
      fav.appendChild(icon('globe'));
    }
  }

  const audio = node.querySelector('.audio');
  const audioKey = t.muted ? 'muted' : 'sound';
  if (audio.dataset.key !== audioKey) {
    audio.dataset.key = audioKey;
    audio.replaceChildren(icon(audioKey));
    audio.title = t.muted ? 'Activar sonido' : 'Silenciar';
  }
}

let firstTabsRender = true;

function renderTabs() {
  const ids = new Set(state.tabs.map((t) => t.id));
  for (const [id, node] of tabEls) {
    if (!ids.has(id)) {
      tabEls.delete(id);
      node.classList.add('leaving');
      node.addEventListener('animationend', () => { node.remove(); placeIndicator(); }, { once: true });
      setTimeout(() => node.remove(), 400);
    }
  }
  const live = () => [...el.tabList.children].filter((n) => !n.classList.contains('leaving'));
  state.tabs.forEach((t, i) => {
    let node = tabEls.get(t.id);
    if (!node) {
      node = makeTab(t.id);
      tabEls.set(t.id, node);
      if (!firstTabsRender && !el.tabbar.hidden) {
        node.classList.add('entering');
        node.addEventListener('animationend', () => node.classList.remove('entering'), { once: true });
      }
    }
    updateTab(node, t);
    const kids = live();
    if (kids[i] !== node) el.tabList.insertBefore(node, kids[i] || null);
  });
  firstTabsRender = false;
  placeIndicator();
}

// El cristal activo se desliza hasta la pestaña seleccionada (solo transform y ancho).
let indicatorFrame = 0;
let indicatorShown = false;
function placeIndicator() {
  cancelAnimationFrame(indicatorFrame);
  indicatorFrame = requestAnimationFrame(() => {
    const ind = el.indicator;
    const node = state && tabEls.get(state.activeId);
    if (!node || el.tabbar.hidden) { ind.style.opacity = '0'; indicatorShown = false; return; }
    const track = () => {
      const x = node.offsetLeft;
      const w = node.offsetWidth;
      if (!indicatorShown) ind.classList.add('instant');
      ind.style.transform = `translateX(${x}px)`;
      ind.style.width = `${w}px`;
      ind.style.opacity = '1';
      if (!indicatorShown) { ind.getBoundingClientRect(); ind.classList.remove('instant'); indicatorShown = true; }
    };
    track();
    // Mientras una pestaña entra/sale el ancho cambia: lo seguimos un instante.
    if (el.tabList.querySelector('.entering, .leaving')) {
      const until = performance.now() + 520;
      const follow = () => { track(); if (performance.now() < until) indicatorFrame = requestAnimationFrame(follow); };
      indicatorFrame = requestAnimationFrame(follow);
    }
  });
}
window.addEventListener('resize', () => { el.indicator.classList.add('instant'); placeIndicator(); requestAnimationFrame(() => el.indicator.classList.remove('instant')); });

// ---------- Barra de dirección ----------

el.address.addEventListener('focus', () => {
  editing = true;
  document.body.classList.add('editing');
  el.address.value = (state && state.url) || '';
  requestAnimationFrame(() => el.address.select());
});

el.address.addEventListener('blur', () => {
  editing = false;
  document.body.classList.remove('editing');
  setAddressDisplay();
  // Pequeña espera para que un clic en una sugerencia alcance a registrarse.
  setTimeout(() => { if (!editing) hideSuggest(); }, 180);
});

// ---------- Sugerencias ----------

let suggestItems = [];
let suggestIndex = -1;
let typed = '';
let suggestTimer = null;

function hideSuggest() {
  suggestItems = [];
  suggestIndex = -1;
  api.cmd('suggest-hide');
}

function requestSuggest() {
  clearTimeout(suggestTimer);
  suggestTimer = setTimeout(() => {
    if (!editing) return;
    const r = el.omnibox.getBoundingClientRect();
    api.cmd('suggest', { text: typed, rect: { x: r.left, y: r.bottom + 6, width: r.width } });
  }, 60);
}

el.address.addEventListener('input', () => {
  typed = el.address.value;
  suggestIndex = -1;
  if (typed.trim()) requestSuggest(); else hideSuggest();
});

api.on('suggest:items', (items) => { suggestItems = items || []; suggestIndex = -1; });

function moveSuggest(dir) {
  if (!suggestItems.length) return;
  suggestIndex += dir;
  if (suggestIndex < -1) suggestIndex = suggestItems.length - 1;
  if (suggestIndex >= suggestItems.length) suggestIndex = -1;
  const item = suggestItems[suggestIndex];
  el.address.value = item ? (item.kind === 'search' ? item.title : item.url) : typed;
  api.cmd('suggest-select', { index: suggestIndex });
}

el.address.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); moveSuggest(1); return; }
  if (e.key === 'ArrowUp') { e.preventDefault(); moveSuggest(-1); return; }
  if (e.key === 'Enter') {
    if (suggestIndex >= 0 && suggestItems[suggestIndex]) {
      api.cmd('suggest-pick', { index: suggestIndex });
    } else {
      const text = el.address.value.trim();
      if (!text) return;
      api.cmd('navigate', { text, newTab: e.altKey });
    }
    hideSuggest();
    el.address.blur();
  } else if (e.key === 'Escape') {
    if (suggestItems.length) { hideSuggest(); el.address.value = typed; return; }
    el.address.blur();
    api.cmd('focus-page');
  }
});

api.on('address:done', () => { hideSuggest(); el.address.blur(); });

// ---------- Botones ----------

el.back.addEventListener('click', () => api.cmd('back'));
el.forward.addEventListener('click', () => api.cmd('forward'));
el.reload.addEventListener('click', (e) => {
  if (state && state.loading) api.cmd('stop');
  else api.cmd('reload', { hard: e.shiftKey });
});
el.newtab.addEventListener('click', () => api.cmd('new-tab'));
el.star.addEventListener('click', () => api.cmd('bookmark-toggle'));
el.downloads.addEventListener('click', () => api.cmd('open-downloads'));
el.bmOverflow.addEventListener('click', () => {
  const ids = [...el.bookmarks.children].filter((n) => n.dataset.hiddenOverflow === '1').map((n) => n.dataset.id).filter(Boolean);
  const folders = [...el.bookmarks.children].filter((n) => n.dataset.hiddenOverflow === '1' && n.dataset.folder);
  if (folders.length && !ids.length) { api.cmd('bookmark-folder', { folder: folders[0].dataset.folder, ...anchorPoint(el.bmOverflow) }); return; }
  api.cmd('bookmark-overflow', { ids, ...anchorPoint(el.bmOverflow) });
});
el.menu.addEventListener('click', () => api.cmd('menu', anchorPoint(el.menu)));
el.shield.addEventListener('click', () => api.cmd('shield', anchorPoint(el.shield)));

el.tabbar.addEventListener('dblclick', (e) => {
  if (e.target === el.tabbar || e.target === el.tabs || e.target === el.tabList) api.cmd('new-tab');
});

// ---------- Buscar en la página ----------

let findTimer = null;
el.findInput.addEventListener('input', () => {
  clearTimeout(findTimer);
  findTimer = setTimeout(() => {
    api.cmd('find', { text: el.findInput.value, forward: true, isNew: true });
    if (!el.findInput.value) el.findCount.textContent = '';
  }, 90);
});
el.findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    api.cmd('find', { text: el.findInput.value, forward: !e.shiftKey, isNew: false });
  } else if (e.key === 'Escape') {
    api.cmd('find-close');
  }
});
el.findPrev.addEventListener('click', () => api.cmd('find', { text: el.findInput.value, forward: false, isNew: false }));
el.findNext.addEventListener('click', () => api.cmd('find', { text: el.findInput.value, forward: true, isNew: false }));
el.findClose.addEventListener('click', () => api.cmd('find-close'));

// ---------- Mensajes del proceso principal ----------

api.on('state', (s) => { state = s; render(); });
api.on('focus-address', () => { el.address.focus(); el.address.select(); });
api.on('find:open', () => {
  el.findbar.hidden = false;
  el.findInput.focus();
  el.findInput.select();
  if (el.findInput.value) api.cmd('find', { text: el.findInput.value, forward: true, isNew: true });
});
api.on('find:result', (r) => {
  if (!el.findInput.value) { el.findCount.textContent = ''; return; }
  el.findCount.textContent = r.matches ? `${r.active} de ${r.matches}` : 'Sin resultados';
});

// ---------- Barra de favoritos ----------

let bookmarkList = [];

function favImg(url, fallback) {
  if (!url) return icon(fallback);
  const img = document.createElement('img');
  img.alt = '';
  img.referrerPolicy = 'no-referrer';
  img.src = url;
  img.addEventListener('error', () => img.replaceWith(icon(fallback)), { once: true });
  return img;
}

function bookmarkChip(b) {
  const chip = document.createElement('button');
  chip.className = 'bm-chip';
  chip.dataset.id = b.id;
  chip.title = `${b.title}\n${b.url}`;
  chip.draggable = true;
  chip.appendChild(favImg(b.favicon, 'globe'));
  const t = document.createElement('span');
  t.className = 'bm-title';
  t.textContent = b.title || b.url;
  chip.appendChild(t);

  chip.addEventListener('click', (e) => api.cmd('open-url', { url: b.url, newTab: e.ctrlKey || e.metaKey, background: e.ctrlKey || e.metaKey }));
  chip.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); api.cmd('open-url', { url: b.url, newTab: true, background: true }); } });
  chip.addEventListener('contextmenu', (e) => { e.preventDefault(); api.cmd('bookmark-menu', { id: b.id, x: e.clientX, y: e.clientY }); });

  chip.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/komet-bm', b.id); chip.classList.add('dragging'); });
  chip.addEventListener('dragend', () => {
    chip.classList.remove('dragging');
    el.bookmarks.querySelectorAll('.drop-before,.drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
  });
  chip.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes('text/komet-bm')) return;
    e.preventDefault();
    const r = chip.getBoundingClientRect();
    const after = e.clientX > r.left + r.width / 2;
    chip.classList.toggle('drop-after', after);
    chip.classList.toggle('drop-before', !after);
  });
  chip.addEventListener('dragleave', () => chip.classList.remove('drop-before', 'drop-after'));
  chip.addEventListener('drop', (e) => {
    const src = e.dataTransfer.getData('text/komet-bm');
    if (!src) return;
    e.preventDefault();
    const after = chip.classList.contains('drop-after');
    chip.classList.remove('drop-before', 'drop-after');
    api.cmd('move-bookmark', { id: src, targetId: b.id, after });
  });
  return chip;
}

function folderChip(name) {
  const chip = document.createElement('button');
  chip.className = 'bm-chip folder';
  chip.dataset.folder = name;
  chip.title = name;
  chip.appendChild(icon('folder'));
  const t = document.createElement('span');
  t.className = 'bm-title';
  t.textContent = name;
  chip.appendChild(t);
  chip.addEventListener('click', () => {
    const r = chip.getBoundingClientRect();
    api.cmd('bookmark-folder', { folder: name, x: r.left, y: r.bottom + 4 });
  });
  return chip;
}

let knownBookmarks = null;
function renderBookmarks() {
  const box = el.bookmarks;
  const prevIds = knownBookmarks;
  knownBookmarks = new Set(bookmarkList.map((b) => b.id));
  box.replaceChildren();
  const top = bookmarkList.filter((b) => !b.folder);
  const folders = [...new Set(bookmarkList.filter((b) => b.folder).map((b) => b.folder))];
  for (const b of top) {
    const chip = bookmarkChip(b);
    if (prevIds && !prevIds.has(b.id)) chip.classList.add('enter');
    box.appendChild(chip);
  }
  for (const f of folders) box.appendChild(folderChip(f));
  if (!top.length && !folders.length) {
    const empty = document.createElement('span');
    empty.className = 'bm-empty';
    empty.textContent = 'Pulsa la estrella de la barra de dirección para guardar sitios aquí.';
    box.appendChild(empty);
  }
  layoutBookmarks();
}

// Oculta los favoritos que no caben y los manda al botón »
function layoutBookmarks() {
  if (el.bookmarkbar.hidden) return;
  const box = el.bookmarks;
  const chips = [...box.children];
  chips.forEach((c) => { c.style.display = ''; delete c.dataset.hiddenOverflow; });
  el.bmOverflow.hidden = true;
  const limit = box.clientWidth;
  let overflow = false;
  for (const c of chips) {
    if (c.offsetLeft + c.offsetWidth > limit) {
      c.style.display = 'none';
      c.dataset.hiddenOverflow = '1';
      overflow = true;
    }
  }
  el.bmOverflow.hidden = !overflow;
}

window.addEventListener('resize', () => { layoutBookmarks(); if (editing) hideSuggest(); });
api.on('bookmarks', (list) => { bookmarkList = Array.isArray(list) ? list : []; renderBookmarks(); });

// ---------- Descargas ----------

api.on('downloads', (d) => {
  const wasHidden = el.downloads.hidden;
  el.downloads.hidden = !(d && (d.active || d.recent));
  if (wasHidden && !el.downloads.hidden) restartAnim(el.downloads, 'enter');
  el.downloads.classList.toggle('active', !!(d && d.active));
  el.downloads.classList.toggle('indeterminate', !!(d && d.active && d.progress < 0));
  const p = d && d.active && d.progress >= 0 ? d.progress : 0;
  el.dlProgress.style.strokeDashoffset = String(94.25 * (1 - p));
  el.downloads.title = d && d.active ? `Descargando ${d.active} archivo(s)` : 'Descargas (Ctrl+J)';
});

// ---------- Luz que sigue al puntero sobre el vidrio ----------
// Un solo listener; actualiza dos variables CSS por cuadro como máximo.
let litNode = null;
let pointerFrame = 0;
let px = 0;
let py = 0;
document.addEventListener('pointermove', (e) => {
  px = e.clientX;
  py = e.clientY;
  if (pointerFrame) return;
  pointerFrame = requestAnimationFrame(() => {
    pointerFrame = 0;
    const target = document.elementFromPoint(px, py);
    const g = target && target.closest('.glass');
    if (g !== litNode) {
      if (litNode) litNode.classList.remove('lit');
      litNode = g;
      if (g) g.classList.add('lit');
    }
    if (g) {
      const r = g.getBoundingClientRect();
      g.style.setProperty('--mx', `${px - r.left}px`);
      g.style.setProperty('--my', `${py - r.top}px`);
    }
  });
}, { passive: true });
document.addEventListener('pointerleave', () => { if (litNode) litNode.classList.remove('lit'); litNode = null; });

// ---------- Isla de avisos ----------
let islandTimer = null;
api.on('toast', (t) => {
  if (!t || editing) return;
  el.island.dataset.icon = t.icon || 'check';
  el.island.replaceChildren(icon(t.icon || 'check'), document.createTextNode(t.text || ''));
  document.body.classList.add('island');
  clearTimeout(islandTimer);
  islandTimer = setTimeout(() => document.body.classList.remove('island'), t.ms || 1700);
});

// La ventana pierde el foco: los puntos se vuelven grises (como en Safari).
api.on('win:focus', (focused) => document.body.classList.toggle('blurred', !focused));

// ---------- Atajos de teclado (respaldo) ----------
// Normalmente el proceso principal los intercepta antes. Si una tecla llega
// hasta aquí, se la reenviamos (excepto las de edición de texto).
// Solo las combinaciones que Komet usa; el resto (Ctrl+Retroceso, Ctrl+C…) se deja pasar.
const CTRL_KEYS = new Set(['t', 'w', 'n', 'l', 'r', 'f', 'p', 's', 'h', 'j', 'd', 'b', 'o', 'i', ',', 'tab', 'pageup', 'pagedown',
  '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '+', '=', '-', '\\', '|', 'f5', 'delete']);
document.addEventListener('keydown', (e) => {
  const k = e.key || '';
  const lk = k.toLowerCase();
  const ctrl = e.ctrlKey || e.metaKey;
  const fn = !ctrl && !e.altKey && /^F(5|6|11|12)$/.test(k);
  const altNav = e.altKey && !ctrl && /^Arrow(Left|Right)$|^Home$/.test(k);
  if (!(ctrl && !e.altKey && CTRL_KEYS.has(lk)) && !fn && !altNav) return;
  e.preventDefault();
  api.cmd('shortcut', { key: k, control: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey });
});

// Márgenes cuando la ventana maximizada se sale de la pantalla.
api.on('win:insets', (i) => {
  const r = document.documentElement.style;
  r.setProperty('--inset-l', `${(i && i.l) || 0}px`);
  r.setProperty('--inset-t', `${(i && i.t) || 0}px`);
  r.setProperty('--inset-r', `${(i && i.r) || 0}px`);
  placeIndicator();
  layoutBookmarks();
});
