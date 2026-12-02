// Informe de gestión prellenado. Abre la plantilla oficial (.docx), escribe en ella lo que el sitio ya sabe de un curso y deja en amarillo lo que
// la persona debe completar. Solo lee los datos del hub (sin nombres ni cédulas de estudiantes) y trabaja en el navegador: nada se envía a ningún servidor.
import { legible, horario } from './ui.js';
import { fechaLarga, partes, MESES, diaNombre, hoyISO, ahora } from './utils-fecha.js';
import { cierre } from './hub-asistencia.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const XML = 'http://www.w3.org/XML/1998/namespace';

// ---------- .docx = zip: lectura y escritura mínimas (la plantilla es pequeña; se reescribe sin comprimir) ----------
const dec = new TextDecoder(), enc = new TextEncoder();
const TABLA_CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = TABLA_CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

async function inflar(crudo) {
  const flujo = new Blob([crudo]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(flujo).arrayBuffer());
}

export async function leerZip(buf) {
  const v = new DataView(buf), b = new Uint8Array(buf);
  let e = b.length - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('El archivo de la plantilla no es un .docx válido.');
  const n = v.getUint16(e + 10, true);
  let p = v.getUint32(e + 16, true);
  const entradas = [];
  for (let i = 0; i < n; i++) {
    const metodo = v.getUint16(p + 10, true), tam = v.getUint32(p + 20, true), nl = v.getUint16(p + 28, true), el = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true), lho = v.getUint32(p + 42, true);
    const nombre = dec.decode(b.subarray(p + 46, p + 46 + nl));
    const ini = lho + 30 + v.getUint16(lho + 26, true) + v.getUint16(lho + 28, true), crudo = b.subarray(ini, ini + tam);
    entradas.push({ nombre, datos: metodo === 0 ? crudo.slice() : await inflar(crudo) });
    p += 46 + nl + el + cl;
  }
  return entradas;
}

export function escribirZip(entradas, tipo = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
  const partesZip = [], central = [];
  let pos = 0;
  const u16 = (n) => [n & 255, (n >> 8) & 255], u32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
  for (const { nombre, datos } of entradas) {
    const nb = enc.encode(nombre), crc = crc32(datos);
    const local = new Uint8Array([...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(datos.length), ...u32(datos.length), ...u16(nb.length), ...u16(0), ...nb]);
    central.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(datos.length), ...u32(datos.length), ...u16(nb.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(pos), ...nb]));
    partesZip.push(local, datos);
    pos += local.length + datos.length;
  }
  const tamCentral = central.reduce((s, c) => s + c.length, 0);
  const fin = new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entradas.length), ...u16(entradas.length), ...u32(tamCentral), ...u32(pos), ...u16(0)]);
  return new Blob([...partesZip, ...central, fin], { type: tipo });
}

// ---------- edición del documento ----------
const todos = (el, tag) => [...el.getElementsByTagNameNS(W, tag)];
const textoDe = (el) => todos(el, 't').map((t) => t.textContent).join('');

function quitarResalte(run) { todos(run, 'highlight').forEach((h) => h.parentNode.removeChild(h)); }
function poner(t, valor, { resalte = false } = {}) {
  t.textContent = valor;
  t.setAttributeNS(XML, 'xml:space', 'preserve');
  if (!resalte) quitarResalte(t.parentNode);
}

/** Reemplaza los marcadores cuyo texto completo coincide con una clave del mapa. Devuelve cuántos cambió. */
function reemplazar(raiz, mapa) {
  let n = 0;
  for (const t of todos(raiz, 't')) {
    const k = t.textContent.trim();
    if (Object.hasOwn(mapa, k) && mapa[k] != null) { poner(t, mapa[k]); n++; }
  }
  return n;
}

/** Deja todo el texto de un párrafo o celda en su primer texto (conserva el formato del primer fragmento). */
function fijar(el, valor, opciones) {
  const ts = todos(el, 't');
  if (!ts.length) return;
  ts.slice(1).forEach((t) => { t.textContent = ''; });
  poner(ts[0], valor, opciones);
}

const hijos = (el) => [...el.childNodes].filter((n) => n.nodeType === 1);
const filas = (tbl) => hijos(tbl).filter((n) => n.localName === 'tr');
const celdas = (tr) => hijos(tr).filter((n) => n.localName === 'tc');

const cap1 = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const fechaTxt = (iso) => { const p = partes(iso); return `${p.d} de ${MESES[p.m - 1]} de ${p.y}`; };
const fechaDM = (iso) => { const p = partes(iso); return `${p.d} de ${MESES[p.m - 1]}`; };
const rangoFechas = (a, b) => (a === b ? fechaTxt(a) : `${partes(a).y === partes(b).y ? fechaDM(a) : fechaTxt(a)} al ${fechaTxt(b)}`);
const dmy = (iso) => { const p = partes(iso.slice(0, 10)); return `${String(p.d).padStart(2, '0')}/${String(p.m).padStart(2, '0')}/${p.y}`; };
const lista = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs.at(-1)}`);

/** Quién dictó qué, en el orden en que aparecen en el cronograma. */
export function docentesDe(d) {
  const por = new Map();
  for (const c of [...d.clases].sort((a, b) => a.inicio.localeCompare(b.inicio))) {
    for (const p of c.profesores ?? []) {
      const x = por.get(p) ?? por.set(p, { nombre: p, fechas: [], temas: [] }).get(p);
      x.fechas.push(c.fecha);
      const t = c.unidad ? legible(c.unidad) : (c.temaPuntos?.[0] ?? '');
      if (t && !x.temas.includes(t)) x.temas.push(t);
    }
  }
  return [...por.values()];
}

/** Lo que el informe lleva escrito y lo que queda por completar; se muestra en el hub antes de descargar. */
export function resumenInforme(r) {
  const k = r.asis ? cierre(r) : null;
  const lleva = ['Portada y fechas', 'Ficha del programa (horas, sesiones, fechas, horario)', 'PAT del equipo de gestión', `Un bloque por docente (${docentesDe(r.d).length}) con sus temas y fechas`];
  if (r.asis) lleva.push('Cifras de participantes y certificación', 'Tabla de asistencia con sesiones, porcentaje y si certifica');
  const falta = ['Nombre y datos de la gestora', 'Introducción, objetivo y perfiles de expertos y docentes', 'Novedades que no sean cambios de fecha', 'Resultados de la encuesta (del Excel de Forms)', 'Conclusiones y recomendaciones'];
  if (r.asis) falta.splice(1, 0, 'Nombre y documento de cada participante (del Formato de asistencia)');
  return { lleva, falta, definitivo: !!k?.definitivo };
}

/** Arma el informe. `plantilla` es el ArrayBuffer del .docx oficial; `cambios` la lista de cambios de fecha del curso (puede ir vacía). */
export async function construirInforme(r, plantilla, cambios = []) {
  const entradas = await leerZip(plantilla);
  const doc = entradas.find((e) => e.nombre === 'word/document.xml');
  if (!doc) throw new Error('La plantilla no tiene cuerpo de documento.');
  const xml = new DOMParser().parseFromString(dec.decode(doc.datos), 'application/xml');
  const body = xml.getElementsByTagNameNS(W, 'body')[0];
  const H = hijos(body), tx = (i) => textoDe(H[i]);
  // la plantilla es fija: si alguien la reordena, es mejor avisar que escribir en el lugar equivocado
  const ver = (i, inicio) => { if (!tx(i).startsWith(inicio)) throw new Error(`La plantilla del informe cambió (se esperaba «${inicio}» en el bloque ${i}). Avisa para actualizar esta función.`); };
  [[1, 'INFORME DE GESTIÓN'], [2, '[CURSO / DIPLOMADO]'], [8, 'Chía,'], [29, 'Tipo de programa'], [31, 'Rol'], [33, 'Concepto'], [37, '5. EXPERTOS'], [47, '6. TEMAS'], [48, 'PROFESOR'], [58, 'PROFESOR'], [68, '7. NOVEDADES'],
    [69, 'Fecha'], [82, 'Docente 1'], [99, 'Docente'], [117, 'N.°'], [119, 'A la fecha']].forEach(([i, t]) => ver(i, t));

  const { d, c } = r, m = d.meta, tipo = m.tipo, k = r.asis ? cierre(r) : null, hoy = hoyISO(ahora()), hp = partes(hoy);
  const nombreSolo = (c.programaCorto || m.programa).replace(new RegExp(`^${tipo}\\s+`, 'i'), '');
  const clases = [...d.clases].sort((a, b) => a.inicio.localeCompare(b.inicio));
  const horas = m.horasTotales ?? clases.reduce((s, x) => s + (x.horas || 0), 0);
  const porSesion = (() => { const f = new Map(); clases.forEach((x) => x.horas && f.set(x.horas, (f.get(x.horas) ?? 0) + 1)); return [...f].sort((a, b) => b[1] - a[1])[0]?.[0]; })();
  const ORDEN = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
  const dias = [...new Set(clases.map((x) => diaNombre(x.fecha).toLowerCase()))].sort((a, b) => ORDEN.indexOf(a) - ORDEN.indexOf(b));
  const docentes = docentesDe(d);

  // marcadores repartidos por todo el texto
  reemplazar(body, {
    '[Curso / Diplomado]': tipo, '[curso / diplomado]': tipo.toLowerCase(), '[Nombre del programa]': nombreSolo, '[NOMBRE DEL PROGRAMA]': nombreSolo.toUpperCase(), '[CURSO / DIPLOMADO]': tipo.toUpperCase(),
    '[Facultad]': m.facultad, '[Facultad de Estudios Jurídicos, Políticos e Internacionales]': m.facultad,
    '[Versión o cohorte]': c.cohorte || c.periodo || null, '[mes]': MESES[hp.m - 1], '[día]': String(hp.d), '[año]': String(hp.y),
  });
  reemplazar(H[16], { '[número]': String(horas) });

  // 4.1 Ficha del programa
  const valores = {
    'Tipo de programa': tipo, 'Nombre del programa': m.programa.replace(new RegExp(`^${tipo}\\s+`, 'i'), ''), Facultad: m.facultad, Modalidad: m.modalidad,
    Duración: `${horas} horas${porSesion ? `, divididas en ${porSesion} horas por sesión` : ''}`, 'Número de sesiones': String(clases.length),
    Capacidad: r.asis ? `El programa va dirigido para ${r.asis.estudiantes ?? r.asis.lista.length} participantes` : null,
    'Fechas de ejecución': `Del ${rangoFechas(m.inicio, m.fin)}`, 'Días y horario': clases[0] ? `${cap1(lista(dias))}, de ${horario(clases[0]).replace(' a ', ' a ')}` : null,
  };
  for (const tr of filas(H[29])) { const [a, b] = celdas(tr); const v = a && b && valores[textoDe(a).trim()]; if (v) fijar(b, v); }

  // 4.2 Equipo de gestión: PAT
  const pats = d.asistentesPat ?? [];
  if (pats.length) {
    const fs = filas(H[31]), fPat = fs.find((f) => textoDe(f).startsWith('PAT'));
    if (fPat) {
      const moldes = pats.slice(1).map(() => fPat.cloneNode(true));
      fijar(celdas(fPat)[1], pats[0]);
      moldes.forEach((f, i) => { fijar(celdas(f)[1], pats[i + 1]); fPat.parentNode.insertBefore(f, fPat.nextSibling); });
    }
  }

  // 4.3 Participantes y certificación
  if (r.asis) {
    const fs = filas(H[33]), poner2 = (i, v) => fijar(celdas(fs[i])[1], String(v));
    poner2(1, r.asis.estudiantes ?? r.asis.lista.length);
    // las cifras de certificación solo se escriben cuando la asistencia es definitiva; antes quedarían engañosas
    if (k?.definitivo) { poner2(3, k.noAprueban.length); poner2(4, k.aprueban.length); }
    if (k?.definitivo) {
      if (k.noAprueban.length) {
        reemplazar(H[35], { '[número]': String(k.noAprueban.length) });
        const tbl = H[36], fs2 = filas(tbl), molde = fs2[1];
        const nuevas = k.noAprueban.slice().sort((a, b) => a.n - b.n).map((x) => { const f = molde.cloneNode(true); fijar(celdas(f)[0], `[Nombre completo, N.° ${x.n} de la lista]`, { resalte: true }); return f; });
        fs2.slice(1).forEach((f) => f.parentNode.removeChild(f));
        nuevas.forEach((f) => tbl.appendChild(f));
      } else {
        fijar(H[35], 'La totalidad de los participantes cumplió con los requisitos de asistencia para la expedición del certificado.');
        H[36].parentNode.removeChild(H[36]);
      }
    }
  }

  // 6. Un bloque por docente
  if (docentes.length) {
    const ini = 48, fin = 57, moldes = H.slice(ini, fin + 1).map((n) => n.cloneNode(true));
    const referencia = H[68];
    H.slice(58, 68).forEach((n) => n.parentNode.removeChild(n));  // el segundo bloque de ejemplo
    const bloques = [H.slice(ini, fin + 1)];
    for (let i = 1; i < docentes.length; i++) { const copia = moldes.map((n) => n.cloneNode(true)); copia.forEach((n) => body.insertBefore(n, referencia)); bloques.push(copia); }
    bloques.forEach((b, i) => {
      const x = docentes[i], [cab, tabla, , , p1, p2, p3] = b;
      const rango = rangoFechas(x.fechas[0], x.fechas.at(-1));
      fijar(cab, `PROFESOR(A): ${x.nombre.toUpperCase()}`);
      for (const t of todos(tabla, 't')) if (t.textContent.startsWith('[día de mes')) poner(t, rango);
      const temas = x.temas.length ? x.temas : ['Tema por completar'];
      const piezas = temas.map((t, j) => { const p = (j === 0 ? p1 : p1.cloneNode(true)); fijar(p, t, { resalte: !x.temas.length }); return p; });
      piezas.slice(1).reduce((ant, p) => { ant.parentNode.insertBefore(p, ant.nextSibling); return p; }, p1);
      [p2, p3].forEach((p) => p.parentNode.removeChild(p));
    });
    // nombres en la evaluación de docentes y en el cuadro comparativo
    [82, 86, 90, 94].forEach((i, j) => { if (docentes[j]) for (const t of todos(H[i], 't')) if (t.textContent.trim() === '[Nombre del docente]') poner(t, docentes[j].nombre); });
    filas(H[99]).slice(1).forEach((f, j) => { if (docentes[j]) fijar(celdas(f)[0], docentes[j].nombre); });
  }

  // 7. Novedades: los cambios de fecha que el sitio detectó
  const novedades = (cambios ?? []).filter((x) => x.fechaNueva && x.fechaAnterior !== x.fechaNueva);
  if (novedades.length) {
    const tbl = H[69], fs = filas(tbl), molde = fs[1];
    const nuevas = novedades.sort((a, b) => (a.detectadoEn ?? '').localeCompare(b.detectadoEn ?? '')).map((x) => {
      const f = molde.cloneNode(true), cs = celdas(f), clase = cap1(String(x.clase ?? `Clase ${x.id}`).toLowerCase());
      fijar(cs[0], x.detectadoEn ? dmy(x.detectadoEn) : dmy(hoy));
      fijar(cs[1], `${clase} pasó del ${fechaLarga(x.fechaAnterior)} al ${fechaLarga(x.fechaNueva)}.`);
      fijar(cs[2], 'Se actualizó el cronograma publicado y el calendario de suscripción.');
      fijar(cs[3], x.resuelto === false ? 'Pendiente' : 'Resuelta');
      return f;
    });
    fs.slice(1).forEach((f) => f.parentNode.removeChild(f));
    nuevas.forEach((f) => tbl.appendChild(f));
  }

  // 10. Asistencia: sesiones, porcentaje y si certifica. Nombre y documento los completa la persona con el Formato de asistencia.
  if (r.asis?.lista?.length) {
    const tbl = H[117], fs = filas(tbl), molde = fs[1], dictadas = r.asis.dictadas || r.asis.programadas;
    const aprueba = new Set((k?.aprueban ?? []).map((x) => x.n)), pierde = new Set((k?.noAprueban ?? []).map((x) => x.n));
    const nuevas = r.asis.lista.slice().sort((a, b) => a.n - b.n).map((x) => {
      const f = molde.cloneNode(true), cs = celdas(f);
      fijar(cs[0], String(x.n));
      fijar(cs[3], `${x.asistio} de ${dictadas}`);
      fijar(cs[4], `${Math.round((x.porcentaje ?? x.asistio / dictadas) * 100)} %`);
      if (k) fijar(cs[5], aprueba.has(x.n) ? 'Sí' : pierde.has(x.n) ? 'No' : 'Por definir', { resalte: !aprueba.has(x.n) && !pierde.has(x.n) });
      return f;
    });
    fs.slice(1).forEach((f) => f.parentNode.removeChild(f));
    nuevas.forEach((f) => tbl.appendChild(f));
  }

  doc.datos = enc.encode(new XMLSerializer().serializeToString(xml));
  return escribirZip(entradas);
}

export const nombreArchivoInforme = (r) => `Informe de gestion ${r.c.programaCorto}${r.c.cohorte ? ` ${r.c.cohorte}` : ''}.docx`.replace(/[\\/:*?"<>|]/g, '');
