'use strict';
/* Utilidades compartidas por las páginas internas. */

const api = window.kometInternal;
const $ = (id) => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';

const ICONS = {
  close: ['M8 8l8 8M16 8l-8 8'],
  globe: ['M4 12h16M12 4c2.5 2.6 2.5 13.4 0 16M12 4c-2.5 2.6-2.5 13.4 0 16', 'M12 4a8 8 0 1 0 0.01 0'],
  edit: ['M5 19h3.5L18 9.5 14.5 6 5 15.5z', 'M13 7.5 16.5 11'],
  up: ['m6.5 14.5 5.5-5.5 5.5 5.5'],
  down: ['m6.5 9.5 5.5 5.5 5.5-5.5'],
  folder: ['M4 7.5a1.5 1.5 0 0 1 1.5-1.5H10l2 2h6.5A1.5 1.5 0 0 1 20 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z'],
  file: ['M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10A.5.5 0 0 1 6.5 20V4a.5.5 0 0 1 .5-.5z', 'M14 3.5V8h4'],
  pause: ['M9 6.5v11M15 6.5v11'],
  play: ['M8 6l10 6-10 6z'],
  retry: ['M19 12a7 7 0 1 1-2.05-4.95', 'M19 4.5V9h-4.5'],
  check: ['m5 12.5 4.5 4.5L19 7.5'],
  star: ['m12 4 2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.6-4.8 2.6.9-5.4-3.9-3.8 5.4-.8z'],
  clock: ['M12 4a8 8 0 1 0 0.01 0', 'M12 7.5V12l3 2'],
  download: ['M12 4.5v10M7.5 10.5 12 15l4.5-4.5M5.5 19h13'],
};

function svg(name) {
  const s = document.createElementNS(SVG_NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  for (const d of ICONS[name] || []) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    s.appendChild(p);
  }
  return s;
}

function iconButton(name, title, onClick) {
  const b = document.createElement('button');
  b.className = 'iconbtn';
  b.title = title;
  b.appendChild(svg(name));
  b.addEventListener('click', (e) => { e.stopPropagation(); onClick(e); });
  return b;
}

function favicon(url, pageUrl) {
  const box = document.createElement('span');
  box.className = 'fav';
  let src = url;
  if (!src && pageUrl) {
    try { src = `https://icons.duckduckgo.com/ip3/${new URL(pageUrl).hostname}.ico`; } catch { src = null; }
  }
  if (src) {
    const img = document.createElement('img');
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.src = src;
    img.addEventListener('error', () => img.replaceWith(svg('globe')), { once: true });
    box.appendChild(img);
  } else {
    box.appendChild(svg('globe'));
  }
  return box;
}

function prettyUrl(u) {
  try { const x = new URL(u); return x.hostname.replace(/^www\./, '') + (x.pathname.length > 1 ? x.pathname : ''); } catch { return u; }
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function toast(msg) {
  let t = document.getElementById('toast');
  if (!t) { t = el('div', 'toast glass'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.hidden = true; }, 2600);
}

// Abre una URL: clic normal en la pestaña actual, Ctrl/clic central en pestaña nueva.
function openLink(url, e) {
  const newTab = !!(e && (e.ctrlKey || e.metaKey || e.button === 1));
  api.navigate(url, newTab);
}

// Aplica el color de acento y el fondo elegidos.
async function applyTheme() {
  const s = await api.getSettings();
  if (!s) return;
  document.documentElement.style.setProperty('--accent', s.accent);
  document.documentElement.dataset.wall = s.newtab.wallpaper === 'custom' ? 'aurora' : s.newtab.wallpaper;
  if (window.KometApplyEffects) window.KometApplyEffects(s.effects);
  if (window.KometApplyFont) window.KometApplyFont(s.fontWeight);
}
api.onSettings(() => applyTheme());
applyTheme();
