// Excel del reporte de horas para quien paga honorarios: un bloque por curso con el total por docente (fórmulas sobre el detalle), el detalle clase por clase y las novedades.
import { libroXlsx, E, serie } from './xlsx.js';
import { hora12 } from './utils-fecha.js';

const r1 = (n) => Math.round(n * 100) / 100;
const hhmm = (iso) => hora12(iso.slice(11, 16)).replace(/\s/g, ' ');
const corto = (n) => n.replace(/\s*\([^)]*\)/g, '');
const HOJA_DET = 'Detalle por clase';
const ESTADOS = { terminado: 'Terminado', 'en-curso': 'En curso', 'por-empezar': 'Por empezar' };

/** cursos: la salida de porCurso(). Devuelve un Blob .xlsx. */
export function reporteXlsx(cursosCompletos, { generado, filtro = '' } = {}) {
  const cursos = cursosCompletos.map((c) => ({ ...c, nombre: corto(c.nombre) }));
  // ---- Detalle clase por clase ----
  const det = [[{ v: 'Detalle por clase', s: E.titulo }], [{ v: 'Cada fila es una clase de un docente. «Se paga» en No cuando no asistió. Los totales de la hoja Resumen se calculan desde aquí.', s: E.nota }], [], ['Curso', 'Docente', 'Clase', 'Fecha', 'Inicio', 'Fin', 'Horas', 'Concepto', 'Se paga', 'Estado', 'Origen de las horas'].map((v) => ({ v, s: E.enc }))];
  const DET0 = det.length + 1; // primera fila de datos
  for (const c of cursos) for (const d of c.docentes) for (const f of d.filas) {
    det.push([{ v: c.nombre, s: E.txt }, { v: d.k, s: E.txt }, { v: f.clase, s: E.txt }, { v: serie(f.fecha), s: E.fecha }, { v: hhmm(f.inicio), s: E.txt }, { v: hhmm(f.fin), s: E.txt },
      { v: r1(f.horas), s: f.paga ? E.dec : E.avisoDec }, { v: f.concepto, s: f.paga ? E.txt : E.avisoTxt }, { v: f.paga ? 'Sí' : 'No', s: E.txt }, { v: f.hecha ? 'Dictada' : 'Por dictar', s: E.txt }, { v: f.estimada ? 'Calculada con el horario' : 'Columna Horas del Excel', s: E.txt }]);
  }
  const DETN = Math.max(det.length, DET0);
  const rango = (col) => `'${HOJA_DET}'!$${col}$${DET0}:$${col}$${DETN}`;

  // ---- Resumen ----
  const res = [[{ v: cursos.length === 1 ? `Reporte de horas: ${cursos[0].nombre}` : 'Reporte de horas por curso', s: E.titulo }],
    [{ v: [filtro, generado ? `Generado el ${generado}` : ''].filter(Boolean).join('. '), s: E.nota }],
    [{ v: 'Horas a pagar: las de las clases del curso por cada docente. No se pagan las de quien no asistió; sí las de quien reemplazó. Las clases «Dictadas» ya se realizaron.', s: E.nota }], [],
    ['Curso', 'Docente', 'Clases', 'Horas a pagar', 'Ya dictadas', 'Por dictar', 'Horas no pagadas', 'Observación'].map((v) => ({ v, s: E.enc }))];
  const totales = [];
  for (const c of cursos) {
    const ini = res.length + 1;
    const filas = c.docentes.length ? c.docentes : [null];
    for (const d of filas) {
      const n = res.length + 1;
      if (!d) { res.push([{ v: c.nombre, s: E.txt }, { v: 'Sin docente asignado', s: E.avisoTxt }, { v: 0, s: E.ent }, { v: 0, s: E.dec }, { v: 0, s: E.dec }, { v: 0, s: E.dec }, { v: 0, s: E.dec }, { v: 'Falta escribir el docente en el Cuadro de horas', s: E.avisoTxt }]); continue; }
      const crit = `${rango('A')},$A${n},${rango('B')},$B${n}`, paga = `${rango('I')},"Sí"`;
      const obs = [d.descontadas ? 'No asistió a alguna clase' : '', d.filas.some((f) => f.concepto === 'Reemplazo') ? 'Reemplazó a otro docente' : '', d.estimadas ? `${d.estimadas} ${d.estimadas === 1 ? 'clase calculada' : 'clases calculadas'} con el horario` : ''].filter(Boolean).join('. ');
      res.push([{ v: c.nombre, s: E.txt }, { v: d.k, s: E.txt },
        { v: d.clases, f: `COUNTIFS(${crit},${paga})`, s: E.ent }, { v: r1(d.horas), f: `SUMIFS(${rango('G')},${crit},${paga})`, s: E.dec },
        { v: r1(d.hechas), f: `SUMIFS(${rango('G')},${crit},${paga},${rango('J')},"Dictada")`, s: E.dec }, { v: r1(d.horas - d.hechas), f: `D${n}-E${n}`, s: E.dec },
        { v: r1(d.descontadas), f: `SUMIFS(${rango('G')},${crit},${rango('I')},"No")`, s: E.dec }, { v: obs, s: obs ? E.avisoTxt : E.txt }]);
    }
    const fin = res.length, n = fin + 1, sum = (col) => `SUM(${col}${ini}:${col}${fin})`;
    res.push([{ v: `Total ${c.nombre}${c.periodo ? `, periodo ${c.periodo}` : ''} (${ESTADOS[c.estado] ?? c.estado})`, s: E.totTxt }, { v: '', s: E.totTxt },
      { v: c.docentes.reduce((s, d) => s + d.clases, 0), f: sum('C'), s: E.totEnt }, { v: r1(c.horas), f: sum('D'), s: E.totDec }, { v: r1(c.dictadas), f: sum('E'), s: E.totDec }, { v: r1(c.horas - c.dictadas), f: sum('F'), s: E.totDec }, { v: r1(c.descontadas), f: sum('G'), s: E.totDec },
      { v: c.sinDocente ? `${c.sinDocente} ${c.sinDocente === 1 ? 'clase sin docente' : 'clases sin docente'}` : '', s: E.totTxt }]);
    totales.push(n);
    res.push([]);
  }
  if (cursos.length > 1) {
    const n = res.length + 1, sum = (col) => totales.map((t) => `${col}${t}`).join('+');
    const tot = (f) => r1(cursos.reduce((s, c) => s + f(c), 0));
    res.push([{ v: 'Total general', s: E.totTxt }, { v: '', s: E.totTxt }, { v: cursos.reduce((s, c) => s + c.docentes.reduce((a, d) => a + d.clases, 0), 0), f: sum('C'), s: E.totEnt }, { v: tot((c) => c.horas), f: sum('D'), s: E.totDec }, { v: tot((c) => c.dictadas), f: sum('E'), s: E.totDec }, { v: tot((c) => c.horas - c.dictadas), f: sum('F'), s: E.totDec }, { v: tot((c) => c.descontadas), f: sum('G'), s: E.totDec }, { v: '', s: E.totTxt }]);
  }

  // ---- Novedades ----
  const hojas = [{ nombre: 'Resumen', filas: res, anchos: [58, 30, 9, 14, 13, 12, 16, 46], fijar: 5, horizontal: true },
    { nombre: HOJA_DET, filas: det, anchos: [58, 30, 24, 12, 11, 11, 10, 16, 12, 13, 26], fijar: 4, filtro: `A4:K${DETN}`, horizontal: true }];
  const nov = cursos.flatMap((c) => c.novedades.map((n) => ({ ...n, curso: c.nombre })));
  if (nov.length) {
    hojas.push({ nombre: 'Novedades', anchos: [58, 30, 24, 12, 9, 62], fijar: 4, horizontal: true, filas: [[{ v: 'Novedades de pago', s: E.titulo }], [{ v: 'Docentes que no asistieron y reemplazos, según el Cuadro de horas de cada curso.', s: E.nota }], [],
      ['Curso', 'Docente', 'Clase', 'Fecha', 'Horas', 'Qué pasó'].map((v) => ({ v, s: E.enc })),
      ...nov.map((n) => [{ v: n.curso, s: E.txt }, { v: n.docente, s: E.txt }, { v: n.clase, s: E.txt }, n.fecha ? { v: serie(n.fecha), s: E.fecha } : { v: 'Sin fecha', s: E.txt }, { v: r1(n.horas), s: E.dec }, { v: n.que, s: E.avisoTxt }])] });
  }
  return libroXlsx(hojas);
}

/** Nombre del archivo: el del curso sin paréntesis, sin caracteres que los sistemas no admiten y de largo corto. */
export const nombreExcel = (cursos, periodo) => `Horas ${cursos.length === 1 ? cursos[0].nombre.replace(/\s*\([^)]*\)/g, '') : `${cursos.length} cursos${periodo ? ` ${periodo}` : ''}`}`.replace(/[\\/:*?"<>|]/g, '').slice(0, 70).trim() + '.xlsx';
