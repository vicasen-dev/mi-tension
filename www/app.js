/* =====================================================================
   Mi Tensión — registro de tensión arterial (v2: perfiles, medicación,
   recordatorios y voz; todo local)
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

/* v2: "guia" y "nombre" pasan al perfil (solo se leen en la migración) */
const AJUSTES_DEF = {
  perfilActivo: null,
  lecturasSerie: 2,
  reposoMin: 5,
  etiquetas: ['café', 'ejercicio', 'estrés', 'tras comer', 'mal descanso'],
  ultimoBrazo: null,
  ultimaPostura: null,
  serieDesdeRecordatorio: false,
  mostrarCambiosMed: true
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
const DB_VERSION = 2;
let _dbPromesa = null;

function abrirDB() {
  if (_dbPromesa) return _dbPromesa;
  _dbPromesa = new Promise((res, rej) => {
    const req = indexedDB.open(DB_NOMBRE, DB_VERSION);
    req.onupgradeneeded = e => {
      const d = req.result, tx = req.transaction, vieja = e.oldVersion;
      if (vieja < 1) {
        d.createObjectStore('mediciones', { keyPath: 'id' }).createIndex('ts', 'ts');
        d.createObjectStore('ajustes', { keyPath: 'clave' });
      }
      if (vieja < 2) {
        d.createObjectStore('perfiles', { keyPath: 'id' });
        d.createObjectStore('medicamentos', { keyPath: 'id' }).createIndex('perfilId', 'perfilId');
        const tomas = d.createObjectStore('tomas', { keyPath: 'id' });
        tomas.createIndex('perfilId', 'perfilId');
        tomas.createIndex('ts', 'ts');
        tomas.createIndex('medId', 'medId');
        tx.objectStore('mediciones').createIndex('perfilId', 'perfilId');
        migrarAV2(tx);
      }
    };
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
    req.onblocked = () => toast('Cierra las otras ventanas de Mi Tensión para actualizar la base de datos.', { aviso: true, duracion: 8000 });
  });
  return _dbPromesa;
}

/* Migración v1 → v2, dentro de la transacción de actualización (todo o nada):
   perfil por defecto con el nombre del paciente (o "Yo") y la guía global,
   todas las mediciones pasan a ese perfil y queda como perfil activo. */
function migrarAV2(tx) {
  const aj = tx.objectStore('ajustes');
  const rNombre = aj.get('nombre');
  const rGuia = aj.get('guia'); // las peticiones se resuelven en orden: rNombre ya tiene resultado
  rGuia.onsuccess = () => {
    const nombre = (rNombre.result && String(rNombre.result.valor || '').trim()) || 'Yo';
    const guia = rGuia.result && GUIAS[rGuia.result.valor] ? rGuia.result.valor : 'ESH';
    const perfil = nuevoPerfil(nombre, PALETA_PERFILES[0], guia);
    tx.objectStore('perfiles').put(perfil);
    aj.put({ clave: 'perfilActivo', valor: perfil.id });
    tx.objectStore('mediciones').openCursor().onsuccess = ev => {
      const c = ev.target.result;
      if (!c) return;
      if (!c.value.perfilId) c.update({ ...c.value, perfilId: perfil.id });
      c.continue();
    };
  };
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

/* Acceso genérico a un store */
function tabla(nombre) {
  return {
    async add(o) { return pedir((await almacen(nombre, 'readwrite')).add(o)); },
    async put(o) { return pedir((await almacen(nombre, 'readwrite')).put(o)); },
    async delete(id) { return pedir((await almacen(nombre, 'readwrite')).delete(id)); },
    async get(id) { return pedir((await almacen(nombre)).get(id)); },
    async todos() { return pedir((await almacen(nombre)).getAll()); },
    async porIndice(indice, valor) { return pedir((await almacen(nombre)).index(indice).getAll(valor)); },
    async clear() { return pedir((await almacen(nombre, 'readwrite')).clear()); }
  };
}
const tPerfiles = tabla('perfiles');
const tMedicamentos = tabla('medicamentos');
const tTomas = tabla('tomas');

/* Mediciones: las consultas de lista se filtran por el perfil activo */
const db = {
  async add(m) { return pedir((await almacen('mediciones', 'readwrite')).add(m)); },
  async update(m) { return pedir((await almacen('mediciones', 'readwrite')).put(m)); },
  async delete(id) { return pedir((await almacen('mediciones', 'readwrite')).delete(id)); },
  async get(id) { return pedir((await almacen('mediciones')).get(id)); },
  async getAll(perfil = perfilActivoId()) {
    const lista = await pedir((await almacen('mediciones')).index('ts').getAll());
    return lista.filter(m => m.perfilId === perfil).reverse(); // ts descendente
  },
  async getRange(desde, hasta, perfil = perfilActivoId()) {
    const rango = IDBKeyRange.bound(desde, hasta);
    const lista = await pedir((await almacen('mediciones')).index('ts').getAll(rango));
    return lista.filter(m => m.perfilId === perfil).reverse();
  },
  async todasSinFiltro() { return pedir((await almacen('mediciones')).getAll()); },
  async porPerfil(perfil) { return pedir((await almacen('mediciones')).index('perfilId').getAll(perfil)); },
  async clear() {
    for (const s of ['mediciones', 'ajustes', 'perfiles', 'medicamentos', 'tomas']) {
      await pedir((await almacen(s, 'readwrite')).clear());
    }
  }
};

/* ---------------------------------------------------------------------
   Perfiles (en memoria: lista completa; el activo está en cfg.perfilActivo)
   --------------------------------------------------------------------- */
const PALETA_PERFILES = ['#1f5fbf', '#2e9e4f', '#d9822b', '#8e44ad', '#c0392b', '#138d90'];
let perfiles = [];

function nuevoPerfil(nombre, color, guia = 'ESH') {
  return { id: nuevoId(), nombre, color, guia, creado: Date.now(), recordatorios: [] };
}
function perfilActivo() {
  return perfiles.find(p => p.id === cfg.perfilActivo) || perfiles[0] || null;
}
function perfilActivoId() { const p = perfilActivo(); return p ? p.id : null; }
function guiaActual() { const p = perfilActivo(); return p && GUIAS[p.guia] ? p.guia : 'ESH'; }

async function cargarPerfiles() {
  perfiles = (await tPerfiles.todos()).sort((a, b) => a.creado - b.creado);
  if (!perfiles.length) { // instalación nueva o tras "borrar todos los datos"
    const p = nuevoPerfil('Yo', PALETA_PERFILES[0]);
    await tPerfiles.put(p);
    perfiles = [p];
  }
  if (!perfiles.some(p => p.id === cfg.perfilActivo)) await ajustes.set('perfilActivo', perfiles[0].id);
}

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

/* Evita ejecuciones solapadas (doble toque): ignora la llamada si la anterior no ha terminado */
function unaVez(fn) {
  let ocupado = false;
  return async (...args) => {
    if (ocupado) return;
    ocupado = true;
    try { await fn(...args); } finally { ocupado = false; }
  };
}

const esFutura = ts => ts > Date.now() + 60000;
const TEXTO_FUTURA = 'La fecha de la medición no puede ser futura.';

function clasificar(sis, dia, guia = guiaActual()) {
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
/* Cierra lo que haya abierto encima de las pestañas, salvo una edición a medias (y lo que tenga debajo) */
function cerrarCapas() {
  while (pila.length && !pila[pila.length - 1].edicion) pila[pila.length - 1].cerrar();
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
/* alMontar(cerrar): permite que el contenido cierre el modal con un valor */
function modal({ titulo, texto, contenido, botones, alMontar, edicion = false }) {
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
      edicion,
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
    if (alMontar) alMontar(v => entrada.cerrar(v));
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
/* edicion: tiene cambios sin guardar que cerrarCapas() no debe descartar */
function crearVista(titulo, { alAtras, alCerrar, edicion = false } = {}) {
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
  if (document.activeElement) document.activeElement.blur(); // el teclado no debe seguir en un campo tapado
  const entrada = {
    edicion,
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
  cont.fijar = v => { actual = v; pintar(); }; // cambiar el valor desde código (sin avisar)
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
  let medTocada = false;
  const segMed = segmentado([[true, 'Sí'], [false, 'No']], st.medicacion,
    v => { st.medicacion = v; medTocada = true; }, { etiqueta: 'Medicación' });
  grupo('¿Había tomado la medicación?', segMed);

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
    // Valor sugerido por la medicación registrada; no pisa lo que haya elegido el usuario
    sugerirMedicacion(v) {
      if (medTocada) return; // null retira una sugerencia anterior que ya no vale
      st.medicacion = v;
      segMed.fijar(v);
    },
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
  if (tab === 'medicacion') return pintarMedicacion();
  if (tab === 'registrar') {
    aplicarMedicacionPorDefecto();
    // Sin robar el foco (ni abrir el teclado) detrás de una vista o un modal
    setTimeout(() => { if (!pila.length) $('#in-sis').focus(); }, 50);
  }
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
   PERFILES (v2): chip de cabecera, hoja inferior y gestión
   --------------------------------------------------------------------- */
function pintarPerfilUI() {
  const p = perfilActivo();
  if (!p) return;
  const chip = $('#chip-perfil');
  $('.punto', chip).style.background = p.color;
  $('.nombre', chip).textContent = p.nombre;
  chip.setAttribute('aria-label', `Perfil activo: ${p.nombre}. Cambiar de perfil`);
  $('#guardando-para').innerHTML = `Guardando para: <b>${esc(p.nombre)}</b>`;
}

async function cambiarPerfil(id) {
  if (!perfiles.some(p => p.id === id)) return;
  if (id !== cfg.perfilActivo) await ajustes.set('perfilActivo', id);
  pintarPerfilUI();
  resetDetallesRegistro();
  pintarTab();
}

function abrirHojaPerfiles() {
  const cont = el('div');
  let cerrarHoja = null;
  for (const p of perfiles) {
    const activo = p.id === perfilActivoId();
    const fila = el('button', 'fila-perfil' + (activo ? ' sel' : ''), `
      <span class="punto" style="background:${esc(p.color)}"></span>
      <span class="info">${esc(p.nombre)}<small>${esc(GUIAS[p.guia]?.nombre || '')}${activo ? ' · activo' : ''}</small></span>`);
    fila.type = 'button';
    if (activo) fila.setAttribute('aria-current', 'true');
    fila.addEventListener('click', () => cerrarHoja && cerrarHoja({ cambiar: p.id }));
    cont.appendChild(fila);
  }
  modal({
    titulo: 'Perfiles',
    contenido: cont,
    alMontar: c => { cerrarHoja = c; },
    botones: [
      { texto: 'Gestionar perfiles', clase: 'secundario', valor: 'gestionar' },
      { texto: 'Añadir perfil', clase: 'primario', valor: 'nuevo' }
    ]
  }).then(async r => {
    if (!r) return;
    if (r.cambiar) { await cambiarPerfil(r.cambiar); return; }
    if (r === 'gestionar') abrirGestionPerfiles();
    if (r === 'nuevo') {
      const p = await editarPerfil(null);
      if (p) await cambiarPerfil(p.id);
    }
  });
}

/* Formulario de perfil (nuevo si p es null). Devuelve el perfil guardado o null. */
async function editarPerfil(p) {
  const usados = new Set(perfiles.map(x => x.color));
  let color = p ? p.color : (PALETA_PERFILES.find(c => !usados.has(c)) || PALETA_PERFILES[0]);
  let guia = p ? p.guia : 'ESH';
  const cont = el('div');
  cont.innerHTML = `
    <label for="pf-nombre">Nombre</label>
    <input class="texto" id="pf-nombre" maxlength="40" value="${esc(p ? p.nombre : '')}" placeholder="Ej.: Mamá">
    <label>Color</label><div class="colores" id="pf-colores" role="group" aria-label="Color"></div>
    <label>Guía de clasificación</label><div id="pf-guia"></div>`;
  const cc = $('#pf-colores', cont);
  for (const c of PALETA_PERFILES) {
    const b = el('button');
    b.type = 'button';
    b.style.background = c;
    b.setAttribute('aria-label', 'Color ' + c);
    b.classList.toggle('sel', c === color);
    b.addEventListener('click', () => { color = c; $$('button', cc).forEach(x => x.classList.toggle('sel', x === b)); });
    cc.appendChild(b);
  }
  $('#pf-guia', cont).appendChild(segmentado(Object.entries(GUIAS).map(([k, g]) => [k, g.nombre]), guia,
    v => { guia = v; }, { permitirNulo: false }));
  const r = await modal({
    titulo: p ? 'Editar perfil' : 'Nuevo perfil',
    contenido: cont,
    edicion: true,
    botones: [
      { texto: 'Cancelar', clase: 'secundario', valor: null },
      { texto: 'Guardar', clase: 'primario', valor: () => {
        const nombre = $('#pf-nombre', cont).value.trim();
        if (!nombre) { toast('Escribe un nombre.', { aviso: true }); return undefined; }
        return { nombre };
      } }
    ]
  });
  if (!r) return null;
  const guardado = p ? { ...p, nombre: r.nombre, color, guia } : nuevoPerfil(r.nombre, color, guia);
  await tPerfiles.put(guardado);
  await cargarPerfiles();
  pintarPerfilUI();
  await reprogramarTodo(); // el nombre del perfil aparece en las notificaciones
  return guardado;
}

function abrirGestionPerfiles() {
  const vista = crearVista('Gestionar perfiles', { alCerrar: () => { pintarPerfilUI(); pintarTab(); } });
  const pintar = () => {
    vista.cuerpo.innerHTML = '';
    for (const p of perfiles) {
      const t = el('div', 'tarjeta-med', `
        <h3><span class="punto" style="display:inline-block;background:${esc(p.color)};margin-right:8px"></span>${esc(p.nombre)}</h3>
        <p>${esc(GUIAS[p.guia]?.nombre || '')}${p.id === perfilActivoId() ? ' · perfil activo' : ''}</p>
        <div class="fila-btns">
          <button type="button" class="btn secundario" data-acc="editar">Editar</button>
          <button type="button" class="btn peligro" data-acc="borrar">Borrar</button>
        </div>`);
      $('[data-acc="editar"]', t).addEventListener('click', async () => { if (await editarPerfil(p)) pintar(); });
      $('[data-acc="borrar"]', t).addEventListener('click', async () => { if (await borrarPerfil(p)) pintar(); });
      vista.cuerpo.appendChild(t);
    }
    const nuevo = el('button', 'btn primario', 'Añadir perfil');
    nuevo.type = 'button';
    nuevo.addEventListener('click', async () => { if (await editarPerfil(null)) pintar(); });
    vista.cuerpo.appendChild(nuevo);
  };
  pintar();
}

async function borrarPerfil(p) {
  if (perfiles.length <= 1) { toast('No se puede borrar el último perfil.', { aviso: true }); return false; }
  const [meds, medicamentos, tomas] = await Promise.all([
    db.porPerfil(p.id), tMedicamentos.porIndice('perfilId', p.id), tTomas.porIndice('perfilId', p.id)
  ]);
  const n = (x, uno, varios) => `${x} ${x === 1 ? uno : varios}`;
  const ok = await confirmar(`¿Borrar el perfil «${p.nombre}»?`,
    `Se borrarán ${n(meds.length, 'medición', 'mediciones')}, ${n(medicamentos.length, 'medicamento', 'medicamentos')} ` +
    `y ${n(tomas.length, 'toma', 'tomas')}. No se puede deshacer.`, 'Borrar perfil', true);
  if (!ok) return false;
  for (const m of meds) await db.delete(m.id);
  for (const m of medicamentos) await tMedicamentos.delete(m.id);
  for (const t of tomas) await tTomas.delete(t.id);
  await tPerfiles.delete(p.id);
  await cargarPerfiles(); // si era el activo, pasa al primero
  pintarPerfilUI();
  resetDetallesRegistro();
  await reprogramarTodo();
  toast(`Perfil «${p.nombre}» borrado.`);
  return true;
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
    aplicarMedicacionPorDefecto();
  });
  inFecha.addEventListener('change', () => {
    estado.fechaRegistro = deInputLocal(inFecha.value);
    pintarFechaRegistro();
    aplicarMedicacionPorDefecto();
  });

  resetDetallesRegistro();

  const guardar = unaVez(guardarRegistro);
  $('#form-registro').addEventListener('submit', e => {
    e.preventDefault();
    guardar();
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
  aplicarMedicacionPorDefecto();
}

async function aplicarMedicacionPorDefecto() {
  const d = detallesRegistro;
  if (!d) return;
  try {
    const v = await medicacionPorDefecto(estado.fechaRegistro ?? Date.now());
    if (d === detallesRegistro) d.sugerirMedicacion(v);
  } catch (e) { console.warn(e); }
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
  const ahora = Date.now();
  const ts = estado.fechaRegistro ?? ahora;
  if (esFutura(ts)) { toast(TEXTO_FUTURA, { aviso: true, duracion: 4500 }); return; }
  const perfilId = perfilActivoId();
  await aplicarMedicacionPorDefecto(); // la sugerencia puede ser de hace horas
  const det = detallesRegistro.valores();
  const m = {
    id: nuevoId(),
    ts,
    sis: v.sis, dia: v.dia, pulso: v.pulso,
    lecturas: null,
    perfilId,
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
      const nuevo = await navigator.wakeLock.request('screen');
      if (estado.cuentaActiva) wakeLock = nuevo;
      else await nuevo.release(); // la cuenta terminó mientras se concedía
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
  const perfilId = perfilActivoId(); // la serie es de quien la empieza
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
    ponerMic($('#serie-form', cuerpo), ins);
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
    const sugerir = async () => {
      try { det.sugerirMedicacion(await medicacionPorDefecto(tsInicio ?? Date.now(), perfilId)); } catch (e) { console.warn(e); }
    };
    sugerir();
    const otra = $('#serie-otra', cuerpo);
    if (otra) otra.addEventListener('click', () =>
      cuentaAtras(60, `Pausa antes de la lectura ${lecturas.length + 1}`, 'Sigue en reposo, sin hablar.', pasoLectura));
    $('#serie-descartar', cuerpo).addEventListener('click', salir);
    $('#serie-guardar', cuerpo).addEventListener('click', unaVez(async () => {
      await sugerir();
      const d = det.valores();
      const ahora = Date.now();
      const m = {
        id: nuevoId(),
        ts: tsInicio ?? ahora,
        sis: med.sis, dia: med.dia, pulso: med.pulso,
        lecturas: lecturas.map(l => ({ sis: l.sis, dia: l.dia, pulso: l.pulso })),
        perfilId,
        ...d,
        actualizado: ahora
      };
      try { await db.add(m); } catch (e) { console.error(e); toast('No se ha podido guardar la serie.', { aviso: true }); return; }
      await recordarBrazoPostura(d);
      resetDetallesRegistro();
      cerrar();
      avisarTrasGuardar(m);
      pintarTab();
    }));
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
      ['Categoría', `${clasificar(m.sis, m.dia).etiqueta} (${GUIAS[guiaActual()].nombre})`],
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
  const vista = crearVista('Editar medición', { edicion: true });
  const esSerie = !!(m.lecturas && m.lecturas.length);
  vista.cuerpo.innerHTML = `
    <div class="grupo">
      <label class="etq" for="ed-fecha">Fecha y hora</label>
      <input id="ed-fecha" type="datetime-local" class="texto" value="${aInputLocal(m.ts)}" max="${aInputLocal(Date.now())}">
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
    const fecha = $('#ed-fecha', vista.cuerpo).value;
    // El campo no tiene segundos: si no se ha tocado, se conserva la hora exacta (y el orden)
    const ts = fecha === aInputLocal(m.ts) ? m.ts : deInputLocal(fecha);
    if (ts == null) { toast('Fecha no válida.', { aviso: true }); return; }
    if (esFutura(ts)) { toast(TEXTO_FUTURA, { aviso: true, duracion: 4500 }); return; }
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
function svgGrafica(meds, { W, H, col, guia = guiaActual(), fuente = 11, interactiva = false, marcas = [] }) {
  const g = GUIAS[guia] || GUIAS.ESH;
  const m = { l: fuente * 3.2, r: 10, t: 10, b: fuente * 2.4 };
  const pw = W - m.l - m.r, ph = H - m.t - m.b;

  let tmin = meds[0].ts, tmax = meds[meds.length - 1].ts;
  // El eje también abarca los cambios de medicación cercanos; los lejanos no se dibujan
  // porque comprimirían las mediciones (p. ej. un medicamento que se toma desde hace años)
  const margen = Math.max(30 * DIA_MS, (tmax - tmin) / 2);
  const desdeM = tmin - margen, hastaM = tmax + margen;
  for (const mc of marcas) {
    if (mc.ts < desdeM || mc.ts > hastaM) continue;
    tmin = Math.min(tmin, mc.ts); tmax = Math.max(tmax, mc.ts);
  }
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
  let etqAnterior = null;
  for (let k = 0; k < nMarcas; k++) {
    const t = tmin + (rango * k) / (nMarcas - 1);
    const etq = rango < 2 * DIA_MS ? fmtHora(t) : fmtDiaMes(t);
    if (etq === etqAnterior) continue; // no repetir el mismo día
    etqAnterior = etq;
    const anc = k === 0 ? 'start' : k === nMarcas - 1 ? 'end' : 'middle';
    s += `<text x="${r1(x(t))}" y="${H - fuente * 0.8}" text-anchor="${anc}" style="font-size:${fuente}px;fill:${col.texto}">${esc(etq)}</text>`;
  }
  s += '</g>';

  // Cambios de medicación: líneas verticales discontinuas con etiqueta
  for (const mc of marcas) {
    if (mc.ts < tmin || mc.ts > tmax) continue;
    const xm = r1(x(mc.ts));
    s += `<line x1="${xm}" x2="${xm}" y1="${m.t}" y2="${H - m.b}" style="stroke:${col.texto};stroke-width:1;stroke-dasharray:3 3;stroke-opacity:.8"/>`;
    s += `<text transform="translate(${r1(xm + 3)},${m.t + 3}) rotate(90)" style="font-size:${r1(fuente * 0.85)}px;fill:${col.texto}">${esc(mc.texto)}</text>`;
  }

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
  const g = GUIAS[guiaActual()];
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
  $('#chk-cambios-med').checked = cfg.mostrarCambiosMed !== false;
  const meds = await datosGrafica();
  $('#leyenda-grafica').innerHTML = leyendaHTML();
  if (!meds.length) {
    cont.innerHTML = '<p class="vacio">No hay mediciones para mostrar.</p>';
    $('#tabla-semanal').innerHTML = '';
    return;
  }
  const W = Math.max(280, Math.round(cont.clientWidth - 8 || 340));
  const H = Math.round(Math.min(340, Math.max(220, W * 0.62)));
  const dPer = estado.periodo.grafica;
  const marcas = await marcasMedicacion(dPer ? desdePeriodo(dPer) : 0, Date.now());
  cont.innerHTML = svgGrafica(meds, { W, H, col: PALETA_PANTALLA, interactiva: true, marcas });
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
    <div class="seccion-ajustes"><h3>Guía de clasificación de ${esc(perfilActivo().nombre)}</h3><div id="aj-guia"></div>
      <p class="nota-aviso">Cada perfil tiene su propia guía. Los perfiles se gestionan tocando el nombre de la cabecera.</p></div>
    <div class="seccion-ajustes" id="aj-recordatorios"></div>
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
      (${ES_NATIVO ? 'app Android' : 'web'})<br>Los datos se guardan solo en este dispositivo.
      <a href="privacidad.html">Política de privacidad</a></p>`;

  $('#aj-guia', c).appendChild(segmentado(Object.entries(GUIAS).map(([k, g]) => [k, g.nombre]), guiaActual(),
    async v => {
      const p = { ...perfilActivo(), guia: v };
      await tPerfiles.put(p);
      await cargarPerfiles();
    }, { permitirNulo: false, etiqueta: 'Guía' }));
  montarAjustesRecordatorios($('#aj-recordatorios', c));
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


  $('#aj-pdf', c).addEventListener('click', dialogoPDF);
  $('#aj-exp-json', c).addEventListener('click', exportarJSON);
  const file = $('#aj-file', c);
  $('#aj-imp-json', c).addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const f = file.files && file.files[0];
    file.value = '';
    if (!f) return;
    try {
      await importarJSON(f);
    } catch (e) {
      console.error(e);
      toast('La importación se ha interrumpido. Puedes repetirla: no se duplicará nada.', { aviso: true, duracion: 7000 });
    }
  });
  $('#aj-borrar', c).addEventListener('click', async () => {
    const ok1 = await confirmar('¿Borrar todos los datos?', 'Se eliminarán todas las mediciones y ajustes de este dispositivo.', 'Continuar', true);
    if (!ok1) return;
    const ok2 = await confirmar('¿Seguro? No se puede deshacer', 'Si no tienes una copia de seguridad, perderás tu registro.', 'Borrar todo', true);
    if (!ok2) return;
    await db.clear();
    cfg = await ajustes.todos();
    await cargarPerfiles(); // vuelve a crear el perfil "Yo"
    pintarPerfilUI();
    await reprogramarTodo();
    vista.cerrar();
    resetDetallesRegistro();
    toast('Todos los datos se han borrado.');
  });
}

/* ---------------------------------------------------------------------
   Archivos: guardar en caché y compartir
   --------------------------------------------------------------------- */
const aBytes = b64 => Uint8Array.from(atob(b64), ch => ch.charCodeAt(0));

/* Guarda un PDF en el dispositivo con su nombre, sin pasar por otra app (WhatsApp, por ejemplo,
   renombra los documentos que recibe). En iPhone no se ofrece: su menú de compartir ya guarda en Archivos. */
const ES_IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const PUEDE_GUARDAR = ES_NATIVO ? !!Plugins.Filesystem : !ES_IOS;

async function guardarEnDispositivo(nombre, b64) {
  if (!ES_NATIVO) {
    descargar(nombre, new Blob([aBytes(b64)], { type: 'application/pdf' }));
    toast(`Descargado: ${nombre}`, { duracion: 5000 });
    return;
  }
  const { Filesystem } = Plugins;
  const escribir = path => Filesystem.writeFile({ path, data: b64, directory: 'DOCUMENTS', recursive: true });
  let final = nombre;
  try {
    await escribir(final);
  } catch (e) {
    if ((await Filesystem.checkPermissions()).publicStorage !== 'granted') {
      toast('Sin permiso de almacenamiento no puedo guardar el informe. Puedes darlo en los ajustes de Android o usar «Compartir».', { aviso: true, duracion: 7000 });
      return;
    }
    // Android no deja sobrescribir un archivo de una instalación anterior de la app: se guarda con otro nombre
    console.warn(e);
    final = nombre.replace(/\.pdf$/, `_${fmtHora(Date.now()).replace(':', '')}.pdf`);
    await escribir(final);
  }
  toast(`Guardado en la carpeta Documentos: ${final}`, { duracion: 7000 });
}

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
    ? new Blob([aBytes(datos)], { type: mime })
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
  descargar(nombre, blob); // …y si no, descarga directa
}

function descargar(nombre, blob) {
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

/* "María López" → "Maria-Lopez" (apto para nombres de archivo en cualquier sistema) */
function paraArchivo(s) {
  return String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'paciente';
}

async function generarPDF(desde, hasta) {
  if (!window.jspdf || !window.jspdf.jsPDF) throw new Error('jsPDF no está cargado');
  const meds = (await db.getRange(desde, hasta)).reverse(); // ascendente
  const perfil = perfilActivo();
  const g = GUIAS[guiaActual()];
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  // Algunos visores proponen el título del documento como nombre al guardarlo
  const titulo = `Tensión arterial - ${perfil.nombre} - ${isoDia(desde)} a ${isoDia(hasta)}`;
  doc.setProperties({ title: titulo });
  const PW = 210, PH = 297, M = 12, ANCHO = PW - 2 * M, PIE = 14;
  let y = M;

  // Cabecera
  doc.setFont('helvetica', 'bold'); doc.setFontSize(17); doc.setTextColor(20);
  doc.text(pdfTxt('Registro de tensión arterial'), M, y + 6); y += 12;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(60);
  doc.text(pdfTxt(`Paciente: ${perfil.nombre}`), M, y); y += 5;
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
    const svg = svgGrafica(meds, { W: GW, H: GH, col: PALETA_PDF, fuente: 16, marcas: await marcasMedicacion(desde, hasta) });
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

  // Medicación del periodo (activa en algún momento entre desde y hasta)
  const medsPeriodo = (await medicamentosDe(perfil.id)).filter(m => m.desde <= hasta && (m.hasta == null || m.hasta >= desde));
  if (medsPeriodo.length) {
    const recortar = (t, ancho) => {
      t = pdfTxt(t);
      if (doc.getTextWidth(t) <= ancho) return t;
      while (t.length && doc.getTextWidth(t + '...') > ancho) t = t.slice(0, -1);
      return t.trimEnd() + '...';
    };
    if (y + 22 > PH - M - PIE) { doc.addPage(); y = M; }
    doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.setTextColor(20);
    doc.text(pdfTxt('Medicación'), M, y + 4); y += 10;
    doc.setFontSize(9.5);
    for (const m of medsPeriodo) {
      if (y + 6 > PH - M - PIE) { doc.addPage(); y = M + 4; }
      doc.setFont('helvetica', 'bold'); doc.setTextColor(20);
      doc.text(recortar(textoMed(m), 62), M, y);
      doc.setFont('helvetica', 'normal'); doc.setTextColor(70);
      const horas = m.horas.length ? m.horas.join(', ') : 'sin horas fijas';
      const periodo = `desde ${fmtFecha(m.desde)}` + (m.hasta ? ` hasta ${fmtFecha(m.hasta)}` : '');
      doc.text(recortar(`${horas}  ·  ${periodo}`, ANCHO - 64), M + 64, y);
      y += 5.5;
    }
    const adh = await adherencia(desde, hasta, perfil.id);
    doc.setFont('helvetica', 'normal'); doc.setTextColor(90); doc.text(pdfTxt('Adherencia del periodo'), M, y + 1);
    doc.setFont('helvetica', 'bold'); doc.setTextColor(20);
    doc.text(pdfTxt(adh.pct == null ? 'sin dosis programadas'
      : `${adh.pct} %  (${adh.tomadas} de ${adh.programadas} dosis programadas marcadas como tomadas)`), M + 64, y + 1);
    y += 9;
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
    nombre: `Tension_${paraArchivo(perfil.nombre)}_${isoDia(desde)}_a_${isoDia(hasta)}.pdf`,
    titulo,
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
    ${PUEDE_GUARDAR ? '<button type="button" class="btn secundario" id="previa-guardar">Guardar</button>' : ''}
    <button type="button" class="btn primario" id="previa-compartir">Compartir</button>`;
  vista.el.appendChild(barra);

  $('#previa-cerrar', barra).addEventListener('click', () => vista.cerrar());
  if (PUEDE_GUARDAR) $('#previa-guardar', barra).addEventListener('click', unaVez(async () => {
    try {
      await guardarEnDispositivo(informe.nombre, informe.b64);
    } catch (e) {
      console.error(e);
      toast('No se ha podido guardar el PDF. Prueba con «Compartir».', { aviso: true });
    }
  }));
  $('#previa-compartir', barra).addEventListener('click', async () => {
    try {
      await guardarYCompartir(informe.nombre, informe.b64, { base64: true, mime: 'application/pdf', titulo: informe.titulo });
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
    // Copia completa del dispositivo: todos los perfiles y sus datos
    const [perfilesT, mediciones, medicamentos, tomas, aj] = await Promise.all([
      tPerfiles.todos(), db.todasSinFiltro(), tMedicamentos.todos(), tTomas.todos(), ajustes.todos()
    ]);
    const datos = {
      app: 'mitension', version: 2, exportado: new Date().toISOString(),
      perfiles: perfilesT, mediciones, medicamentos, tomas, ajustes: aj
    };
    const nombre = `mitension_backup_${isoDia(Date.now())}.json`;
    await guardarYCompartir(nombre, JSON.stringify(datos, null, 2), { mime: 'application/json', titulo: 'Copia de seguridad de Mi Tensión' });
  } catch (e) {
    console.error(e);
    toast('No se ha podido exportar la copia.', { aviso: true });
  }
}

/* Límites amplios: solo descartan datos imposibles que romperían las pantallas */
const tsValido = v => typeof v === 'number' && v >= Date.UTC(1950, 0, 1) && v < Date.UTC(2100, 0, 1);
const valorValido = v => typeof v === 'number' && v > 0 && v <= 400;

function medicionValida(m) {
  return m && typeof m === 'object' && typeof m.id === 'string' && m.id &&
    tsValido(m.ts) && valorValido(m.sis) && valorValido(m.dia) && (m.pulso == null || valorValido(m.pulso));
}

function normalizarMedicion(m) {
  return {
    id: m.id, ts: m.ts, sis: m.sis, dia: m.dia, pulso: m.pulso ?? null,
    lecturas: Array.isArray(m.lecturas) ? m.lecturas.filter(l => l && valorValido(l.sis) && valorValido(l.dia))
      .map(l => ({ sis: l.sis, dia: l.dia, pulso: valorValido(l.pulso) ? l.pulso : null })) : null,
    brazo: m.brazo === 'izq' || m.brazo === 'der' ? m.brazo : null,
    postura: ['sentado', 'tumbado', 'de pie'].includes(m.postura) ? m.postura : null,
    medicacion: typeof m.medicacion === 'boolean' ? m.medicacion : null,
    etiquetas: Array.isArray(m.etiquetas) ? m.etiquetas.filter(e => typeof e === 'string') : [],
    nota: typeof m.nota === 'string' ? m.nota : '',
    perfilId: typeof m.perfilId === 'string' ? m.perfilId : null,
    actualizado: typeof m.actualizado === 'number' ? m.actualizado : m.ts
  };
}

const esHora = h => typeof h === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(h);

const horasLimpias = v => (Array.isArray(v) ? [...new Set(v.filter(esHora))].sort() : []);

function normalizarPerfil(p) {
  if (!p || typeof p.id !== 'string' || typeof p.nombre !== 'string' || !p.nombre.trim()) return null;
  return {
    id: p.id, nombre: p.nombre.trim().slice(0, 40),
    color: /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : PALETA_PERFILES[0],
    guia: Object.keys(GUIAS).includes(p.guia) ? p.guia : 'ESH',
    creado: typeof p.creado === 'number' ? p.creado : Date.now(),
    recordatorios: horasLimpias(p.recordatorios)
  };
}

function normalizarMedicamento(m) {
  if (!m || typeof m.id !== 'string' || typeof m.nombre !== 'string' || !m.nombre.trim()) return null;
  return {
    id: m.id, perfilId: typeof m.perfilId === 'string' ? m.perfilId : null,
    nombre: m.nombre.trim().slice(0, 60), dosis: typeof m.dosis === 'string' ? m.dosis.slice(0, 40) : '',
    horas: horasLimpias(m.horas),
    horarios: (Array.isArray(m.horarios) ? m.horarios : []).filter(h => h && tsValido(h.hasta))
      .map(h => ({ hasta: h.hasta, horas: horasLimpias(h.horas) })).sort((a, b) => a.hasta - b.hasta),
    activo: m.activo !== false,
    desde: tsValido(m.desde) ? m.desde : Date.now(),
    hasta: tsValido(m.hasta) ? m.hasta : null,
    notas: typeof m.notas === 'string' ? m.notas : '',
    recordar: m.recordar === true,
    actualizado: typeof m.actualizado === 'number' ? m.actualizado : 0
  };
}

function normalizarToma(t) {
  if (!t || typeof t.id !== 'string' || typeof t.medId !== 'string' || !tsValido(t.ts)) return null;
  if (t.estado !== 'tomada' && t.estado !== 'omitida') return null;
  return {
    id: t.id, perfilId: typeof t.perfilId === 'string' ? t.perfilId : null, medId: t.medId, ts: t.ts,
    programada: esHora(t.programada) ? t.programada : null, estado: t.estado,
    dia: /^\d{4}-\d{2}-\d{2}$/.test(t.dia) ? t.dia : isoDia(t.ts),
    actualizado: typeof t.actualizado === 'number' ? t.actualizado : t.ts
  };
}

/* Fusión por id: si existe, se queda el más reciente (campo actualizado) */
async function fusionar(t, obj, fechaDe) {
  const existente = await t.get(obj.id);
  if (existente && fechaDe(obj) <= fechaDe(existente)) return false;
  await t.put(obj);
  return true;
}

/* ¿Instalación sin estrenar? (un solo perfil, sin datos ni recordatorios) */
async function sinEstrenar() {
  if (perfiles.length !== 1 || perfiles[0].recordatorios?.length) return false;
  const listas = await Promise.all([db.todasSinFiltro(), tMedicamentos.todos(), tTomas.todos()]);
  return listas.every(l => !l.length);
}

/* Restaurar en una instalación sin estrenar: también los ajustes y el perfil que estaba activo */
async function restaurarAjustes(aj, idsCopia) {
  const validos = {
    lecturasSerie: v => v === 2 || v === 3,
    reposoMin: v => v === 3 || v === 5,
    ultimoBrazo: v => BRAZOS.some(b => b[0] === v),
    ultimaPostura: v => POSTURAS.some(p => p[0] === v),
    serieDesdeRecordatorio: v => typeof v === 'boolean',
    mostrarCambiosMed: v => typeof v === 'boolean'
  };
  for (const [k, ok] of Object.entries(validos)) if (ok(aj[k])) await ajustes.set(k, aj[k]);
  if (Array.isArray(aj.etiquetas)) await ajustes.set('etiquetas', [...new Set(aj.etiquetas.filter(e => typeof e === 'string'))]);
  if (!idsCopia.length) return;
  const vacio = perfiles[0];
  await ajustes.set('perfilActivo', idsCopia.includes(aj.perfilActivo) ? aj.perfilActivo : idsCopia[0]);
  if (vacio.nombre === 'Yo' && !idsCopia.includes(vacio.id)) await tPerfiles.delete(vacio.id);
}

async function importarJSON(file) {
  let datos;
  try {
    datos = JSON.parse(await file.text());
  } catch (_) {
    toast('El archivo no es un JSON válido.', { aviso: true });
    return;
  }
  if (!datos || datos.app !== 'mitension' || ![1, 2].includes(datos.version) || !Array.isArray(datos.mediciones)) {
    toast('El archivo no es una copia de seguridad de Mi Tensión.', { aviso: true });
    return;
  }
  const v2 = datos.version === 2;
  const tablaMed = { get: id => db.get(id), put: m => db.update(m) };

  const estreno = v2 && await sinEstrenar();
  const listaDe = x => (Array.isArray(x) ? x : []);

  // Perfiles (v2): se añaden los que no existan; los existentes no se tocan
  let perfilesNuevos = 0;
  const idsCopia = [];
  if (v2 && Array.isArray(datos.perfiles)) {
    for (const bruto of datos.perfiles) {
      const p = normalizarPerfil(bruto);
      if (p) idsCopia.push(p.id);
      if (p && !(await tPerfiles.get(p.id))) { await tPerfiles.put(p); perfilesNuevos++; }
    }
  }
  const idsPerfiles = new Set((await tPerfiles.todos()).map(p => p.id));
  // v1, o perfil desconocido: al perfil activo
  const perfilDe = id => (v2 && idsPerfiles.has(id) ? id : perfilActivoId());

  let importadas = 0, omitidas = 0;
  for (const bruto of datos.mediciones) {
    if (!medicionValida(bruto)) { omitidas++; continue; }
    const m = normalizarMedicion(bruto);
    m.perfilId = perfilDe(m.perfilId);
    if (await fusionar(tablaMed, m, x => x.actualizado ?? x.ts)) importadas++; else omitidas++;
  }

  let extras = 0;
  if (v2) {
    for (const bruto of listaDe(datos.medicamentos)) {
      const m = normalizarMedicamento(bruto);
      if (!m) continue;
      m.perfilId = perfilDe(m.perfilId);
      if (await fusionar(tMedicamentos, m, x => x.actualizado ?? 0)) extras++;
    }
    for (const bruto of listaDe(datos.tomas)) {
      const t = normalizarToma(bruto);
      if (!t) continue;
      t.perfilId = perfilDe(t.perfilId);
      if (await fusionar(tTomas, t, x => x.actualizado ?? x.ts)) extras++;
    }
  }
  if (estreno) {
    await restaurarAjustes(datos.ajustes && typeof datos.ajustes === 'object' ? datos.ajustes : {}, idsCopia);
  } else if (datos.ajustes && Array.isArray(datos.ajustes.etiquetas)) {
    const nuevas = datos.ajustes.etiquetas.filter(e => typeof e === 'string' && !cfg.etiquetas.includes(e));
    if (nuevas.length) await ajustes.set('etiquetas', [...cfg.etiquetas, ...nuevas]);
  }
  await cargarPerfiles();
  pintarPerfilUI();
  resetDetallesRegistro();
  let msg = `${importadas} importadas, ${omitidas} omitidas`;
  if (perfilesNuevos) msg += ` · ${perfilesNuevos} ${perfilesNuevos === 1 ? 'perfil nuevo' : 'perfiles nuevos'}`;
  if (extras) msg += ` · ${extras} registros de medicación`;
  if (perfilesNuevos && !estreno) msg += '. Cambia de perfil tocando el nombre de la cabecera';
  toast(msg, { duracion: 6000 });
  pintarTab();
  // Los recordatorios importados no suenan sin permiso: se pide ahora
  if (LN()) {
    const hay = perfiles.some(p => p.recordatorios.length) ||
      (await tMedicamentos.todos()).some(m => m.activo && m.recordar && m.horas.length);
    if (hay) await asegurarPermisoNotif();
    await reprogramarTodo();
  }
}

/* =====================================================================
   2) MEDICACIÓN
   ===================================================================== */
function tsDeHora(diaTs, hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(diaTs);
  d.setHours(h, m, 0, 0);
  return d.getTime();
}
/* ¿Cuenta la dosis de ese momento? Empieza a contar el día de "desde" y deja de contar tras "hasta" */
const dosisIncluida = (med, ts) => med.desde <= finDia(ts) && (med.hasta == null || ts <= med.hasta);
/* Día al que pertenece una toma: puede marcarse pasada la medianoche. Las antiguas no llevan "dia" */
const diaToma = t => t.dia || isoDia(t.ts);
/* Horas vigentes en un día: "horarios" guarda las anteriores a cada cambio, válidas hasta el inicio del día "hasta" */
function horasDelDia(med, diaTs) {
  const previo = (med.horarios || []).find(h => inicioDia(diaTs) < h.hasta);
  return (previo ? previo.horas : med.horas) || [];
}
const textoMed = med => med.nombre + (med.dosis ? ' ' + med.dosis : '');

async function medicamentosDe(perfil = perfilActivoId()) {
  return (await tMedicamentos.porIndice('perfilId', perfil)).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}
async function tomasDe(perfil = perfilActivoId()) { return tTomas.porIndice('perfilId', perfil); }

/* Dosis programadas de un día (todas las horas, pasadas y futuras) */
function dosisDelDia(meds, diaTs) {
  const lista = [];
  for (const med of meds) {
    for (const hora of horasDelDia(med, diaTs)) {
      const ts = tsDeHora(diaTs, hora);
      if (dosisIncluida(med, ts)) lista.push({ med, hora, ts });
    }
  }
  return lista.sort((a, b) => a.ts - b.ts || a.med.nombre.localeCompare(b.med.nombre, 'es'));
}

/* Empareja las dosis de un día con las tomas de ese mismo día → Map(dosis → toma).
   Primero por hora exacta; si la hora del medicamento cambió después de marcar la toma,
   con la dosis libre más cercana, para que siga contando. */
function emparejarTomas(dosis, tomasDia) {
  const r = new Map();
  const programadas = tomasDia.filter(t => t.programada);
  for (const d of dosis) {
    const suyas = programadas.filter(t => t.medId === d.med.id && t.programada === d.hora);
    if (suyas.length) r.set(d, suyas.find(t => t.estado === 'tomada') || suyas[0]);
  }
  for (const t of programadas) {
    const delMed = dosis.filter(d => d.med.id === t.medId);
    if (delMed.some(d => d.hora === t.programada)) continue;
    const dist = d => Math.abs(d.ts - tsDeHora(d.ts, t.programada));
    const libre = delMed.filter(d => !r.has(d)).sort((a, b) => dist(a) - dist(b))[0];
    if (libre) r.set(libre, t);
  }
  return r;
}

/* Adherencia: tomas "tomada" / dosis programadas del periodo (solo dosis ya vencidas o ya marcadas) */
async function adherencia(desde, hasta, perfil = perfilActivoId()) {
  const [meds, tomas] = await Promise.all([medicamentosDe(perfil), tomasDe(perfil)]);
  const porDia = new Map();
  for (const t of tomas) {
    const k = diaToma(t);
    if (!porDia.has(k)) porDia.set(k, []);
    porDia.get(k).push(t);
  }
  const ahora = Date.now();
  let programadas = 0, tomadas = 0;
  for (let d = inicioDia(desde); d <= Math.min(hasta, ahora); d = sumarDias(d, 1)) {
    const dosis = dosisDelDia(meds, d);
    const marcadas = emparejarTomas(dosis, porDia.get(isoDia(d)) || []);
    for (const dosisDia of dosis) {
      const { ts } = dosisDia;
      if (ts < desde || ts > hasta) continue;
      const t = marcadas.get(dosisDia);
      if (ts > ahora && !t) continue; // todavía no tocaba
      programadas++;
      if (t && t.estado === 'tomada') tomadas++;
    }
  }
  return { programadas, tomadas, pct: programadas ? Math.round((tomadas / programadas) * 100) : null };
}
const fmtAdh = a => (a.pct == null ? '—' : `${a.pct} %`);

/* En el momento de la medición: "Sí" si hubo una toma en las 12 h anteriores; "No" si ya había vencido una
   dosis de ese día sin marcar (solo hoy: en días pasados puede que simplemente no se anotara) */
async function medicacionPorDefecto(ref = Date.now(), perfil = perfilActivoId()) {
  if (!perfil) return null;
  const [meds, tomas] = await Promise.all([medicamentosDe(perfil), tomasDe(perfil)]);
  if (tomas.some(t => t.estado === 'tomada' && t.ts <= ref && t.ts >= ref - 12 * 3600e3)) return true;
  const hoy = isoDia(Date.now());
  if (isoDia(ref) !== hoy) return null;
  const dosis = dosisDelDia(meds, ref);
  const marcadas = emparejarTomas(dosis, tomas.filter(t => diaToma(t) === hoy));
  const pendiente = dosis.some(d => d.ts <= ref && (!marcadas.has(d) || marcadas.get(d).ts > ref));
  return pendiente ? false : null;
}

async function guardarToma(med, programada, estado, ts = Date.now(), dia = isoDia(ts)) {
  const t = { id: nuevoId(), perfilId: med.perfilId, medId: med.id, ts, dia, programada, estado, actualizado: Date.now() };
  await tTomas.put(t);
  return t;
}

function montarMedicacion() {
  $('#btn-nuevo-med').addEventListener('click', () => editarMedicamento(null));
  $('#btn-toma-puntual').addEventListener('click', tomaPuntual);
  const chk = $('#chk-cambios-med');
  chk.checked = cfg.mostrarCambiosMed !== false;
  chk.addEventListener('change', async () => { await ajustes.set('mostrarCambiosMed', chk.checked); pintarGrafica(); });
}

async function pintarMedicacion() {
  const perfil = perfilActivoId();
  const ahora = Date.now();
  const [meds, tomas] = await Promise.all([medicamentosDe(perfil), tomasDe(perfil)]);
  const tomasHoy = tomas.filter(t => diaToma(t) === isoDia(ahora));

  // --- Hoy ---
  const contHoy = $('#med-hoy');
  contHoy.innerHTML = '';
  const dosis = dosisDelDia(meds, ahora);
  const marcadas = emparejarTomas(dosis, tomasHoy);
  if (!dosis.length) contHoy.appendChild(el('p', 'nota-aviso', meds.length
    ? 'No hay dosis programadas para hoy.'
    : 'Añade tus medicamentos para ver aquí las dosis de cada día.'));
  for (const d of dosis) {
    const t = marcadas.get(d);
    const vencida = d.ts <= ahora;
    const tarjeta = el('div', 'dosis' + (!t && vencida ? ' pendiente' : ''));
    let estadoHtml = '';
    if (t) estadoHtml = `<span class="estado ${t.estado}">${t.estado === 'tomada' ? 'Tomada' : 'Omitida'} · ${fmtHora(t.ts)}</span>`;
    else if (vencida) estadoHtml = '<span class="estado pendiente">Pendiente</span>';
    tarjeta.innerHTML = `
      <span class="hora">${esc(d.hora)}</span>
      <span class="que">${esc(d.med.nombre)}<small>${esc(d.med.dosis || '')}</small></span>
      ${estadoHtml}
      <div class="acciones"></div>`;
    const acc = $('.acciones', tarjeta);
    const boton = (texto, clase, fn) => {
      const b = el('button', 'btn ' + clase, esc(texto));
      b.type = 'button';
      b.addEventListener('click', async () => {
        $$('button', acc).forEach(x => { x.disabled = true; }); // solo una respuesta por dosis
        try { await fn(); } finally { pintarMedicacion(); }
      });
      acc.appendChild(b);
    };
    if (t) {
      boton('Deshacer', 'secundario', () => tTomas.delete(t.id));
    } else {
      boton('Omitida', 'secundario', () => guardarToma(d.med, d.hora, 'omitida', Date.now(), isoDia(d.ts)));
      boton('Tomada', 'primario', () => guardarToma(d.med, d.hora, 'tomada', Date.now(), isoDia(d.ts)));
    }
    contHoy.appendChild(tarjeta);
  }
  // Tomas puntuales de hoy (y las de dosis que ya no están programadas)
  const usadas = new Set(marcadas.values());
  for (const t of tomasHoy.filter(x => x.estado === 'tomada' && !usadas.has(x)).sort((a, b) => a.ts - b.ts)) {
    const med = meds.find(m => m.id === t.medId);
    const tarjeta = el('div', 'dosis', `
      <span class="hora">${fmtHora(t.ts)}</span>
      <span class="que">${esc(med ? med.nombre : 'Medicamento borrado')}<small>${t.programada ? 'Dosis de las ' + esc(t.programada) : 'Toma puntual'}${med && med.dosis ? ' · ' + esc(med.dosis) : ''}</small></span>
      <span class="estado tomada">Tomada</span>
      <div class="acciones"><button type="button" class="btn secundario">Deshacer</button></div>`);
    $('button', tarjeta).addEventListener('click', async () => { await tTomas.delete(t.id); pintarMedicacion(); });
    contHoy.appendChild(tarjeta);
  }

  // --- Adherencia ---
  const [a7, a30] = await Promise.all([adherencia(desdePeriodo(7), finDia(ahora)), adherencia(desdePeriodo(30), finDia(ahora))]);
  $('#med-adherencia').innerHTML = `
    <h2>Adherencia (dosis tomadas / programadas)</h2>
    <div class="adh">
      <div><small>Últimos 7 días</small><b>${fmtAdh(a7)}</b><small>${a7.tomadas} de ${a7.programadas}</small></div>
      <div><small>Últimos 30 días</small><b>${fmtAdh(a30)}</b><small>${a30.tomadas} de ${a30.programadas}</small></div>
    </div>`;

  // --- Lista de medicamentos ---
  const contLista = $('#med-lista');
  contLista.innerHTML = '';
  const activos = meds.filter(m => m.activo), inactivos = meds.filter(m => !m.activo);
  if (!activos.length) contLista.appendChild(el('p', 'nota-aviso', 'No hay medicamentos activos.'));
  for (const m of activos) contLista.appendChild(tarjetaMedicamento(m));
  if (inactivos.length) {
    const det = el('details', 'detalles');
    det.innerHTML = `<summary>Inactivos (${inactivos.length})</summary><div></div>`;
    for (const m of inactivos) $('div', det).appendChild(tarjetaMedicamento(m));
    contLista.appendChild(det);
  }
}

function tarjetaMedicamento(m) {
  const t = el('div', 'tarjeta-med');
  const periodo = m.activo
    ? `Desde ${fmtFecha(m.desde)}`
    : `Del ${fmtFecha(m.desde)} al ${m.hasta ? fmtFecha(m.hasta) : '—'}`;
  t.innerHTML = `
    <h3>${esc(textoMed(m))}</h3>
    <p>${m.horas.length ? 'Horas: ' + m.horas.map(esc).join(' · ') : 'Sin horas fijas (solo tomas puntuales)'}</p>
    <p>${esc(periodo)}</p>
    ${m.notas ? `<p>${esc(m.notas)}</p>` : ''}
    <div class="recordar"></div>
    <div class="fila-btns"></div>`;
  if (m.activo && m.horas.length) montarInterruptorRecordar($('.recordar', t), m);
  const fila = $('.fila-btns', t);
  const boton = (texto, clase, fn) => {
    const b = el('button', 'btn ' + clase, esc(texto));
    b.type = 'button';
    b.addEventListener('click', fn);
    fila.appendChild(b);
  };
  boton('Editar', 'secundario', () => editarMedicamento(m));
  if (m.activo) boton('Desactivar', 'secundario', async () => {
    const ok = await confirmar(`¿Desactivar ${m.nombre}?`, 'Deja de aparecer en las dosis de cada día desde ahora. Su historial se conserva.', 'Desactivar');
    if (!ok) return;
    await tMedicamentos.put({ ...m, activo: false, hasta: Date.now(), actualizado: Date.now() });
    await reprogramarTodo();
    pintarMedicacion();
  });
  boton('Borrar', 'peligro', async () => {
    const tomas = await tTomas.porIndice('medId', m.id);
    const ok = await confirmar(`¿Borrar ${m.nombre}?`,
      `Se borrarán también sus ${tomas.length} ${tomas.length === 1 ? 'toma registrada' : 'tomas registradas'}. No se puede deshacer. ` +
      'Si solo has dejado de tomarlo, mejor usa «Desactivar».', 'Borrar', true);
    if (!ok) return;
    for (const x of tomas) await tTomas.delete(x.id);
    await tMedicamentos.delete(m.id);
    await reprogramarTodo();
    pintarMedicacion();
  });
  return t;
}

function editarMedicamento(m) {
  const vista = crearVista(m ? 'Editar medicamento' : 'Nuevo medicamento', { edicion: true });
  const horas = m ? [...m.horas] : ['08:00'];
  const perfilId = perfilActivoId();
  vista.cuerpo.innerHTML = `
    <div class="grupo"><label class="etq" for="md-nombre">Nombre</label>
      <input class="texto" id="md-nombre" maxlength="60" placeholder="Ej.: Enalapril" value="${esc(m ? m.nombre : '')}"></div>
    <div class="grupo"><label class="etq" for="md-dosis">Dosis</label>
      <input class="texto" id="md-dosis" maxlength="40" placeholder="Ej.: 5 mg" value="${esc(m ? m.dosis : '')}"></div>
    <div class="grupo"><span class="etq">Horas de las tomas</span>
      <div class="lista-horas" id="md-horas"></div>
      <button type="button" class="btn secundario" id="md-add-hora">Añadir hora</button>
      <p class="nota-aviso">Sin horas, el medicamento solo admite tomas puntuales.</p></div>
    <div class="grupo"><label class="etq" for="md-desde">Desde</label>
      <input class="texto" type="date" id="md-desde" value="${aInputFecha(m ? m.desde : Date.now())}"></div>
    <div class="grupo"><label class="etq" for="md-notas">Notas</label>
      <textarea id="md-notas" maxlength="300" placeholder="Opcional">${esc(m ? m.notas : '')}</textarea></div>
    <div class="fila-btns">
      <button type="button" class="btn secundario" id="md-cancelar">Cancelar</button>
      <button type="button" class="btn primario" id="md-guardar">Guardar</button>
    </div>`;
  const c = vista.cuerpo;
  const pintarHoras = () => {
    const cont = $('#md-horas', c);
    cont.innerHTML = '';
    horas.forEach((h, i) => {
      const fila = el('div', 'fila-input', `
        <input class="texto" type="time" value="${esc(h)}" aria-label="Hora ${i + 1}">
        <button type="button" class="btn secundario" aria-label="Quitar hora">Quitar</button>`);
      $('input', fila).addEventListener('change', e => { horas[i] = e.target.value; });
      $('button', fila).addEventListener('click', () => { horas.splice(i, 1); pintarHoras(); });
      cont.appendChild(fila);
    });
  };
  pintarHoras();
  $('#md-add-hora', c).addEventListener('click', () => { horas.push(horas.length ? '20:00' : '08:00'); pintarHoras(); });
  $('#md-cancelar', c).addEventListener('click', () => vista.cerrar());
  $('#md-guardar', c).addEventListener('click', unaVez(async () => {
    const nombre = $('#md-nombre', c).value.trim();
    if (!nombre) { toast('Escribe el nombre del medicamento.', { aviso: true }); return; }
    const limpias = [...new Set(horas.filter(esHora))].sort();
    const desde = deInputFecha($('#md-desde', c).value);
    // Si cambian las horas, los días anteriores conservan las que tenían (adherencia)
    const hoy = inicioDia(Date.now());
    const horarios = [...((m && m.horarios) || [])];
    if (m && m.horas.join() !== limpias.join() && m.desde < hoy && !horarios.some(h => h.hasta === hoy)) {
      horarios.push({ hasta: hoy, horas: m.horas });
    }
    const nuevo = {
      ...(m || { id: nuevoId(), perfilId, activo: true, hasta: null, recordar: false }),
      nombre,
      dosis: $('#md-dosis', c).value.trim(),
      horas: limpias,
      horarios,
      desde: desde != null ? inicioDia(desde) : (m ? m.desde : inicioDia(Date.now())),
      notas: $('#md-notas', c).value.trim(),
      actualizado: Date.now()
    };
    await tMedicamentos.put(nuevo);
    await reprogramarTodo();
    vista.cerrar();
    toast(m ? 'Medicamento guardado.' : `${nombre} añadido.`);
    pintarTab();
  }));
  setTimeout(() => { if (!m) $('#md-nombre', c).focus(); }, 50);
}

async function tomaPuntual() {
  const activos = (await medicamentosDe()).filter(m => m.activo);
  if (!activos.length) { toast('Añade primero un medicamento.'); return; }
  const cont = el('div');
  let cerrar = null;
  for (const m of activos) {
    const b = el('button', 'fila-perfil', `<span class="info">${esc(m.nombre)}<small>${esc(m.dosis || '')}</small></span>`);
    b.type = 'button';
    b.addEventListener('click', () => cerrar && cerrar(m.id));
    cont.appendChild(b);
  }
  const id = await modal({
    titulo: 'Toma puntual', texto: '¿Qué has tomado ahora?', contenido: cont,
    alMontar: c => { cerrar = c; },
    botones: [{ texto: 'Cancelar', clase: 'secundario', valor: null }]
  });
  const med = activos.find(m => m.id === id);
  if (!med) return;
  await guardarToma(med, null, 'tomada');
  toast(`Toma registrada: ${textoMed(med)}.`);
  pintarMedicacion();
}

/* Marcas de la gráfica: inicio y fin de cada medicamento del perfil */
async function marcasMedicacion(desde, hasta) {
  if (cfg.mostrarCambiosMed === false) return [];
  const corto = s => (s.length > 12 ? s.slice(0, 11) + '…' : s);
  const marcas = [];
  for (const m of await medicamentosDe()) {
    marcas.push({ ts: m.desde, texto: '+ ' + corto(m.nombre) });
    if (m.hasta) marcas.push({ ts: m.hasta, texto: '− ' + corto(m.nombre) });
  }
  return marcas.filter(mc => mc.ts >= desde && mc.ts <= hasta);
}

/* =====================================================================
   3) RECORDATORIOS (@capacitor/local-notifications, solo app Android)
   ===================================================================== */
const LN = () => (ES_NATIVO && Plugins.LocalNotifications) || null;
const CANAL = 'recordatorios';
const notif = { permiso: null, exactas: null }; // último estado conocido

const faltaPermisoNotif = () => !!notif.permiso && notif.permiso !== 'granted';
const TEXTO_SIN_PERMISO = 'Los recordatorios no sonarán hasta que permitas las notificaciones.';

/* ID entero estable (31 bits, > 0) a partir de un texto: FNV-1a */
function idNotif(texto) {
  let h = 0x811c9dc5;
  for (let i = 0; i < texto.length; i++) { h ^= texto.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h & 0x7fffffff) || 1;
}
const horaMinuto = hhmm => { const [hour, minute] = hhmm.split(':').map(Number); return { hour, minute }; };
const BASE_NOTIF = { channelId: CANAL, smallIcon: 'ic_stat_mitension', iconColor: '#1f5fbf' };

async function iniciarNotificaciones() {
  const ln = LN();
  if (!ln) return;
  try {
    await ln.createChannel({ id: CANAL, name: 'Recordatorios', description: 'Recordatorios de medición y de medicación',
      importance: 4, visibility: 1, vibration: true }); // 4 = alta; sin "sound" => sonido por defecto
    await ln.registerActionTypes({ types: [
      { id: 'MEDICION', actions: [{ id: 'medir', title: 'Medir ahora' }] },
      { id: 'MEDICACION', actions: [{ id: 'tomada', title: 'Tomada' }, { id: 'posponer', title: 'Posponer 10 min' }] }
    ] });
    await ln.addListener('localNotificationActionPerformed', a => alAccionNotificacion(a).catch(e => console.error(e)));
    await actualizarEstadoNotif();
    await reprogramarTodo();
  } catch (e) { console.warn('Notificaciones no disponibles', e); }
}

async function actualizarEstadoNotif() {
  const ln = LN();
  if (!ln) return;
  try { notif.permiso = (await ln.checkPermissions()).display; } catch (_) { notif.permiso = null; }
  try { notif.exactas = (await ln.checkExactNotificationSetting()).exact_alarm; } catch (_) { notif.exactas = 'granted'; } // < Android 12
}

/* Se llama al activar un recordatorio: pide el permiso solo entonces (no al abrir la app) */
async function asegurarPermisoNotif() {
  const ln = LN();
  if (!ln) return false;
  let p = await ln.checkPermissions();
  if (p.display !== 'granted' && p.display !== 'denied') p = await ln.requestPermissions();
  notif.permiso = p.display;
  if (p.display !== 'granted') {
    toast('Activa las notificaciones de Mi Tensión en los ajustes de Android', { aviso: true, duracion: 7000 });
    return false;
  }
  await actualizarEstadoNotif();
  if (notif.exactas !== 'granted') await pedirAlarmasExactas();
  return true;
}

async function pedirAlarmasExactas() {
  const ok = await confirmar('Avisos a la hora exacta',
    'Android no permite todavía a Mi Tensión usar alarmas exactas, así que los recordatorios pueden llegar unos minutos tarde. ¿Quieres permitirlas?',
    'Permitir');
  if (!ok) return;
  try { notif.exactas = (await LN().changeExactNotificationSetting()).exact_alarm; } catch (e) { console.warn(e); }
  await reprogramarTodo();
}

/* Cancela todas las pendientes y las vuelve a programar desde los datos.
   Se conservan solo los "posponer 10 min" de medicamentos activos (no se pueden regenerar). En cola para no solaparse.
   schedule() quita de la pantalla el aviso con el mismo id, así que si uno sigue a la vista
   sin atender, su próxima alarma se programa con un id alternativo. */
const DIAS_AVISO_FUTURO = 14;
let _colaReprog = Promise.resolve();
function reprogramarTodo() {
  _colaReprog = _colaReprog.then(reprogramarAhora).catch(e => console.warn('reprogramarTodo', e));
  return _colaReprog;
}
async function reprogramarAhora() {
  const ln = LN();
  if (!ln) return;
  const medicamentos = await tMedicamentos.todos();
  const activos = new Set(medicamentos.filter(m => m.activo).map(m => m.id));
  const pend = (await ln.getPending()).notifications || [];
  const cancelar = pend.filter(n => !(n.extra && n.extra.pospuesta && activos.has(n.extra.medId))).map(n => ({ id: n.id }));
  if (cancelar.length) await ln.cancel({ notifications: cancelar });
  if ((await ln.checkPermissions()).display !== 'granted') return;

  let visibles = new Set();
  try { visibles = new Set(((await ln.getDeliveredNotifications()).notifications || []).map(n => n.id)); } catch (e) { console.warn(e); }
  const idLibre = clave => {
    const id = idNotif(clave), alt = idNotif(clave + '|alt');
    return visibles.has(id) && !visibles.has(alt) ? alt : id;
  };

  const lista = [];
  const todos = await tPerfiles.todos();
  for (const p of todos) {
    for (const h of p.recordatorios || []) {
      lista.push({ ...BASE_NOTIF, id: idLibre(`medicion|${p.id}|${h}`), title: 'Hora de medir la tensión', body: p.nombre,
        actionTypeId: 'MEDICION', extra: { tipo: 'medicion', perfilId: p.id, hora: h },
        schedule: { on: horaMinuto(h), allowWhileIdle: true } });
    }
  }
  for (const m of medicamentos) {
    const p = todos.find(x => x.id === m.perfilId);
    if (!p || !m.activo || !m.recordar) continue;
    for (const h of m.horas) {
      const clave = `medicacion|${m.id}|${h}`;
      const aviso = { ...BASE_NOTIF, title: 'Hora de la medicación', body: `${textoMed(m)} · ${p.nombre}`,
        actionTypeId: 'MEDICACION', extra: { tipo: 'medicacion', perfilId: p.id, medId: m.id, hora: h } };
      if (m.desde <= finDia(Date.now())) {
        lista.push({ ...aviso, id: idLibre(clave), schedule: { on: horaMinuto(h), allowWhileIdle: true } });
        continue;
      }
      // Aún no ha empezado: una alarma diaria sonaría desde hoy. Avisos sueltos de los primeros días;
      // al abrir la app una vez empezado, pasa a diario.
      for (let i = 0; i < DIAS_AVISO_FUTURO; i++) {
        const at = tsDeHora(sumarDias(m.desde, i), h);
        lista.push({ ...aviso, id: idNotif(`${clave}|${isoDia(at)}`), schedule: { at: new Date(at), allowWhileIdle: true } });
      }
    }
  }
  if (lista.length) await ln.schedule({ notifications: lista });
}

/* Acciones de las notificaciones (también al abrir la app desde una, con la app cerrada) */
async function alAccionNotificacion({ actionId, notification }) {
  const x = (notification && notification.extra) || {};
  // Con una serie en curso no se cambia de perfil ni de pestaña
  const enSerie = estado.enSerie;
  // Una vista abierta taparía la pestaña y, como Ajustes, podría ser de otro perfil
  if (!enSerie) cerrarCapas();
  if (!enSerie && x.perfilId && perfiles.some(p => p.id === x.perfilId) && x.perfilId !== perfilActivoId()) await cambiarPerfil(x.perfilId);

  if (x.tipo === 'medicion') {
    if (enSerie) { toast('Termina primero la serie en curso.', { aviso: true }); return; }
    cambiarTab('registrar');
    if (cfg.serieDesdeRecordatorio) abrirSerie();
    return;
  }
  if (x.tipo !== 'medicacion') return;
  const med = await tMedicamentos.get(x.medId);
  if (!med) return;
  if (actionId === 'tomada') {
    // El aviso es de la última vez que fue esa hora: pasada la medianoche, la dosis es de ayer
    const ahora = Date.now();
    let dia = inicioDia(ahora);
    if (esHora(x.hora) && tsDeHora(dia, x.hora) > ahora) dia = sumarDias(dia, -1);
    // Si ya estaba marcada ese día, no duplicar (una "omitida" pasa a "tomada")
    const tomasDia = (await tTomas.porIndice('medId', med.id)).filter(t => diaToma(t) === isoDia(dia));
    const dosis = dosisDelDia([med], dia);
    const suya = dosis.find(d => d.hora === x.hora);
    const previa = suya ? emparejarTomas(dosis, tomasDia).get(suya) : tomasDia.find(t => t.programada === x.hora);
    if (previa && previa.estado === 'tomada') toast(`${textoMed(med)} ya estaba marcada como tomada.`);
    else {
      if (previa) await tTomas.delete(previa.id);
      await guardarToma(med, x.hora || null, 'tomada', ahora, isoDia(dia));
      toast(`Toma registrada${dia < inicioDia(ahora) ? ' (dosis de ayer)' : ''}: ${textoMed(med)}.`);
    }
    if (!enSerie) cambiarTab('medicacion');
  } else if (actionId === 'posponer') {
    const p = perfiles.find(q => q.id === med.perfilId);
    await LN().schedule({ notifications: [{
      ...BASE_NOTIF, id: idNotif(`pospuesta|${med.id}|${x.hora}`), title: 'Hora de la medicación (pospuesta)',
      body: `${textoMed(med)} · ${p ? p.nombre : ''}`, actionTypeId: 'MEDICACION',
      extra: { ...x, pospuesta: true }, schedule: { at: new Date(Date.now() + 10 * 60000), allowWhileIdle: true }
    }] });
    toast('Te lo recuerdo dentro de 10 minutos.');
  } else if (!enSerie) {
    cambiarTab('medicacion'); // toque en la notificación
  }
}

/* Ajustes → Recordatorios (por perfil) */
function montarAjustesRecordatorios(cont) {
  if (!LN()) {
    cont.innerHTML = `<h3>Recordatorios</h3>
      <p class="nota-aviso">Los recordatorios con notificaciones solo funcionan en la app de Android:
      un navegador no puede avisarte con la app cerrada.</p>`;
    return;
  }
  const guardarHoras = async nuevas => {
    if (nuevas.length > (perfilActivo().recordatorios || []).length && !(await asegurarPermisoNotif())) { pintar(); return; }
    await tPerfiles.put({ ...perfilActivo(), recordatorios: [...new Set(nuevas)].sort() });
    await cargarPerfiles();
    await reprogramarTodo();
    pintar();
  };
  const pintar = async () => {
    await actualizarEstadoNotif();
    const prof = perfilActivo();
    const horas = prof.recordatorios || [];
    cont.innerHTML = `
      <h3>Recordatorios de medición de ${esc(prof.nombre)}</h3>
      <div class="lista-horas" id="rc-horas"></div>
      <div class="fila-btns" id="rc-rapidos"></div>
      <div class="fila-input" style="margin-top:10px">
        <input class="texto" type="time" id="rc-nueva" value="12:00" aria-label="Nueva hora de recordatorio">
        <button type="button" class="btn secundario" id="rc-add">Añadir hora</button>
      </div>
      <label class="interruptor" style="margin-top:10px">
        <input type="checkbox" id="rc-serie" ${cfg.serieDesdeRecordatorio ? 'checked' : ''}>
        <span>Abrir modo serie desde recordatorio</span>
      </label>
      <div id="rc-estado"></div>`;
    const lista = $('#rc-horas', cont);
    if (!horas.length) lista.appendChild(el('p', 'nota-aviso', 'Sin recordatorios de medición.'));
    for (const h of horas) {
      const f = el('div', 'fila-perfil', `<span class="info">${esc(h)}<small>Todos los días</small></span>
        <button type="button" class="btn secundario" style="width:auto;min-height:40px">Quitar</button>`);
      $('button', f).addEventListener('click', () => guardarHoras(horas.filter(x => x !== h)));
      lista.appendChild(f);
    }
    const rap = $('#rc-rapidos', cont);
    for (const [h, t] of [['08:00', 'Mañana 08:00'], ['21:00', 'Noche 21:00']]) {
      if (horas.includes(h)) continue;
      const b = el('button', 'btn secundario', esc('+ ' + t));
      b.type = 'button';
      b.addEventListener('click', () => guardarHoras([...horas, h]));
      rap.appendChild(b);
    }
    $('#rc-add', cont).addEventListener('click', () => {
      const h = $('#rc-nueva', cont).value;
      if (!esHora(h)) { toast('Elige una hora.', { aviso: true }); return; }
      if (horas.includes(h)) { toast('Esa hora ya está.'); return; }
      guardarHoras([...horas, h]);
    });
    $('#rc-serie', cont).addEventListener('change', e => ajustes.set('serieDesdeRecordatorio', e.target.checked));
    const est = $('#rc-estado', cont);
    if (notif.permiso === 'denied') {
      est.appendChild(el('p', 'nota-aviso alerta', 'Activa las notificaciones de Mi Tensión en los ajustes de Android'));
    } else if (faltaPermisoNotif() && horas.length) {
      est.appendChild(el('p', 'nota-aviso alerta', TEXTO_SIN_PERMISO));
      const b = el('button', 'btn secundario', 'Permitir notificaciones');
      b.type = 'button';
      b.addEventListener('click', async () => { await asegurarPermisoNotif(); await reprogramarTodo(); pintar(); });
      est.appendChild(b);
    } else if (notif.permiso === 'granted' && notif.exactas !== 'granted') {
      est.appendChild(el('p', 'nota-aviso alerta', 'Las alarmas exactas no están permitidas: los recordatorios pueden retrasarse unos minutos.'));
      const b = el('button', 'btn secundario', 'Permitir alarmas exactas');
      b.type = 'button';
      b.addEventListener('click', async () => { await pedirAlarmasExactas(); pintar(); });
      est.appendChild(b);
    }
  };
  pintar();
}

/* Interruptor "Recordarme" de cada medicamento */
function montarInterruptorRecordar(cont, m) {
  if (!LN()) return;
  const sinPermiso = faltaPermisoNotif();
  const lab = el('label', 'interruptor', `
    <input type="checkbox" ${m.recordar && !sinPermiso ? 'checked' : ''}>
    <span>Recordarme (${m.horas.map(esc).join(', ')})</span>`);
  const chk = $('input', lab);
  chk.addEventListener('change', async () => {
    if (chk.checked && !(await asegurarPermisoNotif())) { chk.checked = false; pintarMedicacion(); return; }
    await tMedicamentos.put({ ...m, recordar: chk.checked, actualizado: Date.now() });
    await reprogramarTodo();
    pintarMedicacion();
  });
  cont.appendChild(lab);
  if (sinPermiso && m.recordar) cont.appendChild(el('p', 'nota-aviso alerta', notif.permiso === 'denied'
    ? 'Activa las notificaciones de Mi Tensión en los ajustes de Android' : TEXTO_SIN_PERMISO));
}

/* =====================================================================
   4) ENTRADA POR VOZ
   Android: @capacitor-community/speech-recognition. Web/PWA: Web Speech API del navegador.
   ===================================================================== */
const voz = { motor: null, escuchando: false }; // motor: 'nativo' | 'web' | null (sin micrófono)
const WebSR = () => window.SpeechRecognition || window.webkitSpeechRecognition || null;

async function iniciarVoz() {
  const SR = Plugins.SpeechRecognition;
  if (ES_NATIVO) {
    if (SR) { try { if ((await SR.available()).available) voz.motor = 'nativo'; } catch (_) { /* sin motor */ } }
  } else if (WebSR()) {
    voz.motor = 'web';
  }
  if (voz.motor) ponerMic($('#form-registro'), { sis: $('#in-sis'), dia: $('#in-dia'), pulso: $('#in-pulso') });
}

function ponerMic(form, ins) {
  if (!voz.motor || !form) return;
  const fila = el('div', 'fila-mic', `
    <button type="button" class="btn-mic" aria-label="Dictar los valores">
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V21h2v-3.1A7 7 0 0 0 19 11z"/></svg>
      Dictar
    </button>`);
  $('button', fila).addEventListener('click', () => {
    if (!voz.escuchando) dictar(ins).catch(e => console.warn(e)).finally(() => { voz.escuchando = false; });
  });
  form.prepend(fila);
}

async function dictar(ins) {
  voz.escuchando = true; // un doble toque abriría dos escuchas
  if (voz.motor === 'nativo') {
    const SR = Plugins.SpeechRecognition;
    let p = await SR.checkPermissions();
    if (p.speechRecognition !== 'granted') p = await SR.requestPermissions();
    if (p.speechRecognition !== 'granted') {
      toast('Sin permiso de micrófono no puedo escucharte. Puedes darlo en los ajustes de Android.', { aviso: true, duracion: 6000 });
      return;
    }
  }
  let cerrarModal = null, terminado = false;
  const cont = el('div', 'escuchando', `
    <div class="onda"><svg viewBox="0 0 24 24" width="40" height="40" aria-hidden="true"><path fill="currentColor" d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V21h2v-3.1A7 7 0 0 0 19 11z"/></svg></div>
    <p>Di los valores, por ejemplo:<br>«ciento treinta y cinco, ochenta y cinco, pulso setenta»</p>`);
  const escucha = escucharVoz();
  // El modal se cierra al terminar, con Cancelar o con el botón atrás (que cancela la escucha)
  modal({ titulo: 'Escuchando…', contenido: cont, alMontar: c => { cerrarModal = c; },
    botones: [{ texto: 'Cancelar', clase: 'secundario', valor: null }] })
    .then(() => {
      if (terminado) return;
      escucha.cancelar();
      voz.escuchando = false; // el plugin puede no responder tras cancelar
    });
  let frases = [];
  let fallo = null;
  try { frases = await escucha.promesa; } catch (e) { fallo = e; }
  terminado = true;
  if (cerrarModal) cerrarModal('fin');
  if (escucha.cancelada) return;
  if (fallo) console.warn(fallo);
  for (const f of frases) {
    const r = interpretarVoz(f);
    if (!validar(r)) { // completo y dentro de los límites
      ins.sis.value = r.sis; ins.dia.value = r.dia; ins.pulso.value = r.pulso ?? '';
      toast(`He entendido ${r.sis}/${r.dia}${r.pulso != null ? ' · ' + r.pulso + ' ppm' : ''}. Revisa y pulsa Guardar.`, { duracion: 5000 });
      return; // sin guardar: el usuario revisa
    }
  }
  toast('No te he entendido, prueba otra vez' + (frases[0] ? `. He oído: «${frases[0]}»` : ''), { aviso: true, duracion: 7000 });
}

/* Devuelve { promesa (→ lista de frases alternativas), cancelar(), cancelada } */
function escucharVoz() {
  const ctl = { cancelada: false };
  if (voz.motor === 'nativo') {
    const SR = Plugins.SpeechRecognition;
    ctl.promesa = SR.start({ language: 'es-ES', maxResults: 3, partialResults: false, popup: false })
      .then(r => (r && r.matches) || []);
    ctl.cancelar = () => { ctl.cancelada = true; SR.stop().catch(() => {}); };
    return ctl;
  }
  const rec = new (WebSR())();
  rec.lang = 'es-ES';
  rec.interimResults = false;
  rec.maxAlternatives = 3;
  rec.continuous = false;
  ctl.promesa = new Promise((res, rej) => {
    let frases = [];
    rec.onresult = e => { frases = [...e.results[0]].map(a => a.transcript); };
    rec.onerror = e => (e.error === 'no-speech' || e.error === 'aborted' ? res([]) : rej(new Error(e.error)));
    rec.onend = () => res(frases);
  });
  ctl.cancelar = () => { ctl.cancelada = true; try { rec.abort(); } catch (_) { /* nada */ } };
  try { rec.start(); } catch (e) { ctl.promesa = Promise.reject(e); }
  return ctl;
}

/* Interpreta lo dictado: cifras ("135 85 70") o palabras ("ciento treinta y cinco ochenta y cinco setenta"),
   con etiquetas opcionales "máxima/alta", "mínima/baja", "pulso" en cualquier orden, delante o detrás del número. */
const VOZ_NUMEROS = {
  un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9,
  diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17,
  dieciocho: 18, diecinueve: 19, veinte: 20, veintiun: 21, veintiuno: 21, veintidos: 22, veintitres: 23,
  veinticuatro: 24, veinticinco: 25, veintiseis: 26, veintisiete: 27, veintiocho: 28, veintinueve: 29,
  treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90,
  cien: 100, ciento: 100, doscientos: 200, doscientas: 200
};
const VOZ_ETIQUETAS = {
  maxima: 'sis', alta: 'sis', sistolica: 'sis',
  minima: 'dia', baja: 'dia', diastolica: 'dia',
  pulso: 'pulso', pulsaciones: 'pulso', ppm: 'pulso'
};

function interpretarVoz(texto) {
  const tokens = String(texto).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/\d+|[a-zñ]+/g) || [];
  const partes = []; // en orden: { valor, campo } o { etiqueta, de } ("de": «120 de máxima»)
  let actual = null, decena = false, conY = false, cienExacto = false, de = false;
  const cerrar = () => {
    if (actual != null) partes.push({ valor: actual, campo: null });
    actual = null; decena = false; conY = false; cienExacto = false;
  };
  for (const tok of tokens) {
    if (/^\d+$/.test(tok)) { cerrar(); partes.push({ valor: Number(tok), campo: null }); de = false; continue; }
    if (VOZ_ETIQUETAS[tok]) { cerrar(); partes.push({ etiqueta: VOZ_ETIQUETAS[tok], de: de || tok === 'ppm' }); de = false; continue; }
    if (tok === 'y') { if (actual != null && decena) conY = true; else cerrar(); de = false; continue; }
    const v = VOZ_NUMEROS[tok];
    if (v == null) { // relleno: "sobre", "con", "la", "de", "tension"...
      cerrar();
      if (tok === 'de') de = true; else if (!['la', 'el', 'tension'].includes(tok)) de = false;
      continue;
    }
    const unir = actual != null && (
      (actual >= 100 && actual % 100 === 0 && v < 100 && !cienExacto && !conY) || // ciento + treinta
      (conY && decena && v < 10)                                                   // treinta + y + cinco
    );
    if (unir) actual += v; else { cerrar(); actual = v; }
    decena = v >= 30 && v <= 90;
    cienExacto = tok === 'cien';
    conY = false;
    de = false;
  }
  cerrar();

  // Etiquetas detrás de su número («120 máxima 80 mínima») si la frase empieza por número y acaba en etiqueta
  const numeros = partes.filter(p => p.valor != null);
  const etiquetas = partes.filter(p => p.etiqueta);
  const detras = partes.length > 0 && partes[0].valor != null && !!partes[partes.length - 1].etiqueta;
  const r = { sis: null, dia: null, pulso: null };
  const asignar = (n, campo) => {
    if (!n || n.valor == null || n.campo || r[campo] != null) return false;
    n.campo = campo; r[campo] = n.valor;
    return true;
  };
  partes.forEach((p, i) => {
    if (!p.etiqueta) return;
    // «130 85 pulso»: una etiqueta final suelta, sin su número, no se lleva la diastólica
    if (!p.de && etiquetas.length === 1 && numeros.length === 2 && i === partes.length - 1) return;
    const antes = partes[i - 1], despues = partes[i + 1];
    if (p.de || detras) asignar(antes, p.etiqueta) || asignar(despues, p.etiqueta);
    else asignar(despues, p.etiqueta) || asignar(antes, p.etiqueta);
  });
  for (const n of numeros) {
    if (n.campo) continue;
    const libre = ['sis', 'dia', 'pulso'].find(c => r[c] == null);
    if (libre) asignar(n, libre);
  }
  return r;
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
    await cargarPerfiles();
  } catch (e) {
    console.error(e);
    toast('No se ha podido abrir la base de datos.', { aviso: true, duracion: 8000 });
  }
  montarRegistrar();
  montarSelectoresPeriodo();
  montarMedicacion();
  pintarPerfilUI();
  $$('.barra-inferior button').forEach(b => b.addEventListener('click', () => cambiarTab(b.dataset.tab)));
  $('#btn-ajustes').addEventListener('click', abrirAjustes);
  $('#chip-perfil').addEventListener('click', abrirHojaPerfiles);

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
  await iniciarVoz();
  // Después de pintar Registrar: una acción de notificación pendiente (app abierta desde ella)
  // puede cambiar de perfil, de pestaña o abrir el modo serie.
  await iniciarNotificaciones();
}

/* Al volver a la app puede ser otro día o haber cambiado los permisos en los ajustes de Android */
let ultimoDia = isoDia(Date.now());
async function alVolver() {
  if (document.visibilityState !== 'visible' || !detallesRegistro) return;
  const otroDia = isoDia(Date.now()) !== ultimoDia;
  ultimoDia = isoDia(Date.now());
  const antes = notif.permiso + notif.exactas;
  await actualizarEstadoNotif();
  if (LN() && (otroDia || antes !== notif.permiso + notif.exactas)) reprogramarTodo();
  if (estado.tab === 'registrar') { pintarFechaRegistro(); aplicarMedicacionPorDefecto(); } // sin robar el foco
  else if (otroDia || estado.tab === 'medicacion') pintarTab();
}
document.addEventListener('visibilitychange', () => { alVolver().catch(e => console.warn(e)); });

/* ---------------------------------------------------------------------
   Versión web / PWA
   --------------------------------------------------------------------- */
/* Aviso de versión nueva. Va dentro de la página, no encima: una serie o una edición abiertas lo tapan,
   y solo se recarga cuando el usuario lo pide. */
function avisarVersionNueva() {
  if ($('#version-nueva')) return;
  const aviso = el('div', 'version-nueva', '<span>Hay una versión nueva de Mi Tensión.</span><button type="button" class="btn primario">Actualizar</button>');
  aviso.id = 'version-nueva';
  aviso.setAttribute('role', 'status');
  $('button', aviso).addEventListener('click', async () => {
    const aMedias = ['#in-sis', '#in-dia', '#in-pulso', '#detalles-registro textarea'].some(s => $(s)?.value.trim());
    if (aMedias && !(await confirmar('Tienes una medición sin guardar', 'Si actualizas ahora, se perderá lo que has escrito.', 'Actualizar'))) return;
    location.reload();
  });
  $('#contenido').prepend(aviso);
}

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
    // Si ya había uno al abrir y otro toma el control, la página abierta es de la versión anterior
    if (navigator.serviceWorker.controller) navigator.serviceWorker.addEventListener('controllerchange', avisarVersionNueva);
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
      // La app puede seguir abierta días: buscar versión nueva también al volver a ella
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {}); // sin conexión: nada
      });
    }).catch(e => console.warn('Service worker no registrado', e));
  }

  // Pedir almacenamiento persistente para que el navegador no borre IndexedDB
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persisted().then(ya => ya || navigator.storage.persist()).catch(() => {});
  }
}

document.addEventListener('DOMContentLoaded', iniciar);
