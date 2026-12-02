#!/usr/bin/env python3
"""Registro de cursos, resolución de carpetas de SharePoint y armado del sitio multicurso.

Uso:
  python scripts/cursos.py resolver "<ruta de la carpeta en SharePoint>"   imprime el id del curso (código 3 si no está registrado)
  python scripts/cursos.py sincronizar                                      escribe cursos/<id>/config/contenido.json desde config/cursos.json
  python scripts/cursos.py sitio SALIDA [VERSION] [--redirigir|--vercel]           arma el sitio publicable en SALIDA (con --redirigir, las páginas HTML mandan a g.urlSitio)
  python scripts/cursos.py recibir EVENTO                                   lee el aviso de Power Automate y escribe fuente.json y las salidas del workflow
  python scripts/cursos.py registro fuente.json                             fusiona el Excel "Registro de cursos" en config/cursos.json
  python scripts/cursos.py sinregistrar EVENTO                              anota la carpeta de un Excel que no está en el registro
"""
import base64, hashlib, json, os, re, secrets, shutil, string, sys, unicodedata
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, unquote

sys.path.insert(0, str(Path(__file__).resolve().parent))
from asistencia import SinEstudiantes, aplicar as aplicar_asistencia, es_asistencia

RAIZ = Path(__file__).resolve().parent.parent
CAMPOS_CURSO = ("programa", "programaCorto", "tipo", "marca", "modalidad", "urlPaginaOficial", "periodo", "cohorte", "materiales")


def registro(raiz=RAIZ, env=True):
    """Registro de cursos. El código del hub NO vive en el repo público: viene del secreto ADMIN_CODIGO (env=False lo omite, para reescribir el archivo)."""
    reg = json.loads((Path(raiz) / "config/cursos.json").read_text(encoding="utf-8"))
    if env and os.environ.get("ADMIN_CODIGO"):
        reg["global"]["adminCodigo"] = os.environ["ADMIN_CODIGO"].strip()
    return reg


def sitio_ruta(c):
    """Carpeta pública del curso: el código aleatorio evita que alguien adivine la dirección."""
    return f"c/{c['id']}-{c['codigo']}"


def _norm(s):
    return unicodedata.normalize("NFC", unquote(s)).casefold().replace("\\", "/").strip("/")


def resolver(ruta, reg=None):
    """Id del curso cuya carpeta aparece como tramo completo de la ruta, o None. Elige la coincidencia más específica."""
    reg = reg or registro()
    ruta = "/" + _norm(ruta) + "/"
    mejor = None
    largo = 0
    for c in reg["cursos"]:
        for carpeta in [c["carpeta"]]:
            if "/" + _norm(carpeta) + "/" in ruta and len(carpeta) > largo:
                mejor, largo = c, len(carpeta)
    return mejor["id"] if mejor else None


def base_sharepoint(carpeta, g):
    """Los cursos nuevos viven en el sitio EduContinua (carpetas 'EduContinua 2026-2/...'); los anteriores, en el sitio Especializaciones."""
    nuevo = g.get("sharepointBaseEduContinua")
    return nuevo if nuevo and re.match(r"educontinua \d", carpeta.casefold()) else g["sharepointBase"]


def con_tipo(nombre, tipo):
    """'Derecho Laboral' + 'Diplomado' da 'Diplomado Derecho Laboral', para que nunca se confunda un curso con un diplomado. No duplica el tipo."""
    return nombre if _norm(nombre).startswith(_norm(tipo)) else f"{tipo} {nombre}"


def config_curso(c, g):
    h = dict(c["horario"], zona=g["zona"], desfase=g["desfase"])
    cfg = {k: c[k] for k in CAMPOS_CURSO if k in c}
    for k in ("programa", "programaCorto"):
        cfg[k] = con_tipo(c[k], c["tipo"])
    cfg.update(universidad=g["universidad"], facultad=g["facultad"], horario=h, uidSufijo=f"cronograma-{c['id']}",
               mostrarLinksTeams=g["mostrarLinksTeams"], diasAvisoCambio=g["diasAvisoCambio"],
               profesoresInstitucionales=g["profesoresInstitucionales"], siglas=g["siglas"], id=c["id"])
    contactos = c.get("contactos") or g.get("contactos")  # los del curso mandan sobre los generales; sin contactos la sección no aparece
    if contactos:
        cfg["contactos"] = contactos
    return cfg


def sincronizar(raiz=RAIZ):
    reg = registro(raiz)
    for c in reg["cursos"]:
        ruta = Path(raiz) / "cursos" / c["id"] / "config/contenido.json"
        ruta.parent.mkdir(parents=True, exist_ok=True)
        ruta.write_text(json.dumps(config_curso(c, reg["global"]), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


# ---- Excel "Registro de cursos": una fila por curso, lo edita el equipo sin tocar GitHub ----

COLUMNAS = {"periodo": "periodo", "carpetadelperiodo": "carpetaPeriodo", "cohorte": "cohorte", "carpetadelcurso": "carpetaCurso", "tipo": "tipo",
            "nombredelcurso": "programaCorto", "nombrecompleto": "programa", "modalidad": "modalidad", "horadeinicio": "inicio",
            "horadefin": "fin", "iniciodelsabado": "sabado", "paginaoficial": "urlPaginaOficial", "grupodeteams": "enlaceTeams", "encuestadesatisfaccion": "encuesta"}
ETIQUETA = {"programaCorto": "Nombre del curso", "inicio": "Hora de inicio", "periodo": "Periodo"}


def _clave(h):
    """Encabezado del Excel Online ("Hora_x0020_de_x0020_inicio", "Duraci_x00f3_n") a una clave sin tildes ni espacios."""
    h = re.sub(r"_x([0-9a-fA-F]{4})_", lambda m: chr(int(m.group(1), 16)), str(h))
    return re.sub(r"[^a-z0-9]", "", unicodedata.normalize("NFD", h).casefold().encode("ascii", "ignore").decode())


def es_registro(filas):
    # basta una de las dos columnas de carpeta: si alguien daña un encabezado, igual se trata como registro y se avisa
    return any(_clave(k) in ("carpetadelcurso", "carpetadelperiodo") for f in filas if isinstance(f, dict) for k in f)


def _slug(s):
    return re.sub(r"[^a-z0-9]+", "-", unicodedata.normalize("NFD", s).casefold().encode("ascii", "ignore").decode()).strip("-")


def _hhmm(v):
    """'18:00', '6:00 PM', 18 o la fracción de día que entrega Excel (0.75) a 'HH:MM'. None si está vacío."""
    if v in (None, ""):
        return None
    t = str(v).strip().lower()
    try:
        x = float(t.replace(",", "."))
        if 0 <= x < 1:
            m = round(x * 1440)
            return f"{m // 60:02d}:{m % 60:02d}"
    except ValueError:
        pass
    m = re.fullmatch(r"(\d{1,2})(?:[:.h](\d{2}))?\s*(a|p)?\.?\s*m?\.?", t)
    if not m:
        raise ValueError(f"la hora '{v}' no se entiende, escribe por ejemplo 18:00")
    h, mi = int(m[1]), int(m[2] or 0)
    if m[3] == "p" and h < 12:
        h += 12
    if m[3] == "a" and h == 12:
        h = 0
    if h > 23 or mi > 59:
        raise ValueError(f"la hora '{v}' no es válida")
    return f"{h:02d}:{mi:02d}"


def _fila(f):
    d = {}
    for k, v in f.items():
        n = COLUMNAS.get(_clave(k))
        if n and v not in (None, ""):
            d[n] = v if isinstance(v, (int, float)) else str(v).strip()
    return d


def _horario(d, previo):
    """Sin 'Hora de inicio' se conserva el horario que ya tenía. Sin 'Hora de fin' el fin se calcula con las horas de cada clase."""
    if "inicio" not in d:
        return previo
    h = {"inicio": _hhmm(d["inicio"])}
    fin = _hhmm(d.get("fin"))
    if fin:
        h["fin"] = fin
    else:
        h = {"modo": "porHoras", "inicio": h["inicio"], "duracionPorDefecto": (previo or {}).get("duracionPorDefecto", 1)}
        if d.get("sabado"):
            h["porDia"] = {"Sábado": _hhmm(d["sabado"])}
    return h


def parse_equipo(enlace):
    """Del enlace 'Obtener vínculo al equipo' de Teams saca el equipo y el canal General: {'equipo': guid, 'canal': '19:...@thread.tacv2'}."""
    from urllib.parse import parse_qs, urlparse
    u = urlparse(str(enlace).strip())
    partes = [p for p in u.path.split("/") if p]
    equipo = (parse_qs(u.query).get("groupId") or [""])[0]
    canal = unquote(partes[partes.index("team") + 1]) if "team" in partes and partes.index("team") + 1 < len(partes) else ""
    if "teams" not in (u.hostname or "") or not re.fullmatch(r"[0-9a-f-]{36}", equipo) or not re.fullmatch(r"19:[\w.-]+@thread\.[a-z0-9]+", canal):
        raise ValueError("el enlace del grupo de Teams no se entiende: usa 'Obtener vínculo al equipo' en Teams")
    return {"equipo": equipo, "canal": canal}


def fusionar(reg, filas):
    """Aplica las filas del Excel de registro sobre el registro. Nunca borra cursos ni cambia códigos. Devuelve (avisos, cambios)."""
    cursos = reg["cursos"]
    por = {_norm(c["carpeta"]): c for c in cursos}
    codigos = {c["codigo"] for c in cursos} | {reg["global"].get("adminCodigo", "")}
    ids = {c["id"] for c in cursos}
    avisos, cambios, vistas = [], [], set()
    for n, f in enumerate(filas, 2):  # el encabezado es la fila 1 de la hoja
        d = _fila(f)
        if not d:
            continue
        if not (d.get("carpetaPeriodo") and d.get("carpetaCurso")):
            avisos.append(f"Fila {n}: falta la carpeta del periodo o la carpeta del curso. No se procesó.")
            continue
        # un periodo puede abrir los mismos cursos varias veces: cada apertura es una cohorte, una carpeta dentro del periodo
        carpeta = "/".join(x.strip("/") for x in (d["carpetaPeriodo"], d.get("cohorte", ""), d["carpetaCurso"]) if x)
        llave = _norm(carpeta)
        if not d.get("cohorte"):  # sin la columna Cohorte, la cohorte se toma de la ruta (por ejemplo 2026-2/Cohorte 1/Diplomado X)
            m = re.search(r"(?:^|/)(cohorte[^/]*)(?:/|$)", d["carpetaCurso"], re.I)
            if m:
                d["cohorteRuta"] = m.group(1).strip()
        if llave in vistas:
            avisos.append(f"Fila {n}: la carpeta {carpeta} está repetida. Se usó solo la primera.")
            continue
        vistas.add(llave)
        c = por.get(llave)
        try:
            h = _horario(d, c and c["horario"])
        except ValueError as e:
            avisos.append(f"Fila {n}: {e}. No se procesó.")
            continue
        if "tipo" in d:
            d["tipo"] = d["tipo"].capitalize()
        equipo = None
        if "enlaceTeams" in d:
            try:
                equipo = parse_equipo(d["enlaceTeams"])
            except ValueError as e:
                avisos.append(f"Fila {n}: {e}. El resto de la fila sí se procesó.")
        if c is None:
            falta = [ETIQUETA[k] for k in ("programaCorto", "inicio", "periodo") if k not in d]
            if falta:
                avisos.append(f"Fila {n}: falta {', '.join(falta)}. El curso nuevo no se creó.")
                continue
            base = "-".join(x for x in (_slug(d["programaCorto"]), _slug(d["periodo"]), _slug(d.get("cohorte") or d.get("cohorteRuta", ""))) if x)
            i, k = base, 2
            while i in ids:
                i, k = f"{base}-{k}", k + 1
            cod = "".join(secrets.choice(string.ascii_lowercase + string.digits) for _ in range(8))
            while cod in codigos:
                cod = "".join(secrets.choice(string.ascii_lowercase + string.digits) for _ in range(8))
            c = {"id": i, "codigo": cod, "carpeta": carpeta, "tipo": d.get("tipo", "Curso"), "programa": d.get("programa", d["programaCorto"]),
                 "programaCorto": d["programaCorto"], "modalidad": d.get("modalidad", "Por confirmar"),
                 "urlPaginaOficial": d.get("urlPaginaOficial", ""), "periodo": d["periodo"], "horario": h}
            if d.get("cohorte") or d.get("cohorteRuta"):
                c["cohorte"] = d.get("cohorte") or d["cohorteRuta"]
            if equipo:
                c["teams"] = equipo
            if d.get("encuesta") and re.match(r"https://forms\.(office|cloud\.microsoft)", d["encuesta"]):
                c["encuesta"] = d["encuesta"]
            cursos.append(c)
            ids.add(i); codigos.add(cod); por[llave] = c
            cambios.append(f"Curso nuevo: {c['programaCorto']} ({c['periodo']})")
            continue
        if "encuesta" in d and not re.match(r"https://forms\.(office|cloud\.microsoft)", d["encuesta"]):
            avisos.append(f"Fila {n}: el enlace de la encuesta debe ser de Microsoft Forms (https://forms.cloud.microsoft/...). Se ignoró.")
            d.pop("encuesta")
        for k in ("tipo", "programa", "programaCorto", "modalidad", "urlPaginaOficial", "periodo", "cohorte", "encuesta"):
            if k in d and c.get(k) != d[k]:
                c[k] = d[k]
                cambios.append(f"{c['programaCorto']}: cambió {k}")
        if equipo and c.get("teams") != equipo:
            c["teams"] = equipo
            cambios.append(f"{c['programaCorto']}: cambió el grupo de Teams")
        if h != c["horario"]:
            c["horario"] = h
            cambios.append(f"{c['programaCorto']}: cambió el horario")
    return avisos, cambios


def _ahora():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _guardar_json(ruta, datos):
    ruta.parent.mkdir(parents=True, exist_ok=True)
    ruta.write_text(json.dumps(datos, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def aplicar_registro(fuente, raiz=RAIZ):
    """Fusiona el Excel de registro, sincroniza la configuración de cada curso y deja el resultado en estado/registro.json."""
    raiz = Path(raiz)
    est = raiz / "estado/registro.json"
    try:
        filas = json.loads(Path(fuente).read_text(encoding="utf-8"))
        if not isinstance(filas, list) or not es_registro(filas):
            raise ValueError("El Excel de registro debe tener una tabla con la columna 'Carpeta del curso'")
        reg = registro(raiz, env=False)
        avisos, cambios = fusionar(reg, filas)
    except Exception as e:  # el último registro bueno se conserva y el sitio base muestra el error
        _guardar_json(est, {"error": str(e), "avisos": [], "actualizado": _ahora()})
        raise
    _guardar_json(raiz / "config/cursos.json", reg)
    sincronizar(raiz)
    _guardar_json(est, {"error": None, "avisos": avisos, "actualizado": _ahora()})
    return avisos, cambios


def carpeta_de_ruta(ruta):
    """Del ruta completa de SharePoint deja desde la carpeta 'EDU CONTINUA ...' en adelante."""
    partes = [p for p in unicodedata.normalize("NFC", unquote(ruta)).replace("\\", "/").split("/") if p]
    for i, p in enumerate(partes):
        if re.match(r"edu\s?continua(\s|$)", p.casefold()):
            return "/".join(partes[i:])
    return "/".join(partes)


def anotar_sin_registrar(ruta, raiz=RAIZ):
    arch = Path(raiz) / "estado/sin-registrar.json"
    lista = json.loads(arch.read_text(encoding="utf-8")) if arch.exists() else []
    carpeta = carpeta_de_ruta(ruta)
    lista = [x for x in lista if _norm(x["carpeta"]) != _norm(carpeta)] + [{"carpeta": carpeta, "visto": _ahora()}]
    _guardar_json(arch, lista[-30:])


def recibir(evento, fuente="fuente.json", salida=None):
    """Lee el aviso del flujo: escribe las filas en `fuente` y devuelve (tipo, curso, modificado): tipo registro, curso o ninguno."""
    p = json.loads(Path(evento).read_text(encoding="utf-8")).get("client_payload")
    if not p:
        sys.exit("::error::El evento no trae client_payload. Usa el evento excel-actualizado del flujo de Power Automate con la ruta y las filas.")
    filas = p.get("filas", p) if isinstance(p, dict) else p
    filas = json.loads(filas) if isinstance(filas, str) else filas
    Path(fuente).write_text(json.dumps(filas), encoding="utf-8")
    ruta = p.get("ruta", "") if isinstance(p, dict) else ""
    mod = p.get("modificado", "") if isinstance(p, dict) else ""
    curso = asistencia = None
    if es_registro(filas):
        tipo = "registro"
    elif es_asistencia(filas):  # el Excel de asistencia de un curso: se reconoce por sus columnas y la carpeta por la ruta
        asistencia = resolver(ruta) if ruta else None
        tipo = "asistencia" if asistencia else "ninguno"
        if not asistencia:
            print("::warning::La carpeta del Excel de asistencia no está en el registro de cursos. Ruta recibida: " + ruta)
    else:
        curso = resolver(ruta) if ruta else None  # sin ruta no se sabe de qué curso es: no se escribe en ninguno
        tipo = "curso" if curso else "ninguno"
        if not curso:
            print("::warning::" + ("La carpeta del Excel no está en el registro: no se actualiza ningún curso. Agrégala en el Excel Registro de cursos. Ruta recibida: " + ruta if ruta else "El aviso no trae la ruta de la carpeta: no se actualiza ningún curso."))
    if salida:
        with open(salida, "a") as o:
            o.write(f"tipo={tipo}\ncurso={curso or ''}\nasistencia={asistencia or ''}\nmodificado={mod}\n")
    return tipo, curso, mod


def _html(plantilla, **v):
    s = Path(plantilla).read_text(encoding="utf-8")
    for k, x in v.items():
        s = s.replace(f"__{k}__", str(x))
    return _blindar(s)


def _blindar(html):
    """Endurece la página (GitHub Pages no deja poner cabeceras): CSP que solo admite scripts propios y el importmap con su hash,
    sin conexiones externas, y sin Referer para que la URL secreta del hub no viaje a SharePoint ni a ningún enlace."""
    hashes = "".join(f" 'sha256-{base64.b64encode(hashlib.sha256(m.encode()).digest()).decode()}'"
                     for m in re.findall(r"<script[^>]*>(.+?)</script>", html, re.S) if m.strip())
    csp = ("default-src 'none'; script-src 'self'" + hashes + "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self'; font-src 'self'; "
           "connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'")
    return html.replace('<meta charset="utf-8">', f'<meta charset="utf-8">\n  <meta http-equiv="Content-Security-Policy" content="{csp}">\n  <meta name="referrer" content="no-referrer">', 1)


def _esc(s):
    return s.replace("&", "&amp;").replace('"', "&quot;").replace("<", "&lt;")


PAGINA_REDIRECCION = """<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Esta página cambió de dirección</title>
  <meta name="robots" content="noindex, nofollow">
  <meta http-equiv="refresh" content="3; url=__DESTINO____RUTA__">
  <style>html{background:#0B1B3D;color:#EEF1FA}body{min-height:100vh;margin:0;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;text-align:center;padding:24px}a{color:#FF7A8C}h1{font-size:1.4rem}</style>
</head>
<body>
  <main>
    <h1>Esta página cambió de dirección</h1>
    <p>Te llevamos a la nueva. Si no pasa nada, entra aquí:<br><a id="nueva" href="__DESTINO____RUTA__">__DESTINO____RUTA__</a></p>
  </main>
  <script>
    // Conserva la ruta, los filtros (?docente=…) y el ancla (#…) del enlace original.
    var destino = "__DESTINO__" + location.pathname + location.search + location.hash;
    document.getElementById("nueva").href = destino;
    document.getElementById("nueva").textContent = destino;
    location.replace(destino);
  </script>
</body>
</html>
"""


def redirigir_paginas(salida, destino):
    """Convierte cada página HTML del sitio en una redirección a la misma ruta de `destino`. Los demás archivos (cronograma.ics, datos) se dejan:
    una app de calendario no sigue redirecciones HTML y los estudiantes ya suscritos a la dirección anterior deben seguir recibiendo cambios."""
    salida, destino = Path(salida), destino.rstrip("/")
    for pagina in salida.rglob("*.html"):
        rel = pagina.relative_to(salida).as_posix()
        ruta = "/" + (rel[: -len("index.html")] if rel.endswith("index.html") else rel)
        pagina.write_text(_blindar(PAGINA_REDIRECCION.replace("__DESTINO__", destino).replace("__RUTA__", ruta)), encoding="utf-8")


def empacar_skill(raiz, destino):
    """Skill de asistencia para el Claude de cada PAT: instrucciones (skills/asistencia-teams) + el mismo motor que usa el repositorio.
    Sin datos de estudiantes: los alias con correos viven en la carpeta de cada curso, nunca aquí."""
    import zipfile
    with zipfile.ZipFile(destino, "w", zipfile.ZIP_DEFLATED) as z:
        z.write(raiz / "skills/asistencia-teams/SKILL.md", "asistencia-teams/SKILL.md")
        z.write(raiz / "scripts/asistencia_teams.py", "asistencia-teams/scripts/asistencia_teams.py")


def preparar_vercel(salida, reg, raiz):
    """Solo en Vercel: analítica y velocidad (scripts propios de Vercel, sin cookies) en las páginas de curso, no en el hub secreto;
    y enlaces cortos /<id-del-curso> hacia la carpeta con código (se omiten los cursos de prueba)."""
    # ponytail: Web Analytics (/_vercel/insights/script.js) se agrega aquí cuando se active en el panel de Vercel; sin activarla responde 404
    cuerpo = '<script defer src="/_vercel/speed-insights/script.js"></script>\n</body>'
    cfg = json.loads((raiz / "vercel.json").read_text(encoding="utf-8"))
    cfg["redirects"] = []
    for c in reg["cursos"]:
        pagina = salida / sitio_ruta(c) / "index.html"
        if pagina.exists():
            pagina.write_text(pagina.read_text(encoding="utf-8").replace("</body>", cuerpo, 1), encoding="utf-8")
        if not c["id"].startswith("prueba"):
            cfg["redirects"].append({"source": f"/{c['id']}/", "destination": f"/{sitio_ruta(c)}/", "permanent": False})
    (salida / "vercel.json").write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
    # pasos de cierre compartidos: función + almacén Blob (el hub solo los usa si ve esta marca)
    (salida / "api").mkdir()
    shutil.copy(raiz / "vercel-api/cierres.js", salida / "api/cierres.js")
    shutil.copy(raiz / "vercel-api/package.json", salida / "package.json")
    hub = salida / "g" / reg["global"]["adminCodigo"] / "index.html"
    if hub.exists():
        hub.write_text(hub.read_text(encoding="utf-8").replace("</head>", '<meta name="cierres-api" content="/api/cierres">\n</head>', 1), encoding="utf-8")


def armar_sitio(salida, version="dev", raiz=RAIZ, redirigir=False, vercel=False):
    """`redirigir`: el sitio que se publica es solo el aviso de mudanza hacia g.urlSitio (la dirección anterior)."""
    raiz, salida = Path(raiz), Path(salida)
    reg = registro(raiz)
    g = reg["global"]
    if salida.exists():
        shutil.rmtree(salida)
    salida.mkdir(parents=True)
    for d in ("css", "js", "assets"):
        shutil.copytree(raiz / d, salida / d)
    (salida / ".nojekyll").touch()
    neutro = _html(raiz / "plantilla/raiz.html", V=version)
    (salida / "index.html").write_text(neutro, encoding="utf-8")
    (salida / "404.html").write_text(neutro, encoding="utf-8")
    import bienvenida  # aquí y no arriba: bienvenida importa este módulo
    resumen, asistencias, bienvenidas = [], {}, {}
    enviadas = json.loads((raiz / "estado/bienvenidas-enviadas.json").read_text(encoding="utf-8")) if (raiz / "estado/bienvenidas-enviadas.json").exists() else {}
    for c in reg["cursos"]:
        origen, destino = raiz / "cursos" / c["id"], salida / sitio_ruta(c)
        destino.mkdir(parents=True)
        for d in ("config", "data"):
            if (origen / d).exists():
                shutil.copytree(origen / d, destino / d)
        cfg_est = destino / "config/contenido.json"
        encuesta = c.get("encuesta") or g.get("encuestaSatisfaccion")  # la del curso (docentes propios) manda sobre la general
        if encuesta and cfg_est.exists():  # la página de cada curso la muestra al terminar
            ce = json.loads(cfg_est.read_text(encoding="utf-8"))
            ce["encuesta"] = encuesta
            cfg_est.write_text(json.dumps(ce, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if (origen / "cronograma.ics").exists():
            shutil.copy(origen / "cronograma.ics", destino / "cronograma.ics")
        if (origen / "estado/error.json").exists():  # solo lo lee el sitio base de administración
            (destino / "estado").mkdir()
            shutil.copy(origen / "estado/error.json", destino / "estado/error.json")
        if (origen / "estado/asistencia.json").exists():  # el hub recibe el resumen completo; el estudiante, solo las filas por huella de su cédula: sin nombres, sin número de lista, sin seguimiento interno
            asistencias[c["id"]] = origen / "estado/asistencia.json"
            a = json.loads(asistencias[c["id"]].read_text(encoding="utf-8"))
            publica = {k: a[k] for k in ("actualizado", "programadas", "dictadas", "permitidas", "estudiantes", "sal") if k in a}
            publica["lista"] = sorted(({k: x.get(k) for k in ("clave", "estado", "asistio", "faltas", "quedan", "porcentaje", "marcas")} for x in a["lista"] if x.get("clave")), key=lambda x: x["clave"])  # sin el orden del Excel, que sería el orden alfabético de los nombres
            (destino / "asistencia.json").write_text(json.dumps(publica, ensure_ascii=False), encoding="utf-8")
        else:  # sin asistencia aún: un archivo vacío evita el 404 en la consola del navegador y la página oculta «Mi asistencia»
            (destino / "asistencia.json").write_text('{"lista": []}', encoding="utf-8")
        texto = bienvenida.del_curso(c, g, raiz) if c.get("teams") else None
        if texto:  # el texto es el mismo que publica el flujo; solo la vista previa del sitio de administración, nunca los identificadores de Teams
            bienvenidas[c["id"]] = texto
        desc = f"Cuándo es tu próxima clase, quién la dicta y el enlace para entrar. {c['programa']}."
        (destino / "index.html").write_text(_html(
            raiz / "plantilla/curso.html", V=version, BASE="../../", ID=c["id"], NOMBRE=_esc(con_tipo(c["programaCorto"], c["tipo"])), DESC=_esc(desc)), encoding="utf-8")
        resumen.append({"id": c["id"], "periodo": c.get("periodo", ""), "cohorte": c.get("cohorte", ""), "ruta": sitio_ruta(c), "tieneDatos": (origen / "data/data.json").exists(),
                        "tieneError": (origen / "estado/error.json").exists(), "tieneAsistencia": c["id"] in asistencias, "tieneNovedades": (origen / "estado/novedades.json").exists(), "tieneCambios": (origen / "estado/cambios.json").exists(), "bienvenida": c["id"] in bienvenidas, "bienvenidaEnviada": enviadas.get(c["id"], {}).get("fecha", ""), "programa": con_tipo(c["programa"], c["tipo"]), "programaCorto": con_tipo(c["programaCorto"], c["tipo"]), "tipo": c["tipo"], "encuesta": c.get("encuesta", ""),
                        "urlPaginaOficial": c.get("urlPaginaOficial", ""), "carpetaSharePoint": quote(f"{base_sharepoint(c['carpeta'], g)}/{c['carpeta']}", safe=":/")})
    if len(g.get("adminCodigo", "")) < 10:
        raise SystemExit("Falta el secreto ADMIN_CODIGO (mínimo 10 caracteres): el código del hub ya no está en el repositorio.")
    hub = salida / "g" / g["adminCodigo"]
    hub.mkdir(parents=True)
    (hub / "informe").mkdir()  # plantilla y guía del informe de gestión: solo el hub las ofrece
    for nombre in ("Plantilla_Informe_de_gestion.docx", "Guia_para_diligenciar_el_informe.docx"):
        shutil.copy(raiz / "plantilla/informe" / nombre, hub / "informe" / nombre)
    cambios = [c["id"] for c in reg["cursos"] if (raiz / "cursos" / c["id"] / "estado/cambios.json").exists()]
    if cambios:  # historial de cambios de fecha de cada curso: alimenta las novedades del informe
        (hub / "cambios").mkdir()
        for cid in cambios:
            shutil.copy(raiz / "cursos" / cid / "estado/cambios.json", hub / "cambios" / f"{cid}.json")
    if asistencias:
        (hub / "asistencia").mkdir()
        for cid, arch in asistencias.items():
            shutil.copy(arch, hub / "asistencia" / f"{cid}.json")
    novedades = [c["id"] for c in reg["cursos"] if (raiz / "cursos" / c["id"] / "estado/novedades.json").exists()]
    if novedades:  # pago de docentes: solo el sitio de administración las ve, nunca la página de estudiantes
        (hub / "novedades").mkdir()
        for cid in novedades:
            shutil.copy(raiz / "cursos" / cid / "estado/novedades.json", hub / "novedades" / f"{cid}.json")
    if bienvenidas:
        (hub / "bienvenida").mkdir()
        for cid, texto in bienvenidas.items():
            (hub / "bienvenida" / f"{cid}.json").write_text(json.dumps({"mensaje": texto}, ensure_ascii=False), encoding="utf-8")
    enlace = lambda carpeta: quote(f"{base_sharepoint(carpeta, g)}/{carpeta}", safe=":/")
    leer = lambda nombre, defecto: json.loads((raiz / "estado" / nombre).read_text(encoding="utf-8")) if (raiz / "estado" / nombre).exists() else defecto
    reciente = max(reg["cursos"], key=lambda c: c.get("periodo", ""))["carpeta"].split("/")[0] if reg["cursos"] else ""
    sin = [dict(x, enlace=enlace(x["carpeta"])) for x in leer("sin-registrar.json", []) if not resolver(x["carpeta"], reg)]
    meta = {"cursos": resumen, "sharepointBase": quote(g["sharepointBase"], safe=":/"), "carpetaActual": enlace(reciente), "nombreCarpetaActual": reciente,
            "sinRegistrar": sin, "formularioRegistro": g.get("formularioRegistro", ""), "formularioBienvenida": g.get("formularioBienvenida", ""), "preguntasBienvenida": g.get("preguntasBienvenida", {}), "encuestaSatisfaccion": g.get("encuestaSatisfaccion", ""), "plantillaEncuesta": g.get("plantillaEncuesta", ""), "registro": dict(leer("registro.json", {"error": None, "avisos": [], "actualizado": ""}), enlace=(quote(g["registroUrl"], safe=":/") if g.get("registroUrl") else enlace(g["registroRuta"]) if g.get("registroRuta") else "") + "?web=1")}
    (hub / "cursos.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    empacar_skill(RAIZ, hub / "skill-asistencia-teams.zip")  # código del repositorio, no datos del curso
    (hub / "index.html").write_text(_html(raiz / "plantilla/hub.html", V=version, BASE="../../"), encoding="utf-8")
    if vercel:
        preparar_vercel(salida, reg, raiz)
    if redirigir:
        redirigir_paginas(salida, g["urlSitio"])
    return salida


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    cmd = sys.argv[1]
    if cmd == "resolver":
        r = resolver(sys.argv[2])
        if not r:
            print("Curso no registrado", file=sys.stderr)
            sys.exit(3)
        print(r)
    elif cmd == "sincronizar":
        sincronizar()
    elif cmd == "recibir":
        recibir(sys.argv[2], salida=os.environ.get("GITHUB_OUTPUT"))
    elif cmd == "registro":
        avisos, cambios = aplicar_registro(sys.argv[2])
        print("\n".join(cambios) or "Sin cambios en el registro.")
        print("\n".join(f"::warning::{a}" for a in avisos))
    elif cmd == "asistencia":  # cursos.py asistencia fuente.json CURSO
        try:
            r, cambio = aplicar_asistencia(json.loads(Path(sys.argv[2]).read_text(encoding="utf-8")), RAIZ / "cursos" / sys.argv[3])
        except SinEstudiantes as e:  # curso nuevo con el Excel recién creado: aviso, no falla (el estado anterior se conserva)
            print(f"::notice::{e} La asistencia de {sys.argv[3]} se publicará cuando haya estudiantes.")
            return
        except ValueError as e:
            sys.exit(f"::error::{e}")
        print(f"Asistencia de {sys.argv[3]}: {r['estudiantes']} estudiantes, {r['dictadas']} de {r['programadas']} clases dictadas. " + ("Actualizada." if cambio else "Sin cambios."))
    elif cmd == "sinregistrar":
        p = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8")).get("client_payload") or {}
        if isinstance(p, dict) and p.get("ruta"):
            anotar_sin_registrar(p["ruta"])
    elif cmd == "sitio":
        args = [a for a in sys.argv[3:] if not a.startswith("--")]
        armar_sitio(sys.argv[2], args[0] if args else "dev", redirigir="--redirigir" in sys.argv, vercel="--vercel" in sys.argv)
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
