'use strict';

const params = new URLSearchParams(location.search);
const code = Number(params.get('code') || 0);
const desc = params.get('desc') || '';
const url = params.get('url') || '';

const MESSAGES = [
  [(c) => c === -106, 'Sin conexión a internet', 'Revisa tu Wi-Fi o cable de red y vuelve a intentarlo.'],
  [(c) => c === -105 || c === -137, 'No se encontró el sitio', 'Revisa que la dirección esté bien escrita.'],
  [(c) => c === -20, 'Komet Shields bloqueó esta página', 'La dirección está en las listas de anuncios, rastreo o sitios peligrosos.'],
  [(c) => c === -102, 'El sitio rechazó la conexión', 'Puede que el servidor esté caído o que la dirección sea incorrecta.'],
  [(c) => c === -118 || c === -7, 'El sitio tardó demasiado', 'El servidor no respondió a tiempo. Inténtalo de nuevo.'],
  [(c) => c <= -200 && c > -300, 'La conexión no es segura', 'El certificado de este sitio no es válido. Komet no abrió la página para protegerte.'],
  [() => true, 'No se pudo abrir esta página', 'Ocurrió un error al cargar el sitio.'],
];

const [, title, message] = MESSAGES.find(([test]) => test(code));
document.title = title;
document.getElementById('title').textContent = title;
document.getElementById('message').textContent = message;
document.getElementById('url').textContent = url;
document.getElementById('code').textContent = desc ? `${desc} (${code})` : '';

const retry = document.getElementById('retry');
if (!url || code === -20) retry.hidden = true;
retry.addEventListener('click', () => {
  if (window.kometInternal) window.kometInternal.navigate(url);
});

const api = window.kometInternal;
if (api) {
  api.getSettings().then((s) => {
    if (s) document.documentElement.style.setProperty('--accent', s.accent);
  });
}
