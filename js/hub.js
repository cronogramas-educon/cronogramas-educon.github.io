// Sitio base de administración: lee cursos.json (junto a esta página) y el data.json de cada curso.
import { esc, rangos, ic, norm, contar, aviso } from './ui.js';
import { addDias, ahora, estadoClase, fechaLarga, fechaLargaAnio, haceCuanto, cambioVigente, cap, hoyISO, mesAnio } from './utils-fecha.js';
import { horario } from './ui.js';
import { CLASES_ENCUESTA, clasesDelDia, mensajeWhatsapp, mensajeEncuesta, faseEncuesta, sinGuardar, salud, agenda, choques, porCurso, csv, cambiosPorAvisar, mensajeCambios } from './hub-analisis.js';
import { resumenAsistencia, bandeja, htmlBandeja, htmlAsistenciaCurso, cierre, htmlCierre, htmlResultadosCierre, filasCierre, TITULOS_CIERRE } from './hub-asistencia.js';
import { buscar, htmlResultados } from './hub-buscador.js';
import { reporteXlsx, nombreExcel } from './reporte-xlsx.js';
import { construirInforme, resumenInforme, nombreArchivoInforme } from './hub-informe.js';
import { fila, indicadores, htmlIndicadores, htmlMatriz, guardadoTxt } from './hub-panorama.js';

const $ = (id) => document.getElementById(id);
const CFG = { diasAvisoCambio: 14 };
const BASE = new URL('../../', location.href); // raíz del sitio

const traer = async (ruta) => {
  try { const r = await fetch(`${ruta}?m=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; }
};
const urlCurso = (c) => new URL(`${c.ruta}/`, BASE).href;

function analizar(c, d, error) {
  const t = ahora();
  const r = { c, d: d || null, error: error || null, fallo: !!c.tieneDatos && !d, estado: 'sin-datos', proxima: null, hechas: 0, falta: { prof: [], pat: [], link: [] }, cambios: [] };
  if (!d) return r;
  const cs = d.clases;
  r.hechas = cs.filter((x) => estadoClase(x, t) === 'pasada').length;
  r.proxima = cs.find((x) => estadoClase(x, t) !== 'pasada') ?? null;
  r.estado = r.hechas === cs.length ? 'terminado' : (r.hechas || estadoClase(cs[0], t) !== 'futura') ? 'en-curso' : 'por-empezar';
  // lo que ya pasó no se puede confirmar: solo se listan pendientes de clases futuras o en curso
  for (const x of cs) {
    if (estadoClase(x, t) === 'pasada') continue;
    if (!x.profesores.length) r.falta.prof.push(x.id);
    if (!x.asistentePat) r.falta.pat.push(x.id);
    if (!x.linkTeams) r.falta.link.push(x.id);
  }
  r.cambios = cs.filter((x) => cambioVigente(x, CFG, t)).map((x) => ({ ...x, curso: c }));
  return r;
}

const ETIQ = { 'por-empezar': 'Por empezar', 'en-curso': 'En curso', terminado: 'Terminado', 'sin-datos': 'Sin datos' };
const pendientesTxt = (r) => [
  r.falta.prof.length ? `Docente: ${rangos(r.falta.prof)}` : '',
  r.falta.pat.length ? `Asistente PAT: ${rangos(r.falta.pat)}` : '',
  r.falta.link.length ? `Enlace de Teams: ${rangos(r.falta.link)}` : '',
].filter(Boolean);

const etiquetaPeriodo = (c) => (c.periodo ? `Periodo ${c.periodo}${c.cohorte ? `, ${c.cohorte}` : ''}` : c.tipo);

let formBienvenida = '', preguntasBienv = {}, encuestaUrl = '';
const cacheBienvenida = new Map();
/** Vista previa del mensaje de bienvenida y botón que abre el formulario de envío con el curso ya elegido. */
function bienvenidaHtml(c, pat) {
  if (!c.bienvenida) return `<p class="teams-av">${ic('warning')}Sin equipo de Teams o sin cronograma: aún no se puede enviar la bienvenida</p>`;
  const q = (id, v) => (id && v ? `&${id}=${encodeURIComponent(`"${v}"`)}` : '');
  const url = formBienvenida ? `${formBienvenida}${encodeURIComponent(`"${c.id}"`)}${q(preguntasBienv.pat, pat)}` : '';
  return `<details class="curso-asis curso-bienv" data-bienv-curso="${esc(c.id)}"><summary><span class="ca-texto"><strong>Mensaje de bienvenida</strong><small>${c.bienvenidaEnviada ? 'Ya enviado al equipo de Teams' : 'Para el equipo de Teams de este curso'}</small></span><span class="asis-abrir" aria-hidden="true"></span></summary>
    <div class="asis-detalle"><div class="bienv-cuerpo">${cacheBienvenida.get(c.id) ?? '<p class="nota">Cargando el mensaje…</p>'}</div>
    <p class="bienv-aviso">Se publica en el canal General del equipo de este curso. Al pulsar el botón se abre un formulario donde escribes el nombre de la gestora logística y del estudiante PAT (el PAT viene escrito si ya está en el Excel) y, si quieres, una nota adicional para ese curso. Revisa el mensaje antes de enviarlo y no lo envíes dos veces.</p>
    ${c.bienvenidaEnviada ? `<p class="bienv-enviada">${ic('check')}Ya se envió el ${esc(fechaLargaAnio(c.bienvenidaEnviada.slice(0, 10)))}. El sistema no publica una segunda vez; si de verdad hay que repetirla, avisa a quien administra el sistema.</p>`
      : url ? `<a class="btn rojo" href="${esc(url)}" target="_blank" rel="noopener">Enviar al grupo de Teams${ic('arrow-up-right')}</a>` : aviso('falta', 'Falta configurar el formulario de envío.')}</div></details>`;
}

/** Frase de la meta de respuestas de la encuesta (90 % de los estudiantes). */
const metaTxt = (f) => (f.meta ? `Meta: que responda el 90 % de los estudiantes, ${f.meta} de ${f.n}.` : 'Meta: que responda el 90 % de los estudiantes.');

/** Lista de cierre de un curso que termina en 7 días o ya terminó: lo que se comprueba solo y lo que marca el equipo (se guarda en este navegador). */
const LLAVE_CIERRE = 'cierre-curso';
const leerCierre = () => { try { return JSON.parse(localStorage.getItem(LLAVE_CIERRE) || '{}'); } catch { return {}; } };
const guardarCierre = (o) => { try { localStorage.setItem(LLAVE_CIERRE, JSON.stringify(o)); } catch { /* sin almacenamiento: la marca dura mientras la página esté abierta */ } };
let marcasCierre = leerCierre();
/** En Vercel los pasos marcados se comparten por /api/cierres; en otros sitios (o sin conexión) quedan solo en este navegador. */
const apiCierres = document.querySelector('meta[name="cierres-api"]')?.content, codigoHub = location.pathname.match(/\/g\/([^/]+)\//)?.[1];
let cierresEnNube = false;
async function marcasNube() {
  if (!apiCierres || !codigoHub) return;
  try {
    const r = await fetch(`${apiCierres}?h=${encodeURIComponent(codigoHub)}`, { cache: 'no-store' });
    if (!r.ok) return;
    marcasCierre = await r.json(); guardarCierre(marcasCierre); cierresEnNube = true;
  } catch { /* sin conexión: se siguen usando las marcas de este navegador */ }
}
async function enviarMarca(curso, paso, valor) {
  if (!cierresEnNube) return;
  try { await fetch(`${apiCierres}?h=${encodeURIComponent(codigoHub)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ curso, paso, valor }) }); } catch { /* queda guardado aquí; se reintenta al marcar de nuevo */ }
}
function listaCierre(r) {
  const d = r.d;
  if (!d?.clases.length) return '';
  const fin = d.clases.at(-1).fecha, falta = (Date.parse(`${fin}T12:00:00Z`) - Date.parse(`${hoyISO(ahora())}T12:00:00Z`)) / 864e5;
  const fe = faseEncuesta(r);
  if (!(r.estado === 'terminado' || falta <= 7 || fe.toca)) return '';
  const k = r.asis && cierre(r), hechas = r.hechas === d.clases.length;
  const auto = [
    [hechas, `Clases realizadas: ${r.hechas} de ${d.clases.length}${hechas ? '' : `. La última es el ${fechaLarga(fin)}`}`],
    [!!k?.definitivo, !r.asis ? 'Asistencia: este curso no tiene Excel de asistencia publicado' : k ? (k.definitivo ? 'Asistencia final completa' : 'Asistencia provisional: faltan clases o casillas por marcar') : 'Asistencia: se cierra cuando se dicta la última clase']];
  const manual = [['cert', `Certificados enviados${k ? ` (${k.aprueban.length} ${k.aprueban.length === 1 ? 'aprueba' : 'aprueban'})` : ''}`], ['enc', `Encuesta de satisfacción enviada. ${metaTxt(fe)}`], ['horas', 'Horas de los docentes revisadas en Reportes'], ['informe', 'Informe de gestión entregado']];
  const mias = marcasCierre[r.c.id] ?? {};
  const hechos = auto.filter(([ok]) => ok).length + manual.filter(([id]) => mias[id]).length, total = auto.length + manual.length;
  const url = r.c.encuesta || encuestaUrl;
  const msj = url ? mensajeEncuesta(r.c) : '';
  return `<details class="curso-asis curso-cierre" data-cierre-lista="${esc(r.c.id)}"><summary><span class="ca-texto"><strong>Cierre del curso</strong><small>${hechos} de ${total} pasos listos</small></span><span class="asis-abrir" aria-hidden="true"></span></summary>
    <div class="asis-detalle"><div class="lista-cierre">${auto.map(([ok, t]) => `<p class="paso ${ok ? 'ok' : 'pend'}">${ok ? ic('check') : ic('warning')}<span>${esc(t)}</span></p>`).join('')}
    ${manual.map(([id, t]) => `<p class="paso"><label><input type="checkbox" data-cierre-marca="${esc(r.c.id)}|${id}"${mias[id] ? ' checked' : ''}><span>${esc(t)}</span></label></p>`).join('')}</div>
    ${botonesInforme(r)}
    ${msj ? `<p class="acciones-registro"><button class="btn" type="button" data-copiar="${esc(msj)}">${ic('link-simple')}<span>Copiar mensaje de la encuesta</span></button></p>` : '<p class="nota">Cuando se configure el enlace de la encuesta, aquí aparece el mensaje listo para copiar.</p>'}
    <p class="nota">Los pasos marcados por el equipo se guardan solo en este navegador.</p></div></details>`;
}

/** Aviso en la tarjeta del curso desde las últimas 5 clases: toca enviar la encuesta de satisfacción. */
function encTarjeta(r) {
  const f = faseEncuesta(r);
  if (!f.toca || r.estado === 'terminado') return '';
  return aviso('accion', `${f.restan === 1 ? 'Queda 1 clase' : `Quedan ${f.restan} clases`}: envía la encuesta de satisfacción al grupo. ${esc(metaTxt(f))}`, { cls: 'meta-encuesta' });
}

function tarjeta(r) {
  const { c, d, error } = r;
  const prox = r.proxima
    ? `<p class="prox"><span>Próxima</span><strong>${esc(cap(r.proxima.clase.toLowerCase()))}</strong>, ${esc(fechaLarga(r.proxima.fecha))}, ${esc(horario(r.proxima))}<br>${r.proxima.profesores.length ? esc(r.proxima.profesores.join(' y ')) : '<em class="pendiente">Docente por confirmar</em>'}</p>`
    : d ? '<p class="prox"><span>Estado</span>Todas las clases ya se realizaron.</p>'
    : r.fallo ? `<p class="prox"><span>Estado</span>${ic('warning')} No se pudieron cargar los datos de este curso. Prueba con «Actualizar ahora».</p>`
    : '<p class="prox"><span>Estado</span>Aún no hay datos publicados. Se publican al guardar el Excel.</p>';
  const url = urlCurso(c);
  const pt = pendientesTxt(r);
  const sa = salud(r, ahora()), sg = sinGuardar(r, ahora());
  return `<article class="curso papel" data-curso="${esc(c.id)}">
    <p class="semaforo ${sa.nivel}" title="${esc(sa.motivo)}"><i aria-hidden="true"></i>${esc(sa.texto)}<small>${esc(sa.motivo)}</small></p>
    <header><span class="sello ${r.estado === 'en-curso' ? 'hoy' : r.estado === 'terminado' ? 'pasada' : 'proxima'}">${ETIQ[r.estado]}</span><p class="tipo">${esc(etiquetaPeriodo(c))}</p></header>
    <h3>${esc(c.programaCorto)}</h3>
    ${error ? aviso('urgente', `El último guardado del Excel no se pudo leer y se conserva la versión anterior: ${esc(error.mensaje)}`) : ''}
    ${prox}
    ${d ? `<div class="barra" role="img" aria-label="${r.hechas} de ${d.clases.length} clases realizadas"><i style="width:${Math.round(100 * r.hechas / d.clases.length)}%"></i></div>
    <p class="meta">${r.hechas} de ${d.clases.length} clases realizadas. ${esc(guardadoTxt(d))}.</p>${encTarjeta(r)}${informeTarjeta(r)}${sg ? aviso('revisar', `Desde el último guardado del Excel ya se ${sg.desde === 1 ? 'dictó 1 clase' : `dictaron ${sg.desde} clases`}. Revisa que asistencia, docentes y enlaces estén al día.`, { cls: 'meta-viejo' }) : ''}` : ''}
    <div class="acciones-curso">
      <a class="btn rojo" href="${esc(url)}" target="_blank" rel="noopener">Abrir sitio${ic('arrow-up-right')}</a>
      <button class="btn" type="button" data-copiar="${esc(url)}">${ic('link-simple')}<span>Copiar enlace</span></button>
    </div>
    <details class="curso-mas" data-mas-curso="${esc(c.id)}"><summary><span class="ca-texto"><strong>Ver el detalle</strong><small>Asistencia, bienvenida, cierre, datos por confirmar y enlaces</small></span><span class="asis-abrir" aria-hidden="true"></span></summary>
      <div class="mas-cuerpo">
        ${htmlAsistenciaCurso(r)}
        ${bienvenidaHtml(c, d?.asistentesPat?.join(' y '))}
        ${listaCierre(r)}
        <div class="falta ${pt.length ? '' : 'ok'}">${pt.length ? `${ic('warning')}<span>Datos por confirmar en las clases que faltan:</span><ul>${pt.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : `${ic('check')}<span>Nada por confirmar</span>`}</div>
        <div class="acciones-curso">
          <a class="btn" href="${esc(c.carpetaSharePoint)}" target="_blank" rel="noopener">${ic('folder-open')}Carpeta en SharePoint</a>
          ${c.urlPaginaOficial ? `<a class="btn" href="${esc(c.urlPaginaOficial)}" target="_blank" rel="noopener">Página oficial${ic('arrow-up-right')}</a>` : ''}
        </div>
      </div></details>
  </article>`;
}

/** Un mensaje por curso con todos sus cambios sin avisar. Se confirma a mano: copiar, pegar en el grupo y marcar como enviado (se comparte con el equipo). */
const claveAvisados = (id) => marcasCierre[id]?.avisados ?? [];
function avisosCambios(rs) {
  const t = ahora(), pend = rs.map((r) => ({ r, items: cambiosPorAvisar(r, t, claveAvisados(r.c.id)) })).filter((x) => x.items.length);
  const n = pend.length;
  $('ins-cambios').hidden = !n;
  $('ins-cambios').innerHTML = n ? `${n}<span class="solo-lectores"> ${n === 1 ? 'aviso por enviar' : 'avisos por enviar'}</span>` : '';
  $('avisos-cambios').innerHTML = n ? pend.map(({ r, items }, i) => `<article class="msj-clase aviso-cambio" data-aviso="${esc(r.c.id)}">
      <h3>${esc(r.c.programaCorto)}<small>${items.length} ${items.length === 1 ? 'cambio sin avisar' : 'cambios sin avisar'}</small></h3>
      <pre class="msj-texto" id="avc-${i}">${esc(mensajeCambios(r.c, items, urlCurso(r.c)))}</pre>
      <p class="acciones-registro"><button class="btn" type="button" data-copiar-msj="avc-${i}">${ic('link-simple')}<span>Copiar mensaje</span></button>
        <button class="btn rojo" type="button" data-aviso-ok="${esc(r.c.id)}" data-claves="${esc(items.map((x) => x.key).join(','))}"><span>Ya lo envié al grupo</span></button>
        <button class="btn" type="button" data-aviso-ok="${esc(r.c.id)}" data-claves="${esc(items.map((x) => x.key).join(','))}" data-sin-enviar="1"><span>No hace falta avisar</span></button></p>
      <p class="nota">Pega el mensaje en el grupo del curso y luego pulsa «Ya lo envié». Pide una segunda confirmación y avisa a todo el equipo para que nadie lo repita.</p></article>`).join('')
    : `<p class="vacio-ok">${ic('check')}<span><strong>Nada por avisar.</strong> Todos los cambios de fecha y cancelaciones ya se comunicaron a sus grupos.</span></p>`;
}
const confirmarAviso = (b) => {
  if (b.dataset.armado) {
    const id = b.dataset.avisoOk, claves = b.dataset.claves.split(',');
    marcasCierre[id] = { ...marcasCierre[id], avisados: [...new Set([...claveAvisados(id), ...claves])] };
    guardarCierre(marcasCierre);
    enviarMarca(id, 'avisados', marcasCierre[id].avisados);
    avisosCambios(activosVivos);
    return;
  }
  b.dataset.armado = '1';
  const t = b.querySelector('span'); b.dataset.antes = t.textContent;
  t.textContent = b.dataset.sinEnviar ? 'Confirmar: no se avisa' : 'Confirmar: ya lo envié';
  setTimeout(() => { if (b.isConnected && b.dataset.armado) { delete b.dataset.armado; t.textContent = b.dataset.antes; } }, 7000);
};

function listaCambios(rs) {
  const cs = rs.flatMap((r) => r.cambios);
  $('lista-cambios').innerHTML = cs.length
    ? `<ul class="cambios">${cs.map((x) => `<li>${ic('warning')}<span><strong>${esc(x.curso.programaCorto)}</strong>: ${esc(cap(x.clase.toLowerCase()))} pasó del ${esc(fechaLarga(x.cambio.fechaAnterior))} al ${esc(fechaLarga(x.fecha))}. <small>Detectado ${esc(haceCuanto(x.cambio.detectadoEn))}.</small></span></li>`).join('')}</ul>`
    : '<p class="nota">No hay cambios de fecha vigentes en ningún curso.</p>';
}

function resumen(rs, archivados) {
  const en = rs.filter((r) => r.estado === 'en-curso').length, por = rs.filter((r) => r.estado === 'por-empezar').length, sin = rs.filter((r) => r.estado === 'sin-datos').length;
  const errores = rs.filter((r) => r.error).length;
  $('resumen').innerHTML = `<strong>${rs.length} ${rs.length === 1 ? 'curso activo' : 'cursos activos'}.</strong> ${en} en curso, ${por} por empezar${sin ? `, ${sin} sin cronograma` : ''}.${archivados ? ` ${archivados} en el archivo.` : ''}${errores ? ` <span class="mal">${errores} con error al leer el Excel.</span>` : ''}`;
}

/** Archivo: cursos terminados. Cada uno tiene 6 pasos de cierre; los pendientes salen primero y el siguiente paso se ve sin abrir nada. */
const DIAS_INFORME = 3;  // el aviso del informe de gestión aparece desde 3 días antes de que termine el curso
const PASOS_ARC = [['clases', 'Clases'], ['asist', 'Asistencia'], ['cert', 'Certificados'], ['enc', 'Encuesta'], ['horas', 'Horas docentes'], ['informe', 'Informe de gestión']];
const SIGUIENTE_ARC = { clases: 'terminar de dictar las clases', asist: 'completar la asistencia en el Excel', cert: 'enviar los certificados', enc: 'enviar la encuesta de satisfacción', horas: 'revisar las horas de los docentes', informe: 'preparar el informe de gestión' };
let ultimosArchivo = [], todosRs = [], filtroArc = 'todos';
function estadoCierre(r) {
  const k = r.asis && cierre(r), mias = marcasCierre[r.c.id] ?? {};
  const ok = { clases: r.hechas === r.d.clases.length, asist: !!k?.definitivo, cert: !!mias.cert, enc: !!mias.enc, horas: !!mias.horas, informe: !!mias.informe };
  const siguiente = PASOS_ARC.find(([id]) => !ok[id])?.[0] ?? '';
  const hechos = PASOS_ARC.filter(([id]) => ok[id]).length;
  return { ok, k, fe: faseEncuesta(r), siguiente, hechos, cerrado: hechos === PASOS_ARC.length };
}
const hace = (iso) => {
  const n = Math.round((Date.parse(`${hoyISO(ahora())}T12:00:00Z`) - Date.parse(`${iso}T12:00:00Z`)) / 864e5);
  return n <= 0 ? 'hoy' : n === 1 ? 'ayer' : `hace ${n} días`;
};
/** Paso del informe de gestión: qué viene ya escrito, qué falta, y los botones para descargarlo prellenado y la guía. */
const botonesInforme = (r) => `<div class="informe-acc"><p class="acciones-registro"><button class="btn rojo" type="button" data-informe="${esc(r.c.id)}">${ic('arrow-up-right')}<span>Descargar informe prellenado</span></button> <a class="btn" href="informe/Guia_para_diligenciar_el_informe.docx" download><span>Guía para diligenciarlo</span></a></p><p class="nota informe-estado" data-informe-estado role="status"></p></div>`;
const diasParaFin = (r) => (Date.parse(`${r.d.clases.at(-1).fecha}T12:00:00Z`) - Date.parse(`${hoyISO(ahora())}T12:00:00Z`)) / 864e5;
/** Aviso en la tarjeta del curso desde 3 días antes de que termine: toca preparar el informe de gestión. Después del cierre lo sigue mostrando el Archivo. */
function informeTarjeta(r) {
  if (!r.d?.clases.length || r.estado === 'terminado' || r.estado === 'por-empezar' || r.estado === 'sin-datos' || marcasCierre[r.c.id]?.informe) return '';
  const n = diasParaFin(r);
  if (n > DIAS_INFORME) return '';
  const cuando = n <= 0 ? 'Hoy es la última clase' : n === 1 ? 'Falta 1 día para que termine' : `Faltan ${n} días para que termine`;
  return aviso('accion', `${cuando}: prepara el informe de gestión. Descárgalo prellenado y completa lo resaltado en amarillo.${botonesInforme(r)}`, { tag: 'div', cls: 'meta-informe' });
}
function htmlInforme(r) {
  const { lleva, falta, definitivo } = resumenInforme(r);
  return `<p>Descarga el informe con lo que el sitio ya sabe de este curso. Lo que debes completar queda <mark>resaltado en amarillo</mark>.</p>
    ${definitivo ? '' : `<p class="nota">La asistencia todavía no es definitiva, así que las cifras de participantes pueden cambiar. Vuelve a descargarlo cuando esté completa.</p>`}
    <div class="informe-listas"><div><h6>Ya viene escrito</h6><ul>${lleva.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div><div><h6>Te toca completar</h6><ul>${falta.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div></div>
    ${botonesInforme(r)}`;
}
function pasosArchivo(r, e, i) {
  const { d } = r, fin = d.clases.at(-1)?.fecha ?? d.meta.fin, k = e.k, url = r.c.encuesta || encuestaUrl;
  const marca = (id, titulo) => `<label class="arc-marca"><input type="checkbox" data-cierre-marca="${esc(r.c.id)}|${id}"${e.ok[id] ? ' checked' : ''}><strong>${esc(titulo)}</strong></label>`;
  const auto = (id, titulo) => `<span class="arc-marca auto">${ic(e.ok[id] ? 'check-circle' : 'warning')}<strong>${esc(titulo)}</strong></span>`;
  const paso = (id, cab, cuerpo) => `<li class="arc-paso${e.ok[id] ? ' ok' : ''}${e.siguiente === id ? ' sig' : ''}">${cab}<div class="arc-cuerpo">${cuerpo}</div></li>`;
  const faltan = d.clases.length - r.hechas;
  return `<ol class="arc-lista">
    ${paso('clases', auto('clases', 'Clases dictadas'), `<p>${e.ok.clases ? `Se dictaron las ${d.clases.length} clases. La última fue el ${esc(fechaLarga(fin))}.` : `Faltan ${faltan} ${faltan === 1 ? 'clase' : 'clases'} por dictar.`}</p>`)}
    ${paso('asist', auto('asist', 'Asistencia final'), `<p>${!r.asis ? 'Este curso no tiene Excel de asistencia publicado.' : e.ok.asist ? 'La asistencia final está completa: todas las clases y casillas están marcadas.' : 'Faltan clases o casillas por marcar en el Excel de asistencia. El resultado se actualiza solo al completarlas.'}</p>`)}
    ${paso('cert', marca('cert', 'Certificados enviados'), k ? `<p>Aprueban ${k.aprueban.length}, no aprueban ${k.noAprueban.length}${k.porDefinir.length ? `, por definir ${k.porDefinir.length}` : ''}. Descarga la lista, certifica y marca el paso.</p><p><button class="btn" type="button" data-cierre="${esc(r.c.id)}">${ic('arrow-up-right')}<span>Descargar lista para certificación</span></button></p>` : '<p>Sin la lista de asistencia no hay lista para certificar.</p>')}
    ${paso('enc', marca('enc', 'Encuesta de satisfacción enviada'), `<p>${esc(metaTxt(e.fe))} Pega el mensaje en el grupo de WhatsApp y añade al final el enlace de la encuesta.</p>
      <pre class="msj-texto" id="arc-msj-${i}">${esc(mensajeEncuesta(r.c))}</pre>
      <p class="acciones-registro"><button class="btn rojo" type="button" data-copiar-msj="arc-msj-${i}">${ic('link-simple')}<span>Copiar mensaje</span></button>${url ? ` <a class="btn" href="${esc(url)}" target="_blank" rel="noopener noreferrer"><span>Abrir encuesta</span>${ic('arrow-up-right')}</a>` : ''}</p>
      ${url ? '' : '<p class="nota">Este curso no tiene enlace de encuesta. Pégalo en la columna «Encuesta de satisfacción» del Registro de cursos.</p>'}`)}
    ${paso('horas', marca('horas', 'Horas de los docentes revisadas'), '<p>Revisa las horas de cada docente en Reportes y descarga el reporte.</p><p><a class="btn" href="#reportes"><span>Ir a Reportes</span></a></p>')}
    ${paso('informe', marca('informe', 'Informe de gestión entregado'), htmlInforme(r))}
  </ol>`;
}
function tarjetaArchivo(r, i, abiertos) {
  const e = estadoCierre(r), url = urlCurso(r.c), fin = r.d.meta.fin;
  const chip = e.cerrado ? '<span class="arc-chip ok">Cierre completo</span>' : `<span class="arc-chip pend">${e.hechos} de ${PASOS_ARC.length} pasos</span>`;
  return `<article class="arc ${e.cerrado ? 'cerrado' : ''}" data-arc="${esc(r.c.id)}">
    <header><div><h4>${esc(r.c.programaCorto)}</h4><p class="arc-meta">${esc(r.c.tipo)}${r.c.cohorte ? `, ${esc(r.c.cohorte)}` : ''}. Terminó el ${esc(fechaLargaAnio(fin))} (${hace(fin)}).</p></div>${chip}</header>
    <ol class="arc-pasos" aria-label="Pasos del cierre">${PASOS_ARC.map(([id, t]) => `<li class="${e.ok[id] ? 'ok' : id === e.siguiente ? 'sig' : ''}">${e.ok[id] ? ic('check') : ''}<span>${t}</span><span class="solo-lectores">${e.ok[id] ? ', hecho' : ', pendiente'}</span></li>`).join('')}</ol>
    <p class="arc-sig">${e.cerrado ? `${ic('check-circle')}<span>Todo listo. Este curso quedó cerrado.</span>` : `${ic('arrow-up-right')}<span><b>Siguiente paso</b> ${esc(SIGUIENTE_ARC[e.siguiente])}.</span>`}</p>
    <div class="arc-acciones"><a class="btn" href="${esc(url)}" target="_blank" rel="noopener">Abrir página${ic('arrow-up-right')}</a><button class="btn" type="button" data-copiar="${esc(url)}">${ic('link-simple')}<span>Copiar enlace</span></button></div>
    <details class="arc-detalle"${abiertos.has(r.c.id) ? ' open' : ''}><summary><span>Ver el cierre paso a paso</span><span class="asis-abrir" aria-hidden="true"></span></summary>
      <h5>Pasos</h5>${pasosArchivo(r, e, i)}
      ${e.k ? `<h5>Resultado de asistencia</h5>${htmlResultadosCierre(r)}` : ''}
      <p class="nota">${cierresEnNube ? 'Los pasos que marcas se comparten con todo el equipo.' : 'Los pasos que marcas a mano se guardan solo en este navegador.'}</p></details></article>`;
}
function archivo(rs) {
  ultimosArchivo = rs;
  $('archivo').hidden = $('nav-archivo').hidden = !rs.length;
  const abiertos = new Set([...document.querySelectorAll('#archivo-lista details.arc-detalle[open]')].map((d) => d.closest('[data-arc]').dataset.arc));
  const estados = new Map(rs.map((r) => [r, estadoCierre(r)]));
  const pend = rs.filter((r) => !estados.get(r).cerrado).length, cerr = rs.length - pend;
  const filtros = [['todos', `Todos (${rs.length})`], ['pend', `Pendientes (${pend})`], ['cerr', `Cerrados (${cerr})`]];
  const vistos = rs.filter((r) => filtroArc === 'todos' || (filtroArc === 'pend') === !estados.get(r).cerrado);
  const por = Map.groupBy(vistos, (r) => r.c.periodo || 'Sin periodo');
  let n = 0;
  $('archivo-lista').innerHTML = `<p class="arc-resumen">${pend ? `<strong>${pend} ${pend === 1 ? 'curso tiene' : 'cursos tienen'} el cierre pendiente.</strong> ${cerr ? `${cerr} ya ${cerr === 1 ? 'está cerrado' : 'están cerrados'}.` : ''}` : '<strong>Todos los cursos terminados están cerrados.</strong>'}</p>
    <div class="arc-filtro" role="group" aria-label="Mostrar cursos">${filtros.map(([id, t]) => `<button type="button" data-arc-filtro="${id}" aria-pressed="${filtroArc === id}">${t}</button>`).join('')}</div>
    ${vistos.length ? '' : '<p class="nota">No hay cursos en esta vista.</p>'}
    ${[...por].sort((a, b) => b[0].localeCompare(a[0])).map(([periodo, lista]) => `<div class="arc-grupo"><h3>Periodo ${esc(periodo)}</h3>${lista.sort((a, b) => estados.get(a).cerrado - estados.get(b).cerrado || a.d.meta.fin.localeCompare(b.d.meta.fin)).map((r) => tarjetaArchivo(r, n++, abiertos)).join('')}</div>`).join('')}`;
}

/** Cómo agregar o cambiar cursos, estado del Excel de registro y carpetas que llegaron sin estar registradas. */
function registro(meta) {
  const r = meta.registro ?? {};
  const avisos = [...(r.error ? [`El último guardado del registro no se pudo leer y se conserva el anterior: ${r.error}`] : []), ...(r.avisos ?? [])];
  $('registro-estado').innerHTML = `${avisos.length ? `<ul class="alertas">${avisos.map((a) => `${aviso('falta', esc(a), { tag: 'li' })}`).join('')}</ul>` : ''}
    ${(meta.sinRegistrar ?? []).length ? `<div class="sin-registrar"><h3>Carpetas con Excel que no están en el registro</h3><p class="nota">Esos Excel se guardaron pero no se publica nada de ellos hasta que agregues el curso al Excel de registro.</p><ul>${meta.sinRegistrar.map((x) => `<li><span>${esc(x.carpeta)}</span><a href="${esc(x.enlace)}" target="_blank" rel="noopener">Abrir carpeta</a></li>`).join('')}</ul></div>` : ''}`;
  $('registro-formulario').hidden = !meta.formularioRegistro;
  if (meta.formularioRegistro) $('registro-formulario').href = meta.formularioRegistro;
  $('registro-abrir').hidden = !r.enlace;
  if (r.enlace) $('registro-abrir').href = r.enlace;
  $('registro-pie').textContent = r.actualizado ? `Registro leído ${haceCuanto(r.actualizado)}.` : '';
}

const hora = (c) => horario(c);
const filaClase = (x) => `<strong>${esc(x.curso.programaCorto)}</strong>, ${esc(cap(x.c.clase.toLowerCase()))}`;

const FALTA_TXT = { Docente: 'Sin docente', 'Asistente PAT': 'Sin asistente', 'Enlace de Teams': 'Sin enlace de Teams' };

/** Lo que hay que resolver ya: clases de los próximos 14 días a las que les falta algo y choques de horario, de todos los cursos juntos. */
/** Una sola lista de lo que hay que completar: por curso, qué falta (docente, asistente o enlace), en qué clases y cuándo es la más cercana. Lo de los próximos 14 días va primero y marcado como urgente. */
function seccionUrgente(rs) {
  const t = ahora(), ch = choques(rs, t), hoy = hoyISO(t), manana = addDias(hoy, 1), tope = addDias(hoy, 14);
  const filas = rs.map((r) => {
    if (!r.d) return { r, sinDatos: true, fecha: '9999' };
    const ids = new Set([...r.falta.prof, ...r.falta.pat, ...r.falta.link]);
    if (!ids.size) return null;
    const fecha = r.d.clases.filter((c) => ids.has(c.id)).map((c) => c.fecha).sort()[0];
    return { r, fecha, urgente: fecha <= tope, faltas: [['Sin docente', r.falta.prof], ['Sin asistente', r.falta.pat], ['Sin enlace de Teams', r.falta.link]].filter(([, a]) => a.length) };
  }).filter(Boolean).sort((p, q) => p.fecha.localeCompare(q.fecha));
  const urg = filas.filter((x) => x.urgente).length, n = urg + ch.length;
  $('ins-urgente').hidden = !n;
  $('ins-urgente').innerHTML = n ? `${n}<span class="solo-lectores"> ${n === 1 ? 'asunto urgente' : 'asuntos urgentes'}</span>` : '';
  const cuando = (f) => (f <= hoy ? 'Hoy' : f === manana ? 'Mañana' : cap(fechaLarga(f)));
  const fila = (x) => `<li class="pc-fila${x.urgente ? ' urgente' : ''}">
    <div class="pc-curso"><strong>${esc(x.r.c.programaCorto)}</strong>${x.sinDatos ? '<small>Aún no hay datos publicados</small>' : `<small>${x.urgente ? '<em class="cuando">Urgente</em> ' : ''}Primera clase sin completar: <b>${esc(cuando(x.fecha))}</b></small>`}</div>
    <div class="urg-faltas">${x.sinDatos ? '' : x.faltas.map(([t2, ids]) => `<span class="falta-chip">${ic('warning')}${t2}, clases ${esc(rangos(ids))}</span>`).join('')}</div>
    <a class="urg-enlace" href="${esc(x.r.c.carpetaSharePoint)}" target="_blank" rel="noopener">${ic('folder-open')}Abrir Excel en SharePoint</a></li>`;
  const choque = (k) => aviso('urgente', `<strong>${esc(k.rol)} ${esc(k.nombre)}</strong> tiene dos clases a la vez el ${esc(fechaLarga(k.a.c.fecha))}: ${esc(k.a.curso.programaCorto)} (${esc(hora(k.a.c))}) y ${esc(k.b.curso.programaCorto)} (${esc(hora(k.b.c))}).`, { tag: 'li' });
  const avisoChoques = ch.length
    ? `<div class="urg-choques"><h3 class="sub-rep">Choques de horario <span class="cuenta">${ch.length}</span></h3><ul class="alertas">${ch.slice(0, 3).map(choque).join('')}</ul>${ch.length > 3 ? `<details class="mas"><summary>Ver los ${ch.length - 3} restantes</summary><ul class="alertas">${ch.slice(3).map(choque).join('')}</ul></details>` : ''}</div>` : '';
  $('urgente-lista').innerHTML = filas.length || ch.length
    ? `<p class="resumen-sec">${filas.length ? `<strong>${filas.length}</strong> ${filas.length === 1 ? 'curso' : 'cursos'} con datos por completar${urg ? `, <strong>${urg}</strong> con clases en los próximos 14 días` : ''}` : 'Todos los cursos tienen sus datos'}${ch.length ? `. <strong>${ch.length}</strong> ${ch.length === 1 ? 'choque' : 'choques'} de horario` : ''}.</p>${filas.length ? `<ul class="pc-lista">${filas.map(fila).join('')}</ul>` : ''}${avisoChoques}`
    : `<p class="vacio-ok">${ic('check')}<span><strong>Todo en orden.</strong> Todas las clases por venir tienen docente, asistente y enlace, y no hay choques de horario.</span></p>`;
}

/** Mensaje de WhatsApp de cada clase de hoy o de mañana, con botón para copiarlo. */
function seccionMensajes(rs) {
  const cuando = $('msj-cuando').value, iso = addDias(hoyISO(ahora()), cuando === 'hoy' ? 0 : 1);
  const xs = clasesDelDia(rs, iso);
  $('msj-lista').innerHTML = xs.length ? xs.map((x, i) => {
    const m = mensajeWhatsapp(x, cuando);
    return `<article class="msj-clase"><h3>${esc(x.curso.programaCorto)}<small>${esc(cap(x.c.clase.toLowerCase()))}, ${esc(hora(x.c))}</small></h3>
      ${m.faltan.length ? aviso('falta', `Falta ${esc(m.faltan.join(' y '))} en el Excel. Puedes copiar el mensaje igual o corregirlo antes en SharePoint.`) : ''}
      <pre class="msj-texto" id="msj-${i}">${esc(m.texto)}</pre>
      <p class="acciones-registro"><button class="btn rojo" type="button" data-copiar-msj="msj-${i}">${ic('link-simple')}<span>Copiar mensaje</span></button></p></article>`;
  }).join('') : `<p class="nota">No hay clases programadas ${cuando === 'hoy' ? 'para hoy' : 'para mañana'}.</p>`;
}

/** Encuesta de satisfacción de cada curso en marcha o terminado: enlace y recordatorio de WhatsApp listo para pegar. */
function seccionEncuestas(rs) {
  const xs = rs.filter((r) => r.estado === 'en-curso' || r.estado === 'terminado').map((r) => ({ r, f: faseEncuesta(r) })).sort((a, b) => b.f.toca - a.f.toca);
  $('enc-lista').innerHTML = xs.length ? xs.map(({ r, f }, i) => {
    const url = r.c.encuesta || encuestaUrl;
    const estado = r.estado === 'terminado' ? 'Terminado: ya debe estar enviada' : f.toca ? `${f.restan === 1 ? 'Queda 1 clase' : `Quedan ${f.restan} clases`}: toca enviarla` : `Faltan ${f.restan} clases: se envía en las últimas ${CLASES_ENCUESTA}`;
    return `<article class="msj-clase"><h3>${esc(r.c.programaCorto)}<small>${esc(estado)}</small></h3>
      <p class="nota">${esc(metaTxt(f))}</p>
      <pre class="msj-texto" id="enc-${i}">${esc(mensajeEncuesta(r.c))}</pre>
      <p class="acciones-registro"><button class="btn rojo" type="button" data-copiar-msj="enc-${i}">${ic('link-simple')}<span>Copiar mensaje</span></button>${url ? ` <a class="btn" href="${esc(url)}" target="_blank" rel="noopener noreferrer"><span>Abrir encuesta</span>${ic('arrow-up-right')}</a>` : ''}</p>
      ${url ? '' : `<p class="nota">Este curso aún no tiene encuesta. Duplica la plantilla, ajusta los nombres y pega su enlace en el Registro de cursos.</p>`}</article>`;
  }).join('') : '<p class="nota">No hay cursos en marcha ni terminados.</p>';
}

/** Agenda de las próximas 4 semanas de todos los cursos, con los choques de docentes o asistentes arriba. */
function seccionAgenda(rs) {
  const t = ahora(), ag = agenda(rs, t);
  const dia = ([f, lista]) => `<div class="dia-agenda"><h3>${esc(cap(fechaLarga(f)))}</h3><ul>${lista.map((x) => `<li><span class="h">${esc(hora(x.c))}</span><span>${filaClase(x)}<small>${x.c.profesores.length ? esc(x.c.profesores.join(' y ')) : '<em class="pendiente">Docente por confirmar</em>'}</small></span></li>`).join('')}</ul></div>`;
  const tope = addDias(hoyISO(t), 7);
  const pronto = [...Map.groupBy(ag.filter((x) => x.c.fecha <= tope), (x) => x.c.fecha)], luego = [...Map.groupBy(ag.filter((x) => x.c.fecha > tope), (x) => x.c.fecha)];
  $('agenda-lista').innerHTML = (ag.length
    ? `${pronto.map(dia).join('') || '<p class="nota">No hay clases en los próximos 7 días.</p>'}${luego.length ? `<details class="mas"><summary>Ver las semanas siguientes (${luego.reduce((n, [, l]) => n + l.length, 0)} clases)</summary>${luego.map(dia).join('')}</details>` : ''}`
    : '<p class="nota">No hay clases programadas en las próximas 4 semanas.</p>');
}

/** Horas por curso y por docente para quien paga honorarios: una tarjeta por curso con su propio Excel. Se filtra por periodo y por curso. */
let periodoSel = '', cursoSel = '', ultimosRs = [], activosVivos = [], reporteActual = [];
function seccionReportes(rs) {
  const periodos = [...new Set(rs.map((r) => r.c.periodo).filter(Boolean))].sort().reverse();
  if (periodoSel && !periodos.includes(periodoSel)) periodoSel = '';
  $('rep-periodo').innerHTML = `<option value="">Todos los periodos</option>${periodos.map((p) => `<option value="${esc(p)}"${p === periodoSel ? ' selected' : ''}>Periodo ${esc(p)}</option>`).join('')}`;
  const delPeriodo = porCurso(rs.filter((r) => !periodoSel || r.c.periodo === periodoSel), ahora());
  if (cursoSel && !delPeriodo.some((c) => c.id === cursoSel)) cursoSel = '';
  $('rep-curso').innerHTML = `<option value="">Todos los cursos (${delPeriodo.length})</option>${delPeriodo.map((c) => `<option value="${esc(c.id)}"${c.id === cursoSel ? ' selected' : ''}>${esc(c.nombre)}</option>`).join('')}`;
  const cursos = delPeriodo.filter((c) => !cursoSel || c.id === cursoSel);
  reporteActual = cursos;
  const n1 = (e) => String(Math.round(e * 100) / 100).replace('.', ',');
  const cf = (v) => `<span class="cifra">${v}</span>`;
  const num = (i, d) => (i >= d ? ' class="num"' : '');
  const tabla = (cab, filas, clase = '', d = 99) => `<div class="tabla-envoltura"><table class="tabla-pend ${clase}"><thead><tr>${cab.map((h, i) => `<th${num(i, d)}>${esc(h)}</th>`).join('')}</tr></thead><tbody>${filas.map((f) => `<tr>${f.map((c, i) => (i ? `<td${num(i, d)}>${c}</td>` : `<th scope="row">${c}</th>`)).join('')}</tr>`).join('')}</tbody></table></div>`;
  const ETQ = { terminado: ['verde', 'Terminado: se paga completo'], 'en-curso': ['ambar', 'En curso: se paga lo dictado'], 'por-empezar': ['gris', 'Aún no empieza'] };
  const tarjeta = (c) => {
    const [clase, txt] = ETQ[c.estado] ?? ['gris', ''];
    const avisos = [c.sinDocente ? `${c.sinDocente} ${c.sinDocente === 1 ? 'clase no tiene' : 'clases no tienen'} docente escrito en el Excel` : '', c.estimadas ? `${c.estimadas} ${c.estimadas === 1 ? 'clase tiene' : 'clases tienen'} las horas calculadas con el horario` : ''].filter(Boolean);
    const docs = tabla(['Docente', 'Clases', 'Horas a pagar', 'Ya dictadas', 'Por dictar', 'No pagadas'], c.docentes.map((d) => [esc(d.k), cf(d.clases), cf(n1(d.horas)), cf(n1(d.hechas)), cf(n1(d.horas - d.hechas)), d.descontadas ? `<span class="rep-desc">${cf(n1(d.descontadas))}</span>` : '']), 'rep-docs', 1);
    const filas = c.docentes.flatMap((d) => d.filas.map((f) => ({ d: d.k, f }))).sort((a, b) => a.f.inicio.localeCompare(b.f.inicio) || a.d.localeCompare(b.d, 'es'));
    const detalle = tabla(['Clase', 'Fecha', 'Horario', 'Docente', 'Horas', 'Concepto'], filas.map(({ d, f }) => [esc(cap(f.clase.toLowerCase())), esc(fechaLarga(f.fecha)), esc(horario(f)), esc(d), `${n1(f.horas)}${f.estimada ? ' *' : ''}`, f.paga ? (f.concepto === 'Docente' ? (f.hecha ? 'Dictada' : 'Por dictar') : esc(f.concepto)) : '<span class="rep-desc">No asistió, no se paga</span>']), 'rep-detalle');
    return `<article class="rep-curso" data-id="${esc(c.id)}">
      <header><div><h3>${esc(c.nombre)}</h3><p class="nota">${c.periodo ? `Periodo ${esc(c.periodo)}. ` : ''}${c.hechas} de ${c.clases} clases dictadas</p></div><span class="sello-nivel ${clase}">${esc(txt)}</span></header>
      <dl class="rep-cifras"><div><dt>Horas a pagar</dt><dd>${cf(n1(c.horas))}</dd></div><div><dt>Ya dictadas</dt><dd>${cf(n1(c.dictadas))}</dd></div><div><dt>Por dictar</dt><dd>${cf(n1(c.horas - c.dictadas))}</dd></div>${c.descontadas ? `<div class="rep-aviso"><dt>No pagadas</dt><dd>${cf(n1(c.descontadas))}</dd></div>` : ''}</dl>
      ${c.docentes.length ? docs : '<p class="nota">Este curso aún no tiene docentes escritos en el Cuadro de horas del Excel.</p>'}
      ${avisos.length ? `<ul class="rep-avisos">${avisos.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}
      ${c.novedades.length ? `<div class="rep-novedades"><h4>Novedades de pago (${c.novedades.length})</h4><ul>${c.novedades.map((n) => `<li><strong>${esc(n.docente)}</strong>, ${esc(cap(n.clase.toLowerCase()))}${n.fecha ? `, ${esc(fechaLarga(n.fecha))}` : ''}. ${esc(n.que)}</li>`).join('')}</ul></div>` : ''}
      ${filas.length ? `<details class="mas rep-ver"><summary>Ver clase por clase (${filas.length})</summary>${detalle}${c.estimadas ? '<p class="nota">* Horas calculadas con el horario porque la casilla Horas del Excel está vacía.</p>' : ''}</details>` : ''}
      <footer class="acciones-registro"><button class="btn rojo" type="button" data-rep-xlsx="${esc(c.id)}">${ic('download-simple')}<span>Descargar Excel de este curso</span></button></footer>
    </article>`;
  };
  $('rep-lista').innerHTML = cursos.length ? cursos.map(tarjeta).join('') : '<p class="nota">Aún no hay cursos con cronograma publicado en este periodo.</p>';
  $('rep-sel').textContent = cursos.length ? `${cursos.length} ${cursos.length === 1 ? 'curso' : 'cursos'}${periodoSel ? ` del periodo ${periodoSel}` : ''}. Las tarjetas empiezan por los cursos ya terminados, que se pueden pagar completos.` : '';
  $('rep-xlsx').hidden = !cursos.length;
  $('rep-xlsx-txt').textContent = cursos.length === 1 ? 'Descargar Excel de este curso' : `Descargar Excel de los ${cursos.length} cursos`;
  const nov = cursos.reduce((s, c) => s + c.novedades.length, 0);
  $('cuenta-reportes').textContent = nov ? `${nov} ${nov === 1 ? 'novedad' : 'novedades'}` : '';
  $('rep-nota').textContent = 'Las horas salen de la columna Horas del Excel. Donde esa casilla está vacía se calculan con el horario del curso y se marcan con asterisco. Una clase con dos docentes cuenta completa para cada uno. Si en el Cuadro de horas una clase tiene «Docente que no asistió», esas horas no se le pagan a esa persona; si tiene «Reemplazo», se le pagan a quien la reemplazó. Una clase Cancelada no suma horas a nadie. El Excel trae el resumen por docente con fórmulas, el detalle clase por clase y las novedades.';
}
const descargar = (nombre, texto) => { const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([texto], { type: 'text/csv;charset=utf-8' })), download: nombre }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); };
function bajarExcel(cursos) {
  if (!cursos.length) return;
  const hoy = hoyISO(), [y, m, d] = hoy.split('-');
  const blob = reporteXlsx(cursos, { generado: `${d}/${m}/${y}`, filtro: [periodoSel ? `Periodo ${periodoSel}` : '', cursos.length === 1 ? '' : `${cursos.length} cursos`].filter(Boolean).join('. ') });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: nombreExcel(cursos, periodoSel) });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

async function bajarInforme(id, estadoEl) {
  const r = todosRs.find((x) => x.c.id === id);
  if (!r) return;
  const dec = (t) => { estadoEl.textContent = t; };
  dec('Preparando el informe…');
  try {
    const [plantilla, cambios] = await Promise.all([
      fetch('informe/Plantilla_Informe_de_gestion.docx').then((x) => { if (!x.ok) throw new Error('No se pudo abrir la plantilla del informe.'); return x.arrayBuffer(); }),
      r.c.tieneCambios ? fetch(`cambios/${id}.json`).then((x) => (x.ok ? x.json() : { cambios: [] })).catch(() => ({ cambios: [] })) : { cambios: [] },
    ]);
    const blob = await construirInforme(r, plantilla, cambios.cambios);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = nombreArchivoInforme(r);
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    dec('Listo. Ábrelo en Word y completa lo resaltado en amarillo; al terminar, quita el resaltado y actualiza la tabla de contenido.');
  } catch (e) { dec(`No se pudo armar el informe. ${e.message}`); }
}
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-informe]');
  if (b) bajarInforme(b.dataset.informe, b.closest('.informe-acc').querySelector('[data-informe-estado]'));
});

async function pintar(meta) {
  await marcasNube();
  formBienvenida = meta.formularioBienvenida || '';
  preguntasBienv = meta.preguntasBienvenida || {};
  encuestaUrl = meta.encuestaSatisfaccion || '';
  if (meta.plantillaEncuesta) { $('enc-plantilla-a').href = meta.plantillaEncuesta; $('enc-plantilla').hidden = false; }
  const rs = await Promise.all(meta.cursos.map(async (c) => {
    const [d, error, asis, nov] = await Promise.all([c.tieneDatos && traer(`${new URL(`${c.ruta}/data/data.json`, BASE)}`), c.tieneError && traer(`${new URL(`${c.ruta}/estado/error.json`, BASE)}`), c.tieneAsistencia && traer(`asistencia/${c.id}.json`), c.tieneNovedades && traer(`novedades/${c.id}.json`)]);
    return Object.assign(analizar(c, d, error), { asis: asis || null, novedades: nov || [] });
  }));
  ultimosRs = rs;
  const fallos = rs.filter((r) => r.fallo);
  $('aviso-carga').hidden = !fallos.length;
  $('aviso-carga').innerHTML = fallos.length ? `${ic('warning')}<span>No se pudieron cargar los datos de ${fallos.length} ${fallos.length === 1 ? 'curso' : 'cursos'} (${esc(fallos.map((r) => r.c.programaCorto).join(', '))}). Lo que ves puede estar incompleto.</span><button class="btn" type="button" data-reintentar>Reintentar</button>` : '';
  const activos = rs.filter((r) => r.estado !== 'terminado');
  resumen(activos, rs.length - activos.length);
  activosVivos = activos;
  filtrosCursos(activos);
  pintarCursos();
  pintarPanorama(activos);
  seccionAsistencia(activos);
  listaCambios(activos);
  avisosCambios(activos);
  todosRs = rs;
  archivo(rs.filter((r) => r.estado === 'terminado'));
  seccionUrgente(activos);
  seccionMensajes(activos);
  seccionEncuestas(rs);
  seccionAgenda(activos);
  seccionReportes(rs);
  cuentasPlegables(activos);
  registro(meta);
  buscarGlobal();
  const publicados = rs.map((r) => r.d?.meta.generadoEn).filter(Boolean).sort().at(-1);
  const hh = new Date().toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Bogota' });
  $('act-texto').textContent = `${publicados ? `Último cambio publicado ${haceCuanto(publicados)}. ` : ''}Página revisada a las ${hh}`;
  $('refresco').textContent = `Revisado ${fechaLargaAnio(hoyISO())}, ${hh}`;
  document.getElementById('inicio').removeAttribute('aria-busy');
}

/** Panorama: indicadores y matriz de cursos. El filtro y el orden de la matriz se conservan al refrescar. */
let filtroPan = { nivel: '', orden: 'estado' };
function pintarPanorama(activos) {
  const t = ahora();
  $('pan-kpis').innerHTML = htmlIndicadores(indicadores(activos, t));
  $('panorama-matriz').innerHTML = activos.length ? htmlMatriz(activos.map((r) => fila(r, t)), filtroPan, t) : '<p class="nota">No hay cursos activos. Agrega los del nuevo periodo en el Excel de registro.</p>';
}

/** Los resúmenes de las secciones plegadas dicen qué hay adentro sin tener que abrirlas. */
function cuentasPlegables(activos) {
  const t = ahora(), cambios = activos.reduce((n, r) => n + r.cambios.length, 0), ag = agenda(activos, t).length;
  const porAvisar = activos.filter((r) => cambiosPorAvisar(r, t, claveAvisados(r.c.id)).length).length;
  $('cuenta-cambios').textContent = porAvisar ? `${porAvisar} ${porAvisar === 1 ? 'aviso por enviar' : 'avisos por enviar'}` : cambios ? `${cambios} ${cambios === 1 ? 'vigente' : 'vigentes'}` : 'Ninguno';
  $('cuenta-agenda').textContent = `${ag} ${ag === 1 ? 'clase' : 'clases'}`;
}

/** Abre una sección plegada cuando alguien llega a ella por el menú o por un indicador. */
function abrirDestino(hash) {
  const el = hash.length > 1 ? document.getElementById(hash.slice(1)) : null;
  if (el?.matches('details.plegable')) el.open = true;
}

/** Lleva de la matriz al detalle del curso: quita los filtros que lo esconderían, abre su detalle y lo resalta un momento. */
function irACurso(id) {
  if ($('cur-buscar').value || $('cur-grupo').value || $('cur-semaforo').value) { $('cur-buscar').value = $('cur-grupo').value = $('cur-semaforo').value = ''; pintarCursos(); }
  const art = document.querySelector(`#cursos-lista .curso[data-curso="${CSS.escape(id)}"]`);
  if (!art) return;
  art.querySelector('.curso-mas').open = true;
  art.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  art.classList.add('resaltado');
  setTimeout(() => art.classList.remove('resaltado'), 2200);
}

/** Asistencia: bandeja de seguimiento de todos los cursos y un tablero con una fila por curso. Solo aparece si algún curso activo tiene el Excel de asistencia publicado. */
let asisCursos = [];
const LLAVE_CONTACTADOS = 'asistencia-contactados';
const leerContactados = () => { try { return new Set(JSON.parse(localStorage.getItem(LLAVE_CONTACTADOS) || '[]')); } catch { return new Set(); } };
const guardarContactados = (set) => { try { localStorage.setItem(LLAVE_CONTACTADOS, JSON.stringify([...set])); } catch { /* sin almacenamiento: la marca dura mientras la página esté abierta */ } };
let contactados = leerContactados();

function seccionAsistencia(activos) {
  asisCursos = activos.filter((r) => r.c.tieneAsistencia);
  $('asis-seguimiento').hidden = !asisCursos.length;
  if (!asisCursos.length) return;
  const n = bandeja(asisCursos).length;
  $('asis-cuenta').textContent = n;
  $('asis-resumen').textContent = n ? resumenAsistencia(asisCursos) : '';
  pintarAsistencia();
}

/** La bandeja de seguimiento junta a los estudiantes de todos los cursos; el detalle de cada curso está en su tarjeta. */
function pintarAsistencia() {
  const lista = bandeja(asisCursos);
  const hechos = new Set([...contactados].filter((id) => lista.some((x) => x.id === id))); // una marca de un estudiante que ya no está en la lista se descarta
  $('asis-bandeja').innerHTML = htmlBandeja(lista, hechos);
}

/** Filtros de la lista de cursos: texto, periodo y cohorte, y semáforo. Solo aparecen cuando hay más de unos pocos cursos. */
function filtrosCursos(activos) {
  const grupos = [...new Set(activos.map((r) => etiquetaPeriodo(r.c)))].sort().reverse();
  const previo = $('cur-grupo').value;
  $('cur-grupo').innerHTML = `<option value="">Todos</option>${grupos.map((g) => `<option value="${esc(g)}"${g === previo ? ' selected' : ''}>${esc(g)}</option>`).join('')}`;
  $('filtros-cursos').hidden = activos.length < 4;
}

function pintarCursos() {
  const q = norm($('cur-buscar').value || '').trim();
  const g = $('cur-grupo').value;
  const sem = $('cur-semaforo').value;
  const vis = activosVivos.filter((r) => (!q || norm(r.c.programaCorto).includes(q)) && (!g || etiquetaPeriodo(r.c) === g) && (!sem || salud(r, ahora()).nivel === sem));
  const llave = (d) => (d.dataset.asisCurso ? `a:${d.dataset.asisCurso}` : d.dataset.bienvCurso ? `b:${d.dataset.bienvCurso}` : d.dataset.masCurso ? `m:${d.dataset.masCurso}` : `c:${d.dataset.cierreLista}`);
  const abiertos = new Set([...document.querySelectorAll('#cursos-lista details[open][data-asis-curso], #cursos-lista details[open][data-bienv-curso], #cursos-lista details[open][data-mas-curso], #cursos-lista details[open][data-cierre-lista]')].map(llave));
  $('cursos-lista').innerHTML = vis.length ? vis.map(tarjeta).join('')
    : `<p class="nota">${activosVivos.length ? 'Ningún curso coincide con el filtro.' : 'No hay cursos activos. Agrega los del nuevo periodo en el Excel de registro.'}</p>`;
  for (const d of document.querySelectorAll('#cursos-lista details[data-asis-curso], #cursos-lista details[data-bienv-curso], #cursos-lista details[data-mas-curso], #cursos-lista details[data-cierre-lista]')) d.open = abiertos.has(llave(d));
  $('cur-conteo').textContent = activosVivos.length >= 4 ? `Mostrando ${vis.length} de ${activosVivos.length} cursos activos.` : '';
}

/** Copia con la API moderna y, si el navegador no deja (sin permiso o sin https), con un campo temporal. */
async function copiar(texto) {
  try { await Promise.race([navigator.clipboard.writeText(texto), new Promise((_, no) => setTimeout(no, 700))]); return true; } catch { /* se prueba el plan B */ }
  const t = document.createElement('textarea');
  t.value = texto; t.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(t); t.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* sin soporte */ }
  t.remove();
  return ok;
}

/** Buscador global: cursos, docentes y clases de todos los cursos, incluidos los terminados. */
function buscarGlobal() {
  $('bg-resultados').innerHTML = htmlResultados(buscar(ultimosRs, $('bg-q').value));
}

async function arrancar() {
  const meta = await traer('cursos.json');
  if (!meta) {
    const err = '<div class="error-carga" role="alert"><span>No se pudo cargar la información. Puede ser tu conexión o que el sitio esté actualizándose.</span><button class="btn" type="button" data-reintentar>Reintentar</button></div>';
    $('cursos-lista').innerHTML = $('urgente-lista').innerHTML = err;
    $('act-texto').textContent = 'No se pudo cargar la información.';
    return;
  }
  document.querySelectorAll('[data-ic]').forEach((e) => { e.outerHTML = ic(e.dataset.ic); });
  $('inicio').setAttribute('aria-busy', 'true');
  $('pie-carpeta').innerHTML = `<a href="${esc(meta.carpetaActual)}" target="_blank" rel="noopener">Abrir la carpeta ${esc(meta.nombreCarpetaActual)} en SharePoint</a>`;
  await pintar(meta);
  for (const id of ['cur-buscar', 'cur-grupo', 'cur-semaforo']) $(id).addEventListener(id === 'cur-buscar' ? 'input' : 'change', pintarCursos);
  document.addEventListener('change', (e) => {
    const c = e.target.closest('[data-contactado]');
    if (!c) return;
    contactados[c.checked ? 'add' : 'delete'](c.dataset.contactado);
    guardarContactados(contactados);
    pintarAsistencia();
  });
  document.addEventListener('click', (e) => {
    const n = e.target.closest('[data-pan-nivel]'), o = e.target.closest('[data-pan-orden]'), ir = e.target.closest('[data-ir-curso]'), a = e.target.closest('a[href^="#"]');
    if (n) { filtroPan.nivel = filtroPan.nivel === n.dataset.panNivel ? '' : n.dataset.panNivel; pintarPanorama(activosVivos); }
    else if (o) { filtroPan.orden = o.dataset.panOrden; pintarPanorama(activosVivos); }
    else if (ir) irACurso(ir.dataset.irCurso);
    else if (a) abrirDestino(a.getAttribute('href'));
  });
  window.addEventListener('hashchange', () => abrirDestino(location.hash));
  abrirDestino(location.hash);
  $('bg-q').addEventListener('input', buscarGlobal);
  $('bg-q').addEventListener('keydown', (e) => { if (e.key === 'Escape') { $('bg-q').value = ''; buscarGlobal(); } });
  $('nav-buscar').addEventListener('click', () => setTimeout(() => $('bg-q').focus({ preventScroll: true }), 50));
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) return;
    e.preventDefault();
    $('buscar').scrollIntoView({ behavior: 'smooth', block: 'center' });
    $('bg-q').focus({ preventScroll: true });
  });
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cierre]');
    if (!b) return;
    const r = ultimosRs.find((x) => x.c.id === b.dataset.cierre);
    if (r && cierre(r)) descargar(`cierre-${r.c.id}.csv`, csv(TITULOS_CIERRE, filasCierre(r)));
  });
  document.addEventListener('change', (e) => {
    const m = e.target.closest?.('[data-cierre-marca]');
    if (!m) return;
    const [curso, paso] = m.dataset.cierreMarca.split('|');
    marcasCierre[curso] = { ...marcasCierre[curso], [paso]: m.checked };
    guardarCierre(marcasCierre);
    enviarMarca(curso, paso, m.checked);
    if (m.closest('[data-arc]')) { archivo(ultimosArchivo); return; }
    const det = m.closest('details'), pasos = [...det.querySelectorAll('.paso')], n = pasos.filter((x) => x.classList.contains('ok') || x.querySelector('input:checked')).length;
    det.querySelector('summary small').textContent = `${n} de ${pasos.length} pasos listos`;
  });
  document.addEventListener('click', (e) => {
    const f = e.target.closest('[data-arc-filtro]');
    if (!f) return;
    filtroArc = f.dataset.arcFiltro;
    archivo(ultimosArchivo);
  });
  $('avisos-cambios').addEventListener('click', (e) => { const b = e.target.closest('[data-aviso-ok]'); if (b) confirmarAviso(b); });
  $('msj-cuando').onchange = () => seccionMensajes(activosVivos);
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-copiar-msj]');
    if (!b) return;
    const ok = await copiar(document.getElementById(b.dataset.copiarMsj).textContent);
    const t = b.querySelector('span'), antes = t.textContent;
    t.textContent = ok ? 'Mensaje copiado' : 'Selecciona el texto y cópialo'; setTimeout(() => { t.textContent = antes; }, 1800);
  });
  $('rep-periodo').onchange = (e) => { periodoSel = e.target.value; cursoSel = ''; seccionReportes(ultimosRs); animarReporte(); };
  $('rep-curso').onchange = (e) => { cursoSel = e.target.value; seccionReportes(ultimosRs); animarReporte(); };
  $('reportes').addEventListener('toggle', animarReporte);
  $('rep-xlsx').onclick = () => bajarExcel(reporteActual);
  $('rep-lista').addEventListener('click', (e) => { const b = e.target.closest('[data-rep-xlsx]'); if (b) bajarExcel(reporteActual.filter((c) => c.id === b.dataset.repXlsx)); });
  $('rep-pdf').onclick = () => window.print();
  window.addEventListener('beforeprint', () => document.querySelectorAll('.rep-ver').forEach((d) => { d.open = true; }));
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-copiar]');
    if (!b) return;
    const ok = await copiar(b.dataset.copiar);
    const t = b.querySelector('span'); const antes = t.textContent;
    t.textContent = ok ? 'Enlace copiado' : 'Copia el enlace de abajo'; setTimeout(() => { t.textContent = antes; }, 1800);
  });
  const refrescar = async () => { const m = await traer('cursos.json'); if (m) await pintar(m); };
  setInterval(() => { if (document.visibilityState === 'visible') refrescar(); }, 60000);
  document.addEventListener('click', async (e) => {
    const a = e.target.closest('#act-ahora');
    const r = e.target.closest('[data-reintentar]');
    if (!a && !r) return;
    const b = a || r, antes = b.textContent;
    b.disabled = true; b.textContent = 'Actualizando…';
    await refrescar();
    if (b.isConnected) { b.disabled = false; b.textContent = antes; }
  });
  document.addEventListener('toggle', async (e) => {
    const d = e.target;
    if (!d.matches?.('.curso-bienv') || !d.open) return;
    const id = d.dataset.bienvCurso;
    if (!cacheBienvenida.has(id)) cacheBienvenida.set(id, (await traer(`bienvenida/${id}.json`))?.mensaje?.replace(/\{\{NOTA\}\}/g, '').replace(/\{\{(PAT|GESTORA)\}\}/g, '<mark>[nombre que escribes al enviar]</mark>') ?? '<p class="nota">No se pudo cargar el mensaje. Prueba con «Actualizar ahora».</p>');
    const el = d.querySelector('.bienv-cuerpo');
    if (el) el.innerHTML = cacheBienvenida.get(id);
  }, true);
  navegacion();
}

const animarReporte = () => { if ($('reportes').open) contar(document.querySelectorAll('#reportes .cifra')); };

/** Menú fijo que marca la sección que se está leyendo, y botón para volver arriba. */
function navegacion() {
  const enlaces = new Map([...document.querySelectorAll('#nav-hub a')].map((a) => [a.getAttribute('href').slice(1), a]));
  // El menú puede no caber: se desvanece el borde mientras haya más enlaces a la derecha, y el de la sección actual se trae a la vista.
  const nav = $('nav-hub');
  const ajustar = () => { nav.classList.toggle('desborda', nav.scrollWidth > nav.clientWidth + 2); nav.classList.toggle('al-final', nav.scrollLeft + nav.clientWidth >= nav.scrollWidth - 2); };
  nav.addEventListener('scroll', ajustar, { passive: true });
  window.addEventListener('resize', ajustar);
  const marcar = (id) => {
    for (const [k, a] of enlaces) {
      if (k !== id) { a.removeAttribute('aria-current'); continue; }
      a.setAttribute('aria-current', 'true');
      const r = a.getBoundingClientRect(), n = nav.getBoundingClientRect();
      if (r.left < n.left || r.right > n.right) nav.scrollLeft += r.left - n.left - (n.width - r.width) / 2;
    }
    ajustar();
  };
  ajustar();
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((es) => {
      const vis = es.filter((x) => x.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (vis) marcar(vis.target.id === 'buscar' ? 'buscar' : vis.target.id);
    }, { rootMargin: '-20% 0px -65% 0px' });
    for (const id of [...enlaces.keys(), 'registro']) { const el = $(id); if (el) io.observe(el); }
  }
  const subir = $('subir');
  const mostrar = () => { subir.hidden = window.scrollY < 700; };
  window.addEventListener('scroll', mostrar, { passive: true });
  subir.addEventListener('click', () => window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
  mostrar();
}
arrancar();
