/* =====================================================================
   Mi Tensión — registro de tensión arterial (v1, solo local)
   JavaScript vanilla, sin bundler. Plugins de Capacitor vía
   window.Capacitor.Plugins. jsPDF cargado como UMD (window.jspdf).
   ===================================================================== */
'use strict';

/* ---------------------------------------------------------------------
   TABLAS DE CLASIFICACIÓN (ajustables)
   Cada nivel se aplica si sis >= sis  O  dia >= dia (se usa el más alto).
   dia: null => ese nivel no se alcanza por la diastólica.
   --------------------------------------------------------------------- */
const GUIAS = {
  ESH: {
    nombre: 'Europea (ESH)',
    umbralDia: 90, // línea de referencia diastólica en la gráfica
    niveles: [
      { nivel: 0, etiqueta: 'Óptima',      color: '#2e9e4f', texto: '#ffffff', sis: 0,   dia: 0,   rango: '<120 y <80' },
      { nivel: 1, etiqueta: 'Normal',      color: '#8bc34a', texto: '#1b2a0a', sis: 120, dia: 80,  rango: '120–129 / 80–84' },
      { nivel: 2, etiqueta: 'Normal-alta', color: '#f2c218', texto: '#2e2400', sis: 130, dia: 85,  rango: '130–139 / 85–89' },
      { nivel: 3, etiqueta: 'Grado 1',     color: '#f08c1a', texto: '#2b1500', sis: 140, dia: 90,  rango: '140–159 / 90–99' },
      { nivel: 4, etiqueta: 'Grado 2',     color: '#d93a2b', texto: '#ffffff', sis: 160, dia: 100, rango: '160–179 / 100–109' },
      { nivel: 5, etiqueta: 'Grado 3',     color: '#8e1b14', texto: '#ffffff', sis: 180, dia: 110, rango: '≥180 / ≥110' }
    ]
  },
  AHA: {
    nombre: 'Americana (AHA)',
    umbralDia: 80,
    niveles: [
      { nivel: 0, etiqueta: 'Normal',    color: '#2e9e4f', texto: '#ffffff', sis: 0,   dia: 0,    rango: '<120 y <80' },
      { nivel: 1, etiqueta: 'Elevada',   color: '#f2c218', texto: '#2e2400', sis: 120, dia: null, rango: '120–129 y <80' },
      { nivel: 2, etiqueta: 'Estadio 1', color: '#f08c1a', texto: '#2b1500', sis: 130, dia: 80,   rango: '130–139 / 80–89' },
      { nivel: 3, etiqueta: 'Estadio 2', color: '#d93a2b', texto: '#ffffff', sis: 140, dia: 90,   rango: '≥140 / ≥90' },
      { nivel: 4, etiqueta: 'Muy alta',  color: '#8e1b14', texto: '#ffffff', sis: 181, dia: 121,  rango: '>180 / >120' }
    ]
  }
};

const LIMITES = { sis: [60, 260], dia: [30, 160], pulso: [30, 220] };
const UMBRAL_AVISO = { sis: 180, dia: 110 };
const TEXTO_AVISO = 'Valor muy alto. Repite la medición tras unos minutos de reposo y, si se mantiene, consulta con un profesional sanitario.';
const TEXTO_LEGAL = 'Esta app solo sirve para registrar mediciones. No da diagnósticos. Consulta a tu médico sobre tus valores.';
const TEXTO_REPOSO = 'Siéntate con la espalda apoyada, pies en el suelo, brazo a la altura del corazón, sin hablar.';

const AJUSTES_DEF = {
  guia: 'ESH',
  lecturasSerie: 2,
  reposoMin: 5,
  etiquetas: ['café', 'ejercicio', 'estrés', 'tras comer', 'mal descanso'],
  nombre: '',
  ultimoBrazo: null,
  ultimaPostura: null
};

const PERIODOS = [[7, '7 días'], [30, '30 días'], [90, '90 días'], [0, 'Todo']];
const BRAZOS = [['izq', 'Izquierdo'], ['der', 'Derecho']];
const POSTURAS = [['sentado', 'Sentado'], ['tumbado', 'Tumbado'], ['de pie', 'De pie']];
const DIA_MS = 86400000;

/* ---------------------------------------------------------------------
   Capacitor (sin imports: todo vía window.Capacitor.Plugins)
   --------------------------------------------------------------------- */
const Cap = window.Capacitor;
const ES_NATIVO = !!(Cap && typeof Cap.isNativePlatform === 'function' && Cap.isNativePlatform());
const Plugins = (Cap && Cap.Plugins) || {};

/* ---------------------------------------------------------------------
   Base de datos (IndexedDB)
   --------------------------------------------------------------------- */
const DB_NOMBRE = 'mitension';
const DB_VERSION = 1;
let _dbPromesa = null;

function abrirDB() {
  if (_dbPromesa) return _dbPromesa;
  _dbPromesa = new Promise((res, rej) => {
    const req = indexedDB.open(DB_NOMBRE, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('mediciones')) {
        const s = d.createObjectStore('mediciones', { keyPath: 'id' });
        s.createIndex('ts', 'ts');
      }
      if (!d.objectStoreNames.contains('ajustes')) {
        d.createObjectStore('ajustes', { keyPath: 'clave' });
      }
    };
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
  return _dbPromesa;
}

function pedir(req) {
  return new Promise((res, rej) => {
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

async function almacen(nombre, modo = 'readonly') {
  const d = await abrirDB();
  return d.transaction(nombre, modo).objectStore(nombre);
}

const db = {
  async add(m) { return pedir((await almacen('mediciones', 'readwrite')).add(m)); },
  async update(m) { return pedir((await almacen('mediciones', 'readwrite')).put(m)); },
  async delete(id) { return pedir((await almacen('mediciones', 'readwrite')).delete(id)); },
  async get(id) { return pedir((await almacen('mediciones')).get(id)); },
  async getAll() {
    const lista = await pedir((await almacen('mediciones')).index('ts').getAll());
    return lista.reverse(); // ts descendente
  },
  async getRange(desde, hasta) {
    const rango = IDBKeyRange.bound(desde, hasta);
    const lista = await pedir((await almacen('mediciones')).index('ts').getAll(rango));
    return lista.reverse();
  },
  async clear() {
    await pedir((await almacen('mediciones', 'readwrite')).clear());
    await pedir((await almacen('ajustes', 'readwrite')).clear());
  }
};

const ajustes = {
  async get(clave) {
    const r = await pedir((await almacen('ajustes')).get(clave));
    return r ? r.valor : AJUSTES_DEF[clave];
  },
  async set(clave, valor) {
    cfg[clave] = valor;
    return pedir((await almacen('ajustes', 'readwrite')).put({ clave, valor }));
  },
  async todos() {
    const filas = await pedir((await almacen('ajustes')).getAll());
    const o = { ...AJUSTES_DEF, etiquetas: [...AJUSTES_DEF.etiquetas] };
    for (const f of filas) o[f.clave] = f.valor;
    return o;
  }
};

let cfg = { ...AJUSTES_DEF };

/* ---------------------------------------------------------------------
   Utilidades
   --------------------------------------------------------------------- */
const $ = (sel, raiz = document) => raiz.querySelector(sel);
const $$ = (sel, raiz = document) => [...raiz.querySelectorAll(sel)];

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function nuevoId() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function el(etiqueta, clase, html) {
  const e = document.createElement(etiqueta);
  if (clase) e.className = clase;
  if (html != null) e.innerHTML = html;
  return e;
}

function clasificar(sis, dia, guia = cfg.guia) {
  const g = GUIAS[guia] || GUIAS.ESH;
  let r = g.niveles[0];
  for (const n of g.niveles) {
    if (sis >= n.sis || (n.dia != null && dia >= n.dia)) r = n;
  }
  return { nivel: r.nivel, etiqueta: r.etiqueta, color: r.color, texto: r.texto };
}

function esMuyAlta(sis, dia) {
  return sis >= UMBRAL_AVISO.sis || dia >= UMBRAL_AVISO.dia;
}

/* Fechas (Intl es-ES) */
const fmt = {
  hora: new Intl.DateTimeFormat('es-ES', { hour: '2-digit', minute: '2-digit' }),
  fecha: new Intl.DateTimeFormat('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric' }),
  fechaLarga: new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
  diaCorto: new Intl.DateTimeFormat('es-ES', { weekday: 'short', day: 'numeric', month: 'short' }),
  diaMes: new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short' })
};
const limpiaPunto = s => s.replace(/\./g, '');
const fmtHora = ts => fmt.hora.format(ts);
const fmtFecha = ts => fmt.fecha.format(ts);
const fmtFechaHora = ts => `${fmt.fecha.format(ts)} ${fmt.hora.format(ts)}`;
const fmtDiaMes = ts => limpiaPunto(fmt.diaMes.format(ts));

function inicioDia(ts) { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }
function finDia(ts) { const d = new Date(ts); d.setHours(23, 59, 59, 999); return d.getTime(); }
function inicioSemana(ts) {
  const d = new Date(inicioDia(ts));
  const dow = (d.getDay() + 6) % 7; // lunes = 0
  d.setDate(d.getDate() - dow);
  return d.getTime();
}
function sumarDias(ts, n) { const d = new Date(ts); d.setDate(d.getDate() + n); return d.getTime(); }

function fmtCabeceraDia(ts) {
  const hoy = inicioDia(Date.now());
  const dia = inicioDia(ts);
  if (dia === hoy) return 'Hoy';
  if (dia === sumarDias(hoy, -1)) return 'Ayer';
  const p = {};
  for (const x of fmt.diaCorto.formatToParts(ts)) p[x.type] = limpiaPunto(x.value);
  let s = `${p.weekday} ${p.day} ${p.month}`;
  if (new Date(ts).getFullYear() !== new Date().getFullYear()) s += ` ${new Date(ts).getFullYear()}`;
  return s;
}

function aInputLocal(ts) {
  const d = new Date(ts);
  const z = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}`;
}
function aInputFecha(ts) { return aInputLocal(ts).slice(0, 10); }
function deInputLocal(v) { const t = new Date(v).getTime(); return isNaN(t) ? null : t; }
function deInputFecha(v) {
  const [a, m, d] = v.split('-').map(Number);
  if (!a || !m || !d) return null;
  return new Date(a, m - 1, d).getTime();
}
function isoDia(ts) { return aInputFecha(ts); }

const esManana = m => new Date(m.ts).getHours() < 12;
const esNoche = m => new Date(m.ts).getHours() >= 18;

function medias(lista) {
  if (!lista.length) return null;
  const n = lista.length;
  const sis = Math.round(lista.reduce((a, m) => a + m.sis, 0) / n);
  const dia = Math.round(lista.reduce((a, m) => a + m.dia, 0) / n);
  const conPulso = lista.filter(m => m.pulso != null);
  const pulso = conPulso.length ? Math.round(conPulso.reduce((a, m) => a + m.pulso, 0) / conPulso.length) : null;
  return { n, sis, dia, pulso };
}
const fmtMedia = m => (m ? `${m.sis}/${m.dia}` : '—');

function desdePeriodo(dias) {
  if (!dias) return 0;
  return sumarDias(inicioDia(Date.now()), -(dias - 1));
}

/* ---------------------------------------------------------------------
   Pila de capas (modales / vistas) para el botón atrás
   --------------------------------------------------------------------- */
const pila = [];
function quitarDePila(entrada) {
  const i = pila.indexOf(entrada);
  if (i >= 0) pila.splice(i, 1);
}

/* ---------------------------------------------------------------------
   Toasts
   --------------------------------------------------------------------- */
function toast(mensaje, { color = null, aviso = false, duracion = 3200 } = {}) {
  const t = el('div', 'toast' + (aviso ? ' aviso' : ''));
  t.setAttribute('role', aviso ? 'alert' : 'status');
  if (color) {
    const p = el('span', 'punto');
    p.style.background = color;
    t.appendChild(p);
  }
  t.appendChild(el('span', null, esc(mensaje)));
  t.addEventListener('click', () => t.remove());
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), duracion);
}

/* ---------------------------------------------------------------------
   Modales propios (nada de alert/confirm nativos)
   --------------------------------------------------------------------- */
function modal({ titulo, texto, contenido, botones }) {
  return new Promise(resolver => {
    const fondo = el('div', 'modal-fondo');
    const caja = el('div', 'modal');
    caja.setAttribute('role', 'dialog');
    caja.setAttribute('aria-modal', 'true');
    if (titulo) caja.appendChild(el('h2', null, esc(titulo)));
    if (texto) caja.appendChild(el('p', null, esc(texto)));
    if (contenido) caja.appendChild(contenido);
    const fila = el('div', 'fila-btns');
    const entrada = {
      cerrar(valor = null) {
        fondo.remove();
        quitarDePila(entrada);
        resolver(valor);
      }
    };
    for (const b of botones) {
      const btn = el('button', 'btn ' + (b.clase || 'secundario'), esc(b.texto));
      btn.type = 'button';
      btn.addEventListener('click', async () => {
        let valor = typeof b.valor === 'function' ? await b.valor() : b.valor;
        if (valor === undefined) return; // la función pide no cerrar
        entrada.cerrar(valor);
      });
      fila.appendChild(btn);
    }
    caja.appendChild(fila);
    fondo.appendChild(caja);
    fondo.addEventListener('click', e => { if (e.target === fondo) entrada.cerrar(null); });
    $('#capa-modal').appendChild(fondo);
    pila.push(entrada);
    const primero = caja.querySelector('input, textarea, select');
    (primero || fila.lastChild).focus();
  });
}

function confirmar(titulo, texto, textoOk = 'Aceptar', peligro = false) {
  return modal({
    titulo, texto,
    botones: [
      { texto: 'Cancelar', clase: 'secundario', valor: false },
      { texto: textoOk, clase: peligro ? 'peligro-lleno' : 'primario', valor: true }
    ]
  }).then(v => v === true);
}

/* ---------------------------------------------------------------------
   Vistas a pantalla completa (ajustes, detalle, edición, serie)
   --------------------------------------------------------------------- */
function crearVista(titulo, { alAtras, alCerrar } = {}) {
  const v = el('section', 'vista');
  v.setAttribute('role', 'dialog');
  v.setAttribute('aria-label', titulo);
  const cab = el('div', 'vista-cab');
  const volver = el('button', 'icono-btn',
    '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path fill="currentColor" d="M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20z"/></svg>');
  volver.setAttribute('aria-label', 'Volver');
  volver.type = 'button';
  const h = el('h2', null, esc(titulo));
  cab.append(volver, h);
  const cuerpo = el('div', 'vista-cuerpo');
  v.append(cab, cuerpo);
  $('#capa-vistas').appendChild(v);
  const entrada = {
    alAtras: alAtras || null,
    cerrar() { v.remove(); quitarDePila(entrada); if (alCerrar) alCerrar(); }
  };
  volver.addEventListener('click', () => (entrada.alAtras ? entrada.alAtras() : entrada.cerrar()));
  pila.push(entrada);
  return { el: v, cuerpo, titulo: h, cerrar: () => entrada.cerrar() };
}

/* ---------------------------------------------------------------------
   Componentes
   --------------------------------------------------------------------- */
function segmentado(opciones, valor, alCambiar, { permitirNulo = true, etiqueta = '' } = {}) {
  const cont = el('div', 'segmentado');
  cont.setAttribute('role', 'group');
  if (etiqueta) cont.setAttribute('aria-label', etiqueta);
  let actual = valor;
  const pintar = () => $$('button', cont).forEach(b => {
    const sel = b._valor === actual;
    b.classList.toggle('sel', sel);
    b.setAttribute('aria-pressed', sel ? 'true' : 'false');
  });
  for (const [v, texto] of opciones) {
    const b = el('button', null, esc(texto));
    b.type = 'button';
    b._valor = v;
    b.addEventListener('click', () => {
      actual = (permitirNulo && actual === v) ? null : v;
      pintar();
      alCambiar(actual);
    });
    cont.appendChild(b);
  }
  pintar();
  return cont;
}

/* Bloque "Más detalles": brazo, postura, medicación, etiquetas, nota */
function crearDetalles(cont, ini = {}) {
  const st = {
    brazo: ini.brazo ?? null,
    postura: ini.postura ?? null,
    medicacion: ini.medicacion ?? null,
    etiquetas: new Set(ini.etiquetas || []),
  };
  cont.innerHTML = '';

  const grupo = (titulo, nodo) => {
    const g = el('div', 'grupo');
    g.appendChild(el('span', 'etq', esc(titulo)));
    g.appendChild(nodo);
    cont.appendChild(g);
  };

  grupo('Brazo', segmentado(BRAZOS, st.brazo, v => (st.brazo = v), { etiqueta: 'Brazo' }));
  grupo('Postura', segmentado(POSTURAS, st.postura, v => (st.postura = v), { etiqueta: 'Postura' }));
  grupo('¿Había tomado la medicación?', segmentado([[true, 'Sí'], [false, 'No']], st.medicacion, v => (st.medicacion = v), { etiqueta: 'Medicación' }));

  const chips = el('div', 'chips');
  const todas = [...new Set([...(cfg.etiquetas || []), ...st.etiquetas])];
  if (!todas.length) chips.appendChild(el('small', null, 'Sin etiquetas. Puedes crearlas en Ajustes.'));
  for (const e of todas) {
    const c = el('button', 'chip' + (st.etiquetas.has(e) ? ' sel' : ''), esc(e));
    c.type = 'button';
    c.setAttribute('aria-pressed', st.etiquetas.has(e) ? 'true' : 'false');
    c.addEventListener('click', () => {
      if (st.etiquetas.has(e)) st.etiquetas.delete(e); else st.etiquetas.add(e);
      c.classList.toggle('sel', st.etiquetas.has(e));
      c.setAttribute('aria-pressed', st.etiquetas.has(e) ? 'true' : 'false');
    });
    chips.appendChild(c);
  }
  grupo('Etiquetas', chips);

  const nota = el('textarea');
  nota.maxLength = 500;
  nota.placeholder = 'Nota (opcional)';
  nota.value = ini.nota || '';
  nota.setAttribute('aria-label', 'Nota');
  grupo('Nota', nota);

  return {
    valores: () => ({
      brazo: st.brazo,
      postura: st.postura,
      medicacion: st.medicacion,
      etiquetas: [...st.etiquetas],
      nota: nota.value.trim()
    })
  };
}

/* Tres campos numéricos con salto automático */
function htmlCamposNum(pref) {
  return `
  <div class="campos-num">
    <label class="campo-num"><span>Sistólica</span>
      <input id="${pref}-sis" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="3" placeholder="120"><small>mmHg</small></label>
    <label class="campo-num"><span>Diastólica</span>
      <input id="${pref}-dia" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="3" placeholder="80"><small>mmHg</small></label>
    <label class="campo-num"><span>Pulso</span>
      <input id="${pref}-pulso" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="3" placeholder="70"><small>ppm</small></label>
  </div>`;
}

function autoAvance(inputs, alFinal) {
  inputs.forEach((inp, i) => {
    inp.addEventListener('input', () => {
      const limpio = inp.value.replace(/\D/g, '').slice(0, 3);
      if (limpio !== inp.value) inp.value = limpio;
      const v = inp.value;
      const completo = v.length === 3 || (v.length === 2 && /^[5-9]/.test(v));
      if (!completo) return;
      if (inputs[i + 1]) { inputs[i + 1].focus(); inputs[i + 1].select(); }
      else if (alFinal) alFinal();
    });
    inp.addEventListener('focus', () => inp.select());
  });
}

function leerNum(inp) {
  const v = inp.value.trim();
  return v === '' ? null : Number(v);
}

/* Devuelve null si es válido, o {mensaje, campo} si no */
function validar({ sis, dia, pulso }) {
  if (sis == null) return { mensaje: 'Introduce la tensión sistólica (la alta).', campo: 'sis' };
  if (dia == null) return { mensaje: 'Introduce la tensión diastólica (la baja).', campo: 'dia' };
  const [smin, smax] = LIMITES.sis, [dmin, dmax] = LIMITES.dia, [pmin, pmax] = LIMITES.pulso;
  if (!Number.isFinite(sis) || sis < smin || sis > smax) return { mensaje: `La sistólica debe estar entre ${smin} y ${smax} mmHg.`, campo: 'sis' };
  if (!Number.isFinite(dia) || dia < dmin || dia > dmax) return { mensaje: `La diastólica debe estar entre ${dmin} y ${dmax} mmHg.`, campo: 'dia' };
  if (pulso != null && (!Number.isFinite(pulso) || pulso < pmin || pulso > pmax)) return { mensaje: `El pulso debe estar entre ${pmin} y ${pmax} ppm.`, campo: 'pulso' };
  if (sis <= dia) return { mensaje: 'La sistólica debe ser mayor que la diastólica. Revisa los valores.', campo: 'sis' };
  return null;
}

function badgeCategoria(sis, dia) {
  const c = clasificar(sis, dia);
  return `<span class="categoria" style="background:${c.color};color:${c.texto}">${esc(c.etiqueta)}</span>`;
}

function avisarTrasGuardar(m) {
  const c = clasificar(m.sis, m.dia);
  toast(`Guardado: ${m.sis}/${m.dia}${m.pulso != null ? ' · ' + m.pulso + ' ppm' : ''} — ${c.etiqueta}`, { color: c.color });
  if (esMuyAlta(m.sis, m.dia)) toast(TEXTO_AVISO, { aviso: true, duracion: 10000 });
}

/* ---------------------------------------------------------------------
   Navegación por pestañas
   --------------------------------------------------------------------- */
const estado = {
  tab: 'registrar',
  periodo: { historial: 7, grafica: 30 },
  momento: 'todas',
  fechaRegistro: null, // null = ahora
  enSerie: false
};

function cambiarTab(tab) {
  estado.tab = tab;
  $$('.pestana').forEach(s => s.classList.toggle('activa', s.id === 'tab-' + tab));
  $$('.barra-inferior button').forEach(b => {
    const act = b.dataset.tab === tab;
    b.classList.toggle('activa', act);
    if (act) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  window.scrollTo(0, 0);
  pintarTab(tab);
}

function pintarTab(tab = estado.tab) {
  if (tab === 'historial') return pintarHistorial();
  if (tab === 'grafica') return pintarGrafica();
  if (tab === 'registrar') setTimeout(() => $('#in-sis').focus(), 50);
}

function montarSelectoresPeriodo() {
  for (const cont of $$('.selector-periodo')) {
    const destino = cont.dataset.destino;
    cont.innerHTML = '';
    cont.appendChild(segmentado(PERIODOS, estado.periodo[destino], v => {
      estado.periodo[destino] = v;
      pintarTab(destino);
    }, { permitirNulo: false, etiqueta: 'Periodo' }));
  }
  $$('#selector-momento button').forEach(b => b.addEventListener('click', () => {
    estado.momento = b.dataset.momento;
    $$('#selector-momento button').forEach(x => {
      x.classList.toggle('sel', x === b);
      x.setAttribute('aria-pressed', x === b ? 'true' : 'false');
    });
    pintarGrafica();
  }));
}

/* ---------------------------------------------------------------------
   1) REGISTRAR
   --------------------------------------------------------------------- */
let detallesRegistro = null;

function montarRegistrar() {
  const sis = $('#in-sis'), dia = $('#in-dia'), pulso = $('#in-pulso');
  autoAvance([sis, dia, pulso], () => pulso.blur());

  const inFecha = $('#in-fecha');
  $('#btn-cambiar-fecha').addEventListener('click', () => {
    if (inFecha.classList.contains('oculto')) {
      inFecha.value = aInputLocal(estado.fechaRegistro ?? Date.now());
      inFecha.max = aInputLocal(Date.now() + 60000);
      inFecha.classList.remove('oculto');
      $('#btn-cambiar-fecha').textContent = 'usar ahora';
      inFecha.focus();
      estado.fechaRegistro = deInputLocal(inFecha.value);
      pintarFechaRegistro();
    } else {
      resetFechaRegistro();
    }
  });
  inFecha.addEventListener('change', () => {
    estado.fechaRegistro = deInputLocal(inFecha.value);
    pintarFechaRegistro();
  });

  resetDetallesRegistro();

  $('#form-registro').addEventListener('submit', async e => {
    e.preventDefault();
    await guardarRegistro();
  });
  $('#btn-serie').addEventListener('click', abrirSerie);
}

function pintarFechaRegistro() {
  const t = estado.fechaRegistro;
  $('#fecha-texto').textContent = t == null ? 'Ahora' : `${fmtCabeceraDia(t)}, ${fmtHora(t)}`;
}

function resetFechaRegistro() {
  estado.fechaRegistro = null;
  $('#in-fecha').classList.add('oculto');
  $('#btn-cambiar-fecha').textContent = 'cambiar';
  pintarFechaRegistro();
}

function resetDetallesRegistro() {
  detallesRegistro = crearDetalles($('#detalles-registro'), {
    brazo: cfg.ultimoBrazo, postura: cfg.ultimaPostura
  });
}

async function guardarRegistro() {
  const ins = { sis: $('#in-sis'), dia: $('#in-dia'), pulso: $('#in-pulso') };
  const v = { sis: leerNum(ins.sis), dia: leerNum(ins.dia), pulso: leerNum(ins.pulso) };
  const err = validar(v);
  if (err) {
    toast(err.mensaje, { aviso: true, duracion: 4500 });
    ins[err.campo].focus();
    return;
  }
  const det = detallesRegistro.valores();
  const ahora = Date.now();
  const m = {
    id: nuevoId(),
    ts: estado.fechaRegistro ?? ahora,
    sis: v.sis, dia: v.dia, pulso: v.pulso,
    lecturas: null,
    ...det,
    actualizado: ahora
  };
  try {
    await db.add(m);
  } catch (e) {
    console.error(e);
    toast('No se ha podido guardar la medición.', { aviso: true });
    return;
  }
  await recordarBrazoPostura(det);
  avisarTrasGuardar(m);
  ins.sis.value = ins.dia.value = ins.pulso.value = '';
  resetFechaRegistro();
  resetDetallesRegistro();
  ins.sis.focus();
}

async function recordarBrazoPostura(det) {
  if (det.brazo && det.brazo !== cfg.ultimoBrazo) await ajustes.set('ultimoBrazo', det.brazo);
  if (det.postura && det.postura !== cfg.ultimaPostura) await ajustes.set('ultimaPostura', det.postura);
}

/* ---------------------------------------------------------------------
   2) MODO SERIE
   --------------------------------------------------------------------- */
let wakeLock = null;
async function pedirWakeLock() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
    }
  } catch (_) { wakeLock = null; }
}
async function soltarWakeLock() {
  try { if (wakeLock) await wakeLock.release(); } catch (_) { /* ignorar */ }
  wakeLock = null;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && estado.enSerie && estado.cuentaActiva) pedirWakeLock();
});

function abrirSerie() {
  const objetivo = Number(cfg.lecturasSerie) || 2;
  const reposoSeg = (Number(cfg.reposoMin) || 5) * 60;
  const lecturas = [];
  let tsInicio = null;
  let intervalo = null;

  const vista = crearVista('Medición en serie', { alAtras: salir });
  const cuerpo = vista.cuerpo;
  estado.enSerie = true;

  async function salir() {
    const ok = await confirmar('¿Abandonar la serie?', 'Las lecturas de esta serie no se guardarán.', 'Abandonar', true);
    if (ok) cerrar();
  }
  function cerrar() {
    pararCuenta();
    estado.enSerie = false;
    vista.cerrar();
  }
  function pararCuenta() {
    clearInterval(intervalo);
    intervalo = null;
    estado.cuentaActiva = false;
    soltarWakeLock();
  }

  function cuentaAtras(segundos, paso, texto, alAcabar) {
    pararCuenta();
    estado.cuentaActiva = true;
    pedirWakeLock();
    const fin = Date.now() + segundos * 1000;
    cuerpo.innerHTML = `
      <div class="serie-centro">
        <div class="serie-paso">${esc(paso)}</div>
        <div class="cuenta-atras" role="timer" aria-live="off">--:--</div>
        <p class="texto-reposo">${esc(texto)}</p>
        <button type="button" class="btn secundario grande" id="serie-saltar">Saltar</button>
      </div>`;
    const reloj = $('.cuenta-atras', cuerpo);
    const tic = () => {
      const resta = Math.max(0, Math.ceil((fin - Date.now()) / 1000));
      reloj.textContent = `${Math.floor(resta / 60)}:${String(resta % 60).padStart(2, '0')}`;
      if (resta <= 0) {
        pararCuenta();
        try { navigator.vibrate && navigator.vibrate(300); } catch (_) {}
        alAcabar();
      }
    };
    tic();
    intervalo = setInterval(tic, 250);
    $('#serie-saltar', cuerpo).addEventListener('click', () => { pararCuenta(); alAcabar(); });
  }

  function pasoLectura() {
    const i = lecturas.length + 1;
    const total = Math.max(objetivo, i);
    cuerpo.innerHTML = `
      <div class="serie-centro">
        <div class="serie-paso">Lectura ${i} de ${total}</div>
        <p class="texto-reposo">Mide ahora y anota los valores.</p>
      </div>
      <form id="serie-form" novalidate autocomplete="off">
        ${htmlCamposNum('serie')}
        <div style="height:16px"></div>
        <button type="submit" class="btn primario grande">Guardar lectura ${i}</button>
      </form>`;
    const ins = { sis: $('#serie-sis', cuerpo), dia: $('#serie-dia', cuerpo), pulso: $('#serie-pulso', cuerpo) };
    autoAvance([ins.sis, ins.dia, ins.pulso], () => ins.pulso.blur());
    setTimeout(() => ins.sis.focus(), 50);
    $('#serie-form', cuerpo).addEventListener('submit', e => {
      e.preventDefault();
      const v = { sis: leerNum(ins.sis), dia: leerNum(ins.dia), pulso: leerNum(ins.pulso) };
      const err = validar(v);
      if (err) { toast(err.mensaje, { aviso: true, duracion: 4500 }); ins[err.campo].focus(); return; }
      if (tsInicio == null) tsInicio = Date.now();
      lecturas.push(v);
      if (lecturas.length < objetivo) {
        cuentaAtras(60, `Pausa antes de la lectura ${lecturas.length + 1}`, 'Sigue en reposo, sin hablar.', pasoLectura);
      } else {
        pasoFinal();
      }
    });
  }

  function pasoFinal() {
    const med = medias(lecturas);
    cuerpo.innerHTML = `
      <div class="serie-centro">
        <div class="serie-paso">Resultado (media de ${lecturas.length} lecturas)</div>
        <div class="det-cabecera">
          <div class="grandes">${med.sis}/${med.dia}${med.pulso != null ? ` <small>${med.pulso} ppm</small>` : ''}</div>
          ${badgeCategoria(med.sis, med.dia)}
        </div>
      </div>
      <table class="tabla serie-lecturas">
        <thead><tr><th>Lectura</th><th>SIS/DIA</th><th>Pulso</th></tr></thead>
        <tbody>${lecturas.map((l, k) => `<tr><td>${k + 1}</td><td>${l.sis}/${l.dia}</td><td>${l.pulso ?? '—'}</td></tr>`).join('')}</tbody>
      </table>
      ${lecturas.length < 3 ? '<button type="button" class="btn secundario" id="serie-otra">Añadir otra lectura</button>' : ''}
      <details class="detalles"><summary>Más detalles</summary><div id="serie-detalles"></div></details>
      <button type="button" class="btn primario grande" id="serie-guardar">Guardar serie</button>
      <button type="button" class="btn secundario grande" id="serie-descartar">Descartar</button>`;
    const det = crearDetalles($('#serie-detalles', cuerpo), { brazo: cfg.ultimoBrazo, postura: cfg.ultimaPostura });
    const otra = $('#serie-otra', cuerpo);
    if (otra) otra.addEventListener('click', () =>
      cuentaAtras(60, `Pausa antes de la lectura ${lecturas.length + 1}`, 'Sigue en reposo, sin hablar.', pasoLectura));
    $('#serie-descartar', cuerpo).addEventListener('click', salir);
    $('#serie-guardar', cuerpo).addEventListener('click', async () => {
      const d = det.valores();
      const ahora = Date.now();
      const m = {
        id: nuevoId(),
        ts: tsInicio ?? ahora,
        sis: med.sis, dia: med.dia, pulso: med.pulso,
        lecturas: lecturas.map(l => ({ sis: l.sis, dia: l.dia, pulso: l.pulso })),
        ...d,
        actualizado: ahora
      };
      try { await db.add(m); } catch (e) { console.error(e); toast('No se ha podido guardar la serie.', { aviso: true }); return; }
      await recordarBrazoPostura(d);
      resetDetallesRegistro();
      cerrar();
      avisarTrasGuardar(m);
      pintarTab();
    });
  }

  cuentaAtras(reposoSeg, 'Reposo', TEXTO_REPOSO, pasoLectura);
}

/* ---------------------------------------------------------------------
   3) HISTORIAL
   --------------------------------------------------------------------- */
async function pintarHistorial() {
  const hoy = Date.now();
  const ult7 = await db.getRange(desdePeriodo(7), finDia(hoy));
  const mT = medias(ult7), mM = medias(ult7.filter(esManana)), mN = medias(ult7.filter(esNoche));
  $('#resumen-7').innerHTML = `
    <h2>Últimos 7 días</h2>
    <div class="resumen-grid">
      <div><small>Media general</small><b>${fmtMedia(mT)}</b></div>
      <div><small>Mediciones</small><b>${ult7.length}</b></div>
      <div><small>Media mañana (antes de 12:00)</small><b>${fmtMedia(mM)}</b></div>
      <div><small>Media noche (desde 18:00)</small><b>${fmtMedia(mN)}</b></div>
    </div>`;

  const dias = estado.periodo.historial;
  const lista = dias ? await db.getRange(desdePeriodo(dias), finDia(hoy) + 365 * DIA_MS) : await db.getAll();
  const cont = $('#lista-historial');
  cont.innerHTML = '';
  if (!lista.length) {
    cont.appendChild(el('p', 'vacio', 'No hay mediciones en este periodo.'));
    return;
  }
  let diaActual = null;
  for (const m of lista) {
    const d = inicioDia(m.ts);
    if (d !== diaActual) {
      diaActual = d;
      cont.appendChild(el('h3', 'dia-cab', esc(fmtCabeceraDia(m.ts))));
    }
    const c = clasificar(m.sis, m.dia);
    const iconos = [];
    if (m.nota) iconos.push('<span title="Tiene nota" aria-label="Tiene nota">✎</span>');
    if (m.lecturas && m.lecturas.length) iconos.push(`<span title="Serie" aria-label="Serie de ${m.lecturas.length} lecturas">×${m.lecturas.length}</span>`);
    if (m.etiquetas && m.etiquetas.length) iconos.push('<span title="Etiquetas" aria-label="Tiene etiquetas">#</span>');
    const fila = el('button', 'fila-med', `
      <span class="hora">${fmtHora(m.ts)}</span>
      <span class="valores">${m.sis}/${m.dia}${m.pulso != null ? `<small>${m.pulso} ppm</small>` : ''}</span>
      <span class="iconos">${iconos.join('')}</span>
      <span class="punto" style="background:${c.color}" title="${esc(c.etiqueta)}"></span>`);
    fila.type = 'button';
    fila.setAttribute('aria-label', `${fmtHora(m.ts)}, ${m.sis} sobre ${m.dia}, ${c.etiqueta}`);
    fila.addEventListener('click', () => abrirDetalle(m.id));
    cont.appendChild(fila);
  }
}

const nombreBrazo = b => (BRAZOS.find(x => x[0] === b) || [, '—'])[1];
const nombrePostura = p => (POSTURAS.find(x => x[0] === p) || [, '—'])[1];
const nombreMedicacion = v => (v === true ? 'Sí' : v === false ? 'No' : '—');

function abrirDetalle(id) {
  const vista = crearVista('Detalle de la medición');
  const pintar = async () => {
    const m = await db.get(id);
    if (!m) { vista.cerrar(); return; }
    const filas = [
      ['Fecha', limpiaPunto(fmt.fechaLarga.format(m.ts))],
      ['Hora', fmtHora(m.ts)],
      ['Sistólica', `${m.sis} mmHg`],
      ['Diastólica', `${m.dia} mmHg`],
      ['Pulso', m.pulso != null ? `${m.pulso} ppm` : '—'],
      ['Categoría', `${clasificar(m.sis, m.dia).etiqueta} (${GUIAS[cfg.guia].nombre})`],
      ['Brazo', nombreBrazo(m.brazo)],
      ['Postura', nombrePostura(m.postura)],
      ['Medicación tomada', nombreMedicacion(m.medicacion)],
      ['Etiquetas', m.etiquetas && m.etiquetas.length ? m.etiquetas.join(', ') : '—'],
      ['Nota', m.nota || '—']
    ];
    vista.cuerpo.innerHTML = `
      <div class="det-cabecera">
        <div class="grandes">${m.sis}/${m.dia}${m.pulso != null ? ` <small>${m.pulso} ppm</small>` : ''}</div>
        ${badgeCategoria(m.sis, m.dia)}
      </div>
      ${m.lecturas && m.lecturas.length ? `
        <h3 class="subtitulo">Serie: media de ${m.lecturas.length} lecturas</h3>
        <table class="tabla" style="margin-bottom:14px">
          <thead><tr><th>Lectura</th><th>SIS/DIA</th><th>Pulso</th></tr></thead>
          <tbody>${m.lecturas.map((l, k) => `<tr><td>${k + 1}</td><td>${l.sis}/${l.dia}</td><td>${l.pulso ?? '—'}</td></tr>`).join('')}</tbody>
        </table>` : ''}
      <ul class="lista-det">${filas.map(([a, b]) => `<li><span>${esc(a)}</span><span>${esc(b)}</span></li>`).join('')}</ul>
      <div class="fila-btns">
        <button type="button" class="btn secundario" id="det-editar">Editar</button>
        <button type="button" class="btn peligro" id="det-borrar">Borrar</button>
      </div>`;
    $('#det-editar', vista.cuerpo).addEventListener('click', () => abrirEdicion(m, () => { pintar(); pintarTab(); }));
    $('#det-borrar', vista.cuerpo).addEventListener('click', async () => {
      const ok = await confirmar('¿Borrar esta medición?', `${m.sis}/${m.dia} del ${fmtFechaHora(m.ts)}. No se puede deshacer.`, 'Borrar', true);
      if (!ok) return;
      await db.delete(m.id);
      vista.cerrar();
      toast('Medición borrada.');
      pintarTab();
    });
  };
  pintar();
}

function abrirEdicion(m, alGuardar) {
  const vista = crearVista('Editar medición');
  const esSerie = !!(m.lecturas && m.lecturas.length);
  vista.cuerpo.innerHTML = `
    <div class="grupo">
      <label class="etq" for="ed-fecha">Fecha y hora</label>
      <input id="ed-fecha" type="datetime-local" class="texto" value="${aInputLocal(m.ts)}">
    </div>
    ${esSerie
      ? `<p class="aviso-legal">Medición en serie: los valores (${m.sis}/${m.dia}) son la media de ${m.lecturas.length} lecturas y no se editan aquí.</p>`
      : htmlCamposNum('ed')}
    <div class="detalles" style="padding-top:4px"><div id="ed-detalles"></div></div>
    <div class="fila-btns">
      <button type="button" class="btn secundario" id="ed-cancelar">Cancelar</button>
      <button type="button" class="btn primario" id="ed-guardar">Guardar cambios</button>
    </div>`;
  let ins = null;
  if (!esSerie) {
    ins = { sis: $('#ed-sis', vista.cuerpo), dia: $('#ed-dia', vista.cuerpo), pulso: $('#ed-pulso', vista.cuerpo) };
    ins.sis.value = m.sis; ins.dia.value = m.dia; ins.pulso.value = m.pulso ?? '';
    autoAvance([ins.sis, ins.dia, ins.pulso], () => ins.pulso.blur());
  }
  const det = crearDetalles($('#ed-detalles', vista.cuerpo), m);
  $('#ed-cancelar', vista.cuerpo).addEventListener('click', () => vista.cerrar());
  $('#ed-guardar', vista.cuerpo).addEventListener('click', async () => {
    const ts = deInputLocal($('#ed-fecha', vista.cuerpo).value);
    if (ts == null) { toast('Fecha no válida.', { aviso: true }); return; }
    let valores = { sis: m.sis, dia: m.dia, pulso: m.pulso };
    if (!esSerie) {
      valores = { sis: leerNum(ins.sis), dia: leerNum(ins.dia), pulso: leerNum(ins.pulso) };
      const err = validar(valores);
      if (err) { toast(err.mensaje, { aviso: true, duracion: 4500 }); ins[err.campo].focus(); return; }
    }
    const nuevo = { ...m, ...valores, ts, ...det.valores(), actualizado: Date.now() };
    await db.update(nuevo);
    vista.cerrar();
    toast('Cambios guardados.');
    alGuardar(nuevo);
  });
}

/* ---------------------------------------------------------------------
   4) GRÁFICA (SVG propio)
   --------------------------------------------------------------------- */
const PALETA_PANTALLA = {
  sis: 'var(--sis)', dia: 'var(--dia)', texto: 'var(--texto-2)', rejilla: 'var(--borde)',
  fondoPunto: 'var(--superficie)', opBanda: 0.14
};
const PALETA_PDF = {
  sis: '#c0392b', dia: '#1f5fbf', texto: '#545c68', rejilla: '#d5dae1',
  fondoPunto: '#ffffff', opBanda: 0.16
};

/* meds en orden ascendente de ts. Devuelve string SVG. */
function svgGrafica(meds, { W, H, col, guia = cfg.guia, fuente = 11, interactiva = false }) {
  const g = GUIAS[guia] || GUIAS.ESH;
  const m = { l: fuente * 3.2, r: 10, t: 10, b: fuente * 2.4 };
  const pw = W - m.l - m.r, ph = H - m.t - m.b;

  let tmin = meds[0].ts, tmax = meds[meds.length - 1].ts;
  if (tmax - tmin < 6 * 3600e3) { tmin -= 12 * 3600e3; tmax += 12 * 3600e3; }
  const vmin = Math.min(...meds.map(x => x.dia));
  const vmax = Math.max(...meds.map(x => x.sis));
  const yMin = Math.max(30, Math.floor((vmin - 10) / 10) * 10);
  const yMax = Math.max(160, Math.ceil((vmax + 10) / 10) * 10);
  const x = t => m.l + ((t - tmin) / (tmax - tmin)) * pw;
  const y = v => m.t + ((yMax - v) / (yMax - yMin)) * ph;
  const st = (prop, v) => `${prop}:${v}`;
  const r1 = n => Math.round(n * 10) / 10;

  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfica de tensión arterial" font-family="system-ui, Roboto, Helvetica, Arial, sans-serif">`;

  // Bandas de referencia (umbrales sistólicos de la guía)
  for (let i = 0; i < g.niveles.length; i++) {
    const lo = Math.max(yMin, g.niveles[i].sis || yMin);
    const hi = Math.min(yMax, i + 1 < g.niveles.length ? g.niveles[i + 1].sis : yMax);
    if (hi <= lo) continue;
    s += `<rect x="${m.l}" y="${r1(y(hi))}" width="${pw}" height="${r1(y(lo) - y(hi))}" style="fill:${g.niveles[i].color};fill-opacity:${col.opBanda}"/>`;
  }
  // Rejilla y eje Y
  s += '<g class="eje">';
  for (let v = Math.ceil(yMin / 20) * 20; v <= yMax; v += 20) {
    s += `<line class="rejilla" x1="${m.l}" x2="${W - m.r}" y1="${r1(y(v))}" y2="${r1(y(v))}" style="stroke:${col.rejilla};stroke-width:1"/>`;
    s += `<text x="${m.l - 5}" y="${r1(y(v) + fuente * 0.35)}" text-anchor="end" style="font-size:${fuente}px;fill:${col.texto}">${v}</text>`;
  }
  // Línea de referencia diastólica
  if (g.umbralDia > yMin && g.umbralDia < yMax) {
    s += `<line x1="${m.l}" x2="${W - m.r}" y1="${r1(y(g.umbralDia))}" y2="${r1(y(g.umbralDia))}" style="stroke:${col.dia};stroke-width:1;stroke-dasharray:4 4;stroke-opacity:.7"/>`;
    s += `<text x="${W - m.r - 2}" y="${r1(y(g.umbralDia) - 3)}" text-anchor="end" style="font-size:${fuente * 0.9}px;fill:${col.dia}">DIA ${g.umbralDia}</text>`;
  }
  // Eje X: hasta 5 marcas
  const rango = tmax - tmin;
  const nMarcas = Math.min(5, Math.max(2, Math.floor(pw / (fuente * 6))));
  for (let k = 0; k < nMarcas; k++) {
    const t = tmin + (rango * k) / (nMarcas - 1);
    const etq = rango < 2 * DIA_MS ? fmtHora(t) : fmtDiaMes(t);
    const anc = k === 0 ? 'start' : k === nMarcas - 1 ? 'end' : 'middle';
    s += `<text x="${r1(x(t))}" y="${H - fuente * 0.8}" text-anchor="${anc}" style="font-size:${fuente}px;fill:${col.texto}">${esc(etq)}</text>`;
  }
  s += '</g>';

  // Líneas y puntos
  const rad = meds.length > 120 ? 2 : 3.5;
  const linea = (clave, color) => {
    if (meds.length > 1) {
      s += `<polyline fill="none" style="stroke:${color};stroke-width:2;stroke-linejoin:round;stroke-linecap:round" points="${meds.map(p => `${r1(x(p.ts))},${r1(y(p[clave]))}`).join(' ')}"/>`;
    }
    for (const p of meds) {
      s += `<circle cx="${r1(x(p.ts))}" cy="${r1(y(p[clave]))}" r="${rad}" style="fill:${color};stroke:${col.fondoPunto};stroke-width:1"/>`;
    }
  };
  linea('dia', col.dia);
  linea('sis', col.sis);
  if (interactiva) {
    meds.forEach((p, i) => {
      for (const clave of ['sis', 'dia']) {
        s += `<circle class="toque" data-i="${i}" cx="${r1(x(p.ts))}" cy="${r1(y(p[clave]))}" r="12" style="fill:transparent;cursor:pointer"/>`;
      }
    });
  }
  s += '</svg>';
  return s;
}

function leyendaHTML() {
  const g = GUIAS[cfg.guia];
  return `<span><i style="background:var(--sis)"></i>Sistólica</span>
          <span><i style="background:var(--dia)"></i>Diastólica</span>` +
    g.niveles.map(n => `<span><i style="background:${n.color};opacity:.55"></i>${esc(n.etiqueta)}</span>`).join('');
}

async function datosGrafica() {
  const dias = estado.periodo.grafica;
  let lista = dias ? await db.getRange(desdePeriodo(dias), finDia(Date.now()) + 365 * DIA_MS) : await db.getAll();
  if (estado.momento === 'manana') lista = lista.filter(esManana);
  if (estado.momento === 'noche') lista = lista.filter(esNoche);
  return lista.slice().reverse(); // ascendente
}

async function pintarGrafica() {
  const cont = $('#grafica-cont');
  const meds = await datosGrafica();
  $('#leyenda-grafica').innerHTML = leyendaHTML();
  if (!meds.length) {
    cont.innerHTML = '<p class="vacio">No hay mediciones para mostrar.</p>';
    $('#tabla-semanal').innerHTML = '';
    return;
  }
  const W = Math.max(280, Math.round(cont.clientWidth - 8 || 340));
  const H = Math.round(Math.min(340, Math.max(220, W * 0.62)));
  cont.innerHTML = svgGrafica(meds, { W, H, col: PALETA_PANTALLA, interactiva: true });
  const tip = el('div', 'tooltip oculto');
  cont.appendChild(tip);
  const svg = $('svg', cont);
  svg.addEventListener('click', e => {
    const c = e.target.closest('.toque');
    if (!c) { tip.classList.add('oculto'); return; }
    const p = meds[Number(c.dataset.i)];
    const rc = c.getBoundingClientRect(), rb = cont.getBoundingClientRect();
    tip.innerHTML = `<b>${esc(fmtCabeceraDia(p.ts))} ${fmtHora(p.ts)}</b><br>${p.sis}/${p.dia} mmHg` +
      `${p.pulso != null ? ` · ${p.pulso} ppm` : ''}<br>${esc(clasificar(p.sis, p.dia).etiqueta)}`;
    tip.classList.remove('oculto');
    let left = rc.left + rc.width / 2 - rb.left;
    const mitad = tip.offsetWidth / 2;
    left = Math.max(mitad + 4, Math.min(rb.width - mitad - 4, left));
    tip.style.left = left + 'px';
    tip.style.top = (rc.top + rc.height / 2 - rb.top) + 'px';
  });

  // Medias semanales
  const semanas = new Map();
  for (const m of meds) {
    const k = inicioSemana(m.ts);
    if (!semanas.has(k)) semanas.set(k, []);
    semanas.get(k).push(m);
  }
  const filas = [...semanas.entries()].sort((a, b) => b[0] - a[0]).map(([k, lista]) => {
    const md = medias(lista);
    return `<tr><td>${esc(fmtDiaMes(k))} – ${esc(fmtDiaMes(sumarDias(k, 6)))}</td><td>${md.sis}/${md.dia}</td><td>${md.pulso ?? '—'}</td><td>${md.n}</td></tr>`;
  });
  $('#tabla-semanal').innerHTML = `
    <table class="tabla">
      <thead><tr><th>Semana</th><th>Media</th><th>Pulso</th><th>N.º</th></tr></thead>
      <tbody>${filas.join('')}</tbody>
    </table>`;
}

/* ---------------------------------------------------------------------
   5) AJUSTES
   --------------------------------------------------------------------- */
function abrirAjustes() {
  // Al cerrar ajustes se repinta lo visible (la guía puede haber cambiado)
  const vista = crearVista('Ajustes', { alCerrar: () => pintarTab() });
  const c = vista.cuerpo;
  c.innerHTML = `
    <div class="seccion-ajustes"><h3>Guía de clasificación</h3><div id="aj-guia"></div></div>
    <div class="seccion-ajustes"><h3>Modo serie</h3>
      <div class="grupo"><span class="etq">Número de lecturas</span><div id="aj-lecturas"></div></div>
      <div class="grupo"><span class="etq">Duración del reposo</span><div id="aj-reposo"></div></div>
    </div>
    <div class="seccion-ajustes"><h3>Etiquetas</h3>
      <div class="lista-etiquetas" id="aj-etiquetas"></div>
      <form class="fila-input" id="aj-form-etq">
        <input class="texto" id="aj-nueva-etq" maxlength="30" placeholder="Nueva etiqueta" aria-label="Nueva etiqueta">
        <button type="submit" class="btn secundario">Añadir</button>
      </form>
    </div>
    <div class="seccion-ajustes"><h3>Nombre del paciente</h3>
      <input class="texto" id="aj-nombre" maxlength="80" placeholder="Solo para la cabecera del PDF" aria-label="Nombre del paciente">
    </div>
    <div class="seccion-ajustes"><h3>Informe</h3>
      <button type="button" class="btn primario" id="aj-pdf">Exportar informe PDF</button>
    </div>
    <div class="seccion-ajustes"><h3>Copia de seguridad</h3>
      <button type="button" class="btn secundario" id="aj-exp-json">Exportar JSON</button>
      <button type="button" class="btn secundario" id="aj-imp-json">Importar JSON</button>
      <input type="file" id="aj-file" accept="application/json,.json" class="oculto">
    </div>
    <div class="seccion-ajustes"><h3>Datos</h3>
      <button type="button" class="btn peligro" id="aj-borrar">Borrar todos los datos</button>
    </div>
    <p class="aviso-legal">${esc(TEXTO_LEGAL)}</p>
    <p class="aviso-legal" style="margin-top:8px">Mi Tensión · versión ${esc(window.APP_VERSION || '?')}
      (${ES_NATIVO ? 'app Android' : 'web'})<br>Los datos se guardan solo en este dispositivo.</p>`;

  $('#aj-guia', c).appendChild(segmentado(Object.entries(GUIAS).map(([k, g]) => [k, g.nombre]), cfg.guia,
    v => ajustes.set('guia', v), { permitirNulo: false, etiqueta: 'Guía' }));
  $('#aj-lecturas', c).appendChild(segmentado([[2, '2 lecturas'], [3, '3 lecturas']], Number(cfg.lecturasSerie),
    v => ajustes.set('lecturasSerie', v), { permitirNulo: false }));
  $('#aj-reposo', c).appendChild(segmentado([[3, '3 min'], [5, '5 min']], Number(cfg.reposoMin),
    v => ajustes.set('reposoMin', v), { permitirNulo: false }));

  const pintarEtiquetas = () => {
    const cont = $('#aj-etiquetas', c);
    cont.innerHTML = '';
    if (!cfg.etiquetas.length) cont.appendChild(el('small', null, 'No hay etiquetas.'));
    cfg.etiquetas.forEach(e => {
      const chip = el('span', 'chip', `${esc(e)} <button type="button" aria-label="Quitar ${esc(e)}">×</button>`);
      $('button', chip).addEventListener('click', async () => {
        await ajustes.set('etiquetas', cfg.etiquetas.filter(x => x !== e));
        pintarEtiquetas();
        resetDetallesRegistro();
      });
      cont.appendChild(chip);
    });
  };
  pintarEtiquetas();
  $('#aj-form-etq', c).addEventListener('submit', async e => {
    e.preventDefault();
    const inp = $('#aj-nueva-etq', c);
    const v = inp.value.trim().toLowerCase();
    if (!v) return;
    if (cfg.etiquetas.includes(v)) { toast('Esa etiqueta ya existe.'); return; }
    await ajustes.set('etiquetas', [...cfg.etiquetas, v]);
    inp.value = '';
    pintarEtiquetas();
    resetDetallesRegistro();
  });

  const nombre = $('#aj-nombre', c);
  nombre.value = cfg.nombre || '';
  nombre.addEventListener('change', () => ajustes.set('nombre', nombre.value.trim()));

  $('#aj-pdf', c).addEventListener('click', dialogoPDF);
  $('#aj-exp-json', c).addEventListener('click', exportarJSON);
  const file = $('#aj-file', c);
  $('#aj-imp-json', c).addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const f = file.files && file.files[0];
    file.value = '';
    if (f) await importarJSON(f);
  });
  $('#aj-borrar', c).addEventListener('click', async () => {
    const ok1 = await confirmar('¿Borrar todos los datos?', 'Se eliminarán todas las mediciones y ajustes de este dispositivo.', 'Continuar', true);
    if (!ok1) return;
    const ok2 = await confirmar('¿Seguro? No se puede deshacer', 'Si no tienes una copia de seguridad, perderás tu registro.', 'Borrar todo', true);
    if (!ok2) return;
    await db.clear();
    cfg = await ajustes.todos();
    vista.cerrar();
    resetDetallesRegistro();
    toast('Todos los datos se han borrado.');
  });
}

/* ---------------------------------------------------------------------
   Archivos: guardar en caché y compartir
   --------------------------------------------------------------------- */
async function guardarYCompartir(nombre, datos, { base64 = false, mime, titulo }) {
  const { Filesystem, Share } = Plugins;
  if (ES_NATIVO && Filesystem && Share) {
    const opts = { path: nombre, data: datos, directory: 'CACHE' };
    if (!base64) opts.encoding = 'utf8';
    const res = await Filesystem.writeFile(opts);
    try {
      await Share.share({ title: titulo, url: res.uri, dialogTitle: titulo });
    } catch (e) {
      if (!/cancel/i.test(String(e && (e.message || e)))) throw e;
    }
    return;
  }
  // Web / PWA: menú de compartir del sistema si el navegador lo permite (Web Share con archivos)…
  const blob = base64
    ? new Blob([Uint8Array.from(atob(datos), ch => ch.charCodeAt(0))], { type: mime })
    : new Blob([datos], { type: mime });
  try {
    const archivo = new File([blob], nombre, { type: mime });
    if (navigator.canShare && navigator.canShare({ files: [archivo] })) {
      await navigator.share({ files: [archivo], title: titulo });
      return;
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return; // el usuario canceló
    console.warn('Web Share no disponible, se descarga el archivo', e);
  }
  // …y si no, descarga directa
  const a = el('a');
  a.href = URL.createObjectURL(blob);
  a.download = nombre;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/* ---------------------------------------------------------------------
   Exportar PDF (jsPDF)
   --------------------------------------------------------------------- */
function dialogoPDF() {
  let modo = 30;
  const hoy = Date.now();
  const cont = el('div');
  cont.innerHTML = `
    <label>Periodo</label>
    <div id="pdf-modo"></div>
    <div id="pdf-rango" class="oculto">
      <label for="pdf-desde">Desde</label><input type="date" id="pdf-desde" value="${aInputFecha(sumarDias(hoy, -29))}" max="${aInputFecha(hoy)}">
      <label for="pdf-hasta">Hasta</label><input type="date" id="pdf-hasta" value="${aInputFecha(hoy)}" max="${aInputFecha(hoy)}">
    </div>`;
  $('#pdf-modo', cont).appendChild(segmentado([[7, '7 días'], [30, '30 días'], [90, '90 días'], ['rango', 'Fechas']], modo, v => {
    modo = v;
    $('#pdf-rango', cont).classList.toggle('oculto', v !== 'rango');
  }, { permitirNulo: false }));

  modal({
    titulo: 'Exportar informe PDF',
    contenido: cont,
    botones: [
      { texto: 'Cancelar', clase: 'secundario', valor: null },
      {
        texto: 'Generar PDF', clase: 'primario', valor: () => {
          if (modo !== 'rango') return { desde: desdePeriodo(modo), hasta: finDia(hoy) };
          const d = deInputFecha($('#pdf-desde', cont).value), h = deInputFecha($('#pdf-hasta', cont).value);
          if (d == null || h == null) { toast('Elige las dos fechas.', { aviso: true }); return undefined; }
          if (d > h) { toast('La fecha inicial es posterior a la final.', { aviso: true }); return undefined; }
          return { desde: inicioDia(d), hasta: finDia(h) };
        }
      }
    ]
  }).then(async r => {
    if (!r) return;
    toast('Generando informe…', { duracion: 2000 });
    try {
      abrirVistaPrevia(await generarPDF(r.desde, r.hasta));
    } catch (e) {
      console.error(e);
      toast('No se ha podido generar el PDF.', { aviso: true });
    }
  });
}

function svgAPng(svg, W, H, escala = 2) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const cv = document.createElement('canvas');
      cv.width = W * escala; cv.height = H * escala;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.drawImage(img, 0, 0, cv.width, cv.height);
      res(cv.toDataURL('image/png'));
    };
    img.onerror = () => rej(new Error('No se pudo renderizar la gráfica'));
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  });
}

/* jsPDF con fuentes estándar: sustituir caracteres fuera de WinAnsi */
function pdfTxt(s) {
  return String(s ?? '')
    .replace(/[–—]/g, '-').replace(/…/g, '...').replace(/≥/g, '>=').replace(/≤/g, '<=')
    .replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '');
}

async function generarPDF(desde, hasta) {
  if (!window.jspdf || !window.jspdf.jsPDF) throw new Error('jsPDF no está cargado');
  const meds = (await db.getRange(desde, hasta)).reverse(); // ascendente
  const g = GUIAS[cfg.guia];
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const PW = 210, PH = 297, M = 12, ANCHO = PW - 2 * M, PIE = 14;
  let y = M;

  // Cabecera
  doc.setFont('helvetica', 'bold'); doc.setFontSize(17); doc.setTextColor(20);
  doc.text(pdfTxt('Registro de tensión arterial'), M, y + 6); y += 12;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(60);
  if (cfg.nombre) { doc.text(pdfTxt(`Paciente: ${cfg.nombre}`), M, y); y += 5; }
  doc.text(pdfTxt(`Periodo: ${fmtFecha(desde)} - ${fmtFecha(hasta)}`), M, y); y += 5;
  doc.text(pdfTxt(`Generado: ${fmtFechaHora(Date.now())}   ·   Clasificación: ${g.nombre}`), M, y); y += 4;
  doc.setDrawColor(200); doc.line(M, y, PW - M, y); y += 6;

  // Resumen
  const mT = medias(meds), mM = medias(meds.filter(esManana)), mN = medias(meds.filter(esNoche));
  const conPulso = m => (m ? `${m.sis}/${m.dia} mmHg${m.pulso != null ? ` · ${m.pulso} ppm` : ''}` : '-');
  let maxM = null, minM = null;
  for (const m of meds) {
    if (!maxM || m.sis > maxM.sis || (m.sis === maxM.sis && m.dia > maxM.dia)) maxM = m;
    if (!minM || m.sis < minM.sis || (m.sis === minM.sis && m.dia < minM.dia)) minM = m;
  }
  doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.setTextColor(20);
  doc.text('Resumen', M, y); y += 6;
  doc.setFontSize(10);
  const resumen = [
    ['Mediciones', String(meds.length)],
    ['Media total', conPulso(mT) + (mT ? `  (${clasificar(mT.sis, mT.dia).etiqueta})` : '')],
    ['Media mañana (antes de 12:00)', conPulso(mM) + (mM ? `  (n=${mM.n})` : '')],
    ['Media noche (desde 18:00)', conPulso(mN) + (mN ? `  (n=${mN.n})` : '')],
    ['Máxima', maxM ? `${maxM.sis}/${maxM.dia} mmHg  (${fmtFechaHora(maxM.ts)})` : '-'],
    ['Mínima', minM ? `${minM.sis}/${minM.dia} mmHg  (${fmtFechaHora(minM.ts)})` : '-']
  ];
  for (const [a, b] of resumen) {
    doc.setFont('helvetica', 'normal'); doc.setTextColor(90); doc.text(pdfTxt(a), M, y);
    doc.setFont('helvetica', 'bold'); doc.setTextColor(20); doc.text(pdfTxt(b), M + 62, y);
    y += 5.5;
  }
  y += 3;

  // Gráfica
  if (meds.length) {
    const GW = 900, GH = 380;
    const svg = svgGrafica(meds, { W: GW, H: GH, col: PALETA_PDF, fuente: 16 });
    const png = await svgAPng(svg, GW, GH, 2);
    const alto = ANCHO * GH / GW;
    doc.addImage(png, 'PNG', M, y, ANCHO, alto);
    y += alto + 3;
    // Leyenda
    doc.setFontSize(8); doc.setFont('helvetica', 'normal');
    let lx = M;
    const item = (color, texto, op = 1) => {
      // Saltar de línea si el elemento no cabe en el ancho de la página
      if (lx > M && lx + 5 + doc.getTextWidth(pdfTxt(texto)) > PW - M) { lx = M; y += 4.5; }
      doc.setFillColor(color);
      if (op < 1 && doc.GState) { doc.setGState(new doc.GState({ opacity: op })); }
      doc.rect(lx, y - 2.6, 4, 3, 'F');
      if (op < 1 && doc.GState) { doc.setGState(new doc.GState({ opacity: 1 })); }
      doc.setTextColor(70);
      const t = pdfTxt(texto);
      doc.text(t, lx + 5, y);
      lx += 5 + doc.getTextWidth(t) + 4;
    };
    item(PALETA_PDF.sis, 'Sistólica'); item(PALETA_PDF.dia, 'Diastólica');
    for (const n of g.niveles) item(n.color, `${n.etiqueta} (${n.rango})`, 0.5);
    y += 7;
  }

  // Tabla
  const cols = [
    { t: 'Fecha', w: 19 }, { t: 'Hora', w: 11 }, { t: 'SIS', w: 10, d: true }, { t: 'DIA', w: 10, d: true },
    { t: 'Pulso', w: 11, d: true }, { t: 'Categoría', w: 25 }, { t: 'Brazo', w: 16 }, { t: 'Medicación', w: 18 }
  ];
  const usado = cols.reduce((a, c) => a + c.w, 0);
  cols.push({ t: 'Nota', w: ANCHO - usado });
  const FILA = 6;
  const cabeceraTabla = () => {
    doc.setFillColor(232, 235, 240);
    doc.rect(M, y, ANCHO, FILA + 0.5, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(40);
    let cx = M;
    for (const c of cols) {
      if (c.d) doc.text(pdfTxt(c.t), cx + c.w - 2, y + 4.2, { align: 'right' });
      else doc.text(pdfTxt(c.t), cx + 1.5, y + 4.2);
      cx += c.w;
    }
    y += FILA + 0.5;
    doc.setFont('helvetica', 'normal');
  };

  if (!meds.length) {
    doc.setFont('helvetica', 'italic'); doc.setFontSize(10); doc.setTextColor(90);
    doc.text('No hay mediciones en este periodo.', M, y + 4);
  } else {
    if (y + FILA * 3 > PH - M - PIE) { doc.addPage(); y = M; }
    cabeceraTabla();
    meds.forEach((m, idx) => {
      if (y + FILA > PH - M - PIE) { doc.addPage(); y = M; cabeceraTabla(); }
      if (idx % 2 === 1) { doc.setFillColor(247, 248, 250); doc.rect(M, y, ANCHO, FILA, 'F'); }
      const cat = clasificar(m.sis, m.dia);
      let notaTxt = [
        m.lecturas && m.lecturas.length ? `[media de ${m.lecturas.length}]` : '',
        m.etiquetas && m.etiquetas.length ? m.etiquetas.join(', ') : '',
        m.nota || ''
      ].filter(Boolean).join(' · ');
      notaTxt = pdfTxt(notaTxt.replace(/\s+/g, ' '));
      const anchoNota = cols[cols.length - 1].w - 3;
      doc.setFontSize(8.5); doc.setTextColor(30);
      if (doc.getTextWidth(notaTxt) > anchoNota) {
        while (notaTxt.length && doc.getTextWidth(notaTxt + '...') > anchoNota) notaTxt = notaTxt.slice(0, -1);
        notaTxt = notaTxt.trimEnd() + '...';
      }
      const vals = [
        fmtFecha(m.ts), fmtHora(m.ts), String(m.sis), String(m.dia), m.pulso != null ? String(m.pulso) : '-',
        cat.etiqueta, m.brazo ? nombreBrazo(m.brazo) : '-', nombreMedicacion(m.medicacion).replace('—', '-'), notaTxt
      ];
      let cx = M;
      cols.forEach((c, k) => {
        if (k === 5) {
          doc.setFillColor(cat.color);
          doc.circle(cx + 2.8, y + 3, 1.4, 'F');
          doc.text(pdfTxt(vals[k]), cx + 5.2, y + 4.1);
        } else if (c.d) {
          doc.text(pdfTxt(vals[k]), cx + c.w - 2, y + 4.1, { align: 'right' });
        } else {
          doc.text(pdfTxt(vals[k]), cx + 1.5, y + 4.1);
        }
        cx += c.w;
      });
      y += FILA;
    });
  }

  // Pie en todas las páginas
  const total = doc.getNumberOfPages();
  for (let p = 1; p <= total; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(120);
    doc.text(pdfTxt(TEXTO_LEGAL), M, PH - 8);
    doc.text(`Página ${p} de ${total}`, PW - M, PH - 8, { align: 'right' });
  }

  return {
    nombre: `tension_${isoDia(desde)}_a_${isoDia(hasta)}.pdf`,
    b64: doc.output('datauristring').split('base64,')[1],
    bytes: new Uint8Array(doc.output('arraybuffer')),
    paginas: total
  };
}

/* ---------------------------------------------------------------------
   Vista previa del informe (pdf.js, cargado solo cuando hace falta)
   --------------------------------------------------------------------- */
let _pdfjs = null;
function cargarPdfjs() {
  if (!_pdfjs) {
    // Ruta relativa a un archivo local (no es un especificador npm)
    _pdfjs = import('./vendor/pdfjs/pdf.min.js').then(m => {
      m.GlobalWorkerOptions.workerSrc = new URL('vendor/pdfjs/pdf.worker.min.js', document.baseURI).href;
      return m;
    }).catch(e => { _pdfjs = null; throw e; });
  }
  return _pdfjs;
}

function abrirVistaPrevia(informe) {
  const vista = crearVista('Vista previa del informe');
  const cuerpo = vista.cuerpo;
  cuerpo.classList.add('previa');
  cuerpo.innerHTML = `
    <p class="previa-info">${esc(informe.nombre)} · ${informe.paginas} ${informe.paginas === 1 ? 'página' : 'páginas'}</p>
    <div class="previa-paginas"><p class="vacio">Cargando vista previa…</p></div>`;
  const barra = el('div', 'barra-acciones');
  barra.innerHTML = `
    <button type="button" class="btn secundario" id="previa-cerrar">Cerrar</button>
    <button type="button" class="btn primario" id="previa-compartir">Compartir</button>`;
  vista.el.appendChild(barra);

  $('#previa-cerrar', barra).addEventListener('click', () => vista.cerrar());
  $('#previa-compartir', barra).addEventListener('click', async () => {
    try {
      await guardarYCompartir(informe.nombre, informe.b64, { base64: true, mime: 'application/pdf', titulo: 'Informe de tensión arterial' });
    } catch (e) {
      console.error(e);
      toast('No se ha podido compartir el PDF.', { aviso: true });
    }
  });

  pintarPaginasPDF(informe, $('.previa-paginas', cuerpo)).catch(e => {
    console.error(e);
    $('.previa-paginas', cuerpo).innerHTML =
      '<p class="vacio">No se ha podido mostrar la vista previa en este dispositivo. Puedes compartir el informe igualmente.</p>';
  });
}

async function pintarPaginasPDF(informe, cont) {
  const pdfjs = await cargarPdfjs();
  const tarea = pdfjs.getDocument({
    data: informe.bytes.slice(), // copia: pdf.js transfiere el búfer al worker
    standardFontDataUrl: new URL('vendor/pdfjs/standard_fonts/', document.baseURI).href
  });
  try {
    await pintarPaginas(await tarea.promise, cont);
  } finally {
    // Liberar el worker (la API cambia entre versiones: se ignora si falla)
    try { await tarea.destroy(); } catch (_) { /* nada */ }
  }
}

async function pintarPaginas(pdf, cont) {
  cont.innerHTML = '';
  const anchoCss = Math.max(260, cont.clientWidth || 340);
  // Resolución extra para que la tabla se lea bien al ampliar con dos dedos
  const nitidez = Math.min(4, (window.devicePixelRatio || 1) * 1.5);
  for (let n = 1; n <= pdf.numPages; n++) {
    if (!cont.isConnected) break; // se cerró la vista
    const pagina = await pdf.getPage(n);
    const escala = anchoCss / pagina.getViewport({ scale: 1 }).width;
    const vp = pagina.getViewport({ scale: escala });
    const canvas = document.createElement('canvas');
    canvas.className = 'pagina-pdf';
    canvas.width = Math.floor(vp.width * nitidez);
    canvas.height = Math.floor(vp.height * nitidez);
    canvas.style.width = Math.floor(vp.width) + 'px';
    canvas.style.height = Math.floor(vp.height) + 'px';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `Página ${n} de ${pdf.numPages} del informe`);
    cont.appendChild(canvas);
    await pagina.render({
      canvas,
      canvasContext: canvas.getContext('2d'),
      viewport: vp,
      transform: [nitidez, 0, 0, nitidez, 0, 0]
    }).promise;
  }
}

/* ---------------------------------------------------------------------
   Copia de seguridad JSON
   --------------------------------------------------------------------- */
async function exportarJSON() {
  try {
    const mediciones = await db.getAll();
    const aj = await ajustes.todos();
    const datos = { app: 'mitension', version: 1, exportado: new Date().toISOString(), mediciones, ajustes: aj };
    const nombre = `mitension_backup_${isoDia(Date.now())}.json`;
    await guardarYCompartir(nombre, JSON.stringify(datos, null, 2), { mime: 'application/json', titulo: 'Copia de seguridad de Mi Tensión' });
  } catch (e) {
    console.error(e);
    toast('No se ha podido exportar la copia.', { aviso: true });
  }
}

function medicionValida(m) {
  const okNum = v => typeof v === 'number' && Number.isFinite(v);
  return m && typeof m === 'object' && typeof m.id === 'string' && m.id &&
    okNum(m.ts) && okNum(m.sis) && okNum(m.dia) && (m.pulso == null || okNum(m.pulso));
}

function normalizarMedicion(m) {
  return {
    id: m.id, ts: m.ts, sis: m.sis, dia: m.dia, pulso: m.pulso ?? null,
    lecturas: Array.isArray(m.lecturas) ? m.lecturas.filter(l => l && typeof l.sis === 'number' && typeof l.dia === 'number')
      .map(l => ({ sis: l.sis, dia: l.dia, pulso: typeof l.pulso === 'number' ? l.pulso : null })) : null,
    brazo: m.brazo === 'izq' || m.brazo === 'der' ? m.brazo : null,
    postura: ['sentado', 'tumbado', 'de pie'].includes(m.postura) ? m.postura : null,
    medicacion: typeof m.medicacion === 'boolean' ? m.medicacion : null,
    etiquetas: Array.isArray(m.etiquetas) ? m.etiquetas.filter(e => typeof e === 'string') : [],
    nota: typeof m.nota === 'string' ? m.nota : '',
    actualizado: typeof m.actualizado === 'number' ? m.actualizado : m.ts
  };
}

async function importarJSON(file) {
  let datos;
  try {
    datos = JSON.parse(await file.text());
  } catch (_) {
    toast('El archivo no es un JSON válido.', { aviso: true });
    return;
  }
  if (!datos || datos.app !== 'mitension' || datos.version !== 1 || !Array.isArray(datos.mediciones)) {
    toast('El archivo no es una copia de seguridad de Mi Tensión (v1).', { aviso: true });
    return;
  }
  let importadas = 0, omitidas = 0;
  for (const bruto of datos.mediciones) {
    if (!medicionValida(bruto)) { omitidas++; continue; }
    const m = normalizarMedicion(bruto);
    const existente = await db.get(m.id);
    if (existente) {
      const fe = existente.actualizado ?? existente.ts;
      if (m.actualizado > fe) { await db.update(m); importadas++; }
      else omitidas++;
    } else {
      await db.add(m);
      importadas++;
    }
  }
  // Añadir etiquetas que no existan
  if (datos.ajustes && Array.isArray(datos.ajustes.etiquetas)) {
    const nuevas = datos.ajustes.etiquetas.filter(e => typeof e === 'string' && !cfg.etiquetas.includes(e));
    if (nuevas.length) { await ajustes.set('etiquetas', [...cfg.etiquetas, ...nuevas]); resetDetallesRegistro(); }
  }
  toast(`${importadas} importadas, ${omitidas} omitidas`, { duracion: 5000 });
  pintarTab();
}

/* ---------------------------------------------------------------------
   Botón atrás de Android
   --------------------------------------------------------------------- */
async function alPulsarAtras() {
  const arriba = pila[pila.length - 1];
  if (arriba) {
    if (arriba.alAtras) arriba.alAtras(); else arriba.cerrar();
    return;
  }
  if (estado.tab !== 'registrar') { cambiarTab('registrar'); return; }
  const { App } = Plugins;
  if (App && App.minimizeApp) App.minimizeApp();
}

/* ---------------------------------------------------------------------
   Arranque
   --------------------------------------------------------------------- */
async function iniciar() {
  try {
    cfg = await ajustes.todos();
  } catch (e) {
    console.error(e);
    toast('No se ha podido abrir la base de datos.', { aviso: true, duracion: 8000 });
  }
  montarRegistrar();
  montarSelectoresPeriodo();
  $$('.barra-inferior button').forEach(b => b.addEventListener('click', () => cambiarTab(b.dataset.tab)));
  $('#btn-ajustes').addEventListener('click', abrirAjustes);

  let tRes = null;
  window.addEventListener('resize', () => {
    clearTimeout(tRes);
    tRes = setTimeout(() => { if (estado.tab === 'grafica') pintarGrafica(); }, 200);
  });

  if (ES_NATIVO && Plugins.App && Plugins.App.addListener) {
    Plugins.App.addListener('backButton', alPulsarAtras);
  } else {
    iniciarWeb();
  }
  cambiarTab('registrar');
}

/* ---------------------------------------------------------------------
   Versión web / PWA
   --------------------------------------------------------------------- */
function iniciarWeb() {
  // Botón atrás del navegador / gesto atrás de Android en la PWA instalada:
  // una entrada "guardia" en el historial permite interceptarlo igual que en la app nativa.
  history.pushState({ mitension: 1 }, '');
  window.addEventListener('popstate', () => {
    if (pila.length || estado.tab !== 'registrar') {
      alPulsarAtras();
      history.pushState({ mitension: 1 }, '');
    } else {
      history.back(); // en Registrar sin nada abierto: salir
    }
  });

  // Service worker (necesita https o localhost)
  if ('serviceWorker' in navigator && window.isSecureContext) {
    // updateViaCache 'none': comprobar siempre sw.js y version.js en la red al buscar actualizaciones
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(e => console.warn('Service worker no registrado', e));
  }

  // Pedir almacenamiento persistente para que el navegador no borre IndexedDB
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persisted().then(ya => ya || navigator.storage.persist()).catch(() => {});
  }
}

document.addEventListener('DOMContentLoaded', iniciar);
