'use strict';
/* ===== Fiscalización de Cortes y reconexiones con datos de SIS Ecuador =====
   Lee el ZIP que genera el código de SIS (índice + fotos). Guarda todo en su propia base (campo-eeq-fisc),
   sin tocar las órdenes ni las fotos del técnico de la app. */
(function () {
  const esL = () => typeof MOD !== 'undefined' && MOD === 'lect';   // módulo de Lecturas (si no, Cortes y reconexiones)
  const enMod = (o) => (esL() ? o.clase === 'LECT' : o.clase !== 'LECT');
  const NOVEDADES = ['Acción incorrecta: corte al disyuntor', 'Acción incorrecta: corte al medidor', 'Acción incorrecta: corte a la caja de distribución', 'Corte ficticio: no se evidencia acción de corte', 'Corte mal realizado: solo baja pastillas de disyuntor'];
  const NOVEDADES_L = ['Foto oscura: no se distingue la lectura', 'Foto borrosa: no se distingue la lectura', 'Lectura no coincide con la foto', 'Foto no corresponde al medidor', 'Novedad mal aplicada: el medidor sí se podía leer', 'Evidencia tomada lejos del predio', 'Novedad sin foto de sustento'];
  const MAXF = 3;                                    // fotos del fiscalizador por orden
  const CLASE_TXT = { LECT: 'Lectura', DC01: 'Corte', RC01: 'Reconexión', CADE: 'Notificación', DCDE: 'Retiro', '': 'Orden SIS' };
  let fdb = null, vista = 'lista', fmap = null, ORDS = [], UMB = 50, UMBC = 50, UMBL = 100, ALL = [], mapView = null, scrollY = 0, alcSel = '', selTec = '', selTipo = '', selEst = 'todas', cur = null, urls = [];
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
  const sinFotos = (o) => (o.clase === 'LECT' ? !(o.fotos || []).length && /NOVEDAD|OBSERVACION/.test(o.motivo || '') : !(o.fotos || []).length);
  const malaFoto = (o) => (o.fotos || []).some((f) => f.flag);
  const esRel = (o) => !!(o.codNov || o.obs || malaFoto(o) || alerta(o));
  const noReal = (o) => /no\s*realizad/i.test(o.accion || '');
  const TIPOS = [['DC01', 'Cortes'], ['RC01', 'Reconexiones'], ['DCDE', 'Retiros'], ['NOREAL', 'No realizadas']];
  const deTipo = (o, t) => {
    if (t === 'NOREAL') return noReal(o);
    if (t === 'L:NOV') return !!o.codNov; if (t === 'L:OBS') return !!o.obs; if (t === 'L:CAL') return malaFoto(o);
    if (t === 'L:OSC') return (o.fotos || []).some((f) => /OSCURA/.test(f.flag || '')); if (t === 'L:BOR') return (o.fotos || []).some((f) => /BORROSA/.test(f.flag || ''));
    if (t === 'L:REL') return esRel(o);
    if (/^Z\d+$/.test(t)) return o.codNov === t;
    return o.clase === t;
  };
  const incompleta = (o) => (o.nFalt || 0) > 0;       // el índice dice que hay fotos que NO están guardadas en el teléfono
  const limpio = (o) => { const { dCierre, dFotos, dMax, nOk, nFalt, ...r } = o; return r; };

  /* ---------- carga del ZIP de lecturas (script SIS_lecturas_consola) ---------- */
  async function cargarLect(z, idx) {
    const rows = parseCSV(await idx.async('string')); const H = rows[0].map((h) => h.trim()); const ix = (n) => H.indexOf(n);
    let n = 0, a = 0, f = 0;
    for (const r of rows.slice(1)) {
      if (!r.length || !r[ix('id')]) continue;
      const g = (c) => (r[ix(c)] ?? '').trim(); const k = 'LECT|' + g('id');
      const nombres = g('fotos') ? g('fotos').split('|') : []; const cals = g('calidad_brillo_nitidez_aviso') ? g('calidad_brillo_nitidez_aviso').split('|') : [];
      const fotos = nombres.map((nm) => { const m = nm.match(/_(\d+)\.\w+$/); const c = (cals[(m ? +m[1] : 1) - 1] || '').split('~'); return { n: nm, lat: null, lon: null, utc: '', br: num(c[0]), ni: num(c[1]), flag: c[2] || '' }; });
      const prev = await fGet('ord', k); const dr = window.DIRGET ? window.DIRGET(g('cuenta')) : null;
      const o = { k, orden: g('id'), clase: 'LECT', cuenta: g('cuenta'), medidor: g('medidor'), cliente: g('cliente'), direccion: (dr && dr.t) || g('direccion'), dirReal: dr && dr.t ? 1 : 0, mru: g('mru'), porcion: g('porcion'), secuencia: g('secuencia'), tecnico: g('tecnico'), estado: g('estado'), accion: g('tipo_trabajo'), lectura: g('lectura'), codNov: g('codigo_novedad'), nomNov: g('nombre_novedad'), obs: g('observacion'), motivo: g('motivo'), nSis: +g('n_fotos_sis') || 0, ejecutada: g('fecha_registro_ec'), latO: dr && dr.la != null ? dr.la : null, lonO: dr && dr.lo != null ? dr.lo : null, latC: num(g('lat_evidencia')), lonC: num(g('lon_evidencia')), fotos, rev: prev ? prev.rev : '', obsF: prev ? prev.obsF : '', novedad: prev ? prev.novedad || '' : '', fiscF: prev ? prev.fiscF || [] : [], revTs: prev ? prev.revTs : 0 };
      await fPut('ord', o); if (prev) a++; else n++;
      for (const ft of fotos) {
        const zf = z.file(ft.n); if (!zf) continue;
        const u8 = await zf.async('uint8array'); const t = /\.png$/i.test(ft.n) ? 'image/png' : /\.webp$/i.test(ft.n) ? 'image/webp' : 'image/jpeg';
        await fPut('foto', { key: k + '|' + ft.n, blob: new Blob([u8], { type: t }) }); f++;
      }
    }
    return { n, a, f };
  }

  /* ---------- carga del ZIP ---------- */
  async function cargarZip(files) {
    busy(true, 'Leyendo ZIP de SIS…');
    let nuevas = 0, actual = 0, fotosN = 0, sinIdx = [], viejo = 0;
    try {
      for (const file of files) {
        const z = await JSZip.loadAsync(file);
        const idxL = z.file('_indice_lecturas.csv');
        if (idxL) { const rl = await cargarLect(z, idxL); nuevas += rl.n; actual += rl.a; fotosN += rl.f; continue; }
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
          const o = { k, orden: g('orden'), clase: g('clase'), cuenta: g('cuenta'), medidor: g('medidor'), cliente: g('cliente'), direccion: (dr && dr.t) || g('direccion'), dirReal: dr && dr.t ? 1 : 0, mru: g('mru'), tecnico: g('tecnico'), estado: g('estado'), accion: g('accion'), lectura: g('lectura'), obs: g('observacion'), ejecutada: g('ejecutada_utc'), latO: num(g('lat_orden')), lonO: num(g('lon_orden')), latC: num(g('lat_cierre')), lonC: num(g('lon_cierre')), fotos, rev: prev ? prev.rev : '', obsF: prev ? prev.obsF : '', novedad: prev ? prev.novedad || '' : '', fiscF: prev ? prev.fiscF || [] : [], revTs: prev ? prev.revTs : 0 };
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
    { const nf = ORDS.reduce((a, o) => a + (o.nFalt || 0), 0), no = ORDS.filter(incompleta).length; if (nf) l.push(`⚠ Faltan ${nf} fotos de ${no} órdenes: están en otra parte del ZIP (_p1, _p2, _p3…). Carga las partes que falten.`); else if (ORDS.length) l.push('✔ Todas las fotos del índice están guardadas.'); }
    if (viejo) l.push('⚠ Este ZIP es de la primera versión del código de SIS: no trae dirección, cliente ni coordenadas de la orden, por eso no hay distancias. Genera uno nuevo con SIS_fotos_consola_v2.js.');
    if (sinIdx.length) l.push('Sin índice (no es un ZIP de SIS): ' + sinIdx.join(', '));
    await aviso('ZIP cargado', l);
  }
  async function cargar() {
    ALL = await fAll('ord');
    const uc = await fGet('kv', 'umbral2'); if (uc > 0) UMBC = uc; const ul = await fGet('kv', 'umbralL'); if (ul > 0) UMBL = ul;
    UMB = esL() ? UMBL : UMBC;
    ORDS = ALL.filter(enMod).map(calc);
    const have = new Set(await fq(fdb.transaction('foto').objectStore('foto').getAllKeys()));
    ORDS.forEach((o) => { calc(o); const t = (o.fotos || []).length; o.nOk = (o.fotos || []).filter((f) => have.has(o.k + '|' + f.n)).length; o.nFalt = t - o.nOk; });
  }

  /* ---------- vista ---------- */
  function filtrados() {
    const q = ($f('#fQ')?.value || '').trim().toLowerCase();
    return ORDS.filter((o) => {
      if (selTec && o.tecnico !== selTec) return false;
      if (selTipo && !deTipo(o, selTipo)) return false;
      if (selEst === 'alerta' && !alerta(o)) return false;
      if (selEst === 'sinrev' && o.rev) return false;
      if (selEst === 'rev' && !o.rev) return false;
      if (selEst === 'sinfoto' && !(incompleta(o) || sinFotos(o))) return false;
      if (q && !(o.orden + ' ' + o.medidor + ' ' + o.cuenta + ' ' + o.cliente + ' ' + o.direccion).toLowerCase().includes(q)) return false;
      return true;
    }).sort((a, b) => (a.tecnico || '').localeCompare(b.tecnico || '') || (a.ejecutada || '').localeCompare(b.ejecutada || ''));
  }
  const tiposL = () => {
    const f = [['L:REL', 'Lo importante: novedad, observación, foto mala o alerta'], ['L:NOV', 'Con novedad (cualquier código)'], ['L:OBS', 'Con observación del técnico'], ['L:CAL', 'Foto oscura o borrosa'], ['L:OSC', 'Foto oscura'], ['L:BOR', 'Foto borrosa']].map(([v, t]) => [v, t + ' (' + ORDS.filter((o) => deTipo(o, v)).length + ')']);
    const cods = {}; ORDS.forEach((o) => { if (o.codNov) { const c = cods[o.codNov] || (cods[o.codNov] = { n: 0, t: o.nomNov || '' }); c.n++; } });
    return f.concat(Object.keys(cods).sort().map((c) => [c, c + ' · ' + String(cods[c].t).replace(/ (NO|SI) LECTURA$/, '').slice(0, 40) + ' (' + cods[c].n + ')']));
  };
  const optList = (arr, sel, todas) => `<option value="">${todas}</option>` + arr.map(([v, t]) => `<option value="${esc(v)}"${v === sel ? ' selected' : ''}>${esc(t)}</option>`).join('');
  function render() {
    const box = $f('#tabFisc'); if (!box) return;
    const tecs = [...new Set(ORDS.map((o) => o.tecnico).filter(Boolean))].sort();
    const keep = $f('#fQ') ? $f('#fQ').value : '';
    const na = ORDS.filter(alerta).length, nr = ORDS.filter((o) => o.rev).length;
    const nInc = ORDS.filter(incompleta).length, nFal = ORDS.reduce((a, o) => a + (o.nFalt || 0), 0), nSin = ORDS.filter(sinFotos).length;
    const dd = ORDS.map((o) => o.dCierre).filter((x) => x != null).sort((a, b) => a - b); const med = dd.length ? Math.round(dd[Math.floor(dd.length / 2)]) : null;
    box.innerHTML = `
      <div class="card">
        <b>${ORDS.length} órdenes de SIS cargadas.</b> <span class="muted">En alerta: ${na} · Revisadas: ${nr}</span>
        ${esL() && ORDS.length ? `<div class="small muted">Con novedad: ${ORDS.filter((o) => o.codNov).length} · Con observación del técnico: ${ORDS.filter((o) => o.obs).length} · Fotos oscuras o borrosas: ${ORDS.filter(malaFoto).length}${ORDS.some((o) => o.latO == null && o.latC != null) ? ' · ⚠ Sin referencia de catastro: ' + ORDS.filter((o) => o.latO == null && o.latC != null).length : ''}</div>` : ''}
        ${nFal ? `<div class="alertBox">⚠ Faltan <b>${nFal}</b> fotos de <b>${nInc}</b> órdenes: no están en los ZIP que cargaste (suelen estar en otra parte: _p1, _p2, _p3…). Carga la parte que falta.</div>` : ORDS.length ? '<div class="small" style="color:#1b7f3b">✔ Todas las fotos del índice están guardadas.</div>' : ''}
        ${nSin ? `<div class="small muted">${nSin} órdenes no traen fotos en SIS.</div>` : ''}
        ${med != null ? `<div class="small muted">Distancia típica ${esL() ? 'evidencia–catastro' : 'cierre–orden'}: ${med} m (mitad de las órdenes está a menos de eso).</div>` : ''}
        <button class="btn primary" id="fCarga">${ORDS.length ? 'Cargar otro ZIP de SIS' : 'Cargar ZIP de SIS'}</button>
        <div class="umbralBox">🟥 Alerta si ${esL() ? 'la evidencia de la lectura queda' : 'el cierre o alguna foto queda'} a más de <input id="fUmb" type="number" min="1" step="1" value="${UMB}"> m ${esL() ? 'de la coordenada del catastro' : 'del punto de la orden'}.<div class="small muted">${esL() ? 'La mitad de las lecturas queda a menos de 17 m del catastro y el 90 % a menos de ~100 m; por eso el límite empieza en 100 m. Para medir la distancia hay que cargar el catastro con "📍 Cargar direcciones".' : 'La coordenada de la orden tiene un error normal de unos 10–20 m, por eso el límite empieza en 50 m.'}</div></div>
      </div>
      <div ${ORDS.length ? '' : 'hidden'}>
        <div class="fRow"><label class="small">Técnico<select id="fTec">${optList(tecs.map((t) => [t, t + ' (' + ORDS.filter((o) => o.tecnico === t).length + ')']), selTec, 'Todos los técnicos')}</select></label>
        <label class="small">${esL() ? 'Novedad' : 'Tipo'}<select id="fTipo">${esL() ? optList(tiposL(), selTipo, 'Todas las lecturas (' + ORDS.length + ')') : optList(TIPOS.map(([v, t]) => [v, t + ' (' + ORDS.filter((o) => deTipo(o, v)).length + ')']), selTipo, 'Todos los tipos (' + ORDS.length + ')')}</select></label></div>
        <div class="fRow"><label class="small">Mostrar<select id="fEst">${[['todas', 'Todas'], ['alerta', '🟥 En alerta'], ['sinrev', 'Sin revisar'], ['rev', 'Revisadas'], ['sinfoto', 'Fotos incompletas o sin fotos']].map(([v, t]) => `<option value="${v}"${v === selEst ? ' selected' : ''}>${t}</option>`).join('')}</select></label></div>
        <input id="fQ" type="search" placeholder="Buscar orden, medidor, cuenta, cliente o dirección" autocomplete="off" value="${esc(keep)}">
        <div class="fRow"><button class="btn small ${vista === 'lista' ? 'primary' : ''}" id="fVL">☰ Lista</button><button class="btn small ${vista === 'mapa' ? 'primary' : ''}" id="fVM">🗺 Mapa</button></div>
        <div id="fRes" class="muted small"></div>
        <div id="fMapBox" ${vista === 'mapa' ? '' : 'hidden'}><div id="fMap" style="height:62vh;border-radius:10px"></div><p class="muted small">Relleno: 🟩 conforme · 🟧 con observación · 🟥 en alerta sin revisar · 🟪 con novedad (lecturas) · 🟠 foto oscura/borrosa · 🔵 sin revisar. Un borde rojo grueso indica que sigue pasando el límite de distancia aunque ya esté revisada. Toca un punto y luego "Abrir".</p></div>
        <div id="fList" ${vista === 'lista' ? '' : 'hidden'}></div>
        <div class="card"><label class="lbl">Reporte Excel</label>
          <button class="btn primary" id="fXlsTec">Excel del técnico elegido</button>
          <button class="btn" id="fXlsTodo">Excel de todos los técnicos</button>
          <p class="muted small">Una fila por orden, ordenadas por técnico: distancias, alerta, revisión, novedad y comentario. Sin técnico elegido, el primer botón te lo pide.</p>
          <label class="lbl" style="margin-top:10px">Reporte con fotos (ZIP: Excel + una carpeta por orden con las fotos de SIS y las tuyas)</label>
          <label class="small">Órdenes incluidas<select id="fAlc" class="mat" style="width:100%">${esL() ? '<option value="rel">Todo lo importante (novedad, observación, foto mala o alerta)</option>' : ''}<option value="obs">Solo las revisadas con observación</option><option value="rev">Todas las revisadas</option><option value="todas">Todas las órdenes</option></select></label>
          <button class="btn primary" id="fZipTec">Reporte con fotos del técnico elegido</button>
          <button class="btn" id="fZipTodo">Reporte con fotos de todos los técnicos</button>
          <button class="btn danger small" id="fBorrar">Borrar datos de SIS del teléfono…</button></div>
      </div>`;
    $f('#fCarga').onclick = () => $f('#fZipIn').click();
    $f('#fUmb').onchange = async (e) => { const v = parseFloat(e.target.value); if (v > 0) { UMB = v; if (esL()) UMBL = v; else UMBC = v; await fPut('kv', v, esL() ? 'umbralL' : 'umbral2'); ORDS.forEach(calc); render(); } };
    if (!ORDS.length) return;
    $f('#fTec').onchange = (e) => { selTec = e.target.value; mapView = null; render(); };
    $f('#fTipo').onchange = (e) => { selTipo = e.target.value; mapView = null; render(); };
    $f('#fEst').onchange = (e) => { selEst = e.target.value; mapView = null; render(); };
    $f('#fQ').oninput = pintaLista;
    $f('#fVL').onclick = () => { vista = 'lista'; render(); }; $f('#fVM').onclick = () => { vista = 'mapa'; render(); };
    $f('#fXlsTec').onclick = () => xls(true); $f('#fXlsTodo').onclick = () => xls(false); $f('#fZipTec').onclick = () => reporteZip(true); $f('#fZipTodo').onclick = () => reporteZip(false); if (alcSel) $f('#fAlc').value = alcSel; else if (esL()) $f('#fAlc').value = 'rel'; $f('#fAlc').onchange = (e) => { alcSel = e.target.value; }; $f('#fBorrar').onclick = borrar;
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
      const col = o.rev === 'ok' ? '#2f9e44' : o.rev === 'obs' ? '#f08c00' : alerta(o) ? '#d62828' : o.codNov ? '#7048e8' : malaFoto(o) ? '#e8590c' : '#1c7ed6';
      const m = L.circleMarker([la, lo], { radius: 8, color: alerta(o) ? '#d62828' : '#fff', weight: alerta(o) ? 4 : 2, fillColor: col, fillOpacity: 0.95 }).addTo(fmap);
      m.bindPopup(`<b>${esc(o.orden)}</b> · ${esc(CLASE_TXT[o.clase] || o.clase)}<br>${esc(o.tecnico)}<br>${o.codNov ? '<b>' + esc(o.codNov) + '</b> ' + esc(o.nomNov).slice(0, 40) + '<br>' : ''}${o.clase === 'LECT' ? 'Evidencia' : 'Cierre'} a ${mtxt(o.dCierre)}<br><button class="btn small" data-k="${esc(o.k)}">Abrir</button>`);
      if (alerta(o) && o.latC != null && o.latO != null) L.polyline([[o.latO, o.lonO], [o.latC, o.lonC]], { color: '#d62828', weight: 2, dashArray: '4 4' }).addTo(fmap);
      pts.push([la, lo]);
    });
    fmap.on('popupopen', (e) => { const b = e.popup.getElement().querySelector('button[data-k]'); if (b) b.onclick = () => abrir(b.dataset.k); });
    if (mapView) fmap.setView(mapView.c, mapView.z, { animate: false });
    else if (pts.length) fmap.fitBounds(pts, { padding: [24, 24], maxZoom: 17 });
    fmap.on('moveend', () => { mapView = { c: fmap.getCenter(), z: fmap.getZoom() }; });
    const sin = filtrados().length - pts.length; if (sin) $f('#fRes').textContent += ` · ${sin} sin coordenadas (no salen en el mapa)`;
    setTimeout(() => fmap && fmap.invalidateSize(), 200);
  }
  function pintaLista() {
    const it = filtrados(); const L = $f('#fList'); if (!L) return;
    $f('#fRes').textContent = `${it.length} de ${ORDS.length} órdenes` + (it.length > 150 ? ' (se muestran las primeras 150; usa los filtros)' : '');
    L.innerHTML = it.slice(0, 150).map((o) => {
      const al = alerta(o), sf = sinFotos(o) || incompleta(o);
      if (o.clase === 'LECT') {
        const mf = (o.fotos || []).filter((f) => f.flag).map((f) => f.flag).join(', ');
        return `<div class="fItem ${o.rev ? (al ? 'fRv fAlb' : 'fRv') : al ? 'fAl' : o.codNov ? 'fNv' : mf ? 'fSf' : ''}" data-k="${esc(o.k)}"><div><b>Medidor ${esc(o.medidor)}</b> · Cuenta ${esc(o.cuenta)} <span class="fb ${o.rev === 'ok' ? 'ok' : o.rev === 'obs' ? 'ob' : ''}">${o.rev === 'ok' ? '✓ Conforme' : o.rev === 'obs' ? '✎ Con observación' : ''}</span></div>
        <div class="small">${esc(o.tecnico)} · ${esc(fecha(o.ejecutada))} · MRU ${esc(o.mru)}${o.lectura !== '' ? ' · Lectura ' + esc(o.lectura) : ''}</div>
        <div class="small muted">${esc(o.direccion)}</div>
        ${o.codNov ? `<div class="small"><b>${esc(o.codNov)}</b> · ${esc(o.nomNov)}</div>` : ''}
        ${o.obs ? `<div class="small">📝 <i>${esc(o.obs)}</i></div>` : ''}
        <div class="small">${al ? '🟥 ' : ''}${o.dCierre != null ? 'Evidencia a ' + mtxt(o.dCierre) + ' del catastro' : o.latO == null ? 'Sin coordenada de catastro (carga el catastro)' : 'Sin coordenada de evidencia'}${mf ? ' · 📷 ⚠ ' + esc(mf) : ''}${sinFotos(o) ? ' · ⚠ sin fotos' : incompleta(o) ? ' · ⚠ faltan ' + o.nFalt + ' foto(s)' : ''}${o.novedad ? '<br><b>' + esc(o.novedad) + '</b>' : ''}</div></div>`;
      }
      return `<div class="fItem ${o.rev ? (al ? 'fRv fAlb' : 'fRv') : al ? 'fAl' : sf ? 'fSf' : ''}" data-k="${esc(o.k)}"><div><b>${esc(o.orden)}</b> · ${esc(CLASE_TXT[o.clase] || o.clase)} <span class="fb ${o.rev === 'ok' ? 'ok' : o.rev === 'obs' ? 'ob' : ''}">${o.rev === 'ok' ? '✓ Conforme' : o.rev === 'obs' ? '✎ Con observación' : ''}</span></div>
        <div class="small">Cuenta ${esc(o.cuenta)} · Medidor ${esc(o.medidor)}</div>
        <div class="small">${esc(o.tecnico)} · ${esc(fecha(o.ejecutada))}</div>
        <div class="small muted">${esc(o.direccion)}</div>
        <div class="small">${al ? '🟥 ' : ''}Cierre a ${mtxt(o.dCierre)} · foto más lejana ${mtxt(o.dMax)} · ${o.nOk ?? (o.fotos || []).length} de ${(o.fotos || []).length} foto(s)${sinFotos(o) ? ' ⚠ sin fotos en SIS' : incompleta(o) ? ' ⚠ faltan ' + o.nFalt : ''}${o.novedad ? '<br><b>' + esc(o.novedad) + '</b>' : ''}</div></div>`;
    }).join('');
    L.querySelectorAll('.fItem').forEach((d) => (d.onclick = () => abrir(d.dataset.k)));
  }

  /* ---------- detalle ---------- */
  const fDel = (key) => fq(fdb.transaction('foto', 'readwrite').objectStore('foto').delete(key));
  async function reducir(file) {                       // foto del fiscalizador: máx. 1280 px, JPG calidad 0.78
    try {
      const bmp = await createImageBitmap(file); const k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); bmp.close && bmp.close();
      const b = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.78)); if (b && b.size) return b;
    } catch (_) { /* queda la original */ }
    return file;
  }
  async function abrir(k) {
    cur = ORDS.find((o) => o.k === k); if (!cur) return;
    scrollY = window.scrollY;
    urls.forEach((u) => URL.revokeObjectURL(u)); urls = [];
    const fs = await fPre('foto', k + '|'); const mp = Object.fromEntries(fs.map((f) => [f.key.slice(k.length + 1), f.blob]));
    const o = cur, ov = $f('#fiscDet');
    if (!o.fiscF) o.fiscF = [];
    const al = alerta(o);
    ov.innerHTML = `<div class="fHead"><button class="btn small" id="fBack">← Volver</button> <b>${esc(CLASE_TXT[o.clase] || o.clase)} · ${esc(o.orden)}</b></div>
      ${(o.latO ?? o.latC) != null && (o.lonO ?? o.lonC) != null ? `<a class="btn primary" target="_blank" rel="noopener" href="https://www.google.com/maps?q=${o.latO ?? o.latC},${o.lonO ?? o.lonC}">🧭 Ir en Google Maps</a>` : '<div class="muted small">Esta orden no trae coordenadas para Google Maps.</div>'}
      <div class="card">
        ${al ? `<div class="alertBox">🟥 <b>ALERTA DE DISTANCIA:</b> ${o.clase === 'LECT' ? 'la evidencia de la lectura está a ' + mtxt(o.dMax) + ' de la coordenada del catastro' : 'el punto más lejano está a ' + mtxt(o.dMax) + ' de la orden'} (límite ${UMB} m).</div>` : ''}
        ${o.clase === 'LECT' && malaFoto(o) ? `<div class="alertBox">📷 <b>FOTO ${(o.fotos || []).filter((f) => f.flag).map((f) => f.flag).join(' / ')}</b> detectada automáticamente. Mira la foto y confirma.</div>` : ''}
        <div class="big">Orden: <b>${esc(o.orden)}</b></div>
        <div>Cuenta: <b>${esc(o.cuenta)}</b> · Medidor: <b>${esc(o.medidor)}</b></div>
        <div>Cliente: ${esc(o.cliente)}</div>
        <div>Dirección: ${esc(o.direccion) || '—'}${o.mru ? ' · MRU ' + esc(o.mru) : ''}</div>
        <div>Técnico: <b>${esc(o.tecnico)}</b></div>
        <div>Ejecución: ${esc(fecha(o.ejecutada))} · ${esc(o.accion)}${o.lectura ? ' · Lectura ' + esc(o.lectura) : ''}</div>
        <div>Estado en SIS: ${esc(o.estado)}</div>
        ${o.clase === 'LECT' ? `<div>Porción ${esc(o.porcion)} · Secuencia ${esc(o.secuencia)}${o.lectura !== '' ? ' · Lectura <b>' + esc(o.lectura) + '</b>' : ''}</div>${o.codNov ? `<div>Novedad: <b>${esc(o.codNov)}</b> · ${esc(o.nomNov)}</div>` : '<div class="muted small">Sin código de novedad.</div>'}` : ''}
        ${o.obs ? `<div>Observación del técnico: <i>${esc(o.obs)}</i></div>` : ''}
        <div class="small muted">${o.clase === 'LECT' ? 'Catastro' : 'Orden'}: ${o.latO ?? '—'}, ${o.lonO ?? '—'}<br>${o.clase === 'LECT' ? 'Evidencia' : 'Cierre'}: ${o.latC ?? '—'}, ${o.lonC ?? '—'} → <b>${mtxt(o.dCierre)}</b> ${o.clase === 'LECT' ? 'del catastro' : 'de la orden'}</div>
      </div>
      <h3>Fotografías en SIS <span class="muted">(${o.nOk ?? 0} de ${(o.fotos || []).length} guardadas${o.clase === 'LECT' && o.nSis ? ' · la lectura tiene ' + o.nSis + ' en SIS' : ''})</span></h3>
      ${incompleta(o) ? `<div class="alertBox">⚠ Faltan ${o.nFalt} foto(s) de esta orden: están en otra parte del ZIP. Carga la parte que falta.</div>` : ''}
      <div class="grid" id="fFotos">${(o.fotos || []).map((f, i) => {
        const b = mp[f.n]; if (!b) return `<div class="fFoto"><div class="muted small">Foto ${i + 1} no guardada</div></div>`;
        const u = URL.createObjectURL(b); urls.push(u);
        const d = o.dFotos[i];
        return `<div class="fFoto ${(d != null && d > UMB) || f.flag ? 'fAl' : ''}"><img src="${u}" alt="Foto ${i + 1}" data-u="${u}"><div class="small">${o.clase === 'LECT' ? `Foto · brillo ${f.br ?? '—'} · nitidez ${f.ni ?? '—'}${f.flag ? ' ⚠ ' + esc(f.flag) : ' ✔'}` : `Foto ${i + 1} · a ${mtxt(d)}${d != null && d > UMB ? ' 🟥' : ''}`}</div></div>`;
      }).join('') || (o.clase === 'LECT' ? '<p class="muted">Esta lectura no trae fotos en el reporte (solo se guardan las de lecturas con novedad, observación o foto oscura/borrosa).</p>' : '<p class="muted">Esta orden no trae fotos en SIS.</p>')}</div>
      <h3>Fotografías del fiscalizador <span class="muted" id="fFcnt"></span></h3>
      <div class="grid" id="fFis"></div>
      <button class="btn small" id="fAddF">📷 Agregar foto</button>
      <input type="file" id="fFin" accept="image/*" multiple hidden>
      <h3>Revisión del fiscalizador</h3>
      <label class="small">Novedad (lista)<select id="fNov" class="mat" style="width:100%"><option value="">— Sin novedad de la lista —</option>${(esL() ? NOVEDADES_L : NOVEDADES).map((n) => `<option${n === o.novedad ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
      <label class="small">Comentario adicional (escribe lo que necesites)</label>
      <textarea id="fObs" rows="3" class="mat" style="width:100%" placeholder="Opcional si elegiste una novedad de la lista">${esc(o.obsF)}</textarea>
      <div id="fMsg" class="alertBox" hidden></div>
      <button class="btn primary big" id="fOk">✓ Conforme</button>
      <button class="btn big" id="fOb">✎ Guardar con observación</button>`;
    ov.hidden = false; $f('#viewHome').hidden = true; window.scrollTo(0, 0);
    ov.querySelectorAll('#fFotos img').forEach((im) => (im.onclick = () => { $f('#viewerImg').src = im.dataset.u; $f('#viewer').hidden = false; }));
    const pintaFis = () => {
      $f('#fFcnt').textContent = `(${o.fiscF.length} de ${MAXF})`; $f('#fAddF').hidden = o.fiscF.length >= MAXF;
      $f('#fFis').innerHTML = o.fiscF.map((n, i) => { const b = mp[n]; if (!b) return ''; const u = URL.createObjectURL(b); urls.push(u); return `<div class="fFoto"><img src="${u}" data-u="${u}" alt="Foto fiscalizador ${i + 1}"><div class="small">Fiscalizador ${i + 1} <button class="btn small danger" data-del="${i}" style="width:auto;margin:0 0 0 6px;padding:2px 8px">✕</button></div></div>`; }).join('');
      $f('#fFis').querySelectorAll('img').forEach((im) => (im.onclick = () => { $f('#viewerImg').src = im.dataset.u; $f('#viewer').hidden = false; }));
      $f('#fFis').querySelectorAll('button[data-del]').forEach((bt) => (bt.onclick = async () => {
        const n = o.fiscF[+bt.dataset.del]; if (!(await modal('Quitar foto', '<p>¿Quitar esta foto del fiscalizador?</p>', [['Cancelar', 0], ['Quitar', 1, 'danger']]) === 1)) return;
        await fDel(o.k + '|' + n); delete mp[n]; o.fiscF = o.fiscF.filter((x) => x !== n); await fPut('ord', limpio(o)); pintaFis();
      }));
    };
    pintaFis();
    $f('#fAddF').onclick = () => {
      if (!window.CAMARA_APP) return $f('#fFin').click();      // cámara de la app (con botón Galería), igual que en Notificaciones
      window.CAMARA_APP('Fiscalizador · ' + o.orden, async (foto) => {
        if (o.fiscF.length >= MAXF) return;
        let n = 1; while (o.fiscF.includes(`FISCALIZADOR_${n}.jpg`)) n++;
        const name = `FISCALIZADOR_${n}.jpg`; const b = await reducir(foto);
        await fPut('foto', { key: o.k + '|' + name, blob: b }); mp[name] = b; o.fiscF.push(name);
        await fPut('ord', limpio(o)); pintaFis();
      });
    };
    $f('#fFin').onchange = async (e) => {
      const files = [...e.target.files].slice(0, MAXF - o.fiscF.length); e.target.value = '';
      for (const f of files) {
        let n = 1; while (o.fiscF.includes(`FISCALIZADOR_${n}.jpg`)) n++;
        const name = `FISCALIZADOR_${n}.jpg`; const b = await reducir(f);
        await fPut('foto', { key: o.k + '|' + name, blob: b }); mp[name] = b; o.fiscF.push(name);
      }
      await fPut('ord', limpio(o)); pintaFis();
    };
    $f('#fBack').onclick = cerrar;
    $f('#fOk').onclick = () => guardarRev('ok'); $f('#fOb').onclick = () => guardarRev('obs');
  }
  function cerrar() {
    if (fmap) { fmap.remove(); fmap = null; } $f('#fiscDet').hidden = true; $f('#viewHome').hidden = false; cur = null; render();
    setTimeout(() => window.scrollTo(0, scrollY), 0);      // vuelve al mismo lugar de la lista / del mapa
  }
  async function guardarRev(t) {
    const obs = $f('#fObs').value.trim(), nov = $f('#fNov').value; const m = $f('#fMsg');
    if (t === 'obs' && !obs && !nov) { m.textContent = 'Elige una novedad de la lista o escribe la observación antes de guardar.'; m.hidden = false; return; }
    if (t === 'ok' && nov) { m.textContent = 'Elegiste una novedad: usa "Guardar con observación", o quita la novedad para marcar Conforme.'; m.hidden = false; return; }
    cur.rev = t; cur.obsF = obs; cur.novedad = t === 'obs' ? nov : ''; cur.revTs = Date.now();
    await fPut('ord', limpio(cur));
    cerrar();
  }

  /* ---------- Excel y reporte con fotos ---------- */
  const safe = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'x';
  const extDe = (n) => (String(n).match(/\.(\w+)$/) || [, 'jpg'])[1].toLowerCase();
  async function ordenesBase(soloTec) {
    let it = ORDS.slice();
    if (soloTec) {
      if (!selTec) { const tecs = [...new Set(ORDS.map((o) => o.tecnico).filter(Boolean))].sort(); await aviso('Elige un técnico', 'Primero elige un técnico en el filtro "Técnico" y vuelve a tocar el botón. Tienes ' + tecs.length + ' técnicos cargados.'); return null; }
      it = it.filter((o) => o.tecnico === selTec);
    }
    return it.sort((a, b) => (a.tecnico || '').localeCompare(b.tecnico || '') || (a.ejecutada || '').localeCompare(b.ejecutada || ''));
  }
  async function armaExcelL(it, carpetas) {
    const H = ['N°', 'Porción', 'MRU', 'Sec.', 'Cuenta', 'Medidor', 'Cliente', 'Dirección (catastro)', 'Técnico', 'Fecha y hora registro', 'Lectura', 'Código novedad', 'Novedad', 'Observación del técnico', 'Lat. catastro', 'Lon. catastro', 'Lat. evidencia', 'Lon. evidencia', 'Dist. evidencia-catastro (m)', 'Fotos en el reporte', 'Calidad de foto', 'Alerta', 'Revisión', 'Novedad del fiscalizador', 'Comentario del fiscalizador', 'Fotos del fiscalizador'];
    const W = [5, 9, 11, 7, 14, 13, 28, 36, 26, 18, 9, 9, 36, 36, 11, 11, 11, 11, 13, 9, 26, 20, 14, 40, 36, 10];
    if (carpetas) { H.push('Carpeta de fotos'); W.push(40); }
    const rows = it.map((o, i) => { const mf = (o.fotos || []).filter((f) => f.flag).map((f) => f.flag + ' (brillo ' + f.br + ', nitidez ' + f.ni + ')').join('; '); const r = [i + 1, o.porcion, o.mru, o.secuencia, o.cuenta, o.medidor, o.cliente, o.direccion, o.tecnico, fecha(o.ejecutada), o.lectura, o.codNov || '', o.nomNov || '', o.obs || '', o.latO ?? '', o.lonO ?? '', o.latC ?? '', o.lonC ?? '', o.dCierre == null ? '' : Math.round(o.dCierre), (o.fotos || []).length, mf, alerta(o) ? 'ALERTA > ' + UMB + ' m' : '', o.rev === 'ok' ? 'Conforme' : o.rev === 'obs' ? 'Con observación' : 'Sin revisar', o.novedad || '', o.obsF || '', (o.fiscF || []).length]; if (carpetas) r.push(carpetas.get(o.k) || ''); return r; });
    return buildXlsx(H, W, rows, 'Fiscalización lecturas');
  }
  async function armaExcel(it, carpetas) {
    if (esL()) return armaExcelL(it, carpetas);
    const H = ['N°', 'Tipo', 'Orden', 'Cuenta', 'Medidor', 'Cliente', 'Dirección', 'MRU', 'Técnico', 'Fecha y hora ejecución', 'Acción', 'Lectura', 'Lat. orden', 'Lon. orden', 'Lat. cierre', 'Lon. cierre', 'Dist. cierre-orden (m)', 'Dist. foto más lejana (m)', 'Fotos SIS (guardadas/total)', 'Fotos del fiscalizador', 'Alerta', 'Revisión', 'Novedad', 'Comentario del fiscalizador', 'Observación del técnico'];
    const W = [5, 12, 12, 14, 14, 28, 36, 10, 26, 18, 18, 10, 11, 11, 11, 11, 12, 12, 12, 12, 22, 14, 40, 36, 30];
    if (carpetas) { H.push('Carpeta de fotos'); W.push(40); }
    const rows = it.map((o, i) => { const r = [i + 1, CLASE_TXT[o.clase] || o.clase, o.orden, o.cuenta, o.medidor, o.cliente, o.direccion, o.mru, o.tecnico, fecha(o.ejecutada), o.accion, o.lectura, o.latO ?? '', o.lonO ?? '', o.latC ?? '', o.lonC ?? '', o.dCierre == null ? '' : Math.round(o.dCierre), o.dMax == null ? '' : Math.round(o.dMax), `${o.nOk ?? 0}/${(o.fotos || []).length}`, (o.fiscF || []).length, alerta(o) ? 'ALERTA > ' + UMB + ' m' : sinFotos(o) ? 'SIN FOTOS' : incompleta(o) ? 'FOTOS INCOMPLETAS' : '', o.rev === 'ok' ? 'Conforme' : o.rev === 'obs' ? 'Con observación' : 'Sin revisar', o.novedad || '', o.obsF || '', o.obs || '']; if (carpetas) r.push(carpetas.get(o.k) || ''); return r; });
    return buildXlsx(H, W, rows, 'Fiscalización cortes');
  }
  async function xls(soloTec) {
    const it = await ordenesBase(soloTec); if (!it) return;
    const nom = soloTec ? selTec.replace(/[^\w]+/g, '_') : 'TODOS';
    busy(true, 'Armando Excel…');
    try { download(new Blob([await armaExcel(it)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `Fiscalizacion_${esL() ? 'lecturas' : 'cortes'}_${nom}_${hoy()}.xlsx`); }
    catch (e) { busy(false); await aviso('No se pudo armar el Excel', e.message || String(e)); return; }
    busy(false);
  }
  const CT = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc32 = (u8) => { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CT[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  async function zipBlobs(entries) {                   // ZIP sin compresión; las fotos se leen una a una para no llenar la memoria
    const enc = new TextEncoder(), parts = [], cen = []; let off = 0;
    for (const f of entries) {
      const n = enc.encode(f.name), u8 = new Uint8Array(await f.blob.arrayBuffer()), crc = crc32(u8), sz = u8.length;
      const lh = new DataView(new ArrayBuffer(30)); lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint32(14, crc, true); lh.setUint32(18, sz, true); lh.setUint32(22, sz, true); lh.setUint16(26, n.length, true);
      parts.push(lh.buffer, n, f.blob);
      const ch = new DataView(new ArrayBuffer(46)); ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint32(16, crc, true); ch.setUint32(20, sz, true); ch.setUint32(24, sz, true); ch.setUint16(28, n.length, true); ch.setUint32(42, off, true);
      cen.push(ch.buffer, n); off += 30 + n.length + sz;
    }
    const csz = cen.reduce((a, b) => a + b.byteLength, 0);
    const end = new DataView(new ArrayBuffer(22)); end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true); end.setUint32(12, csz, true); end.setUint32(16, off, true);
    return new Blob([...parts, ...cen, end.buffer], { type: 'application/zip' });
  }
  async function reporteZip(soloTec) {
    let it = await ordenesBase(soloTec); if (!it) return;
    const alc = $f('#fAlc') ? $f('#fAlc').value : 'obs';
    it = it.filter((o) => (alc === 'rel' ? esRel(o) : alc === 'obs' ? o.rev === 'obs' : alc === 'rev' ? !!o.rev : true));
    if (!it.length) { await aviso('Sin órdenes', alc === 'rel' ? 'No hay lecturas con novedad, observación, foto mala o alerta.' : alc === 'obs' ? 'No hay órdenes revisadas con observación' + (soloTec ? ' para ese técnico' : '') + '. Revisa algunas o elige "Todas las revisadas".' : 'No hay órdenes que cumplan ese alcance.'); return; }
    const nF = it.reduce((a, o) => a + (o.nOk || 0) + (o.fiscF || []).length, 0);
    if (nF > 600 && (await modal('Reporte grande', `<p>Incluirá unas ${nF} fotos (puede pesar más de ${Math.round(nF * 0.045)} MB y tardar). ¿Continuar?</p>`, [['Cancelar', 0], ['Continuar', 1]])) !== 1) return;
    busy(true, 'Armando reporte con fotos…');
    try {
      const entries = [], carp = new Map();
      for (const o of it) {
        const dir = `${safe(o.tecnico)}/${safe(o.orden)}_${safe(o.medidor)}`; carp.set(o.k, dir);
        const fs = await fPre('foto', o.k + '|'); const mp = Object.fromEntries(fs.map((f) => [f.key.slice(o.k.length + 1), f.blob]));
        (o.fotos || []).forEach((f, i) => { if (mp[f.n]) entries.push({ name: `${dir}/SIS_${i + 1}.${extDe(f.n)}`, blob: mp[f.n] }); });
        (o.fiscF || []).forEach((n) => { if (mp[n]) entries.push({ name: `${dir}/${n}`, blob: mp[n] }); });
      }
      entries.unshift({ name: `Fiscalizacion_${esL() ? 'lecturas' : 'cortes'}_${soloTec ? safe(selTec) : 'TODOS'}_${hoy()}.xlsx`, blob: new Blob([await armaExcel(it, carp)]) });
      const z = await zipBlobs(entries);
      download(z, `Reporte_fiscalizacion_${soloTec ? safe(selTec) : 'TODOS'}_${hoy()}.zip`);
    } catch (e) { busy(false); await aviso('No se pudo armar el reporte', e.message || String(e)); return; }
    busy(false);
  }
  async function borrar() {
    const sinRev = ORDS.filter((o) => !o.rev).length;
    const r = await modal('Borrar datos de SIS', `<p>Se borrarán las ${ORDS.length} ${esL() ? 'lecturas' : 'órdenes'} de SIS de este módulo y sus fotos de este teléfono.${sinRev ? ' <b>' + sinRev + ' aún no están revisadas.</b>' : ''} Descarga antes el Excel. No se puede deshacer.</p>`, [['Cancelar', 0], ['Sí, borrar', 1, 'danger']]);
    if (r !== 1) return;
    for (const o of ORDS) { await fq(fdb.transaction('ord', 'readwrite').objectStore('ord').delete(o.k)); const ks = await fq(fdb.transaction('foto').objectStore('foto').getAllKeys(IDBKeyRange.bound(o.k + '|', o.k + '|￿'))); for (const k of ks) await fDel(k); }
    ORDS = []; selTec = ''; selTipo = ''; selEst = 'todas'; render();
  }

  // Fotos de SIS (y las que tomaste en Fiscalizar SIS) de una orden de la app, para sumarlas al reporte del módulo.
  window.FISC_FOTOS = async (o) => {
    if (!fdb) return [];
    const L = typeof MOD !== 'undefined' && MOD === 'lect';
    const all = (await fAll('ord')).filter((x) => (L ? x.clase === 'LECT' : x.clase !== 'LECT') && ((x.orden && String(x.orden) === String(o.orden)) || (L && o.medidor && String(x.medidor) === String(o.medidor))));
    const out = [];
    for (const x of all.sort((a, b) => (a.ejecutada || '').localeCompare(b.ejecutada || ''))) {
      const fs = await fPre('foto', x.k + '|'); const mp = Object.fromEntries(fs.map((r) => [r.key.slice(x.k.length + 1), r.blob]));
      (x.fotos || []).forEach((ft, i) => { if (mp[ft.n]) out.push({ name: `SIS_${safe(x.orden)}_${i + 1}.${extDe(ft.n)}`, blob: mp[ft.n], t: `SIS Ecuador · ${CLASE_TXT[x.clase] || x.clase} ${x.orden}${x.ejecutada ? ' · ' + fecha(x.ejecutada) : ''} · foto ${i + 1}` }); });
      (x.fiscF || []).forEach((n, i) => { if (mp[n]) out.push({ name: `FISCALIZADOR_SIS_${safe(x.orden)}_${i + 1}.${extDe(n)}`, blob: mp[n], t: `Fiscalizador (Fiscalizar SIS) · foto ${i + 1}` }); });
    }
    return out;
  };
  window.FISC_DBG = { map: () => fmap, abrir: (k) => abrir(k), ords: () => ORDS };
  window.FISC_CUENTAS = async () => { if (!fdb) return []; if (!ALL.length) await cargar(); return ALL.map((o) => o.cuenta).filter(Boolean); };
  window.FISC_APPLY = async () => {
    if (!fdb) return 0; if (!ALL.length) await cargar(); let n = 0;
    for (const o of ALL) {
      const x = window.DIRGET && window.DIRGET(o.cuenta); if (!x) continue; let ch = false;
      if (x.t && o.direccion !== x.t) { o.direccion = x.t; o.dirReal = 1; ch = true; }
      if (o.clase === 'LECT' && x.la != null && (o.latO !== x.la || o.lonO !== x.lo)) { o.latO = x.la; o.lonO = x.lo; ch = true; }
      if (ch) { await fPut('ord', limpio(o)); n++; }
    }
    ORDS.forEach(calc);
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
  function sync() { const b = $f('#tabFiscBtn'); if (!b) return; b.hidden = !(MOD === 'corte' || MOD === 'lect'); $f('#tabFisc').hidden = true; $f('#fiscDet').hidden = true; selTec = ''; selTipo = ''; selEst = 'todas'; mapView = null; alcSel = ''; }
  (async function init() {
    try { fdb = await openF(); await cargar(); } catch (_) { return; }
    montar();
    const e0 = enterMod; enterMod = function (m, p) { e0(m, p); sync(); };
    const s0 = showMenu; showMenu = function () { s0(); sync(); };
  })();
})();
