'use strict';

/*
 * Compilador de listas de Komet Shields.
 * Se ejecuta en un proceso aparte (utilityProcess): descarga las listas,
 * compila el motor, lo devuelve serializado y se cierra. Así toda la memoria
 * temporal de la compilación vuelve al sistema en lugar de quedarse en el
 * proceso principal del navegador.
 */

async function lib() {
  let mod;
  try { mod = require('@ghostery/adblocker-electron'); } catch { mod = await import('@ghostery/adblocker-electron'); }
  const E = mod.ElectronBlocker || (mod.default && mod.default.ElectronBlocker);
  if (!E) throw new Error('No se encontró ElectronBlocker');
  return E;
}

function tolerantFetch(listUrls, counter) {
  return async (url, init) => {
    const isList = listUrls.has(url);
    try {
      const res = await fetch(url, init);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (isList) counter.ok += 1;
      return res;
    } catch (err) {
      if (!isList) throw err;
      counter.failed += 1;
      return new Response('', { status: 200 });
    }
  };
}

async function build(mode, urls) {
  const E = await lib();
  const counter = { ok: 0, failed: 0 };
  let engine = null;
  let source = '';
  try {
    // Sin filtros cosméticos genéricos: son una hoja de estilos con miles de
    // selectores que congelaba páginas grandes (p. ej. búsquedas de YouTube).
    engine = await E.fromLists(tolerantFetch(new Set(urls), counter), urls, {
      enableCompression: true,
      loadGenericCosmeticsFilters: false,
      enableMutationObserver: false,
    });
    if (counter.ok < Math.ceil(urls.length / 2)) throw new Error('Se descargaron muy pocas listas');
    source = 'listas';
  } catch {
    engine = null;
  }
  if (!engine) {
    const loader = mode === 'aggressive' ? E.fromPrebuiltFull : E.fromPrebuiltAdsAndTracking;
    engine = await loader.call(E, fetch);
    source = 'precompilado';
  }
  return { buf: engine.serialize(), source, lists: counter.ok, total: urls.length };
}

process.parentPort.once('message', async (e) => {
  const { mode, urls } = e.data || {};
  try {
    const r = await build(mode, urls);
    process.parentPort.postMessage({ ok: true, buf: r.buf, source: r.source, lists: r.lists, total: r.total });
  } catch (err) {
    process.parentPort.postMessage({ ok: false, error: String((err && err.message) || err) });
  }
  setTimeout(() => process.exit(0), 50);
});
