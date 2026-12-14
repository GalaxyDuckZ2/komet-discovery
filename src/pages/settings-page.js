'use strict';

const api = window.kometInternal;
const $ = (id) => document.getElementById(id);
const ACCENTS = ['#0a84ff', '#5e5ce6', '#bf5af2', '#ff375f', '#ff9f0a', '#ffd60a', '#30d158', '#64d2ff', '#8e8e93'];

let cfg = null;
let stats = null;

const getPath = (obj, p) => p.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
const patchFor = (p, v) => {
  const [a, b] = p.split('.');
  return b ? { [a]: { [b]: v } } : { [a]: v };
};

async function set(path, value) {
  const next = await api.setSettings(patchFor(path, value));
  if (next) { cfg = next; render(); }
}

// ---------- Controles ----------

function bindControls() {
  document.querySelectorAll('.seg[data-set], .walls[data-set]').forEach((group) => {
    group.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-value]');
      if (!btn || btn.disabled) return;
      const key = group.dataset.set;
      if (key === 'newtab.wallpaper' && btn.dataset.value === 'custom') {
        $('custom-url-row').hidden = false;
        $('wallpaper-url').focus();
        if (!cfg.newtab.wallpaperUrl) return;
      }
      set(key, btn.dataset.value);
    });
  });

  document.querySelectorAll('input.switch[data-set]').forEach((input) => {
    input.addEventListener('change', () => set(input.dataset.set, input.checked));
  });

  document.querySelectorAll('select[data-set]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const v = 'number' in sel.dataset ? Number(sel.value) : sel.value;
      set(sel.dataset.set, v);
    });
  });

  // Colores de acento
  const box = $('accents');
  for (const c of ACCENTS) {
    const b = document.createElement('button');
    b.className = 'swatch';
    b.style.background = c;
    b.style.color = c;
    b.dataset.color = c;
    b.title = c;
    b.addEventListener('click', () => set('accent', c));
    box.appendChild(b);
  }
  const custom = document.createElement('label');
  custom.className = 'swatch swatch-custom';
  custom.title = 'Elegir otro color';
  const picker = document.createElement('input');
  picker.type = 'color';
  picker.addEventListener('change', () => set('accent', picker.value));
  custom.appendChild(picker);
  box.appendChild(custom);

  // Fondo personalizado
  $('wallpaper-save').addEventListener('click', async () => {
    let url = $('wallpaper-url').value.trim();
    if (!url) return;
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
    const next = await api.setSettings({ newtab: { wallpaperUrl: url, wallpaper: 'custom' } });
    if (next) { cfg = next; render(); }
  });

  // Descargas
  $('choose-dir').addEventListener('click', async () => {
    const dir = await api.chooseDownloadDir();
    if (dir) $('download-dir').textContent = dir;
  });
  document.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => api.open(b.dataset.open)));

  // Listas
  $('update-lists').addEventListener('click', async () => {
    const btn = $('update-lists');
    btn.disabled = true;
    btn.textContent = 'Actualizando…';
    await api.updateLists();
    btn.textContent = 'Actualizar ahora';
    btn.disabled = false;
    refreshStats();
  });

  // Borrar datos (confirmación en dos pasos)
  let armed = false;
  $('clear-data').addEventListener('click', async () => {
    const btn = $('clear-data');
    if (!armed) {
      armed = true;
      btn.textContent = '¿Seguro? Toca otra vez';
      setTimeout(() => { armed = false; btn.textContent = 'Borrar…'; }, 4000);
      return;
    }
    armed = false;
    btn.disabled = true;
    btn.textContent = 'Borrando…';
    await api.clearData();
    btn.textContent = 'Listo ✓';
    setTimeout(() => { btn.disabled = false; btn.textContent = 'Borrar…'; }, 2500);
  });
}

// ---------- Render ----------

// Control segmentado con "cristal" que se desliza hasta la opción elegida.
function placeThumbs(instant) {
  document.querySelectorAll('.seg').forEach((seg) => {
    let thumb = seg.querySelector('.thumb');
    if (!thumb) {
      thumb = document.createElement('span');
      thumb.className = 'thumb';
      seg.prepend(thumb);
      instant = true;
    }
    const on = seg.querySelector('button.on');
    if (!on) { thumb.style.opacity = '0'; return; }
    if (instant) thumb.classList.add('instant');
    thumb.style.opacity = '1';
    thumb.style.width = `${on.offsetWidth}px`;
    thumb.style.transform = `translateX(${on.offsetLeft - 3}px)`;
    if (instant) { thumb.getBoundingClientRect(); thumb.classList.remove('instant'); }
  });
}

function render() {
  document.documentElement.style.setProperty('--accent', cfg.accent);
  if (window.KometApplyEffects) window.KometApplyEffects(cfg.effects);
  if (window.KometApplyFont) window.KometApplyFont(cfg.fontWeight);
  const wall = cfg.newtab.wallpaper === 'custom' ? 'aurora' : cfg.newtab.wallpaper;
  document.documentElement.dataset.wall = wall;

  document.querySelectorAll('.seg[data-set], .walls[data-set]').forEach((group) => {
    const v = getPath(cfg, group.dataset.set);
    group.querySelectorAll('button[data-value]').forEach((b) => b.classList.toggle('on', b.dataset.value === v));
  });
  document.querySelectorAll('input.switch[data-set]').forEach((i) => { i.checked = !!getPath(cfg, i.dataset.set); });
  requestAnimationFrame(() => placeThumbs(false));
  document.querySelectorAll('select[data-set]').forEach((s) => { s.value = String(getPath(cfg, s.dataset.set)); });
  document.querySelectorAll('.swatch[data-color]').forEach((b) => b.classList.toggle('on', b.dataset.color.toLowerCase() === cfg.accent.toLowerCase()));

  $('custom-url-row').hidden = cfg.newtab.wallpaper !== 'custom' && $('custom-url-row').hidden;
  if (document.activeElement !== $('wallpaper-url')) $('wallpaper-url').value = cfg.newtab.wallpaperUrl || '';
}

function renderStats() {
  if (!stats) return;
  const sh = stats.shields;
  $('total-blocked').textContent = Number(stats.totalBlocked || 0).toLocaleString('es-MX');

  let text;
  if (sh.mode === 'off') text = 'Komet Shields está apagado.';
  else if (sh.updating) text = 'Descargando y compilando listas…';
  else if (sh.error && !sh.ready) text = `No se pudieron cargar: ${sh.error}`;
  else {
    const when = sh.lastUpdate ? new Date(sh.lastUpdate).toLocaleString('es-MX') : 'nunca';
    const src = sh.source === 'listas' && sh.total ? ` · ${sh.lists} de ${sh.total} listas` : sh.source ? ` · ${sh.source}` : '';
    text = `Actualizadas: ${when}${src}. Se actualizan solas cada 24 h.`;
  }
  $('lists-status').textContent = text;

  if (!stats.glassSupported) {
    $('glass-note').textContent = 'El vidrio real necesita Windows 11 (22H2 o más reciente). En tu sistema se usa fondo sólido.';
    document.querySelectorAll('.seg[data-set="glass"] button').forEach((b) => { if (b.dataset.value !== 'none') b.disabled = true; });
  }

  const sel = $('engines');
  if (!sel.options.length) {
    for (const [k, name] of Object.entries(stats.engines)) {
      const o = document.createElement('option');
      o.value = k;
      o.textContent = name;
      sel.appendChild(o);
    }
    if (cfg) sel.value = cfg.searchEngine;
  }

  $('download-dir').textContent = stats.downloadDir || '';

  const v = stats.versions;
  $('about').textContent = `Komet Discovery ${v.app} · Chromium ${v.chrome} · Electron ${v.electron}`;
}

async function refreshStats() {
  stats = await api.getStats();
  renderStats();
}

(async () => {
  cfg = await api.getSettings();
  bindControls();
  document.querySelectorAll('.card.rise').forEach((c, i) => c.style.setProperty('--i', String(i)));
  await refreshStats();
  render();
  requestAnimationFrame(() => placeThumbs(true));
  window.addEventListener('resize', () => placeThumbs(true));
  // Cuando la fuente termina de cargar, los botones cambian de ancho.
  if (document.fonts) document.fonts.ready.then(() => placeThumbs(true));
  api.onSettings((s) => { cfg = s; render(); refreshStats(); });
  setInterval(() => { if (!document.hidden) refreshStats(); }, 4000);
})();
