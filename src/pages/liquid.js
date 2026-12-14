'use strict';

/*
 * Liquid glass: refracción real tipo lente.
 * Para cada elemento con [data-liquid] genera un mapa de desplazamiento con
 * la forma del elemento (rectángulo redondeado): cerca del borde la luz se
 * dobla hacia dentro, como en un cristal grueso. Se aplica con
 * backdrop-filter: url(#filtro), así que el fondo se ve refractado.
 *
 * Rendimiento:
 *  - Un mapa por tamaño (se reutiliza entre elementos iguales).
 *  - Se recalcula solo al cambiar de tamaño, nunca por cuadro.
 *  - Nivel de efectos "equilibrado" o "mínimo" lo desactiva.
 */

(() => {
  const NS = 'http://www.w3.org/2000/svg';
  const supported = typeof CSS !== 'undefined' && CSS.supports('backdrop-filter', 'url(#a)');
  const maps = new Map();
  let defs = null;
  let counter = 0;
  let enabled = true;

  function ensureDefs() {
    if (defs) return defs;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.position = 'absolute';
    defs = document.createElementNS(NS, 'defs');
    svg.appendChild(defs);
    document.body.appendChild(svg);
    return defs;
  }

  // Distancia con signo a un rectángulo redondeado (negativa dentro).
  function sdRoundRect(px, py, w, h, r) {
    const qx = Math.abs(px - w / 2) - (w / 2 - r);
    const qy = Math.abs(py - h / 2) - (h / 2 - r);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  }

  function buildMap(w, h, r, band) {
    const key = `${w}x${h}x${r}x${band}`;
    if (maps.has(key)) return maps.get(key);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(w, h);
    const d = img.data;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const cx = x + 0.5;
        const cy = y + 0.5;
        const dist = -sdRoundRect(cx, cy, w, h, r); // positiva dentro
        let t = 1 - dist / band;
        t = t <= 0 ? 0 : t >= 1 ? 1 : t;
        t = t * t * (3 - 2 * t); // suavizado
        let nx = sdRoundRect(cx + 1, cy, w, h, r) - sdRoundRect(cx - 1, cy, w, h, r);
        let ny = sdRoundRect(cx, cy + 1, w, h, r) - sdRoundRect(cx, cy - 1, w, h, r);
        const len = Math.hypot(nx, ny) || 1;
        nx /= len;
        ny /= len;
        const k = (y * w + x) * 4;
        d[k] = 128 + nx * t * 127;
        d[k + 1] = 128 + ny * t * 127;
        d[k + 2] = 128;
        d[k + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const url = c.toDataURL();
    maps.set(key, url);
    return url;
  }

  function apply(el) {
    if (!supported || !enabled) { el.style.backdropFilter = ''; return; }
    const w = Math.round(el.offsetWidth);
    const h = Math.round(el.offsetHeight);
    if (!w || !h) return;
    const cs = getComputedStyle(el);
    const r = Math.min(parseFloat(cs.borderTopLeftRadius) || 0, h / 2, w / 2);
    const band = Math.min(Number(el.dataset.liquidBand) || 18, h / 2);
    const scale = Number(el.dataset.liquid) || 36;
    const blur = el.dataset.liquidBlur || '14px';

    let id = el.dataset.liquidId;
    if (!id) {
      counter += 1;
      id = `komet-liquid-${counter}`;
      el.dataset.liquidId = id;
    }
    let filter = document.getElementById(id);
    if (!filter) {
      filter = document.createElementNS(NS, 'filter');
      filter.id = id;
      filter.setAttribute('filterUnits', 'userSpaceOnUse');
      filter.setAttribute('primitiveUnits', 'userSpaceOnUse');
      filter.setAttribute('color-interpolation-filters', 'sRGB');
      const image = document.createElementNS(NS, 'feImage');
      image.setAttribute('result', 'map');
      image.setAttribute('preserveAspectRatio', 'none');
      const disp = document.createElementNS(NS, 'feDisplacementMap');
      disp.setAttribute('in', 'SourceGraphic');
      disp.setAttribute('in2', 'map');
      disp.setAttribute('xChannelSelector', 'R');
      disp.setAttribute('yChannelSelector', 'G');
      filter.append(image, disp);
      ensureDefs().appendChild(filter);
    }
    for (const node of [filter]) {
      node.setAttribute('x', '0');
      node.setAttribute('y', '0');
      node.setAttribute('width', String(w));
      node.setAttribute('height', String(h));
    }
    const image = filter.querySelector('feImage');
    image.setAttribute('x', '0');
    image.setAttribute('y', '0');
    image.setAttribute('width', String(w));
    image.setAttribute('height', String(h));
    image.setAttribute('href', buildMap(w, h, Math.round(r), Math.round(band)));
    filter.querySelector('feDisplacementMap').setAttribute('scale', String(scale));
    el.style.backdropFilter = `url(#${id}) blur(${blur}) saturate(1.9) brightness(1.04)`;
  }

  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver((entries) => {
    for (const e of entries) apply(e.target);
  }) : null;

  function scan(root = document) {
    root.querySelectorAll('[data-liquid]').forEach((el) => {
      if (!el.__liquid) { el.__liquid = true; if (ro) ro.observe(el); }
      apply(el);
    });
  }

  window.KometLiquid = {
    scan,
    setEnabled(v) {
      enabled = !!v;
      document.querySelectorAll('[data-liquid]').forEach(apply);
    },
    supported,
  };
})();

// Luz que sigue al puntero sobre el vidrio (un listener, máx. una vez por cuadro).
(() => {
  let lit = null;
  let frame = 0;
  let x = 0;
  let y = 0;
  document.addEventListener('pointermove', (e) => {
    x = e.clientX;
    y = e.clientY;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (document.body.classList.contains('fx-min') || document.body.classList.contains('fx-balanced')) return;
      const t = document.elementFromPoint(x, y);
      const g = t && t.closest('.glass');
      if (g !== lit) {
        if (lit) lit.classList.remove('lit');
        lit = g;
        if (g) g.classList.add('lit');
      }
      if (g) {
        const r = g.getBoundingClientRect();
        g.style.setProperty('--mx', `${x - r.left}px`);
        g.style.setProperty('--my', `${y - r.top}px`);
      }
    });
  }, { passive: true });
})();

// Nivel de efectos: "max" (refracción + luz), "balanced" (vidrio sin refracción), "min".
window.KometApplyFont = (weight) => {
  for (const fw of ['regular', 'semibold']) document.documentElement.classList.toggle(`fw-${fw}`, weight === fw);
};

window.KometApplyEffects = (level) => {
  const l = level || 'max';
  for (const c of ['fx-max', 'fx-balanced', 'fx-min']) document.body.classList.toggle(c, c === `fx-${l}`);
  if (window.KometLiquid) window.KometLiquid.setEnabled(l === 'max');
};
