'use strict';

/*
 * Pruebas de extremo a extremo de Komet Discovery.
 *
 * Abre el navegador compilado (o el código fuente con Electron), lo usa como
 * una persona —escribe en la barra, abre pestañas, menús, favoritos…—, toma
 * capturas de pantalla y escribe un reporte en test-results/.
 *
 * Uso:
 *   node tests/e2e.js                      (usa Electron de node_modules)
 *   KOMET_EXE="dist/win-unpacked/Komet Discovery.exe" node tests/e2e.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { _electron: electron } = require('playwright-core');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'test-results');
const SHOTS = path.join(OUT, 'capturas');
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
const metrics = {};
let app;
let ui;
let shotIndex = 0;
const t0 = Date.now();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

async function main(fn, arg) {
  return app.evaluate(fn, arg);
}

// Espera a que una condición evaluada en el proceso principal sea verdadera.
async function waitMain(fn, arg, { timeout = 20000, label = 'condición' } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await main(fn, arg);
      if (last) return last;
    } catch (err) {
      last = err.message;
    }
    await sleep(250);
  }
  throw new Error(`Tiempo agotado esperando ${label} (último valor: ${JSON.stringify(last)})`);
}

// Ejecuta JavaScript dentro de la pestaña activa de la primera ventana.
async function inTab(code) {
  return main(async (_e, c) => {
    const w = [...global.__komet.windows][0];
    const wc = w && w.activeWc();
    if (!wc) throw new Error('sin pestaña activa');
    return wc.executeJavaScript(c, true);
  }, code);
}

const state = () => main(() => {
  const w = [...global.__komet.windows][0];
  if (!w) return null;
  const t = w.activeTab;
  const wc = w.activeWc();
  return {
    windows: global.__komet.windows.size,
    tabs: w.tabs.length,
    url: wc ? wc.getURL() : t && t.url,
    title: wc ? wc.getTitle() : '',
    loading: !!(t && t.loading),
    blocked: t ? t.blocked : 0,
    overlay: w.overlayVisible,
    overlayKind: w.overlayKind,
  };
});

// Captura de pantalla completa del escritorio (lo que vería una persona).
async function screenshot(name) {
  shotIndex += 1;
  const file = path.join(SHOTS, `${String(shotIndex).padStart(2, '0')}-${name}.png`);
  await sleep(500); // deja terminar animaciones
  if (process.platform === 'win32') {
    const ps = `
      Add-Type -AssemblyName System.Windows.Forms, System.Drawing;
      $b = [System.Windows.Forms.SystemInformation]::VirtualScreen;
      $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height;
      $g = [System.Drawing.Graphics]::FromImage($bmp);
      $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size);
      $bmp.Save('${file.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png);
      $g.Dispose(); $bmp.Dispose();`;
    try {
      execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'pipe', timeout: 30000 });
      return file;
    } catch (err) {
      log('captura de escritorio falló, uso la de Electron:', err.message.split('\n')[0]);
    }
  }
  // Alternativa: barra + pestaña activa capturadas por Electron.
  const png = await main(async () => {
    const w = [...global.__komet.windows][0];
    const wc = w.activeWc() || w.win.webContents;
    const img = await wc.capturePage();
    return img.toPNG().toString('base64');
  });
  fs.writeFileSync(file, Buffer.from(png, 'base64'));
  return file;
}

async function test(name, fn) {
  const start = Date.now();
  log(`▶ ${name}`);
  try {
    const detail = await fn();
    results.push({ name, ok: true, ms: Date.now() - start, detail: detail || '' });
    log(`  ✔ ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    results.push({ name, ok: false, ms: Date.now() - start, detail: String((err && err.message) || err).slice(0, 400) });
    log(`  ✘ ${name}: ${err && err.message}`);
    try { await screenshot(`fallo-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`); } catch { /* nada */ }
  }
}

async function typeInAddress(text) {
  await ui.click('#address');
  await sleep(250);
  await ui.keyboard.press('Control+A');
  await ui.keyboard.type(text, { delay: 20 });
  await ui.keyboard.press('Enter');
}

async function waitLoaded(matchUrl, timeout = 30000) {
  return waitMain((_e, m) => {
    const w = [...global.__komet.windows][0];
    const t = w && w.activeTab;
    const wc = w && w.activeWc();
    return !!(t && wc && !t.loading && wc.getURL().includes(m));
  }, matchUrl, { timeout, label: `carga de ${matchUrl}` });
}

// ---------------------------------------------------------------------------
// Pruebas
// ---------------------------------------------------------------------------

async function run() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'komet-test-'));
  const env = { ...process.env, KOMET_TEST: '1', KOMET_USER_DATA: userData };
  const exe = process.env.KOMET_EXE;

  await test('Arranque del navegador', async () => {
    const launchStart = Date.now();
    app = exe
      ? await electron.launch({ executablePath: path.resolve(ROOT, exe), env, timeout: 90000 })
      : await electron.launch({ args: [ROOT], env, timeout: 90000 });
    app.process().stderr.on('data', (d) => fs.appendFileSync(path.join(OUT, 'stderr.log'), d));
    app.process().stdout.on('data', (d) => fs.appendFileSync(path.join(OUT, 'stdout.log'), d));
    // La barra es la página ui/index.html; las pestañas también son páginas, así que la buscamos por URL.
    const end = Date.now() + 45000;
    while (!ui && Date.now() < end) {
      ui = app.windows().find((p) => /\/ui\/index\.html/.test(p.url()));
      if (!ui) await sleep(200);
    }
    if (!ui) throw new Error(`no apareció la barra; páginas: ${app.windows().map((p) => p.url()).join(', ')}`);
    await ui.waitForSelector('#address', { timeout: 30000 });
    await waitMain(() => {
      const w = [...global.__komet.windows][0];
      return !!(w && w.tabs.length && w.activeWc());
    }, null, { timeout: 60000, label: 'primera pestaña' });
    metrics.startupMs = Date.now() - launchStart;
    await main(() => { const w = [...global.__komet.windows][0]; w.win.maximize(); w.win.focus(); });
    await sleep(1200);
    await screenshot('nueva-pestana');
    return `${metrics.startupMs} ms hasta la primera pestaña`;
  });

  if (!app) return;

  await test('Komet Shields compila las listas', async () => {
    const st = await waitMain(() => {
      const s = global.__komet.adblock.status();
      return s.ready && !s.updating ? s : null;
    }, null, { timeout: 120000, label: 'Shields listo' });
    metrics.shields = st;
    if (st.source === 'listas' && st.lists < Math.ceil(st.total / 2)) throw new Error(`solo ${st.lists}/${st.total} listas`);
    return `fuente: ${st.source}${st.total ? `, ${st.lists}/${st.total} listas` : ''}`;
  });

  await test('Página nueva pestaña (komet://newtab)', async () => {
    const s = await state();
    if (!String(s.url).startsWith('komet://newtab')) throw new Error(`url inesperada ${s.url}`);
    const clock = await inTab("document.getElementById('clock') && document.getElementById('clock').textContent");
    if (!clock) throw new Error('el reloj no se dibujó');
    return `reloj: ${clock}`;
  });

  await test('Navegar escribiendo en la barra', async () => {
    await typeInAddress('example.com');
    await waitLoaded('example.com');
    const s = await state();
    if (!/Example Domain/i.test(s.title)) throw new Error(`título: ${s.title}`);
    await screenshot('example-com');
    return s.url;
  });

  await test('La página ocupa todo al restaurar y maximizar', async () => {
    const check = async (label) => {
      await sleep(900);
      const info = await main(() => {
        const w = [...global.__komet.windows][0];
        const t = w.activeTab;
        const [cw, ch] = w.win.getContentSize();
        return { cw, ch, b: t.view.getBounds() };
      });
      const inner = await inTab('[window.innerWidth, window.innerHeight]');
      const okFill = info.b.width >= info.cw - 40 && info.b.height >= info.ch - 200;
      const okViewport = Math.abs(inner[0] - info.b.width) <= 2 && Math.abs(inner[1] - info.b.height) <= 2;
      if (!okFill || !okViewport) {
        throw new Error(`${label}: ventana ${info.cw}×${info.ch}, vista ${info.b.width}×${info.b.height}, página ${inner[0]}×${inner[1]}`);
      }
      return `${label} ${inner[0]}×${inner[1]}`;
    };
    await main(() => [...global.__komet.windows][0].win.unmaximize());
    const a = await check('restaurada');
    await main(() => [...global.__komet.windows][0].win.setSize(1100, 760));
    const b2 = await check('redimensionada');
    await main(() => [...global.__komet.windows][0].win.maximize());
    const c = await check('maximizada');
    return `${a}, ${b2}, ${c}`;
  });

  await test('Pantalla completa de videos: en la ventana y todo el monitor', async () => {
    const w0 = () => [...global.__komet.windows][0];
    void w0;
    const info = () => main(() => {
      const w = [...global.__komet.windows][0];
      const [cw, ch] = w.win.getContentSize();
      return { html: w.htmlFullscreen, win: w.win.isFullScreen(), cw, ch, b: w.activeTab.view.getBounds() };
    });
    const enter = () => inTab("document.documentElement.requestFullscreen().then(() => 'ok').catch((e) => e.message)");
    const exit = () => inTab("document.fullscreenElement ? document.exitFullscreen().then(() => 'ok') : 'nada'");
    const setMode = (m) => main((_e, mode) => [...global.__komet.windows][0].hooks.applyPatch({ videoFullscreen: mode }), m);

    // 1) Dentro de la ventana
    await setMode('window');
    const r1 = await enter();
    if (r1 !== 'ok') throw new Error(`la página no pudo entrar en pantalla completa: ${r1}`);
    await sleep(1200);
    let i = await info();
    if (!i.html || i.win) throw new Error(`modo ventana: html=${i.html}, ventana completa=${i.win}`);
    if (i.b.y > 20 || i.b.width < i.cw - 40) throw new Error(`modo ventana: la vista no llena la ventana (${JSON.stringify(i.b)} en ${i.cw}×${i.ch})`);
    await screenshot('video-pantalla-completa-en-ventana');
    // F11 lo pasa a todo el monitor sin salir del video
    await main(() => [...global.__komet.windows][0].toggleFullscreen());
    await sleep(1500);
    i = await info();
    if (!i.win || !i.html) throw new Error(`F11 en modo ventana: ventana completa=${i.win}, html=${i.html}`);
    await exit();
    await sleep(1500);
    i = await info();
    if (i.html || i.win) throw new Error(`al salir: html=${i.html}, ventana completa=${i.win}`);
    if (i.b.y < 52) throw new Error(`al salir la barra no volvió (${JSON.stringify(i.b)})`);

    // 2) Todo el monitor
    await setMode('screen');
    await enter();
    await sleep(1500);
    i = await info();
    if (!i.html || !i.win) throw new Error(`modo monitor: html=${i.html}, ventana completa=${i.win}`);
    await exit();
    await sleep(1500);
    i = await info();
    if (i.html || i.win) throw new Error(`al salir del modo monitor: html=${i.html}, ventana completa=${i.win}`);
    await setMode('window');
    return 'en la ventana ✓, F11 desde el video ✓, todo el monitor ✓, salir restaura la barra ✓';
  });

  await test('Bloqueo real de una petición de anuncios', async () => {
    const res = await inTab(`fetch('https://securepubads.g.doubleclick.net/tag/js/gpt.js', { mode: 'no-cors' })
      .then(() => 'cargó').catch((e) => 'bloqueado: ' + e.message)`);
    if (!String(res).startsWith('bloqueado')) throw new Error(`la petición de anuncios ${res}`);
    const ok = await inTab(`fetch('https://example.com/', { mode: 'no-cors' }).then(() => 'ok').catch((e) => 'error ' + e.message)`);
    if (ok !== 'ok') throw new Error(`una petición normal falló: ${ok}`);
    return 'doubleclick.net bloqueado, example.com permitido';
  });

  await test('Sugerencias de la barra de dirección', async () => {
    await ui.click('#address');
    await sleep(200);
    await ui.keyboard.press('Control+A');
    await ui.keyboard.type('exam', { delay: 60 });
    await sleep(800);
    const vis = await main(() => [...global.__komet.windows][0].suggestVisible);
    const items = await main(() => ([...global.__komet.windows][0].suggestItems || []).map((i) => i.kind));
    await screenshot('sugerencias');
    await ui.keyboard.press('Escape');
    await ui.keyboard.press('Escape');
    if (!vis) throw new Error('el desplegable no apareció');
    if (!items.includes('history')) throw new Error(`no sugirió el historial: ${items}`);
    return items.join(', ');
  });

  await test('YouTube carga con la capa anti-anuncios', async () => {
    // Guardamos los errores de la consola de la pestaña para diagnosticar scriptlets.
    await main(() => {
      const wc = [...global.__komet.windows][0].activeWc();
      global.__kometConsole = [];
      wc.on('console-message', (...args) => {
        const e = args[0] && typeof args[0] === 'object' && 'message' in args[0] ? args[0] : null;
        const level = e ? e.level : args[1];
        const message = e ? e.message : args[2];
        const source = e ? e.sourceId : args[4];
        const lvl = String(level);
        if (/error|warning|2|3/.test(lvl) && global.__kometConsole.length < 60) global.__kometConsole.push(`[${lvl}] ${String(message).slice(0, 220)} (${String(source || '').slice(0, 60)})`);
      });
    });
    await typeInAddress('youtube.com');
    await waitLoaded('youtube.com', 45000);
    await sleep(4000);
    const css = await inTab("!!document.getElementById('komet-shields-yt')");
    const quality = await inTab('!!window.__kometMaxQuality');
    const s = await state();
    const inj = await main(() => global.__komet.injectionStats());
    metrics.injections = inj;
    await screenshot('youtube');
    if (!css) throw new Error('no se inyectó la capa de YouTube');
    return `título "${s.title}", ${s.blocked} bloqueos; scriptlets aplicados ${inj.scriptletRuns}, repeticiones evitadas ${inj.scriptletDupes}; estilos ${inj.cssRuns}, repetidos evitados ${inj.cssDupes}`;
  });

  await test('YouTube: video sin anuncios y calidad', async () => {
    // Big Buck Bunny (Blender Foundation), video público de larga duración
    await typeInAddress('https://www.youtube.com/watch?v=aqz-KE-bpKQ');
    await waitLoaded('watch?v=aqz-KE-bpKQ', 45000);
    await sleep(3000);
    await inTab("(() => { const v = document.querySelector('video'); if (v) { v.muted = true; v.play().catch(() => {}); } })()");
    let adSeen = false;
    let quality = '';
    let playing = false;
    for (let i = 0; i < 24; i++) {
      const info = await inTab(`(() => {
        const p = document.getElementById('movie_player');
        const v = document.querySelector('video');
        return {
          ad: !!(p && (p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting'))),
          q: p && p.getPlaybackQuality ? p.getPlaybackQuality() : '',
          t: v ? v.currentTime : 0,
          h: v ? v.videoHeight : 0,
        };
      })()`);
      if (info.ad) adSeen = true;
      quality = `${info.q || '?'} (${info.h}p)`;
      if (info.t > 2) playing = true;
      if (playing && i > 8) break;
      await sleep(500);
    }
    const pr = await inTab(`(() => {
      const r = window.ytInitialPlayerResponse;
      return r ? { placements: Array.isArray(r.adPlacements) ? r.adPlacements.length : 0, playerAds: Array.isArray(r.playerAds) ? r.playerAds.length : 0 } : null;
    })()`);
    const diag = await inTab(`(() => {
      const r = window.ytInitialPlayerResponse;
      const ps = r && r.playabilityStatus;
      const err = document.querySelector('.ytp-error, yt-playability-error-supported-renderers, #error-screen');
      return {
        status: ps ? ps.status : null,
        reason: ps ? (ps.reason || (ps.errorScreen && JSON.stringify(ps.errorScreen).slice(0, 160)) || '') : '',
        errorText: err ? err.innerText.slice(0, 200) : '',
        hasVideo: !!document.querySelector('video'),
        src: (document.querySelector('video') || {}).src ? 'blob' : 'none',
      };
    })()`);
    metrics.youtube = { adSeen, quality, playing, playerResponse: pr, diag };
    await screenshot('youtube-video');
    if (adSeen) throw new Error(`se mostró un anuncio (calidad ${quality})`);
    const botWall = /bot|sign in|inicia sesi|LOGIN_REQUIRED/i.test(`${diag.status} ${diag.reason} ${diag.errorText}`);
    if (!playing && botWall) {
      return `⚠️ YouTube bloqueó al servidor de GitHub ("confirma que no eres un bot"): ${diag.status} — no es un fallo de Komet; no se pudo comprobar la reproducción aquí`;
    }
    if (!playing) throw new Error(`el video no avanzó (calidad ${quality}); diagnóstico: ${JSON.stringify(diag)}`);
    return `sin anuncios, reproduciendo en ${quality}${pr ? `, anuncios en la respuesta: ${pr.placements + pr.playerAds}` : ''}`;
  });

  await test('Favoritos con la estrella', async () => {
    await typeInAddress('example.com');
    await waitLoaded('example.com');
    await ui.click('#star');
    await sleep(600);
    const ok = await main(() => global.__komet.store.isBookmarked('https://example.com/'));
    await screenshot('favorito-agregado');
    if (!ok) throw new Error('no se guardó');
    const chip = await ui.locator('.bm-chip', { hasText: 'Example' }).count();
    if (!chip) throw new Error('no apareció en la barra de favoritos');
    return 'guardado y visible en la barra';
  });

  await test('Historial registra visitas', async () => {
    const h = await main(() => global.__komet.store.searchHistory('', 0, 50).items.map((e) => e.url));
    if (!h.some((u) => u.includes('example.com'))) throw new Error(`historial: ${h.join(', ')}`);
    return `${h.length} entradas`;
  });

  await test('Pestañas: abrir, cambiar y cerrar', async () => {
    await ui.click('#newtab');
    await sleep(400);
    await typeInAddress('wikipedia.org');
    await waitLoaded('wikipedia.org', 30000);
    let s = await state();
    if (s.tabs !== 2) throw new Error(`hay ${s.tabs} pestañas`);
    await ui.locator('.tab').first().click();
    await sleep(700);
    s = await state();
    if (!s.url.includes('example.com')) throw new Error(`cambio de pestaña falló: ${s.url}`);
    await screenshot('dos-pestanas');
    return 'ok';
  });

  await test('Vista de todas las pestañas', async () => {
    await ui.click('#overview');
    await waitMain(() => [...global.__komet.windows][0].overlayKind === 'tabs', null, { label: 'vista de pestañas' });
    await sleep(900);
    await screenshot('todas-las-pestanas');
    await main(() => [...global.__komet.windows][0].onOverlayResult({ type: 'dismiss' }));
    await sleep(400);
    return 'abre y cierra';
  });

  await test('Menú principal de vidrio', async () => {
    await ui.click('#menu');
    await waitMain(() => [...global.__komet.windows][0].overlayKind === 'menu', null, { label: 'menú' });
    await sleep(700);
    await screenshot('menu-principal');
    await main(() => [...global.__komet.windows][0].onOverlayResult({ type: 'dismiss' }));
    await sleep(400);
    return 'ok';
  });

  await test('Menú de Shields', async () => {
    await ui.click('#shield');
    await waitMain(() => [...global.__komet.windows][0].overlayKind === 'menu', null, { label: 'menú Shields' });
    await sleep(700);
    await screenshot('menu-shields');
    await main(() => [...global.__komet.windows][0].onOverlayResult({ type: 'dismiss' }));
    await sleep(400);
    return 'ok';
  });

  await test('Barra lateral', async () => {
    await ui.click('#sidebar-btn');
    await waitMain(() => [...global.__komet.windows][0].overlayKind === 'sidebar', null, { label: 'barra lateral' });
    await sleep(800);
    await screenshot('barra-lateral');
    await main(() => [...global.__komet.windows][0].onOverlayResult({ type: 'dismiss' }));
    await sleep(400);
    return 'ok';
  });

  await test('Configuración (komet://settings)', async () => {
    await main(() => [...global.__komet.windows][0].openInternal('settings'));
    await waitLoaded('komet://settings');
    await sleep(1200);
    const title = await inTab('document.title');
    await screenshot('configuracion');
    if (title !== 'Configuración') throw new Error(`título ${title}`);
    return 'ok';
  });

  await test('Historial, favoritos y descargas (páginas)', async () => {
    for (const page of ['history', 'bookmarks', 'downloads']) {
      await main((_e, p) => [...global.__komet.windows][0].openInternal(p), page);
      await waitLoaded(`komet://${page}`);
      await sleep(600);
      const rows = await inTab("document.querySelectorAll('.row, .empty').length");
      if (!rows) throw new Error(`komet://${page} no mostró contenido`);
    }
    await screenshot('pagina-historial-favoritos-descargas');
    return 'las 3 páginas cargan';
  });

  await test('Descarga de un archivo', async () => {
    await main(() => global.__komet.session().downloadURL('https://codeload.github.com/github/gitignore/zip/refs/heads/main'));
    const d = await waitMain(() => {
      const list = global.__komet.store.listDownloads();
      return list.length && list[0].state !== 'progressing' && list[0].state !== 'paused' ? list[0] : null;
    }, null, { timeout: 60000, label: 'descarga' });
    if (d.state !== 'completed') throw new Error(`estado ${d.state}`);
    return `${d.filename} (${Math.round(d.received / 1024)} KB)`;
  });

  await test('Ventana privada', async () => {
    await ui.click('#address');
    await ui.keyboard.press('Escape');
    await ui.keyboard.press('Control+Shift+N');
    let viaShortcut = true;
    try {
      await waitMain(() => global.__komet.windows.size === 2, null, { timeout: 6000, label: 'ventana privada' });
    } catch {
      viaShortcut = false; // el atajo no llegó; abrimos la ventana directamente para seguir probando
      await main(() => [...global.__komet.windows][0].hooks.openWindow({ isPrivate: true, lazy: false }));
      await waitMain(() => global.__komet.windows.size === 2, null, { label: 'ventana privada' });
    }
    const info = await main(() => {
      const w = [...global.__komet.windows][1];
      return { isPrivate: w.isPrivate, persistent: w.ses.isPersistent() };
    });
    await sleep(1500);
    await screenshot('ventana-privada');
    await main(() => [...global.__komet.windows][1].win.close());
    await waitMain(() => global.__komet.windows.size === 1, null, { label: 'cerrar privada' });
    if (!info.isPrivate || info.persistent) throw new Error(JSON.stringify(info));
    if (!viaShortcut) throw new Error('la ventana privada funciona, pero el atajo Ctrl+Shift+N no respondió');
    return 'abre con Ctrl+Shift+N, sesión en memoria';
  });

  await test('Memoria y procesos', async () => {
    const m = await main(({ app: a }) => a.getAppMetrics().map((p) => ({ type: p.type, kb: p.memory.workingSetSize, priv: p.memory.privateBytes || 0 })));
    const total = m.reduce((acc, p) => acc + p.kb, 0);
    const priv = m.reduce((acc, p) => acc + p.priv, 0);
    const byType = {};
    for (const p of m) byType[p.type] = (byType[p.type] || 0) + p.kb;
    metrics.memoryMB = Math.round(total / 1024);
    metrics.privateMB = Math.round(priv / 1024);
    metrics.processes = m.length;
    metrics.memoryByType = Object.fromEntries(Object.entries(byType).map(([k, v]) => [k, Math.round(v / 1024)]));
    const s = await state();
    metrics.tabs = s.tabs;
    return `${metrics.memoryMB} MB (privada ${metrics.privateMB} MB) en ${m.length} procesos con ${s.tabs} pestañas — ${Object.entries(metrics.memoryByType).map(([k, v]) => `${k} ${v} MB`).join(', ')}`;
  });

  await test('Sin errores graves en el proceso principal', async () => {
    const file = path.join(OUT, 'stderr.log');
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const lines = text.split(/\r?\n/);
    const bad = lines.filter((l) => /Uncaught|TypeError|ReferenceError|UnhandledPromiseRejection|\[komet\] promesa rechazada/.test(l));
    const scriptlets = await main(() => global.__komet.scriptletFailures());
    if (bad.length) {
      const i = lines.indexOf(bad[0]);
      console.log('--- stderr alrededor del primer error ---\n' + lines.slice(Math.max(0, i - 2), i + 12).join('\n'));
      throw new Error(bad.slice(0, 3).join(' | '));
    }
    const log = await main(() => global.__komet.scriptletLog());
    const byHost = {};
    for (const e of log) byHost[e.host || '?'] = (byHost[e.host || '?'] || 0) + 1;
    metrics.scriptletFailures = { total: scriptlets, byHost, sample: log.slice(0, 5) };
    if (log.length) console.log('--- scriptlets fallidos ---\n' + log.slice(0, 3).map((e) => `${e.host}: ${e.error} :: ${e.code}`).join('\n'));
    const cons = await main(() => global.__kometConsole || []);
    const relevant = cons.filter((l) => /scriptlet|TrustedHTML|TrustedScript|Trusted Type|Uncaught|SyntaxError|ReferenceError|TypeError/i.test(l));
    metrics.tabConsole = relevant.slice(0, 15);
    if (cons.length) console.log('--- consola de la pestaña (errores) ---\n' + (relevant.length ? relevant : cons).slice(0, 15).join('\n'));
    const dup = log.filter((e) => /already been declared/i.test(JSON.stringify(e))).length
      + relevant.filter((l) => /already been declared/i.test(l)).length;
    if (dup) throw new Error(`${dup} scriptlets de Shields chocan entre sí ("already been declared")`);
    return scriptlets ? `ok (scriptlets que alguna página rechazó: ${Object.entries(byHost).map(([h, n]) => `${h} ×${n}`).join(', ')})` : 'ok, todos los scriptlets de Shields se ejecutaron';
  });
}

// ---------------------------------------------------------------------------
// Reporte
// ---------------------------------------------------------------------------

function writeReport() {
  const passed = results.filter((r) => r.ok).length;
  const lines = [
    `## ${passed === results.length ? '✅' : '❌'} Pruebas de Komet Discovery: ${passed} de ${results.length} correctas`,
    '',
    '| | Prueba | Resultado | Tiempo |',
    '|---|---|---|---|',
    ...results.map((r) => `| ${r.ok ? '✅' : '❌'} | ${r.name} | ${String(r.detail).replace(/\|/g, '\\|').replace(/\n/g, ' ')} | ${(r.ms / 1000).toFixed(1)} s |`),
    '',
    '**Métricas**',
    '',
    `- Arranque hasta la primera pestaña: ${metrics.startupMs != null ? `${metrics.startupMs} ms` : 'sin dato'}`,
    `- Memoria total: ${metrics.memoryMB != null ? `${metrics.memoryMB} MB en ${metrics.processes} procesos` : 'sin dato'}`,
    `- Shields: ${metrics.shields ? `${metrics.shields.source}${metrics.shields.total ? ` (${metrics.shields.lists}/${metrics.shields.total} listas)` : ''}` : 'sin dato'}`,
    `- YouTube: ${metrics.youtube ? `${metrics.youtube.adSeen ? 'apareció un anuncio' : 'sin anuncios'}, calidad ${metrics.youtube.quality}` : 'sin dato'}`,
    `- Memoria por tipo: ${metrics.memoryByType ? Object.entries(metrics.memoryByType).map(([k, v]) => `${k} ${v} MB`).join(', ') : 'sin dato'}`,
    '',
    '_Nota: el servidor de GitHub no tiene tarjeta gráfica; todo se dibuja por software, así que la memoria y el rendimiento son peores que en una PC real._',
    '',
    'Las capturas de pantalla están en el artefacto **Komet-Discovery-Pruebas**.',
  ];
  const md = lines.join('\n');
  fs.writeFileSync(path.join(OUT, 'reporte.md'), md);
  fs.writeFileSync(path.join(OUT, 'reporte.json'), JSON.stringify({ results, metrics }, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
  console.log(`\n${md}\n`);
  return passed === results.length;
}

let finished = false;
async function finish(extraError) {
  if (finished) return;
  finished = true;
  if (extraError) results.push({ name: 'Ejecución de las pruebas', ok: false, ms: 0, detail: String((extraError && extraError.message) || extraError).slice(0, 400) });
  const ok = writeReport();
  try { if (app) await Promise.race([app.close(), sleep(10000)]); } catch { /* nada */ }
  process.exit(ok ? 0 : 1);
}

// Errores que Playwright lanza fuera de nuestras promesas (p. ej. si el .exe no arranca).
process.on('uncaughtException', (err) => finish(err));
process.on('unhandledRejection', (err) => finish(err));

run().then(() => finish(), (err) => finish(err));
