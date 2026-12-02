// Cálculos del sitio de administración sobre los datos de todos los cursos. Sin DOM: reciben los resultados de analizar() y devuelven datos.
import { norm } from './ui.js';
import { addDias, estadoClase, fechaLarga, hoyISO, MESES, partes } from './utils-fecha.js';
import { horario } from './ui.js';

const INSTITUCIONAL = new Set(['sabana']); // "SABANA" es la universidad, no una persona que pueda chocar consigo misma
const SEPARADORES = /\s+y\s+|\s*[/;+]\s*/; // varios asistentes en una misma casilla
const FALTAS = [['Docente', (c) => !c.profesores.length], ['Asistente PAT', (c) => !c.asistentePat], ['Enlace de Teams', (c) => !c.linkTeams]];

const clases = (rs) => rs.filter((r) => r.d).flatMap((r) => r.d.clases.map((c) => ({ c, curso: r.c })));

/** Clases de los próximos `dias` días a las que aún les falta docente, asistente o enlace, por fecha. */
export function urgentes(rs, t, dias = 14) {
  const hoy = hoyISO(t), tope = addDias(hoy, dias);
  return clases(rs)
    .filter(({ c }) => c.fecha >= hoy && c.fecha <= tope && estadoClase(c, t) !== 'pasada')
    .map(({ c, curso }) => ({ c, curso, faltas: FALTAS.filter(([, f]) => f(c)).map(([n]) => n) }))
    .filter((x) => x.faltas.length)
    .sort((a, b) => a.c.inicio.localeCompare(b.c.inicio));
}

/** Un curso en marcha cuyo Excel lleva `umbral` días o más sin guardarse y ya tuvo clases desde entonces: probablemente falta actualizar asistencia, docentes o enlaces. */
export function sinGuardar(r, t, umbral = 7) {
  if (!r.d || r.estado === 'terminado' || !r.d.meta.generadoEn) return null;
  const gen = r.d.meta.generadoEn.slice(0, 10), dias = Math.floor((Date.parse(`${hoyISO(t)}T12:00:00Z`) - Date.parse(`${gen}T12:00:00Z`)) / 864e5);
  const desde = r.d.clases.filter((c) => c.fecha > gen && estadoClase(c, t) === 'pasada').length;
  return dias >= umbral && desde ? { dias, desde } : null;
}

/** Las clases urgentes juntas por curso: cuántas clases tienen cada falta y cuál es la primera. Los cursos con clases más cercanas van primero. */
export function agruparUrgentes(u) {
  const por = new Map();
  for (const x of u) {
    const g = por.get(x.curso.id) ?? { curso: x.curso, items: [], conteo: new Map() };
    g.items.push(x);
    x.faltas.forEach((f) => g.conteo.set(f, (g.conteo.get(f) ?? 0) + 1));
    por.set(x.curso.id, g);
  }
  return [...por.values()].sort((a, b) => a.items[0].c.inicio.localeCompare(b.items[0].c.inicio));
}

/** Semáforo de un curso: rojo si no se pudo leer el Excel o a una clase de hoy o mañana le falta docente o enlace (sin eso los estudiantes no entran), ámbar si falta algo en 14 días o no hay datos. */
export function salud(r, t) {
  if (r.error) return { nivel: 'rojo', texto: 'Requiere atención', motivo: 'El último guardado del Excel no se pudo leer' };
  if (!r.d) return { nivel: 'ambar', texto: 'Por revisar', motivo: 'Aún no hay cronograma publicado' };
  const u = urgentes([r], t);
  const hoy = hoyISO(t);
  const critica = u.find((x) => x.c.fecha <= addDias(hoy, 1) && x.faltas.some((f) => f !== 'Asistente PAT'));
  if (critica) return { nivel: 'rojo', texto: 'Requiere atención', motivo: `${critica.c.clase[0] + critica.c.clase.slice(1).toLowerCase()} ${critica.c.fecha === hoy ? 'es hoy' : 'es mañana'} y falta ${critica.faltas.filter((f) => f !== 'Asistente PAT').map((f) => (f === 'Docente' ? 'el docente' : 'el enlace de Teams')).join(' y ')}` };
  if (u.length) return { nivel: 'ambar', texto: 'Por revisar', motivo: `${u.length} ${u.length === 1 ? 'clase de los próximos 14 días tiene' : 'clases de los próximos 14 días tienen'} datos sin confirmar` };
  return { nivel: 'verde', texto: 'Todo en orden', motivo: 'Nada urgente por confirmar' };
}

/** Clases que empiezan en los próximos `dias` días, por hora de inicio, de todos los cursos. */
export function agenda(rs, t, dias = 28) {
  const hoy = hoyISO(t), tope = addDias(hoy, dias);
  return clases(rs).filter(({ c }) => c.fecha >= hoy && c.fecha <= tope && estadoClase(c, t) !== 'pasada').sort((a, b) => a.c.inicio.localeCompare(b.c.inicio));
}

/** Docentes o asistentes con dos clases a la vez, en el mismo curso o en cursos distintos. Solo clases que aún no pasan. */
export function choques(rs, t) {
  const por = new Map();
  for (const x of clases(rs)) {
    if (estadoClase(x.c, t) === 'pasada') continue;
    const gente = [...x.c.profesores.map((p) => ['Docente', p]), ...x.c.asistentePat.split(SEPARADORES).map((a) => a.trim()).filter(Boolean).map((a) => ['Asistente PAT', a])];
    for (const [rol, nombre] of gente) {
      const k = norm(nombre).trim();
      if (INSTITUCIONAL.has(k)) continue;
      if (!por.has(`${rol}|${k}`)) por.set(`${rol}|${k}`, { rol, nombre, lista: [] });
      por.get(`${rol}|${k}`).lista.push(x);
    }
  }
  const out = [];
  for (const { rol, nombre, lista } of por.values()) {
    lista.sort((a, b) => a.c.inicio.localeCompare(b.c.inicio));
    let previo = lista[0];
    for (const x of lista.slice(1)) {
      // dos clases del mismo curso a la misma hora son una sesión paralela a propósito, no un choque: solo cuentan los cruces entre cursos distintos
      if (Date.parse(x.c.inicio) < Date.parse(previo.c.fin) && x.curso.id !== previo.curso.id) out.push({ rol, nombre, a: previo, b: x });
      if (Date.parse(x.c.fin) > Date.parse(previo.c.fin)) previo = x;
    }
  }
  return out.sort((p, q) => p.a.c.inicio.localeCompare(q.a.c.inicio));
}

/** Horas de una clase: las del Excel si están, y si no las del horario (marcadas como estimadas). */
export function horasDe(c) {
  return typeof c.horas === 'number' ? { h: c.horas, estimada: false } : { h: (Date.parse(c.fin) - Date.parse(c.inicio)) / 3600e3, estimada: true };
}

/** Totales por docente, por curso y por mes. Una clase con dos docentes cuenta completa para cada uno. */
export function reportes(rs, t) {
  const doc = new Map(), cur = new Map(), mes = new Map(), novedades = [];
  const suma = (m, k, extra) => { const e = m.get(k) ?? { clases: 0, horas: 0, hechas: 0, estimadas: 0, descontadas: 0, ...extra }; m.set(k, e); return e; };
  // Novedades del Cuadro de horas (docente que no asistió, reemplazo) por curso y número de clase: este reporte es la base del pago
  const nov = new Map();
  for (const r of rs) for (const n of r.novedades ?? []) nov.set(`${r.c.id}|${n.id}`, n);
  for (const { c, curso } of clases(rs)) {
    const { h, estimada } = horasDe(c), hecha = estadoClase(c, t) === 'pasada';
    const acum = (e) => { e.clases++; e.horas += h; if (hecha) e.hechas += h; if (estimada) e.estimadas++; return e; };
    const ec = acum(suma(cur, curso.id, { nombre: curso.programaCorto + (curso.cohorte ? `, ${curso.cohorte}` : ''), periodo: curso.periodo || '', docentes: new Set() }));
    const n = nov.get(`${curso.id}|${c.id}`), faltan = new Set(n?.noAsistio ?? []);
    const cursoTxt = curso.programaCorto + (curso.cohorte ? `, ${curso.cohorte}` : '');
    c.profesores.forEach((p) => {
      if (faltan.has(p)) {
        suma(doc, p, { cursos: new Set() }).descontadas += h;
        novedades.push({ docente: p, curso: cursoTxt, periodo: curso.periodo || '', clase: c.clase, fecha: c.fecha, horas: h, tipo: 'falta', que: "No asistió: no se le pagan estas horas" });
        return;
      }
      ec.docentes.add(p); acum(suma(doc, p, { cursos: new Set() })).cursos.add(curso.programaCorto);
    });
    for (const p of n?.reemplazo ?? []) {
      if (c.profesores.includes(p)) continue;  // ya cobra la clase como docente
      ec.docentes.add(p); acum(suma(doc, p, { cursos: new Set() })).cursos.add(curso.programaCorto);
      novedades.push({ docente: p, curso: cursoTxt, periodo: curso.periodo || '', clase: c.clase, fecha: c.fecha, horas: h, tipo: 'reemplazo', que: `Reemplazó${n.noAsistio.length ? ` a ${n.noAsistio.join(' y ')}` : ''}: se pagan las horas` });
    }
    acum(suma(mes, c.fecha.slice(0, 7), {}));
  }
  // Clases canceladas con docente que no asistió: no suman horas a nadie, pero quedan en el registro
  for (const r of rs) for (const n of r.novedades ?? []) {
    if (n.dictada) continue;
    for (const p of n.noAsistio) novedades.push({ docente: p, curso: r.c.programaCorto + (r.c.cohorte ? `, ${r.c.cohorte}` : ''), periodo: r.c.periodo || '', clase: n.clase, fecha: n.fecha, horas: n.horas ?? 0, tipo: 'cancelada', que: 'No asistió y la clase se canceló: no suma horas' });
  }
  novedades.sort((a, b) => (a.fecha || '').localeCompare(b.fecha || '') || a.docente.localeCompare(b.docente, 'es'));
  const ord = (m, f) => [...m.entries()].map(([k, v]) => ({ k, ...v })).sort(f);
  return {
    docentes: ord(doc, (a, b) => b.horas - a.horas || a.k.localeCompare(b.k, 'es')).map((e) => ({ ...e, cursos: [...e.cursos] })),
    cursos: ord(cur, (a, b) => a.nombre.localeCompare(b.nombre, 'es')).map((e) => ({ ...e, docentes: e.docentes.size })),
    meses: ord(mes, (a, b) => a.k.localeCompare(b.k)),
    novedades,
  };
}

/** Horas de cada curso, por docente y clase por clase: es lo que necesita quien paga honorarios. Una clase con dos docentes cuenta completa para cada uno; el que no asistió no cobra y el reemplazo sí. */
export function porCurso(rs, t) {
  const orden = { terminado: 0, 'en-curso': 1, 'por-empezar': 2 };
  return rs.filter((r) => r.d).map((r) => {
    const nov = new Map((r.novedades ?? []).map((n) => [n.id, n])), docs = new Map(), novedades = [];
    const de = (k) => { if (!docs.has(k)) docs.set(k, { k, clases: 0, horas: 0, hechas: 0, estimadas: 0, descontadas: 0, filas: [] }); return docs.get(k); };
    let sinDocente = 0, horasClases = 0;
    for (const c of r.d.clases) {
      const { h, estimada } = horasDe(c), hecha = estadoClase(c, t) === 'pasada', n = nov.get(c.id), faltan = new Set(n?.noAsistio ?? []);
      horasClases += h;
      const poner = (k, concepto) => {
        const e = de(k), paga = concepto !== 'No asistió';
        e.filas.push({ clase: c.clase, fecha: c.fecha, inicio: c.inicio, fin: c.fin, horas: h, estimada, hecha, concepto, paga });
        if (paga) { e.clases++; e.horas += h; if (hecha) e.hechas += h; if (estimada) e.estimadas++; } else e.descontadas += h;
        if (concepto !== 'Docente') novedades.push({ docente: k, clase: c.clase, fecha: c.fecha, horas: h, tipo: paga ? 'reemplazo' : 'falta', que: paga ? `Reemplazó${faltan.size ? ` a ${[...faltan].join(' y ')}` : ''}: se pagan las horas` : 'No asistió: no se le pagan estas horas' });
      };
      c.profesores.forEach((p) => poner(p, faltan.has(p) ? 'No asistió' : 'Docente'));
      const rem = (n?.reemplazo ?? []).filter((p) => !c.profesores.includes(p));
      rem.forEach((p) => poner(p, 'Reemplazo'));
      if (!c.profesores.length && !rem.length) sinDocente++;
    }
    for (const n of r.novedades ?? []) if (!n.dictada) for (const p of n.noAsistio) novedades.push({ docente: p, clase: n.clase, fecha: n.fecha, horas: n.horas ?? 0, tipo: 'cancelada', que: 'No asistió y la clase se canceló: no suma horas' });
    novedades.sort((a, b) => (a.fecha || '').localeCompare(b.fecha || '') || a.docente.localeCompare(b.docente, 'es'));
    const docentes = [...docs.values()].sort((a, b) => b.horas - a.horas || a.k.localeCompare(b.k, 'es'));
    const suma = (f) => docentes.reduce((s, e) => s + e[f], 0);
    const c = r.c;
    return { id: c.id, nombre: c.programaCorto + (c.cohorte ? `, ${c.cohorte}` : ''), periodo: c.periodo || '', estado: r.estado, clases: r.d.clases.length, hechas: r.hechas, sinDocente, horasClases, docentes, novedades,
      horas: suma('horas'), dictadas: suma('hechas'), descontadas: suma('descontadas'), estimadas: suma('estimadas') };
  }).sort((a, b) => (orden[a.estado] ?? 3) - (orden[b.estado] ?? 3) || a.nombre.localeCompare(b.nombre, 'es'));
}

const num = (n) => (Math.round(n * 10) / 10).toString().replace('.', ',');
export const horasTxt = (e) => `${num(e.horas)}${e.estimadas ? ` (${e.estimadas} ${e.estimadas === 1 ? 'clase estimada' : 'clases estimadas'} con el horario)` : ''}`;

/** CSV con punto y coma y BOM: Excel en español lo abre en columnas al hacer doble clic. */
export function csv(titulos, filas) {
  const celda = (v) => { const s = String(v ?? ''); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return '﻿' + [titulos, ...filas].map((f) => f.map(celda).join(';')).join('\r\n');
}

/** Clases de un día (ISO) de todos los cursos, por hora, sin las ya canceladas. */
export function clasesDelDia(rs, iso) {
  return clases(rs).filter(({ c }) => c.fecha === iso).sort((a, b) => a.c.inicio.localeCompare(b.c.inicio));
}

/** Cambios que los estudiantes de un curso aún deben conocer: clases reprogramadas vigentes y clases canceladas que no han pasado. `avisados` son las claves ya confirmadas por el equipo. */
export function cambiosPorAvisar(r, t, avisados = []) {
  if (!r.d) return [];
  const hoy = hoyISO(t), ya = new Set(avisados);
  const mover = r.cambios.map((x) => ({ key: `${x.id}:${x.fecha}`, tipo: 'reprogramada', clase: x.clase, fecha: x.fecha, fechaAnterior: x.cambio.fechaAnterior, horario: horario(x) }));
  const cancel = (r.d.canceladas ?? []).filter((x) => x.fecha >= hoy).map((x) => ({ key: `${x.id}:cancelada`, tipo: 'cancelada', clase: x.clase, fecha: x.fecha }));
  return [...mover, ...cancel].filter((x) => !ya.has(x.key)).sort((a, b) => a.fecha.localeCompare(b.fecha));
}

/** Un solo mensaje para el grupo del curso con todos los cambios pendientes, listo para pegar. */
export function mensajeCambios(curso, items, url) {
  const nombre = (c) => c.charAt(0) + c.slice(1).toLowerCase();
  const lineas = items.map((x) => (x.tipo === 'cancelada'
    ? `• ${nombre(x.clase)}: se cancela la del ${fechaLarga(x.fecha)}. Les avisaremos si se reprograma.`
    : `• ${nombre(x.clase)}: pasó del ${fechaLarga(x.fechaAnterior)} al ${fechaLarga(x.fecha)}, ${x.horario}.`));
  return ['Hola 😁', 'Espero que se encuentren muy bien.',
    `👉🏼 ${items.length === 1 ? 'Les comparto un cambio' : 'Les comparto unos cambios'} en el cronograma del ${curso.programaCorto}:`,
    ...lineas, '',
    ...(url ? [`Pueden ver el cronograma al día en: ${url}`, 'Si lo tienen en su calendario, les recomendamos suscribirse desde la página para que se actualice solo.'] : []),
    '¡Muchas gracias! 🤓'].join('\n');
}

/** Cuándo toca enviar la encuesta: desde las últimas 5 clases del curso hasta el cierre. La meta es que responda el 90 % de los estudiantes. */
export const META_ENCUESTA = 0.9, CLASES_ENCUESTA = 5;
export function faseEncuesta(r) {
  const total = r.d?.clases.length ?? 0, restan = total - r.hechas, n = r.asis?.lista.length ?? 0;
  const toca = !!total && r.estado !== 'por-empezar' && r.estado !== 'sin-datos' && restan <= CLASES_ENCUESTA;
  return { toca, restan, n, meta: n ? Math.ceil(META_ENCUESTA * n) : 0 };
}

/** Recordatorio para el grupo de WhatsApp para que respondan la encuesta de satisfacción del curso. Sin enlace: el PAT pega el de su encuesta al final. */
export function mensajeEncuesta(curso) {
  return ['Hola 😁', 'Espero que se encuentren muy bien.',
    `👉🏼 Les recuerdo diligenciar la encuesta de satisfacción del ${curso.programaCorto}. Es anónima, toma unos 5 minutos y su opinión nos ayuda a mejorar cada programa.`,
    '¡Muchas gracias por su tiempo! 🤓'].join('\n');
}

/** Mensaje para el grupo de WhatsApp de la clase (plantilla 3 del equipo) con los datos del Excel. `cuando` es 'hoy' o 'mañana'. Lo que falta sale como «Por confirmar» y se devuelve en `faltan`. */
export function mensajeWhatsapp({ c, curso }, cuando = 'hoy') {
  const p = partes(c.fecha), fecha = `${p.d} de ${MESES[p.m - 1]} de ${p.y}`;
  const numero = String(c.clase).match(/\d+/)?.[0], clase = numero ? `la clase ${numero}` : 'la clase';
  const profesores = c.profesores.join(' y '), faltan = [];
  if (!profesores) faltan.push('docente');
  if (!c.linkTeams) faltan.push('enlace de la clase');
  const texto = [
    cuando === 'hoy' ? 'Muy buenos días 😁' : 'Muy buenas tardes 😁',
    'Espero que se encuentren muy bien.',
    `👉🏼Les recuerdo que ${cuando === 'hoy' ? 'el día de hoy' : 'mañana'}, ${fecha}, tenemos programada ${clase} del ${curso.programaCorto}.`,
    'A continuación, les comparto la información detallada:',
    `⏰ Horario: ${horario(c)} (hora de Colombia)`,
    `👩🏻‍🏫${c.profesores.length > 1 ? 'Profesores' : 'Profesor'}: ${profesores || 'Por confirmar'}`,
    `🔗 Enlace de la clase: ${c.linkTeams || 'Por confirmar'}`,
    'Los esperamos 🤓'].join('\n');
  return { texto, faltan };
}
