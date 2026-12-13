'use strict';

let items = [];
let query = '';

function size(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
}

const STATE_TEXT = {
  completed: (d) => `${size(d.total || d.received)} · ${prettyUrl(d.url)}`,
  progressing: (d) => (d.total ? `${size(d.received)} de ${size(d.total)}` : `${size(d.received)} descargados`),
  paused: (d) => `En pausa · ${size(d.received)}${d.total ? ` de ${size(d.total)}` : ''}`,
  cancelled: () => 'Cancelada',
  interrupted: () => 'Falló o se interrumpió',
};

function row(d) {
  const r = el('div', `row state-${d.state}`);
  const ic = el('span', 'fav');
  ic.appendChild(svg('file'));
  r.appendChild(ic);

  const main = el('div', 'main');
  main.appendChild(el('span', 't', d.filename || prettyUrl(d.url)));
  main.appendChild(el('span', 'u', (STATE_TEXT[d.state] || STATE_TEXT.interrupted)(d)));
  if (d.state === 'progressing' || d.state === 'paused') {
    const bar = el('div', 'bar');
    const fill = el('i');
    fill.style.width = d.total ? `${Math.round((d.received / d.total) * 100)}%` : '30%';
    bar.appendChild(fill);
    main.appendChild(bar);
  }
  if (d.state === 'completed') main.addEventListener('click', () => api.downloads.action(d.id, 'open'));
  main.title = d.path || d.url;
  r.appendChild(main);

  const actions = el('div', 'actions');
  actions.style.opacity = '1';
  const act = (name, title, action) => actions.appendChild(iconButton(name, title, () => api.downloads.action(d.id, action).then(refresh)));
  if (d.state === 'progressing') { act('pause', 'Pausar', 'pause'); act('close', 'Cancelar', 'cancel'); }
  else if (d.state === 'paused') { act('play', 'Reanudar', 'resume'); act('close', 'Cancelar', 'cancel'); }
  else {
    if (d.state === 'completed') act('folder', 'Mostrar en carpeta', 'show');
    else act('retry', 'Reintentar', 'retry');
    act('close', 'Quitar de la lista', 'remove');
  }
  r.appendChild(actions);
  return r;
}

function render() {
  const box = $('list');
  box.replaceChildren();
  const q = query.toLowerCase();
  const list = q ? items.filter((d) => (d.filename || '').toLowerCase().includes(q) || d.url.toLowerCase().includes(q)) : items;
  let lastDay = '';
  for (const d of list) {
    const day = new Date(d.time).toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' });
    if (day !== lastDay) { box.appendChild(el('div', 'group-title', day)); lastDay = day; }
    box.appendChild(row(d));
  }
  if (!list.length) box.appendChild(el('div', 'empty', query ? 'No hay resultados.' : 'Aún no has descargado nada.'));
}

async function refresh() {
  items = (await api.downloads.list()) || [];
  render();
}

$('q').addEventListener('input', () => { query = $('q').value.trim(); render(); });
$('clear').addEventListener('click', async () => { await api.downloads.clear(); refresh(); });
$('folder').addEventListener('click', async () => {
  const done = items.find((d) => d.state === 'completed' && d.path);
  if (done) api.downloads.action(done.id, 'show');
  else toast('Todavía no hay descargas completadas');
});

api.onStore((kind) => { if (kind === 'downloads') refresh(); });
refresh();
