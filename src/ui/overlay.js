'use strict';

/* Menús y diálogos de vidrio. Recibe un modelo desde el proceso principal y
   le devuelve la opción elegida. Teclado: flechas, Enter, Escape. */

const api = window.komet;
const root = document.getElementById('root');
const scrim = document.getElementById('scrim');
const NS = 'http://www.w3.org/2000/svg';

const PATHS = {
  check: ['m5 12.5 4.5 4.5L19 7.5'],
  chev: ['m9.5 6 6 6-6 6'],
  shield: ['M12 3.2 19 6v5.2c0 4.3-2.9 7.9-7 9.6-4.1-1.7-7-5.3-7-9.6V6z'],
  camera: ['M4 8.5A1.5 1.5 0 0 1 5.5 7H8l1.5-2h5L16 7h2.5A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z', 'M12 10a3 3 0 1 0 0.01 0'],
  pin: ['M12 21s-6-5.4-6-10a6 6 0 0 1 12 0c0 4.6-6 10-6 10z', 'M12 8.5a2 2 0 1 0 0.01 0'],
  bell: ['M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z', 'M10 20a2 2 0 0 0 4 0'],
  link: ['M10 14a4 4 0 0 0 5.6 0l3-3a4 4 0 0 0-5.6-5.6l-1 1', 'M14 10a4 4 0 0 0-5.6 0l-3 3a4 4 0 0 0 5.6 5.6l1-1'],
  info: ['M12 4a8 8 0 1 0 0.01 0', 'M12 11v5M12 8v.2'],
  komet: ['M15 4.8a4.2 4.2 0 1 0 0.01 0', 'M11.8 12.2 4 20M13.6 13.2 8.5 18.4M10.8 10.4l-5.2 5.2'],
  close: ['M7 7l10 10M17 7 7 17'],
  plus: ['M12 5.5v13M5.5 12h13'],
  globe: ['M4 12h16M12 4c2.5 2.6 2.5 13.4 0 16M12 4c-2.5 2.6-2.5 13.4 0 16', 'M12 4a8 8 0 1 0 0.01 0'],
  star: ['m12 4 2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.6-4.8 2.6.9-5.4-3.9-3.8 5.4-.8z'],
  clock: ['M12 4a8 8 0 1 0 0.01 0', 'M12 7.5V12l3 2'],
  folder: ['M4 7.5a1.5 1.5 0 0 1 1.5-1.5H10l2 2h6.5A1.5 1.5 0 0 1 20 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z'],
};

function favImg(url, fallback) {
  if (!url) return svg(fallback || 'globe');
  const img = document.createElement('img');
  img.alt = '';
  img.referrerPolicy = 'no-referrer';
  img.src = url;
  img.addEventListener('error', () => img.replaceWith(svg(fallback || 'globe')), { once: true });
  return img;
}
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
function svg(name) {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  for (const d of PATHS[name] || []) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    s.appendChild(p);
  }
  return s;
}

let mode = null; // 'menu' | 'dialog'
let panels = [];
let closing = false;

function close(result) {
  if (closing) return;
  closing = true;
  root.querySelectorAll('.panel, .dialog, .overview, .sidebar').forEach((n) => n.classList.add('out'));
  document.body.classList.remove('modal', 'dark-scrim');
  api.cmd('overlay-result', { result: result || { type: 'dismiss' } });
}

// ---------- Menús ----------

function buildPanel(items, x, y, level) {
  const panel = document.createElement('div');
  panel.className = 'panel';
  panel.tabIndex = -1;
  const rows = [];
  items.forEach((it, idx) => {
    if (it.type === 'separator') {
      const s = document.createElement('div');
      s.className = 'sep';
      panel.appendChild(s);
      return;
    }
    const row = document.createElement('div');
    const info = it.enabled === false && !it.submenu && it.info;
    row.className = `item${it.enabled === false ? ' disabled' : ''}${info ? ' info' : ''}${info && idx === 0 ? ' first' : ''}${it.type === 'radio' ? ' radio' : ''}`;
    if (it.type === 'checkbox' && it.checked) { const m = svg('check'); m.classList.add('mark'); row.appendChild(m); }
    if (it.type === 'radio' && it.checked) { const d = document.createElement('span'); d.className = 'mark-dot'; row.appendChild(d); }
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = it.label || '';
    row.appendChild(label);
    if (it.accelerator) {
      const a = document.createElement('span');
      a.className = 'accel';
      a.textContent = it.accelerator;
      row.appendChild(a);
    }
    if (it.submenu) { const c = svg('chev'); c.classList.add('chev'); row.appendChild(c); }
    panel.appendChild(row);
    if (it.enabled !== false) {
      const entry = { row, it, panelLevel: level };
      rows.push(entry);
      row.addEventListener('pointerenter', () => select(level, rows.indexOf(entry), true));
      row.addEventListener('pointerup', (e) => { e.stopPropagation(); activate(entry, true); });
    }
  });
  root.appendChild(panel);

  // Posición: dentro de la ventana, voltea si no cabe.
  const W = window.innerWidth;
  const H = window.innerHeight;
  // offsetWidth/Height no se ven afectados por la animación de escala.
  const r = { width: panel.offsetWidth, height: panel.offsetHeight };
  let left = x;
  let top = y;
  let ox = '0%';
  let oy = '0%';
  if (left + r.width > W - 8) {
    left = level && panels[level - 1] ? panels[level - 1].el.offsetLeft - r.width + 4 : W - r.width - 8;
    ox = '100%';
  }
  if (top + r.height > H - 8) { top = Math.max(8, H - r.height - 8); oy = '100%'; }
  panel.style.left = `${Math.max(8, left)}px`;
  panel.style.top = `${top}px`;
  panel.style.setProperty('--ox', ox);
  panel.style.setProperty('--oy', oy);
  return { el: panel, rows, sel: -1 };
}

function closeFrom(level) {
  while (panels.length > level) panels.pop().el.remove();
}

function select(level, index, fromPointer) {
  const p = panels[level];
  if (!p) return;
  p.rows.forEach((e, i) => e.row.classList.toggle('sel', i === index));
  p.sel = index;
  const entry = p.rows[index];
  if (fromPointer) {
    clearTimeout(p.subTimer);
    if (entry && entry.it.submenu) p.subTimer = setTimeout(() => openSub(level, entry), 140);
    else closeFrom(level + 1);
  }
}

function openSub(level, entry) {
  closeFrom(level + 1);
  const r = entry.row.getBoundingClientRect();
  panels.push(buildPanel(entry.it.submenu, r.right + 2, r.top - 6, level + 1));
}

function activate(entry, fromPointer) {
  if (!entry) return;
  if (entry.it.submenu) {
    const level = entry.panelLevel;
    openSub(level, entry);
    if (!fromPointer) select(level + 1, 0);
    return;
  }
  close({ type: 'pick', id: entry.it.id });
}

function showMenu(data) {
  mode = 'menu';
  closing = false;
  closeFrom(0);
  root.replaceChildren();
  panels = [buildPanel(data.items, data.x, data.y, 0)];
  window.focus();
}

// ---------- Diálogos ----------

function showDialog(d) {
  mode = 'dialog';
  closing = false;
  closeFrom(0);
  root.replaceChildren();
  document.body.classList.add('modal');
  const box = document.createElement('div');
  box.className = 'dialog';
  const badge = document.createElement('div');
  badge.className = 'badge';
  badge.appendChild(svg(d.icon || 'komet'));
  const h = document.createElement('h2');
  h.textContent = d.message || '';
  box.append(badge, h);
  if (d.detail) {
    const p = document.createElement('p');
    p.textContent = d.detail;
    box.appendChild(p);
  }
  let check = null;
  if (d.checkboxLabel) {
    const l = document.createElement('label');
    l.className = 'check';
    check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = !!d.checkboxChecked;
    l.append(check, document.createTextNode(d.checkboxLabel));
    box.appendChild(l);
  }
  const btns = document.createElement('div');
  btns.className = 'buttons';
  (d.buttons || ['Aceptar']).forEach((label, i) => {
    const b = document.createElement('button');
    b.textContent = label;
    if (i === (d.defaultId || 0)) b.className = 'default';
    b.addEventListener('click', () => close({ type: 'dialog', response: i, checkboxChecked: check ? check.checked : false }));
    btns.appendChild(b);
  });
  box.appendChild(btns);
  root.appendChild(box);
  window.focus();
  const def = btns.children[d.defaultId || 0];
  if (def) def.focus();
  box._cancelId = Number.isInteger(d.cancelId) ? d.cancelId : (d.buttons || []).length - 1;
}

// ---------- Vista de todas las pestañas (como Safari) ----------

function showTabs(d) {
  mode = 'tabs';
  closing = false;
  closeFrom(0);
  root.replaceChildren();
  document.body.classList.add('modal', 'dark-scrim');

  const wrap = el('div', 'overview');
  if (d.background) {
    const bg = el('img', 'ov-bg');
    bg.src = d.background;
    wrap.appendChild(bg);
  }
  const head = el('div', 'ov-head');
  head.append(el('span', 'ov-title', d.isPrivate ? 'Pestañas privadas' : 'Pestañas'), el('span', 'ov-count', `${d.tabs.length}`));
  wrap.appendChild(head);

  const grid = el('div', 'ov-grid');
  d.tabs.forEach((t, i) => {
    const card = el('div', `ov-card${t.active ? ' active' : ''}`);
    card.style.setProperty('--i', String(i));
    const shot = el('div', 'ov-shot');
    if (t.thumb) {
      const img = el('img');
      img.src = t.thumb;
      shot.appendChild(img);
    } else {
      const ph = el('div', 'ov-ph');
      ph.appendChild(favImg(t.favicon, 'globe'));
      shot.appendChild(ph);
    }
    const x = el('button', 'ov-close');
    x.title = 'Cerrar pestaña';
    x.appendChild(svg('close'));
    x.addEventListener('click', (e) => {
      e.stopPropagation();
      card.classList.add('closing');
      api.cmd('overlay-action', { action: { action: 'close-tab', id: t.id } });
      setTimeout(() => {
        card.remove();
        const n = grid.querySelectorAll('.ov-card').length;
        head.querySelector('.ov-count').textContent = String(n);
        if (!n) close({ type: 'dismiss' });
      }, 260);
    });
    shot.appendChild(x);
    const meta = el('div', 'ov-meta');
    meta.appendChild(favImg(t.favicon, 'globe'));
    meta.appendChild(el('span', 'ov-name', t.title));
    card.append(shot, meta);
    card.addEventListener('click', () => {
      card.classList.add('chosen');
      close({ type: 'pick', id: t.id });
    });
    grid.appendChild(card);
  });
  const add = el('div', 'ov-card ov-add');
  add.style.setProperty('--i', String(d.tabs.length));
  const addShot = el('div', 'ov-shot');
  addShot.appendChild(svg('plus'));
  add.append(addShot, el('div', 'ov-meta', 'Nueva pestaña'));
  add.addEventListener('click', () => close({ type: 'new' }));
  grid.appendChild(add);
  wrap.appendChild(grid);
  root.appendChild(wrap);
  window.focus();
}

// ---------- Barra lateral (favoritos e historial) ----------

function showSidebar(d) {
  mode = 'sidebar';
  closing = false;
  closeFrom(0);
  root.replaceChildren();
  document.body.classList.add('modal');
  const side = el('aside', 'sidebar');
  side.style.top = `${(d.top || 52) + 4}px`;

  const tabsRow = el('div', 'sb-seg');
  const thumb = el('span', 'sb-thumb');
  const bBtn = el('button', 'on', 'Favoritos');
  const hBtn = el('button', '', 'Historial');
  tabsRow.append(thumb, bBtn, hBtn);
  const list = el('div', 'sb-list');
  const footer = el('button', 'sb-more', 'Administrar favoritos');

  const row = (it, kind) => {
    const r = el('div', 'sb-row');
    r.appendChild(favImg(it.favicon, kind === 'history' ? 'clock' : 'star'));
    const txt = el('div', 'sb-txt');
    txt.append(el('span', 'sb-t', it.title || it.url));
    let sub = '';
    try { sub = new URL(it.url).hostname.replace(/^www\./, ''); } catch { sub = it.url; }
    if (kind === 'history' && it.time) sub = `${new Date(it.time).toLocaleTimeString('es-MX', { hour: 'numeric', minute: '2-digit' })} · ${sub}`;
    txt.append(el('span', 'sb-u', sub));
    r.appendChild(txt);
    r.addEventListener('click', (e) => close({ type: 'open', url: it.url, newTab: e.ctrlKey || e.button === 1 }));
    r.addEventListener('auxclick', (e) => { if (e.button === 1) close({ type: 'open', url: it.url, newTab: true }); });
    return r;
  };

  const render = (which) => {
    list.replaceChildren();
    bBtn.classList.toggle('on', which === 'b');
    hBtn.classList.toggle('on', which === 'h');
    const on = which === 'b' ? bBtn : hBtn;
    thumb.style.width = `${on.offsetWidth}px`;
    thumb.style.transform = `translateX(${on.offsetLeft - 3}px)`;
    if (which === 'b') {
      let folder = null;
      for (const b of d.bookmarks) {
        if ((b.folder || '') !== folder) {
          folder = b.folder || '';
          if (folder) { const h = el('div', 'sb-folder'); h.append(svg('folder'), document.createTextNode(folder)); list.appendChild(h); }
        }
        list.appendChild(row(b, 'bookmark'));
      }
      if (!d.bookmarks.length) list.appendChild(el('div', 'sb-empty', 'Aún no tienes favoritos.'));
      footer.textContent = 'Administrar favoritos';
      footer.onclick = () => close({ type: 'page', page: 'bookmarks' });
    } else {
      for (const h of d.history) list.appendChild(row(h, 'history'));
      if (!d.history.length) list.appendChild(el('div', 'sb-empty', 'El historial está vacío.'));
      footer.textContent = 'Ver todo el historial';
      footer.onclick = () => close({ type: 'page', page: 'history' });
    }
  };
  bBtn.addEventListener('click', () => render('b'));
  hBtn.addEventListener('click', () => render('h'));

  side.append(tabsRow, list, footer);
  root.appendChild(side);
  requestAnimationFrame(() => render('b'));
  window.focus();
}

// ---------- Eventos ----------

scrim.addEventListener('pointerdown', () => {
  if (mode === 'menu' || mode === 'tabs' || mode === 'sidebar') close();
  else if (mode === 'dialog') {
    const box = root.querySelector('.dialog');
    close({ type: 'dialog', response: box ? box._cancelId : 0, checkboxChecked: false });
  }
});
root.addEventListener('pointerdown', (e) => { if (e.target === root) scrim.dispatchEvent(new Event('pointerdown')); });

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    if (mode === 'menu' && panels.length > 1) { closeFrom(panels.length - 1); return; }
    scrim.dispatchEvent(new Event('pointerdown'));
    return;
  }
  if (mode !== 'menu') return;
  const level = panels.length - 1;
  const p = panels[level];
  if (!p || !p.rows.length) return;
  if (e.key === 'ArrowDown') { e.preventDefault(); select(level, (p.sel + 1) % p.rows.length); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); select(level, (p.sel - 1 + p.rows.length) % p.rows.length); }
  else if (e.key === 'ArrowRight') { const en = p.rows[p.sel]; if (en && en.it.submenu) activate(en, false); }
  else if (e.key === 'ArrowLeft') { if (level > 0) closeFrom(level); }
  else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(p.rows[p.sel], false); }
});

api.on('overlay:show', (data) => {
  if (data.accent) document.documentElement.style.setProperty('--accent', data.accent);
  for (const fw of ['regular', 'semibold']) document.documentElement.classList.toggle(`fw-${fw}`, data.fontWeight === fw);
  if (data.kind === 'menu') showMenu(data);
  else if (data.kind === 'dialog') showDialog(data);
  else if (data.kind === 'tabs') showTabs(data);
  else if (data.kind === 'sidebar') showSidebar(data);
});
