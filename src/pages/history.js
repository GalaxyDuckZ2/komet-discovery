'use strict';

let query = '';
let offset = 0;
let total = 0;
let lastDay = '';

function dayLabel(time) {
  const d = new Date(time);
  const today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  const same = (a, b) => a.toDateString() === b.toDateString();
  if (same(d, today)) return 'Hoy';
  if (same(d, y)) return 'Ayer';
  const s = d.toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function row(e) {
  const r = el('div', 'row');
  r.appendChild(el('span', 'time', new Date(e.time).toLocaleTimeString('es-MX', { hour: 'numeric', minute: '2-digit' })));
  r.appendChild(favicon(e.favicon, e.url));
  const main = el('div', 'main');
  main.appendChild(el('span', 't', e.title || prettyUrl(e.url)));
  main.appendChild(el('span', 'u', prettyUrl(e.url)));
  main.title = e.url;
  main.addEventListener('click', (ev) => openLink(e.url, ev));
  main.addEventListener('auxclick', (ev) => { if (ev.button === 1) openLink(e.url, ev); });
  r.appendChild(main);
  const actions = el('div', 'actions');
  actions.appendChild(iconButton('close', 'Quitar del historial', async () => {
    await api.history.remove(e.url);
    r.remove();
  }));
  r.appendChild(actions);
  return r;
}

async function load(reset) {
  if (reset) { offset = 0; lastDay = ''; $('list').replaceChildren(); }
  const res = await api.history.search(query, offset);
  if (!res) return;
  total = res.total;
  const list = $('list');
  for (const e of res.items) {
    const day = dayLabel(e.time);
    if (day !== lastDay) { list.appendChild(el('div', 'group-title', day)); lastDay = day; }
    list.appendChild(row(e));
  }
  offset += res.items.length;
  if (!list.children.length) list.appendChild(el('div', 'empty', query ? 'No hay resultados.' : 'Tu historial está vacío.'));
  $('more').hidden = offset >= total;
}

let t = null;
$('q').addEventListener('input', () => {
  clearTimeout(t);
  t = setTimeout(() => { query = $('q').value; load(true); }, 150);
});
$('more').addEventListener('click', () => load(false));

let armed = false;
$('clear').addEventListener('click', async () => {
  const btn = $('clear');
  if (!armed) {
    armed = true;
    btn.textContent = '¿Seguro?';
    setTimeout(() => { armed = false; btn.textContent = 'Borrar'; }, 3500);
    return;
  }
  armed = false;
  btn.textContent = 'Borrar';
  await api.history.clear($('range').value);
  toast('Historial borrado');
  load(true);
});

api.onStore((kind) => { if (kind === 'history' && !query && document.hidden) load(true); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(true); });
load(true);
