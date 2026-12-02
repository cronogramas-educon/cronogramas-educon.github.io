// Pasos de cierre marcados a mano en el hub, compartidos entre quienes lo abren. Solo en Vercel (Blob + esta función).
// Se lee y se escribe con el código del hub (HUB_CODIGO); sin él, la función responde 404 como si no existiera.
import { put, list } from '@vercel/blob';
import { timingSafeEqual } from 'node:crypto';

const RUTA = 'cierres.json', PASOS = ['cert', 'enc', 'horas', 'informe'], MAX_AVISOS = 300, MAX_CURSOS = 300;
const igual = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

async function leer() {
  const { blobs } = await list({ prefix: RUTA });
  const b = blobs.find((x) => x.pathname === RUTA);
  if (!b) return {};
  const r = await fetch(`${b.url}?t=${Date.now()}`);
  return r.ok ? r.json() : {};
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const codigo = process.env.HUB_CODIGO;
  if (!codigo) return res.status(503).json({ error: 'sin configurar' });
  if (!igual(req.query?.h ?? '', codigo)) return res.status(404).json({ error: 'no encontrado' });
  try {
    if (req.method === 'GET') return res.status(200).json(await leer());
    if (req.method !== 'POST') return res.status(405).json({ error: 'método no permitido' });
    const { curso, paso, valor } = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body ?? {});
    const aviso = paso === 'avisados' && Array.isArray(valor) && valor.length <= MAX_AVISOS && valor.every((k) => /^[0-9]{1,4}:([0-9]{4}-[0-9]{2}-[0-9]{2}|cancelada)$/.test(k));
    if (!/^[a-z0-9-]{1,120}$/.test(curso ?? '') || !(aviso || (PASOS.includes(paso) && typeof valor === 'boolean'))) return res.status(400).json({ error: 'datos no válidos' });
    const d = await leer();
    if (!d[curso] && Object.keys(d).length >= MAX_CURSOS) return res.status(400).json({ error: 'demasiados cursos' });
    // los avisos confirmados se suman a los que ya estaban: dos personas confirmando a la vez no se pisan
    d[curso] = { ...d[curso], [paso]: aviso ? [...new Set([...(d[curso]?.avisados ?? []), ...valor])] : valor };
    await put(RUTA, JSON.stringify(d), { access: 'public', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json', cacheControlMaxAge: 60 });
    return res.status(200).json(d);
  } catch (e) {
    return res.status(500).json({ error: 'no se pudo guardar' });
  }
}
