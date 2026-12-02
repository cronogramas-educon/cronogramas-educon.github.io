// Avance personal del estudiante: marca las clases que ya vio. Se guarda solo en este navegador; no es el registro oficial de asistencia.
import { ic } from './iconos.js';
import { descargar } from './ics.js';

let enlazado = false, llave = '', vistas = new Set(), total = 0, nombreCurso = '';
const leer = () => { try { return new Set(JSON.parse(localStorage.getItem(llave) ?? '[]')); } catch { return new Set(); } };
export const estaVista = (id) => vistas.has(id);

function pintar(el) {
  if (!el) return;
  const n = vistas.size;
  el.hidden = !total;
  el.innerHTML = `<div><strong>Has visto ${n} de ${total} clases</strong>
    <div class="barra" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${n}" aria-label="Clases vistas"><i style="width:${total ? Math.round(n / total * 100) : 0}%"></i></div>
    <small>Es una ayuda personal: se guarda solo en este navegador y dispositivo, y no reemplaza el registro oficial de asistencia de la Universidad.</small></div>
    <button class="enlace-btn" type="button" data-exportar-avance>${ic('arrow-up-right')}Exportar mi avance</button>`;
}

export function iniciarVistas(el, cursoId, clases, nombre) {
  llave = `vistas-${cursoId}`; vistas = leer(); total = clases.length; nombreCurso = nombre;
  pintar(el);
  if (enlazado) return;  // se llama en cada recarga de datos; los oyentes se ponen una sola vez
  enlazado = true;
  document.addEventListener('change', (e) => {
    const c = e.target.closest?.('input[data-vista-clase]');
    if (!c) return;
    const id = Number(c.dataset.vistaClase);
    c.checked ? vistas.add(id) : vistas.delete(id);
    try { localStorage.setItem(llave, JSON.stringify([...vistas])); } catch { /* sin almacenamiento: dura mientras la página esté abierta */ }
    document.querySelectorAll(`input[data-vista-clase="${id}"]`).forEach((x) => { x.checked = c.checked; });
    pintar(el);
  });
  el.addEventListener('click', (e) => {
    if (!e.target.closest('[data-exportar-avance]')) return;
    const ids = [...vistas].sort((a, b) => a - b);
    descargar(`mi-avance-${cursoId}.txt`, `${nombreCurso}\nClases vistas (${ids.length} de ${total}): ${ids.join(', ') || 'ninguna'}\n`, 'text/plain;charset=utf-8');
  });
}
