'use strict';
/* ===== Fiscalización de Cortes y reconexiones con datos de SIS Ecuador =====
   Lee el ZIP que genera el código de SIS (índice + fotos). Guarda todo en su propia base (campo-eeq-fisc),
   sin tocar las órdenes ni las fotos del técnico de la app. */
(function () {
  const MODF = 'corte';                              // módulo donde aparece
  const CLASE_TXT = { DC01: 'Corte', RC01: 'Reconexión', CADE: 'Notificación', DCDE: 'Retiro', '': 'Orden SIS' };
  let fdb = null, vista = 'lista', fmap = null, ORDS = [], UMB = 10, selTec = '', selTipo = '', selEst = 'todas', cur = null, urls = [];
  const $f = (s) => document.querySelector(s);
  const fq = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

  function openF() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('campo-eeq-fisc', 1);
      r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('ord', { keyPath: 'k' }); d.createObjectStore('foto', { keyPath: 'key' }); d.createObjectStore('kv'); };
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  const fAll = (s) => fq(fdb.transaction(s).objectStore(s).getAll());
  const fPut = (s, v, k) => fq(fdb.transaction(s, 'readwrite').objectStore(s).put(v, k));
  const fGet = (s, k) => fq(fdb.transaction(s).objectStore(s).get(k));
  const fPre = (s, p) => fq(fdb.transaction(s).objectStore(s).getAll(IDBKeyRange.bound(p, p + '￿')));
  const fClear = (s) => fq(fdb.transaction(s, 'readwrite').objectStore(s).clear());

  const num = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
  const dOf = (la, lo, la2, lo2) => (la != null && lo != null && la2 != null && lo2 != null ? distM(la, lo, la2, lo2) : null);
  const fecha = (utc) => { if (!utc) return ''; const d = new Date(utc); return isNaN(d) ? '' : d.toLocaleString('es-EC', { timeZone: 'America/Guayaquil', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }); };
  const mtxt = (d) => (d == null ? 'sin dato' : Math.round(d) + ' m');
  function calc(o) {
    o.dCierre = dOf(o.latO, o.lonO, o.latC, o.lonC);
    o.dFotos = (o.fotos || []).map((f) => dOf(o.latO, o.lonO, f.lat, f.lon));
    const v = [o.dCierre, ...o.dFotos].filter((x) => x != null);
    o.dMax = v.length ? Math.max(...v) : null;
    return o;
  }
  const alerta = (o) => o.dMax != null && o.dMax > UMB;
  const sinFotos = (o) => !(o.fotos || []).length;

  /* ---------- carga del ZIP ---------- */
  async function cargarZip(files) {
    busy(true, 'Leyendo ZIP de SIS…');
    let nuevas = 0, actual = 0, fotosN = 0, sinIdx = [], viejo = 0;
    try {
      for (const file of files) {
        const z = await JSZip.loadAsync(file);
        const idx = z.file('_indice_fotos.csv');
        if (!idx) { sinIdx.push(file.name); continue; }
        let rows = parseCSV(await idx.async('string')); const H = rows[0].map((h) => h.trim()); const ix = (n) => H.indexOf(n);
        if (ix('fotos') < 0 && ix('foto') >= 0) {            // ZIP de la primera versión: una fila por foto -> una fila por orden
          const por = new Map();
          for (const r of rows.slice(1)) { if (!r[ix('orden')]) continue; const k0 = r[ix('orden')]; if (!por.has(k0)) por.set(k0, []); por.get(k0).push(r); }
          const H2 = ['orden', 'clase', 'cuenta', 'medidor', 'cliente', 'direccion', 'mru', 'tecnico', 'estado', 'accion', 'lectura', 'observacion', 'ejecutada_utc', 'lat_orden', 'lon_orden', 'lat_cierre', 'lon_cierre', 'n_fotos', 'fotos', 'fotos_lat_lon_utc'];
          rows = [H2]; viejo++;
          for (const [k0, rs] of por) { const a = rs[0], v = (n, r = a) => r[ix(n)] ?? ''; rows.push([k0, '', v('cuenta'), v('medidor'), '', '', '', v('tecnico'), v('estado'), '', '', '', v('ejecutada_utc'), '', '', v('lat_cierre'), v('lon_cierre'), rs.length, rs.map((r) => v('foto', r)).join('|'), rs.map((r) => [v('lat_foto', r), v('lon_foto', r), v('capturada_utc', r)].join('~')).join('|')]); }
        }
        const H3 = rows[0].map((h) => h.trim()); const ix2 = (n) => H3.indexOf(n);
        for (const r of rows.slice(1)) {
          if (!r.length || !r[ix2('orden')]) continue;
          const g = (n) => (r[ix2(n)] ?? '').trim();
          const k = g('clase') + '|' + g('orden');
          const nombres = g('fotos') ? g('fotos').split('|') : []; const metas = g('fotos_lat_lon_utc') ? g('fotos_lat_lon_utc').split('|') : [];
          const fotos = nombres.map((n, i) => { const m = (metas[i] || '').split('~'); return { n, lat: num(m[0]), lon: num(m[1]), utc: m[2] || '' }; });
          const prev = await fGet('ord', k);
          const dr = window.DIRGET ? window.DIRGET(g('cuenta')) : null;
          const o = { k, orden: g('orden'), clase: g('clase'), cuenta: g('cuenta'), medidor: g('medidor'), cliente: g('cliente'), direccion: (dr && dr.t) || g('direccion'), dirReal: dr && dr.t ? 1 : 0, mru: g('mru'), tecnico: g('tecnico'), estado: g('estado'), accion: g('accion'), lectura: g('lectura'), obs: g('observacion'), ejecutada: g('ejecutada_utc'), latO: num(g('lat_orden')), lonO: num(g('lon_orden')), latC: num(g('lat_cierre')), lonC: num(g('lon_cierre')), fotos, rev: prev ? prev.rev : '', obsF: prev ? prev.obsF : '', revTs: prev ? prev.revTs : 0 };
          await fPut('ord', o); if (prev) actual++; else nuevas++;
          for (const f of fotos) {
            const zf = z.file(f.n); if (!zf) continue;
            const u8 = await zf.async('uint8array'); const t = /\.png$/i.test(f.n) ? 'image/png' : /\.webp$/i.test(f.n) ? 'image/webp' : 'image/jpeg';
            await fPut('foto', { key: k + '|' + f.n, blob: new Blob([u8], { type: t }) }); fotosN++;
          }
        }
      }
    } catch (e) { busy(false); await aviso('No se pudo leer el ZIP', e.message || String(e)); return; }
    busy(false);
    await cargar(); render();
    const l = [`${nuevas} órdenes nuevas${actual ? ' y ' + actual + ' actualizadas (tu revisión se conserva)' : ''}.`, `${fotosN} fotos guardadas en el teléfono.`];
    if (viejo) l.push('⚠ Este ZIP es de la primera versión del código de SIS: no trae dirección, cliente ni coordenadas de la orden, por eso no hay distancias. Genera uno nuevo con SIS_fotos_consola_v2.js.');
    if (sinIdx.length) l.push('Sin índice (no es un ZIP de SIS): ' + sinIdx.join(', '));
    await aviso('ZIP cargado', l);
  }
  async function cargar() {
    ORDS = (await fAll('ord')).map(calc);
    const u = await fGet('kv', 'umbral'); if (u > 0) UMB = u;
    ORDS.forEach(calc);
  }

  /* ---------- vista ---------- */
  function filtrados() {
    const q = ($f('#fQ')?.value || '').trim().toLowerCase();
    return ORDS.filter((o) => {
      if (selTec && o.tecnico !== selTec) return false;
      if (selTipo && o.clase !== selTipo) return false;
      if (selEst === 'alerta' && !alerta(o)) return false;
      if (selEst === 'sinrev' && o.rev) return false;
      if (selEst === 'rev' && !o.rev) return false;
      if (selEst === 'sinfoto' && !sinFotos(o)) return false;
      if (q && !(o.orden + ' ' + o.medidor + ' ' + o.cuenta + ' ' + o.cliente + ' ' + o.direccion).toLowerCase().includes(q)) return false;
      return true;
    }).sort((a, b) => (a.tecnico || '').localeCompare(b.tecnico || '') || (a.ejecutada || '').localeCompare(b.ejecutada || ''));
  }
  const optList = (arr, sel, todas) => `<option value="">${todas}</option>` + arr.map(([v, t]) => `<option value="${esc(v)}"${v === sel ? ' selected' : ''}>${esc(t)}</option>`).join('');
  function render() {
    const box = $f('#tabFisc'); if (!box) return;
    const tecs = [...new Set(ORDS.map((o) => o.tecnico).filter(Boolean))].sort();
    const tipos = [...new Set(ORDS.map((o) => o.clase))];
    const keep = $f('#fQ') ? $f('#fQ').value : '';
    const na = ORDS.filter(alerta).length, nr = ORDS.filter((o) => o.rev).length;
    box.innerHTML = `
      <div class="card">
        <b>${ORDS.length} órdenes de SIS cargadas.</b> <span class="muted">En alerta: ${na} · Revisadas: ${nr} · Sin fotos: ${ORDS.filter(sinFotos).length}</span>
        <button class="btn primary" id="fCarga">${ORDS.length ? 'Cargar otro ZIP de SIS' : 'Cargar ZIP de SIS'}</button>
        <div class="umbralBox">🟥 Alerta si el cierre o alguna foto queda a más de <input id="fUmb" type="number" min="1" step="1" value="${UMB}"> m del punto de la orden.</div>
      </div>
      <div ${ORDS.length ? '' : 'hidden'}>
        <div class="fRow"><label class="small">Técnico<select id="fTec">${optList(tecs.map((t) => [t, t + ' (' + ORDS.filter((o) => o.tecnico === t).length + ')']), selTec, 'Todos los técnicos')}</select></label>
        <label class="small">Tipo<select id="fTipo">${optList(tipos.map((t) => [t, CLASE_TXT[t] || t]), selTipo, 'Cortes y reconexiones')}</select></label></div>
        <div class="fRow"><label class="small">Mostrar<select id="fEst">${[['todas', 'Todas'], ['alerta', '🟥 En alerta'], ['sinrev', 'Sin revisar'], ['rev', 'Revisadas'], ['sinfoto', 'Sin fotos']].map(([v, t]) => `<option value="${v}"${v === selEst ? ' selected' : ''}>${t}</option>`).join('')}</select></label></div>
        <input id="fQ" type="search" placeholder="Buscar orden, medidor, cuenta, cliente o dirección" autocomplete="off" value="${esc(keep)}">
        <div class="fRow"><button class="btn small ${vista === 'lista' ? 'primary' : ''}" id="fVL">☰ Lista</button><button class="btn small ${vista === 'mapa' ? 'primary' : ''}" id="fVM">🗺 Mapa</button></div>
        <div id="fRes" class="muted small"></div>
        <div id="fMapBox" ${vista === 'mapa' ? '' : 'hidden'}><div id="fMap" style="height:62vh;border-radius:10px"></div><p class="muted small">Relleno: 🟩 conforme · 🟧 con observación · 🟥 en alerta sin revisar · 🔵 sin revisar. Un borde rojo grueso indica que sigue pasando el límite de distancia aunque ya esté revisada. Toca un punto y luego "Abrir".</p></div>
        <div id="fList" ${vista === 'lista' ? '' : 'hidden'}></div>
        <div class="card"><label class="lbl">Reporte Excel</label>
          <button class="btn primary" id="fXlsTec">Excel del técnico elegido</button>
          <button class="btn" id="fXlsTodo">Excel de todos los técnicos</button>
          <p class="muted small">Una fila por orden, ordenadas por técnico: distancias, alerta, revisión y observación. Sin técnico elegido, el primer botón te lo pide.</p>
          <button class="btn danger small" id="fBorrar">Borrar datos de SIS del teléfono…</button></div>
      </div>`;
    $f('#fCarga').onclick = () => $f('#fZipIn').click();
    $f('#fUmb').onchange = async (e) => { const v = parseFloat(e.target.value); if (v > 0) { UMB = v; await fPut('kv', v, 'umbral'); ORDS.forEach(calc); render(); } };
    if (!ORDS.length) return;
    $f('#fTec').onchange = (e) => { selTec = e.target.value; render(); };
    $f('#fTipo').onchange = (e) => { selTipo = e.target.value; render(); };
    $f('#fEst').onchange = (e) => { selEst = e.target.value; render(); };
    $f('#fQ').oninput = pintaLista;
    $f('#fVL').onclick = () => { vista = 'lista'; render(); }; $f('#fVM').onclick = () => { vista = 'mapa'; render(); };
    $f('#fXlsTec').onclick = () => xls(true); $f('#fXlsTodo').onclick = () => xls(false); $f('#fBorrar').onclick = borrar;
    pintaLista(); if (vista === 'mapa') pintaMapa();
  }
  function pintaMapa() {
    if (fmap) { fmap.remove(); fmap = null; }
    if (typeof L === 'undefined') { $f('#fMap').innerHTML = '<p class="muted">El mapa no está disponible.</p>'; return; }
    fmap = L.map('fMap', { zoomControl: true, preferCanvas: true }).setView([-0.18, -78.48], 11);
    try { L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(fmap); } catch (_) { /* sin internet: solo puntos */ }
    const pts = [];
    filtrados().forEach((o) => {
      const la = o.latO ?? o.latC, lo = o.lonO ?? o.lonC; if (la == null || lo == null) return;
      const col = o.rev === 'ok' ? '#2f9e44' : o.rev === 'obs' ? '#f08c00' : alerta(o) ? '#d62828' : '#1c7ed6';
      const m = L.circleMarker([la, lo], { radius: 8, color: alerta(o) ? '#d62828' : '#fff', weight: alerta(o) ? 4 : 2, fillColor: col, fillOpacity: 0.95 }).addTo(fmap);
      m.bindPopup(`<b>${esc(o.orden)}</b> · ${esc(CLASE_TXT[o.clase] || o.clase)}<br>${esc(o.tecnico)}<br>Cierre a ${mtxt(o.dCierre)}<br><button class="btn small" data-k="${esc(o.k)}">Abrir</button>`);
      if (alerta(o) && o.latC != null && o.latO != null) L.polyline([[o.latO, o.lonO], [o.latC, o.lonC]], { color: '#d62828', weight: 2, dashArray: '4 4' }).addTo(fmap);
      pts.push([la, lo]);
    });
    fmap.on('popupopen', (e) => { const b = e.popup.getElement().querySelector('button[data-k]'); if (b) b.onclick = () => abrir(b.dataset.k); });
    if (pts.length) fmap.fitBounds(pts, { padding: [24, 24], maxZoom: 17 });
    const sin = filtrados().length - pts.length; if (sin) $f('#fRes').textContent += ` · ${sin} sin coordenadas (no salen en el mapa)`;
    setTimeout(() => fmap && fmap.invalidateSize(), 200);
  }
  function pintaLista() {
    const it = filtrados(); const L = $f('#fList'); if (!L) return;
    $f('#fRes').textContent = `${it.length} de ${ORDS.length} órdenes` + (it.length > 150 ? ' (se muestran las primeras 150; usa los filtros)' : '');
    L.innerHTML = it.slice(0, 150).map((o) => {
      const al = alerta(o), sf = sinFotos(o);
      return `<div class="fItem ${o.rev ? (al ? 'fRv fAlb' : 'fRv') : al ? 'fAl' : sf ? 'fSf' : ''}" data-k="${esc(o.k)}"><div><b>${esc(o.orden)}</b> · ${esc(CLASE_TXT[o.clase] || o.clase)} <span class="fb ${o.rev === 'ok' ? 'ok' : o.rev === 'obs' ? 'ob' : ''}">${o.rev === 'ok' ? '✓ Conforme' : o.rev === 'obs' ? '✎ Con observación' : ''}</span></div>
        <div class="small">Cuenta ${esc(o.cuenta)} · Medidor ${esc(o.medidor)}</div>
        <div class="small">${esc(o.tecnico)} · ${esc(fecha(o.ejecutada))}</div>
        <div class="small muted">${esc(o.direccion)}</div>
        <div class="small">${al ? '🟥 ' : ''}Cierre a ${mtxt(o.dCierre)} · foto más lejana ${mtxt(o.dMax)} · ${(o.fotos || []).length} foto(s)${sf ? ' ⚠ sin fotos' : ''}</div></div>`;
    }).join('');
    L.querySelectorAll('.fItem').forEach((d) => (d.onclick = () => abrir(d.dataset.k)));
  }

  /* ---------- detalle ---------- */
  async function abrir(k) {
    cur = ORDS.find((o) => o.k === k); if (!cur) return;
    urls.forEach((u) => URL.revokeObjectURL(u)); urls = [];
    const fs = await fPre('foto', k + '|'); const mp = Object.fromEntries(fs.map((f) => [f.key.slice(k.length + 1), f.blob]));
    const o = cur, ov = $f('#fiscDet');
    const al = alerta(o);
    ov.innerHTML = `<div class="fHead"><button class="btn small" id="fBack">← Volver</button> <b>${esc(CLASE_TXT[o.clase] || o.clase)} · ${esc(o.orden)}</b></div>
      <div class="card">
        ${al ? `<div class="alertBox">🟥 <b>ALERTA DE DISTANCIA:</b> el punto más lejano está a ${mtxt(o.dMax)} de la orden (límite ${UMB} m).</div>` : ''}
        <div class="big">Orden: <b>${esc(o.orden)}</b></div>
        <div>Cuenta: <b>${esc(o.cuenta)}</b> · Medidor: <b>${esc(o.medidor)}</b></div>
        <div>Cliente: ${esc(o.cliente)}</div>
        <div>Dirección: ${esc(o.direccion) || '—'}${o.mru ? ' · MRU ' + esc(o.mru) : ''}</div>
        <div>Técnico: <b>${esc(o.tecnico)}</b></div>
        <div>Ejecución: ${esc(fecha(o.ejecutada))} · ${esc(o.accion)}${o.lectura ? ' · Lectura ' + esc(o.lectura) : ''}</div>
        <div>Estado en SIS: ${esc(o.estado)}</div>
        ${o.obs ? `<div>Observación del técnico: <i>${esc(o.obs)}</i></div>` : ''}
        <div class="small muted">Orden: ${o.latO ?? '—'}, ${o.lonO ?? '—'}<br>Cierre: ${o.latC ?? '—'}, ${o.lonC ?? '—'} → <b>${mtxt(o.dCierre)}</b> de la orden</div>
      </div>
      <h3>Fotografías en SIS <span class="muted">(${(o.fotos || []).length})</span></h3>
      <div class="grid" id="fFotos">${(o.fotos || []).map((f, i) => {
        const b = mp[f.n]; if (!b) return `<div class="fFoto"><div class="muted small">Foto ${i + 1} no guardada</div></div>`;
        const u = URL.createObjectURL(b); urls.push(u);
        const d = o.dFotos[i];
        return `<div class="fFoto ${d != null && d > UMB ? 'fAl' : ''}"><img src="${u}" alt="Foto ${i + 1}" data-u="${u}"><div class="small">Foto ${i + 1} · a ${mtxt(d)}${d != null && d > UMB ? ' 🟥' : ''}</div></div>`;
      }).join('') || '<p class="muted">Esta orden no trae fotos en SIS.</p>'}</div>
      <h3>Revisión del fiscalizador</h3>
      <textarea id="fObs" rows="3" class="mat" style="width:100%" placeholder="Anota lo que encontraste (obligatorio si marcas con observación)">${esc(o.obsF)}</textarea>
      <div id="fMsg" class="alertBox" hidden></div>
      <button class="btn primary big" id="fOk">✓ Conforme</button>
      <button class="btn big" id="fOb">✎ Guardar con observación</button>`;
    ov.hidden = false; $f('#viewHome').hidden = true; window.scrollTo(0, 0);
    ov.querySelectorAll('img').forEach((im) => (im.onclick = () => { $f('#viewerImg').src = im.dataset.u; $f('#viewer').hidden = false; }));
    $f('#fBack').onclick = cerrar;
    $f('#fOk').onclick = () => guardarRev('ok'); $f('#fOb').onclick = () => guardarRev('obs');
  }
  function cerrar() { if (fmap) { fmap.remove(); fmap = null; } $f('#fiscDet').hidden = true; $f('#viewHome').hidden = false; cur = null; render(); }
  async function guardarRev(t) {
    const obs = $f('#fObs').value.trim();
    if (t === 'obs' && !obs) { const m = $f('#fMsg'); m.textContent = 'Escribe la observación antes de guardar.'; m.hidden = false; return; }
    cur.rev = t; cur.obsF = obs; cur.revTs = Date.now();
    const { dCierre, dFotos, dMax, ...limpio } = cur; await fPut('ord', limpio);
    cerrar();
  }

  /* ---------- Excel ---------- */
  async function xls(soloTec) {
    let it = ORDS.slice();
    if (soloTec) {
      let t = selTec;
      if (!t) {
        const tecs = [...new Set(ORDS.map((o) => o.tecnico).filter(Boolean))].sort();
        await aviso('Elige un técnico', 'Primero elige un técnico en el filtro "Técnico" y vuelve a tocar el botón. Tienes ' + tecs.length + ' técnicos cargados.'); return;
      }
      it = it.filter((o) => o.tecnico === t);
    }
    it.sort((a, b) => (a.tecnico || '').localeCompare(b.tecnico || '') || (a.ejecutada || '').localeCompare(b.ejecutada || ''));
    const H = ['N°', 'Tipo', 'Orden', 'Cuenta', 'Medidor', 'Cliente', 'Dirección', 'MRU', 'Técnico', 'Fecha y hora ejecución', 'Acción', 'Lectura', 'Lat. orden', 'Lon. orden', 'Lat. cierre', 'Lon. cierre', 'Dist. cierre-orden (m)', 'Dist. foto más lejana (m)', 'N° fotos', 'Alerta', 'Revisión', 'Observación del fiscalizador', 'Observación del técnico'];
    const W = [5, 12, 12, 14, 14, 28, 36, 10, 26, 18, 18, 10, 11, 11, 11, 11, 12, 12, 8, 22, 14, 36, 30];
    const rows = it.map((o, i) => [i + 1, CLASE_TXT[o.clase] || o.clase, o.orden, o.cuenta, o.medidor, o.cliente, o.direccion, o.mru, o.tecnico, fecha(o.ejecutada), o.accion, o.lectura, o.latO ?? '', o.lonO ?? '', o.latC ?? '', o.lonC ?? '', o.dCierre == null ? '' : Math.round(o.dCierre), o.dMax == null ? '' : Math.round(o.dMax), (o.fotos || []).length, alerta(o) ? 'ALERTA > ' + UMB + ' m' : sinFotos(o) ? 'SIN FOTOS' : '', o.rev === 'ok' ? 'Conforme' : o.rev === 'obs' ? 'Con observación' : 'Sin revisar', o.obsF || '', o.obs || '']);
    const nom = soloTec ? selTec.replace(/[^\w]+/g, '_') : 'TODOS';
    busy(true, 'Armando Excel…');
    try { download(new Blob([await buildXlsx(H, W, rows, 'Fiscalización cortes')], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `Fiscalizacion_cortes_${nom}_${hoy()}.xlsx`); }
    catch (e) { busy(false); await aviso('No se pudo armar el Excel', e.message || String(e)); return; }
    busy(false);
  }
  async function borrar() {
    const sinRev = ORDS.filter((o) => !o.rev).length;
    const r = await modal('Borrar datos de SIS', `<p>Se borrarán las ${ORDS.length} órdenes de SIS y sus fotos de este teléfono.${sinRev ? ' <b>' + sinRev + ' aún no están revisadas.</b>' : ''} Descarga antes el Excel. No se puede deshacer.</p>`, [['Cancelar', 0], ['Sí, borrar', 1, 'danger']]);
    if (r !== 1) return;
    await fClear('ord'); await fClear('foto'); ORDS = []; selTec = ''; selTipo = ''; selEst = 'todas'; render();
  }

  window.FISC_CUENTAS = async () => { if (!fdb) return []; if (!ORDS.length) await cargar(); return ORDS.map((o) => o.cuenta).filter(Boolean); };
  window.FISC_APPLY = async () => {
    if (!fdb) return 0; if (!ORDS.length) await cargar(); let n = 0;
    for (const o of ORDS) { const x = window.DIRGET && window.DIRGET(o.cuenta); if (x && x.t && o.direccion !== x.t) { o.direccion = x.t; o.dirReal = 1; const { dCierre, dFotos, dMax, ...limpio } = o; await fPut('ord', limpio); n++; } }
    if ($f('#tabFisc') && !$f('#tabFisc').hidden) render();
    return n;
  };

  /* ---------- integración con la app ---------- */
  function montar() {
    const tabs = document.querySelector('.tabs'); if (!tabs || $f('#tabFiscBtn')) return;
    const b = document.createElement('button'); b.id = 'tabFiscBtn'; b.dataset.tab = 'fisc'; b.textContent = 'Fiscalizar SIS'; b.hidden = true; tabs.appendChild(b);
    const sec = document.createElement('div'); sec.id = 'tabFisc'; sec.hidden = true; $f('#viewHome').appendChild(sec);
    const ov = document.createElement('section'); ov.id = 'fiscDet'; ov.hidden = true; document.querySelector('main').appendChild(ov);
    const zi = document.createElement('input'); zi.type = 'file'; zi.id = 'fZipIn'; zi.accept = '.zip,application/zip'; zi.multiple = true; zi.hidden = true; document.body.appendChild(zi);
    zi.onchange = async () => { const f = [...zi.files]; zi.value = ''; if (f.length) await cargarZip(f); };
    // pestañas existentes: ocultar la nuestra; la nuestra: ocultar las demás
    document.querySelectorAll('.tabs button:not(#tabFiscBtn)').forEach((x) => x.addEventListener('click', () => { sec.hidden = true; }));
    b.onclick = () => {
      document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
      ['#tabOrdenes', '#tabMapa', '#tabReporte'].forEach((s) => { $f(s).hidden = true; });
      if (typeof stopGPS === 'function' && tabActual === 'mapa') stopGPS('mapa');
      tabActual = 'fisc'; sec.hidden = false; cargar().then(render);
    };
    window.addEventListener('popstate', () => { if (!ov.hidden) { ov.hidden = true; $f('#viewHome').hidden = false; } });
  }
  function sync() { const b = $f('#tabFiscBtn'); if (!b) return; b.hidden = MOD !== MODF; $f('#tabFisc').hidden = true; $f('#fiscDet').hidden = true; }
  (async function init() {
    try { fdb = await openF(); await cargar(); } catch (_) { return; }
    montar();
    const e0 = enterMod; enterMod = function (m, p) { e0(m, p); sync(); };
    const s0 = showMenu; showMenu = function () { s0(); sync(); };
  })();
})();
