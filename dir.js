'use strict';
/* ===== Direcciones reales por cuenta contrato (archivo ZCLI011) para los 3 módulos =====
   Lee el CSV grande por partes (sin cargarlo entero), se queda SOLO con las cuentas que ya están cargadas
   en la app y guarda dirección, parroquia, cantón, MRU y coordenadas. No guarda nombres, teléfonos, cédulas ni correos. */
(function () {
  let ddb = null; const MEM = new Map();              // cuenta -> { t: texto de dirección, d, p, k, m, la, lo }
  const $d = (s) => document.querySelector(s);
  const dq = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const limpia = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const texto = (d, p) => { d = limpia(d); p = limpia(p); return d ? (p && !d.toUpperCase().includes(p.toUpperCase()) ? d + ' — ' + p : d) : p; };

  function openD() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('campo-eeq-dir', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('d', { keyPath: 'c' });
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  async function cargarMem() { const all = await dq(ddb.transaction('d').objectStore('d').getAll()); all.forEach((x) => MEM.set(x.c, x)); }
  window.DIRGET = (cuenta) => MEM.get(String(cuenta || '').trim()) || null;

  /* ---- aplicar a las órdenes ya cargadas ---- */
  async function aplicar() {
    let n = 0;
    for (const m of Object.keys(DATA)) {
      for (const o of DATA[m].orders) {
        const x = MEM.get(String(o.cuenta || '').trim()); if (!x || !x.t) continue;
        if (o.direccion !== x.t) { o.direccion = x.t; o.dirReal = 1; await dbPut('orders', o); n++; }
      }
    }
    if (window.FISC_APPLY) n += await window.FISC_APPLY();
    return n;
  }
  async function cuentasNecesarias() {
    const s = new Set();
    for (const m of Object.keys(DATA)) DATA[m].orders.forEach((o) => { if (o.cuenta) s.add(String(o.cuenta).trim()); });
    if (window.FISC_CUENTAS) (await window.FISC_CUENTAS()).forEach((c) => s.add(c));
    return s;
  }

  /* ---- lectura por partes ---- */
  async function leer(file, need, prog, cancel) {
    const gz = /\.gz$/i.test(file.name); let leidos = 0; let st = file.stream();
    if (gz) st = st.pipeThrough(new TransformStream({ transform(ch, ctl) { leidos += ch.length; ctl.enqueue(ch); } })).pipeThrough(new DecompressionStream('gzip'));
    const rd = st.getReader(); const dec = new TextDecoder('utf-8');
    const found = new Map(); let hecho = 0, filas = 0;
    let q = false, pq = false, ini = true, col = 0, buf = '', first = true, delim = ';';
    let want = null, I = null, row = [];                 // want: array col->bool
    const fin = () => {                                  // cierra una fila
      if (first) { return; }
      filas++;
      const c = limpia(row[I.c]);
      if (c && need.has(c)) found.set(c, { c, d: limpia(row[I.d]), p: limpia(row[I.p]), k: limpia(row[I.k]), m: limpia(row[I.m]), la: parseFloat(String(row[I.la] || '').replace(',', '.')), lo: parseFloat(String(row[I.lo] || '').replace(',', '.')) });
    };
    let head = [];
    const campo = () => {                                // cierra un campo
      if (first) head.push(buf);
      else if (want[col]) row[col] = buf;
      buf = ''; col++; ini = true;
    };
    const filaFin = () => {
      campo();
      if (first) {
        const norm = head.map((h) => h.replace(/^﻿/, '').trim().toUpperCase());
        const ix = (n) => norm.indexOf(n);
        I = { c: ix('CUENTACONTRATO'), d: ix('DIRECCION'), p: ix('PARROQUIA'), k: ix('CANTON'), m: ix('MRU'), la: ix('ZZLAT'), lo: ix('ZZLON') };
        if (I.c < 0 || I.d < 0) throw new Error('No parece el archivo ZCLI011: faltan las columnas CUENTACONTRATO y DIRECCION.');
        want = new Array(norm.length).fill(false); Object.values(I).forEach((i) => { if (i >= 0) want[i] = true; });
        first = false;
      } else fin();
      col = 0; row = []; ini = true;
    };
    let primero = true;
    while (true) {
      if (cancel.v) { try { await rd.cancel(); } catch (_) { /* nada */ } throw new Error('Cancelado'); }
      const { done, value } = await rd.read(); if (done) break;
      let s = dec.decode(value, { stream: true });
      if (primero) { primero = false; if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1); const l0 = s.slice(0, s.indexOf('\n') > 0 ? s.indexOf('\n') : 2000); delim = [';', ',', '\t'].map((d) => [d, l0.split(d).length]).sort((a, b) => b[1] - a[1])[0][0]; }
      const D = delim.charCodeAt(0);
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (q) {
          if (pq) { pq = false; if (c === 34) { buf += '"'; continue; } q = false; /* sigue abajo */ }
          else if (c === 34) { pq = true; continue; }
          else { if (first || want[col]) buf += s[i]; continue; }
        }
        if (c === 34 && ini) { q = true; ini = false; continue; }
        if (c === D) campo();
        else if (c === 10) filaFin();
        else if (c !== 13) { ini = false; if (first || want[col]) buf += s[i]; }
      }
      hecho = gz ? leidos : hecho + value.length; prog(hecho, file.size, found.size, filas);
    }
    if (buf !== '' || row.length) filaFin();
    return { found, filas };
  }

  /* ---- interfaz ---- */
  function panel(txt) {
    let p = $d('#dirProg');
    if (!p) { p = document.createElement('div'); p.id = 'dirProg'; p.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#000a;display:flex;align-items:center;justify-content:center;padding:16px'; document.body.appendChild(p); }
    p.innerHTML = txt; return p;
  }
  async function cargarArchivo(file) {
    if (/\.zip$/i.test(file.name)) { await aviso('Archivo equivocado', 'Elegiste un ZIP. Aquí va el catastro: catastro_quito_compacto.csv.gz (o el ZCLI011 .csv original). Los ZIP de SIS se cargan en la pestaña Fiscalizar SIS.'); return; }
    const need = await cuentasNecesarias();
    if (!need.size) { await aviso('Primero carga órdenes', 'No hay cuentas cargadas todavía. Carga el CSV de un módulo (o el ZIP de SIS en Fiscalizar) y luego vuelve a pulsar "Cargar direcciones".'); return; }
    const cancel = { v: false }; const t0 = Date.now();
    const mk = (h, tot, fnd, fil) => {
      const pc = Math.min(100, Math.round((h / tot) * 100)); const seg = (Date.now() - t0) / 1000; const falta = h > 0 ? Math.round((seg * (tot - h)) / h) : 0;
      panel(`<div class="mbox"><h4>Leyendo direcciones…</h4><div style="height:14px;background:#d5dde5;border-radius:7px;overflow:hidden"><div style="height:100%;width:${pc}%;background:#1c7ed6"></div></div><p>${pc}% · ${fil.toLocaleString('es-EC')} filas leídas · ${fnd.toLocaleString('es-EC')} de ${need.size.toLocaleString('es-EC')} cuentas encontradas${falta ? ' · faltan ~' + (falta > 90 ? Math.round(falta / 60) + ' min' : falta + ' s') : ''}</p><button class="btn small" id="dirX">Cancelar</button></div>`);
      const b = $d('#dirX'); if (b) b.onclick = () => { cancel.v = true; };
    };
    mk(0, file.size || 1, 0, 0);
    let res;
    try { res = await leer(file, need, mk, cancel); }
    catch (e) { const p = $d('#dirProg'); if (p) p.remove(); if (e.message !== 'Cancelado') await aviso('No se pudo leer el archivo', e.message || String(e)); return; }
    const w = ddb.transaction('d', 'readwrite').objectStore('d');
    for (const x of res.found.values()) { x.t = texto(x.d, x.p); if (!Number.isFinite(x.la)) { x.la = null; x.lo = null; } w.put(x); MEM.set(x.c, x); }
    await new Promise((ok) => { w.transaction.oncomplete = ok; });
    const n = await aplicar(); const p = $d('#dirProg'); if (p) p.remove();
    const sin = [...need].filter((c) => !res.found.has(c));
    const l = [`${res.found.size.toLocaleString('es-EC')} direcciones reales encontradas de ${need.size.toLocaleString('es-EC')} cuentas cargadas.`, `${n} órdenes actualizadas con su dirección real.`, `Se leyeron ${res.filas.toLocaleString('es-EC')} filas del archivo.`];
    if (sin.length) l.push(`${sin.length.toLocaleString('es-EC')} cuentas no están en el archivo (conservan su dirección anterior). Ejemplos: ` + sin.slice(0, 4).join(', '));
    await aviso('Direcciones cargadas', l);
    try { if (typeof renderList === 'function' && MOD) renderList(); } catch (_) { /* nada */ }
  }
  function montar() {
    const top = $d('#top'); if (!top || $d('#btnDir')) return;
    const b = document.createElement('button'); b.id = 'btnDir'; b.className = 'chip'; b.type = 'button'; b.textContent = '📍 Cargar direcciones'; b.style.cssText = 'border:0;cursor:pointer;font:inherit;margin-left:auto;margin-right:8px';
    top.insertBefore(b, top.querySelector('.chips'));
    const inp = document.createElement('input'); inp.type = 'file'; inp.id = 'dirIn'; inp.hidden = true; document.body.appendChild(inp);
    b.onclick = () => inp.click();
    inp.onchange = async () => { const f = inp.files[0]; inp.value = ''; if (f) await cargarArchivo(f); };
  }
  (async function init() {
    try { ddb = await openD(); await cargarMem(); } catch (_) { return; }
    montar();
    // las órdenes que se carguen después toman su dirección real automáticamente
    if (typeof rowsToOrders === 'function') { const r0 = rowsToOrders; rowsToOrders = function (rows, mod) { const out = r0(rows, mod); out.forEach((o) => { const x = MEM.get(String(o.cuenta || '').trim()); if (x && x.t) { o.direccion = x.t; o.dirReal = 1; } }); return out; }; }
    setTimeout(() => { if (typeof DATA !== 'undefined') aplicar().catch(() => {}); }, 2500);
  })();
})();
