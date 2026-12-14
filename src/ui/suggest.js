'use strict';

const panel = document.getElementById('panel');

const icon = (name) => {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.appendChild(use);
  return svg;
};

const ICONS = { search: 'search', url: 'arrow', history: 'clock', bookmark: 'star' };

function prettyUrl(u) {
  try { const x = new URL(u); return x.hostname.replace(/^www\./, '') + (x.pathname === '/' ? '' : x.pathname); } catch { return u; }
}

window.komet.on('suggest:data', ({ items, selected, accent, fresh, fontWeight }) => {
  if (accent) document.documentElement.style.setProperty('--accent', accent);
  for (const fw of ['regular', 'semibold']) document.documentElement.classList.toggle(`fw-${fw}`, fontWeight === fw);
  if (fresh) { panel.classList.remove('pop'); void panel.offsetWidth; panel.classList.add('pop'); }
  panel.replaceChildren();
  (items || []).forEach((it, i) => {
    const row = document.createElement('div');
    row.className = `item kind-${it.kind}${i === selected ? ' sel' : ''}`;

    const ic = document.createElement('span');
    ic.className = 'ic';
    if (it.favicon && it.kind === 'history') {
      const img = document.createElement('img');
      img.src = it.favicon;
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => img.replaceWith(icon('clock')), { once: true });
      ic.appendChild(img);
    } else {
      ic.appendChild(icon(ICONS[it.kind] || 'globe'));
    }

    const text = document.createElement('span');
    text.className = 'text';
    const title = document.createElement('span');
    title.className = 'title';
    const detail = document.createElement('span');
    detail.className = 'detail';
    if (it.kind === 'search') { title.textContent = it.title; detail.textContent = `— ${it.detail}`; }
    else if (it.kind === 'url') { title.textContent = prettyUrl(it.url); detail.textContent = '— Ir al sitio'; }
    else { title.textContent = it.title || prettyUrl(it.url); detail.textContent = `— ${prettyUrl(it.url)}`; }
    text.append(title, detail);

    row.append(ic, text);
    // mousedown (no click) para ganarle al blur de la barra de dirección
    row.addEventListener('mousedown', (e) => { e.preventDefault(); window.komet.cmd('suggest-pick', { index: i }); });
    panel.appendChild(row);
  });
});
