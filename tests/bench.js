'use strict';

/*
 * Comparativo de memoria: Komet vs Chrome vs Edge con las mismas pestañas.
 * Mide con el sistema (Get-Process), igual que el Administrador de tareas.
 *
 *   KOMET_EXE="dist/win-unpacked/Komet Discovery.exe" node tests/bench.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { _electron: electron, chromium } = require('playwright-core');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'test-results');
fs.mkdirSync(OUT, { recursive: true });

const PAGES = [
  'https://example.com/',
  'https://es.wikipedia.org/wiki/Cometa',
  'https://github.com/',
  'https://x.com/',
];
const SETTLE_MS = 15000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[bench]', ...a);

// Memoria total de todos los procesos con ese nombre (MB), como el Administrador de tareas.
function processMemory(name) {
  if (process.platform !== 'win32') return null;
  const ps = `
    $p = Get-Process -Name '${name.replace(/'/g, "''")}' -ErrorAction SilentlyContinue;
    if (-not $p) { '0 0 0' } else {
      $ws = ($p | Measure-Object -Property WorkingSet64 -Sum).Sum;
      $pv = ($p | Measure-Object -Property PrivateMemorySize64 -Sum).Sum;
      "$([math]::Round($ws/1MB)) $([math]::Round($pv/1MB)) $($p.Count)"
    }`;
  const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8' }).trim();
  const [ws, priv, count] = out.split(/\s+/).map(Number);
  return { ws, priv, count };
}

let lastUserData = null;
async function benchKomet(mode = 'aggressive', reuse = false) {
  const exe = process.env.KOMET_EXE;
  if (!exe) throw new Error('falta KOMET_EXE');
  const userData = reuse && lastUserData ? lastUserData : fs.mkdtempSync(path.join(os.tmpdir(), 'komet-bench-'));
  lastUserData = userData;
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ adblock: mode, restoreTabs: false }));
  const app = await electron.launch({
    executablePath: path.resolve(ROOT, exe),
    env: { ...process.env, KOMET_TEST: '1', KOMET_USER_DATA: userData },
    timeout: 90000,
  });
  const waitMain = async (fn, arg, timeout = 60000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      try { if (await app.evaluate(fn, arg)) return; } catch { /* reintento */ }
      await sleep(300);
    }
    throw new Error('tiempo agotado');
  };
  await waitMain(() => { const w = [...global.__komet.windows][0]; return !!(w && w.activeWc()); });
  if (mode !== 'off') await waitMain(() => global.__komet.adblock.status().ready, null, 120000);
  await app.evaluate((_e, pages) => {
    const w = [...global.__komet.windows][0];
    w.openUrl(pages[0]);
    for (const p of pages.slice(1)) w.createTab(p);
  }, PAGES);
  await waitMain(() => [...global.__komet.windows][0].tabs.every((t) => !t.loading), null, 60000).catch(() => {});
  await sleep(SETTLE_MS);
  const sys = processMemory(path.basename(exe, '.exe'));
  const byType = await app.evaluate(({ app: a }) => {
    const out = {};
    for (const p of a.getAppMetrics()) {
      const k = p.type === 'Utility' ? `Utility:${p.serviceName || p.name || '?'}` : p.type;
      out[k] = (out[k] || 0) + Math.round(p.memory.workingSetSize / 1024);
    }
    return out;
  });
  const mainMem = await app.evaluate(() => {
    const m = process.memoryUsage();
    const mb = (x) => Math.round(x / 1048576);
    return { rss: mb(m.rss), heapUsed: mb(m.heapUsed), external: mb(m.external), arrayBuffers: mb(m.arrayBuffers) };
  });
  const tabs = await app.evaluate(() => [...global.__komet.windows][0].tabs.length);
  await app.close();
  return { ...sys, byType, mainMem, tabs };
}

// ---------- Velocidad de carga ----------
const LOAD_URLS = [
  'https://es.wikipedia.org/wiki/Cometa',
  'https://github.com/',
  'https://x.com/',
  'https://www.bbc.com/mundo',
];
const NAV_JS = `(() => { const n = performance.getEntriesByType('navigation')[0]; return n ? { dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd) } : null; })()`;

function warmDns() {
  if (process.platform !== 'win32') return;
  const hosts = LOAD_URLS.map((u) => new URL(u).hostname);
  try {
    execFileSync('powershell', ['-NoProfile', '-Command', hosts.map((h) => `Resolve-DnsName ${h} -ErrorAction SilentlyContinue | Out-Null`).join('; ')], { timeout: 30000 });
  } catch { /* nada */ }
}

async function loadsKomet(adblock = 'aggressive') {
  const exe = process.env.KOMET_EXE;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'komet-load-'));
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ adblock, restoreTabs: false }));
  const app = await electron.launch({ executablePath: path.resolve(ROOT, exe), env: { ...process.env, KOMET_TEST: '1', KOMET_USER_DATA: userData }, timeout: 90000 });
  const until = async (fn, arg, timeout = 60000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) { try { if (await app.evaluate(fn, arg)) return true; } catch { /* nada */ } await sleep(150); }
    return false;
  };
  await until(() => { const w = [...global.__komet.windows][0]; return !!(w && w.activeWc()); });
  if (adblock !== 'off') await until(() => global.__komet.adblock.status().ready, null, 120000);
  const out = {};
  for (const url of LOAD_URLS) {
    await app.evaluate((_e, u) => [...global.__komet.windows][0].openUrl(u), url);
    await sleep(300);
    await until((_e, u) => {
      const w = [...global.__komet.windows][0];
      const wc = w.activeWc();
      return wc && !w.activeTab.loading && new URL(wc.getURL()).hostname === new URL(u).hostname;
    }, url, 60000);
    await sleep(500);
    out[new URL(url).hostname] = await app.evaluate(async (_e, js) => [...global.__komet.windows][0].activeWc().executeJavaScript(js), NAV_JS).catch(() => null);
  }
  await app.close();
  return out;
}

async function loadsChrome(exePath) {
  if (!fs.existsSync(exePath)) return null;
  const browser = await chromium.launch({ executablePath: exePath, headless: false });
  const page = await (await browser.newContext({ viewport: null })).newPage();
  const out = {};
  for (const url of LOAD_URLS) {
    await page.goto(url, { waitUntil: 'load', timeout: 60000 }).catch(() => {});
    await sleep(500);
    out[new URL(url).hostname] = await page.evaluate(NAV_JS).catch(() => null);
  }
  await browser.close();
  return out;
}

// ---------- YouTube: cuánto se traba la página ----------
// Mide el retraso del hilo principal durante 8 s (suma de esperas extra de un
// temporizador de 50 ms): más alto = la página responde peor.
const YT_URLS = ['https://www.youtube.com/', 'https://www.youtube.com/results?search_query=cometa+4k'];
const LAG_JS = `new Promise((resolve) => {
  let last = performance.now(); let lag = 0; let worst = 0; const end = last + 8000;
  const tick = () => { const now = performance.now(); const d = now - last - 50; if (d > 0) { lag += d; worst = Math.max(worst, d); } last = now;
    if (now < end) setTimeout(tick, 50); else resolve({ lag: Math.round(lag), worst: Math.round(worst) }); };
  setTimeout(tick, 50);
})`;

async function ytKomet(adblock) {
  const exe = process.env.KOMET_EXE;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'komet-yt-'));
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ adblock, restoreTabs: false }));
  const app = await electron.launch({ executablePath: path.resolve(ROOT, exe), env: { ...process.env, KOMET_TEST: '1', KOMET_USER_DATA: userData }, timeout: 90000 });
  const until = async (fn, arg, timeout = 60000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) { try { if (await app.evaluate(fn, arg)) return true; } catch { /* nada */ } await sleep(150); }
    return false;
  };
  await until(() => { const w = [...global.__komet.windows][0]; return !!(w && w.activeWc()); });
  if (adblock !== 'off') await until(() => global.__komet.adblock.status().ready, null, 120000);
  const out = {};
  for (const url of YT_URLS) {
    await app.evaluate((_e, u) => [...global.__komet.windows][0].openUrl(u), url);
    await sleep(300);
    await until(() => { const w = [...global.__komet.windows][0]; return !w.activeTab.loading; }, null, 60000);
    const nav = await app.evaluate(async (_e, js) => [...global.__komet.windows][0].activeWc().executeJavaScript(js), NAV_JS).catch(() => null);
    const lag = await app.evaluate(async (_e, js) => [...global.__komet.windows][0].activeWc().executeJavaScript(js), LAG_JS).catch(() => null);
    out[url.includes('results') ? 'búsqueda' : 'inicio'] = { load: nav && nav.load, ...(lag || {}) };
  }
  out.injections = await app.evaluate(() => global.__komet.injectionStats()).catch(() => null);
  await app.close();
  return out;
}

async function ytChrome(exePath) {
  if (!fs.existsSync(exePath)) return null;
  const browser = await chromium.launch({ executablePath: exePath, headless: false });
  const page = await (await browser.newContext({ viewport: null })).newPage();
  const out = {};
  for (const url of YT_URLS) {
    await page.goto(url, { waitUntil: 'load', timeout: 60000 }).catch(() => {});
    const nav = await page.evaluate(NAV_JS).catch(() => null);
    const lag = await page.evaluate(LAG_JS).catch(() => null);
    out[url.includes('results') ? 'búsqueda' : 'inicio'] = { load: nav && nav.load, ...(lag || {}) };
  }
  await browser.close();
  return out;
}

async function benchChromium(name, exePath, processName) {
  if (!fs.existsSync(exePath)) return { skipped: `no está instalado (${exePath})` };
  const before = processMemory(processName) || { ws: 0, priv: 0, count: 0 };
  const browser = await chromium.launch({ executablePath: exePath, headless: false });
  const ctx = await browser.newContext({ viewport: null });
  for (const url of PAGES) {
    const p = await ctx.newPage();
    await p.goto(url, { waitUntil: 'load', timeout: 60000 }).catch(() => {});
  }
  await sleep(SETTLE_MS);
  const after = processMemory(processName);
  await browser.close();
  return {
    ws: after.ws - before.ws,
    priv: after.priv - before.priv,
    count: after.count - before.count,
    tabs: PAGES.length,
  };
}

(async () => {
  const results = {};
  const run = async (key, fn) => {
    log(`midiendo ${key}…`);
    try { results[key] = await fn(); } catch (err) { results[key] = { error: String(err && err.message).slice(0, 200) }; }
    log(key, JSON.stringify(results[key]));
    await sleep(3000);
  };

  await run('Komet', () => benchKomet('aggressive'));
  await run('KometCache', () => benchKomet('aggressive', true));
  await run('KometEstandar', () => benchKomet('standard'));
  await run('KometSinShields', () => benchKomet('off'));
  await run('Chrome', () => benchChromium('Chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'chrome'));
  await run('Edge', () => benchChromium('Edge', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'msedge'));

  log('midiendo velocidad de carga…');
  warmDns();
  const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const runs = { Komet: [], KometOff: [], Chrome: [] };
  const safe = async (fn) => { try { return await fn(); } catch (err) { return { error: String(err.message) }; } };
  // Dos rondas alternando el orden; se toma el mejor tiempo de cada sitio.
  for (let round = 0; round < 2; round++) {
    const order = round === 0 ? ['Chrome', 'Komet', 'KometOff'] : ['KometOff', 'Komet', 'Chrome'];
    for (const who of order) {
      if (who === 'Chrome') runs.Chrome.push(await safe(() => loadsChrome(CHROME)));
      if (who === 'Komet') runs.Komet.push(await safe(() => loadsKomet('aggressive')));
      if (who === 'KometOff') runs.KometOff.push(await safe(() => loadsKomet('off')));
    }
  }
  const best = (list) => {
    const out = {};
    for (const r of list) {
      if (!r || r.error) continue;
      for (const [h, v] of Object.entries(r)) {
        if (v && (!out[h] || v.load < out[h].load)) out[h] = v;
      }
    }
    return out;
  };
  const loads = { Komet: best(runs.Komet), KometOff: best(runs.KometOff), Chrome: best(runs.Chrome) };
  log('cargas', JSON.stringify(runs));
  results.loads = loads;

  log('midiendo YouTube…');
  const yt = {};
  yt.Agresivo = await safe(() => ytKomet('aggressive'));
  yt.Estandar = await safe(() => ytKomet('standard'));
  yt.Apagado = await safe(() => ytKomet('off'));
  yt.Chrome = await safe(() => ytChrome(CHROME));
  log('youtube', JSON.stringify(yt));
  results.youtube = yt;

  const row = (name, r) => {
    if (!r) return `| ${name} | — | — | — |`;
    if (r.error) return `| ${name} | error: ${r.error} | | |`;
    if (r.skipped) return `| ${name} | ${r.skipped} | | |`;
    return `| ${name} | ${r.ws} MB | ${r.priv} MB | ${r.count} |`;
  };
  const k = results.Komet || {};
  const md = [
    `## 📊 Memoria con ${PAGES.length} pestañas (${PAGES.map((u) => new URL(u).hostname).join(', ')})`,
    '',
    '| Navegador | Memoria (conjunto de trabajo) | Memoria privada | Procesos |',
    '|---|---|---|---|',
    row('Komet Discovery (Shields agresivo, primer arranque)', results.Komet),
    row('Komet Discovery (Shields agresivo, desde caché)', results.KometCache),
    row('Komet Discovery (Shields estándar)', results.KometEstandar),
    row('Komet Discovery (Shields apagado)', results.KometSinShields),
    row('Google Chrome', results.Chrome),
    row('Microsoft Edge', results.Edge),
    '',
    k.byType ? `Komet por tipo de proceso: ${Object.entries(k.byType).map(([t, v]) => `${t} ${v} MB`).join(', ')}` : '',
    '',
    ['Komet', 'KometCache', 'KometEstandar', 'KometSinShields'].map((key) => results[key] && results[key].mainMem
      ? `Proceso principal (${key}): ${JSON.stringify(results[key].mainMem)}` : '').filter(Boolean).join('  \n'),
    '',
    '### ⚡ Tiempo de carga (primera visita, ms hasta el evento load)',
    '',
    '| Sitio | Komet (Shields) | Komet (sin Shields) | Chrome |',
    '|---|---|---|---|',
    ...LOAD_URLS.map((u) => {
      const h = new URL(u).hostname;
      const f = (r) => (r && r[h] ? `${r[h].load} ms` : '—');
      return `| ${h} | ${f(loads.Komet)} | ${f(loads.KometOff)} | ${f(loads.Chrome)} |`;
    }),
    '',
    '### 🎬 YouTube: trabas de la página (ms bloqueada en 8 s, menos es mejor)',
    '',
    '| | Inicio: carga | Inicio: trabas | Búsqueda: carga | Búsqueda: trabas |',
    '|---|---|---|---|---|',
    ...[['Komet (Shields agresivo)', yt.Agresivo], ['Komet (Shields estándar)', yt.Estandar], ['Komet (Shields apagado)', yt.Apagado], ['Chrome', yt.Chrome]].map(([n, r]) => {
      const c = (k) => (r && r[k] ? `${r[k].load} ms | ${r[k].lag} ms (peor ${r[k].worst})` : '— | —');
      return `| ${n} | ${c('inicio')} | ${c('búsqueda')} |`;
    }),
    '',
    '_Medido tras 15 s de reposo, en el servidor de GitHub (sin tarjeta gráfica). Chrome y Edge se abren sin extensiones ni sesión iniciada._',
  ].join('\n');
  fs.writeFileSync(path.join(OUT, 'memoria.md'), md);
  fs.writeFileSync(path.join(OUT, 'memoria.json'), JSON.stringify(results, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${md}\n`);
  console.log(`\n${md}\n`);
})();
