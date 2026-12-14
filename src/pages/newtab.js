'use strict';

const api = window.kometInternal;
const $ = (id) => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';

let cfg = null;

function svg(paths) {
  const s = document.createElementNS(SVG_NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    s.appendChild(p);
  }
  return s;
}

// ---------- Reloj ----------

function tick() {
  const now = new Date();
  $('clock').textContent = now.toLocaleTimeString('es-MX', { hour: 'numeric', minute: '2-digit' });
  const d = now.toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });
  $('date').textContent = d.charAt(0).toUpperCase() + d.slice(1);
  setTimeout(tick, 60000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 20);
}

// ---------- Apariencia ----------

function apply() {
  const nt = cfg.newtab;
  document.documentElement.style.setProperty('--accent', cfg.accent);
  const wall = $('wall');
  if (nt.wallpaper === 'custom' && nt.wallpaperUrl) {
    document.documentElement.dataset.wall = 'custom';
    wall.style.backgroundImage = `url("${encodeURI(nt.wallpaperUrl).replace(/"/g, '%22')}")`;
  } else {
    document.documentElement.dataset.wall = nt.wallpaper === 'custom' ? 'aurora' : nt.wallpaper;
    wall.style.backgroundImage = '';
  }
  document.body.classList.toggle('no-clock', !nt.showClock);
  renderFavs();
  refreshStats();
  if (window.KometApplyEffects) window.KometApplyEffects(cfg.effects);
  if (window.KometApplyFont) window.KometApplyFont(cfg.fontWeight);
  if (window.KometLiquid) window.KometLiquid.scan();
}

// ---------- Favoritos ----------

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}

function renderFavs() {
  const box = $('favs');
  box.replaceChildren();
  cfg.newtab.favorites.forEach((f, i) => {
    const a = document.createElement('a');
    a.className = 'fav';
    a.href = f.url;
    a.title = f.url;

    const iconBox = document.createElement('div');
    iconBox.className = 'fav-icon glass';
    iconBox.dataset.liquid = '34';
    iconBox.dataset.liquidBand = '14';
    const host = hostOf(f.url);
    const letter = (f.title || host || '?').trim().charAt(0).toUpperCase();
    if (host) {
      const img = document.createElement('img');
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.src = `https://icons.duckduckgo.com/ip3/${host}.ico`;
      img.addEventListener('error', () => { img.remove(); iconBox.textContent = letter; }, { once: true });
      iconBox.appendChild(img);
    } else {
      iconBox.textContent = letter;
    }

    const label = document.createElement('span');
    label.className = 'fav-label';
    label.textContent = f.title || host;

    const remove = document.createElement('button');
    remove.className = 'remove';
    remove.title = 'Quitar';
    remove.appendChild(svg(['M8 8l8 8M16 8l-8 8']));
    remove.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const favorites = cfg.newtab.favorites.filter((_, j) => j !== i);
      save({ favorites });
    });

    a.append(iconBox, label, remove);
    box.appendChild(a);
  });

  if (cfg.newtab.favorites.length < 24) {
    const add = document.createElement('a');
    add.className = 'fav add';
    add.href = '#';
    const iconBox = document.createElement('div');
    iconBox.className = 'fav-icon glass';
    iconBox.dataset.liquid = '34';
    iconBox.dataset.liquidBand = '14';
    iconBox.appendChild(svg(['M12 5.5v13M5.5 12h13']));
    const label = document.createElement('span');
    label.className = 'fav-label';
    label.textContent = 'Agregar';
    add.append(iconBox, label);
    add.addEventListener('click', (e) => { e.preventDefault(); openEditor(); });
    box.appendChild(add);
  }
}

async function save(newtabPatch) {
  const next = await api.setSettings({ newtab: { ...newtabPatch } });
  if (next) { cfg = next; apply(); }
}

function openEditor() {
  $('fav-title').value = '';
  $('fav-url').value = '';
  $('editor').hidden = false;
  $('fav-title').focus();
}

$('fav-cancel').addEventListener('click', () => { $('editor').hidden = true; });
$('editor').addEventListener('keydown', (e) => { if (e.key === 'Escape') $('editor').hidden = true; });
$('editor').addEventListener('submit', (e) => {
  e.preventDefault();
  let url = $('fav-url').value.trim();
  if (!url) return;
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  try { new URL(url); } catch { $('fav-url').focus(); return; }
  const title = $('fav-title').value.trim() || hostOf(url).replace(/^www\./, '');
  $('editor').hidden = true;
  save({ favorites: [...cfg.newtab.favorites, { title, url }] });
});

// ---------- Estadísticas ----------

async function refreshStats() {
  const box = $('stats');
  if (!cfg.newtab.showStats || cfg.adblock === 'off') { box.hidden = true; return; }
  const st = await api.getStats();
  if (!st) return;
  const n = Number(st.totalBlocked || 0).toLocaleString('es-MX');
  const text = $('stats-text');
  text.replaceChildren();
  const b = document.createElement('b');
  b.textContent = n;
  text.append(b, ' anuncios y rastreadores bloqueados');
  const wasHidden = box.hidden;
  box.hidden = false;
  if (wasHidden && window.KometLiquid) window.KometLiquid.scan();
}

// ---------- Búsqueda ----------

$('search').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('q').value.trim();
  if (q) api.navigate(q);
});

$('customize').addEventListener('click', () => api.openSettings());

document.addEventListener('visibilitychange', () => { if (!document.hidden && cfg) refreshStats(); });

(async () => {
  cfg = await api.getSettings();
  tick();
  apply();
  api.onSettings((s) => { cfg = s; apply(); });
})();
