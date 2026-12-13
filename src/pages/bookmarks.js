'use strict';

let items = [];
let query = '';
let editingId = null;

function editRow(b, isNew) {
  const r = el('div', 'row editing');
  r.appendChild(favicon(b.favicon, b.url));
  const f = el('div', 'edit-fields');
  const title = el('input');
  title.placeholder = 'Nombre';
  title.value = b.title || '';
  const url = el('input');
  url.placeholder = 'Dirección (https://…)';
  url.value = b.url || '';
  const folder = el('input');
  folder.placeholder = 'Carpeta (vacío = barra de favoritos)';
  folder.value = b.folder || '';
  f.append(title, url, folder);
  r.appendChild(f);

  const save = async () => {
    let u = url.value.trim();
    if (!u) { url.focus(); return; }
    if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
    try { new URL(u); } catch { url.focus(); return; }
    const data = { title: title.value.trim() || prettyUrl(u), url: u, folder: folder.value.trim() };
    if (isNew) {
      const res = await api.bookmarks.add(data);
      if (!res) { toast('Ese sitio ya está en tus favoritos'); return; }
    } else {
      await api.bookmarks.update(b.id, data);
    }
    editingId = null;
    refresh();
  };
  const actions = el('div', 'actions');
  actions.style.opacity = '1';
  actions.appendChild(iconButton('check', 'Guardar', save));
  actions.appendChild(iconButton('close', 'Cancelar', () => { editingId = null; render(); }));
  r.appendChild(actions);
  r.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') save();
    if (e.key === 'Escape') { editingId = null; render(); }
  });
  setTimeout(() => (isNew ? url : title).focus(), 0);
  return r;
}

function row(b, i, list) {
  if (editingId === b.id) return editRow(b, false);
  const r = el('div', 'row');
  r.appendChild(favicon(b.favicon, b.url));
  const main = el('div', 'main');
  main.appendChild(el('span', 't', b.title || prettyUrl(b.url)));
  main.appendChild(el('span', 'u', prettyUrl(b.url)));
  main.title = b.url;
  main.addEventListener('click', (e) => openLink(b.url, e));
  main.addEventListener('auxclick', (e) => { if (e.button === 1) openLink(b.url, e); });
  r.appendChild(main);
  const actions = el('div', 'actions');
  if (!query) {
    if (i > 0) actions.appendChild(iconButton('up', 'Subir', () => api.bookmarks.move(b.id, list[i - 1].id, false).then(refresh)));
    if (i < list.length - 1) actions.appendChild(iconButton('down', 'Bajar', () => api.bookmarks.move(b.id, list[i + 1].id, true).then(refresh)));
  }
  actions.appendChild(iconButton('edit', 'Editar', () => { editingId = b.id; render(); }));
  actions.appendChild(iconButton('close', 'Eliminar', async () => { await api.bookmarks.remove(b.id); refresh(); }));
  r.appendChild(actions);
  return r;
}

function render() {
  const box = $('list');
  box.replaceChildren();
  if (editingId === '__new') box.appendChild(editRow({}, true));
  const q = query.toLowerCase();
  const filtered = q ? items.filter((b) => (b.title || '').toLowerCase().includes(q) || b.url.toLowerCase().includes(q)) : items;
  const groups = new Map();
  for (const b of filtered) {
    const key = b.folder || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(b);
  }
  const keys = [...groups.keys()].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
  for (const k of keys) {
    box.appendChild(el('div', 'group-title', k || 'Barra de favoritos'));
    const list = groups.get(k);
    list.forEach((b, i) => box.appendChild(row(b, i, list)));
  }
  if (!filtered.length && editingId !== '__new') {
    box.appendChild(el('div', 'empty', query ? 'No hay resultados.' : 'Aún no tienes favoritos. Pulsa la estrella en la barra de dirección o el botón Agregar.'));
  }
}

async function refresh() {
  items = (await api.bookmarks.list()) || [];
  render();
}

$('q').addEventListener('input', () => { query = $('q').value.trim(); render(); });
$('add').addEventListener('click', () => { editingId = '__new'; render(); });

$('import').addEventListener('change', async () => {
  const browser = $('import').value;
  $('import').value = '';
  if (!browser) return;
  const res = await api.bookmarks.import(browser);
  if (!res || !res.ok) { toast((res && res.error) || 'No se pudo importar'); return; }
  toast(res.added ? `Se importaron ${res.added} favoritos` : 'No había favoritos nuevos para importar');
  refresh();
});

(async () => {
  const stats = await api.getStats();
  const sel = $('import');
  const list = (stats && stats.imports) || [];
  if (!list.length) {
    const o = el('option', null, 'No se encontraron otros navegadores');
    o.disabled = true;
    sel.appendChild(o);
  }
  for (const b of list) {
    const o = el('option', null, b.name);
    o.value = b.id;
    sel.appendChild(o);
  }
})();

api.onStore((kind) => { if (kind === 'bookmarks' && !editingId) refresh(); });
refresh();
