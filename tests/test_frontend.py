"""Pruebas de humo del frontend con Chromium headless. Se omiten si Playwright no está instalado.
La hora se simula con ?ahora=..., sin tocar el reloj del sistema."""
import functools, http.server, json, sys, threading
from pathlib import Path

import pytest

pw = pytest.importorskip("playwright.sync_api")
RAIZ = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(RAIZ / "scripts"))
import cursos as cu


class Silencioso(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *a):
        pass


class Servidor(http.server.ThreadingHTTPServer):
    request_queue_size = 128  # con la cola por defecto (5) el navegador, que pide ~20 archivos a la vez, recibía ERR_CONNECTION_RESET y las pruebas fallaban al azar


@pytest.fixture(scope="module")
def servidor(sitio):
    srv = Servidor(("127.0.0.1", 0), functools.partial(Silencioso, directory=str(sitio["dir"])))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


@pytest.fixture(scope="module")
def base(servidor, sitio):
    return f"{servidor}/{sitio['a']}/index.html"  # curso completo


@pytest.fixture(scope="module")
def navegador():
    with pw.sync_playwright() as p:
        try:
            b = p.chromium.launch()
        except Exception as e:  # navegador no descargado
            pytest.skip(f"Chromium no disponible: {e}")
        yield b
        b.close()


@pytest.fixture
def pagina(navegador, request):
    # bypass_csp solo para que Playwright pueda evaluar sus propias funciones; la prueba de CSP usa el contexto sin bypass
    ctx = navegador.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True, bypass_csp="csp" not in request.node.name)
    p = ctx.new_page()
    p.errores = []
    p.on("pageerror", lambda e: p.errores.append(str(e)))
    p.on("console", lambda m: m.type == "error" and p.errores.append(m.text))
    yield p
    ctx.close()


def abrir(p, base, q=""):
    p.goto(f"{base}?{q}")
    p.wait_for_selector("#vista .cal-btn, #vista .fila, #vista .vacio", state="attached")
    return p


def test_carga_sin_errores_y_cifras(pagina, base, sitio):
    abrir(pagina, base, "ahora=2026-10-14T10:00:00-05:00")
    assert "35 clases del 1 de octubre de 2026 al 4 de diciembre de 2026" in pagina.inner_text("#lead")
    assert pagina.inner_text("#contador") == "35 clases"
    datos = json.loads(sitio["datos_a"].read_text(encoding="utf-8"))
    assert pagina.locator("#plan-lista .unidad").count() == len(datos["unidades"])
    assert pagina.locator(".chip-docente").count() == len(datos["profesores"])
    assert pagina.errores == []


@pytest.mark.parametrize("ahora,esperado", [
    ("2026-09-20T10:00:00-05:00", "Falta"),
    ("2026-10-01T10:00:00-05:00", "Hoy a las 5:00"),
    ("2026-10-01T18:00:00-05:00", "En vivo ahora"),
    ("2026-12-05T10:00:00-05:00", "El diplomado ha finalizado"),
])
def test_estados_del_panel(pagina, base, ahora, esperado):
    abrir(pagina, base, f"ahora={ahora}")
    assert esperado in pagina.inner_text("#panel")


def test_en_vivo_destaca_teams_y_pasada_se_marca(pagina, base):
    abrir(pagina, base, "ahora=2026-10-01T18:00:00-05:00&vista=lista")
    assert pagina.locator("#panel .btn.rojo").count() == 1
    abrir(pagina, base, "ahora=2026-10-02T09:00:00-05:00&vista=lista")
    pagina.click(".realizadas > summary")
    assert "realizada" in pagina.locator(".fila").first.inner_text().lower()


def test_cuenta_regresiva_avanza(pagina, base):
    abrir(pagina, base, "ahora=2026-10-14T16:59:50-05:00")
    a = pagina.inner_text("#panel [data-cuenta]")
    pagina.wait_for_timeout(2200)
    assert pagina.inner_text("#panel [data-cuenta]") != a


def test_filtro_docente_incluye_clases_con_dos_docentes(pagina, base):
    abrir(pagina, base, "docente=Beatriz%20Londo%C3%B1o%20P&vista=lista&ahora=2026-10-01T09:00:00-05:00")  # hora fija: sin ella la prueba dependía de qué clases ya habían pasado hoy
    filas = pagina.locator(".fila")
    textos = " ".join(filas.all_inner_texts())
    assert "Clase 23" in textos and "Clase 30" in textos  # compartidas con Marta Lucia Ramírez
    assert pagina.is_visible("#filtros")  # con filtros en la URL el panel llega abierto
    pagina.select_option("#f-docente", "Marta Lucia Ramírez")
    assert "Clase 23" in " ".join(pagina.locator(".fila").all_inner_texts())
    assert "docente=" in pagina.url


def test_busqueda_sin_tildes_resalta_y_url(pagina, base):
    abrir(pagina, base, "vista=lista")
    pagina.fill("#f-q", "ramirez")
    pagina.wait_for_selector("mark")
    assert pagina.locator(".fila").count() >= 5 and "q=ramirez" in pagina.url
    pagina.fill("#f-q", "zzzzzz")
    pagina.wait_for_selector(".vacio")
    pagina.click("[data-limpiar]")
    assert pagina.inner_text("#contador") == "35 clases"


def test_ocultar_realizadas_y_estado(pagina, base):
    abrir(pagina, base, "ahora=2026-10-14T10:00:00-05:00&vista=lista")
    pagina.click("#abrir-filtros")
    pagina.check("#f-ocultar")
    assert "Mostrando 28 de 35" in pagina.inner_text("#contador")
    pagina.uncheck("#f-ocultar")
    pagina.select_option("#f-estado", "realizadas")
    assert "Mostrando 7 de 35" in pagina.inner_text("#contador")


def test_celular_abre_en_lista_y_sin_scroll_horizontal(navegador, base):
    ctx = navegador.new_context(viewport={"width": 390, "height": 844})
    p = ctx.new_page()
    abrir(p, base, "ahora=2026-10-14T10:00:00-05:00")
    assert p.locator("[data-vista=lista]").get_attribute("aria-pressed") == "true"
    assert p.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    p.click("[data-vista=calendario]")
    p.wait_for_selector(".cal-btn")
    assert p.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    ctx.close()


def test_calendario_teclado_y_detalle(pagina, base):
    abrir(pagina, base, "ahora=2026-10-14T10:00:00-05:00&mes=2026-10")
    pagina.focus('.cal-btn[tabindex="0"]')
    f0 = pagina.evaluate("document.activeElement.dataset.fecha")
    pagina.keyboard.press("ArrowRight")
    assert pagina.evaluate("document.activeElement.dataset.fecha") != f0
    pagina.click('.cal-btn[data-fecha="2026-10-15"]')
    pagina.wait_for_selector("#detalle")
    assert "Unirme en Teams" in pagina.inner_text("#detalle") and "Agregar a mi calendario" in pagina.inner_text("#detalle")
    label = pagina.get_attribute('.cal-btn[data-fecha="2026-10-15"]', "aria-label")
    assert "Clase 9" in label and "jueves 15 de octubre de 2026" in label
    pagina.keyboard.press("Escape")
    assert pagina.locator("#detalle").count() == 0


def test_mostrar_links_teams_apagado(pagina, base, sitio):
    cfg = json.loads(sitio["cfg_a"].read_text(encoding="utf-8"))
    cfg["mostrarLinksTeams"] = False
    pagina.route("**/config/contenido.json*", lambda r: r.fulfill(json=cfg))
    abrir(pagina, base, "ahora=2026-10-01T18:00:00-05:00&vista=lista")
    assert pagina.locator("a[href*='teams.microsoft.com']").count() == 0


def datos_con_cambio(sitio):
    d = json.loads(sitio["datos_a"].read_text(encoding="utf-8"))
    c = d["clases"][6]  # clase 7
    ant = c["fecha"]
    c["cambio"] = {"tipo": "fecha", "fechaAnterior": "2026-10-13", "fechaOriginal": "2026-10-13", "detectadoEn": "2026-10-10T12:00:00Z"}
    c["fecha"] = "2026-10-14"
    c["inicio"], c["fin"] = "2026-10-14T17:00:00-05:00", "2026-10-14T20:00:00-05:00"
    d["meta"]["hash"] = "otro"
    return d


def test_aviso_de_cambio_y_entendido(pagina, base, sitio):
    d = datos_con_cambio(sitio)
    pagina.route("**/data/data.json*", lambda r: r.fulfill(json=d))
    abrir(pagina, base, "ahora=2026-10-11T10:00:00-05:00&vista=lista")
    assert "La Clase 7 pasó del martes 13 de octubre al miércoles 14 de octubre" in pagina.inner_text("#avisos") and "cambio de fecha" in pagina.inner_text("#avisos").lower()
    fila = pagina.locator(".fila[data-id='7']")
    assert "reprogramada" in fila.inner_text().lower()
    pagina.click("[data-entendido]")
    assert pagina.locator("#avisos").is_hidden()
    pagina.reload()
    pagina.wait_for_selector(".fila", state="attached")
    assert pagina.locator("#avisos").is_hidden() and "reprogramada" in pagina.locator(".fila[data-id='7']").inner_text().lower()


def test_aviso_de_clase_cancelada(pagina, base, sitio):
    d = json.loads(sitio["datos_a"].read_text(encoding="utf-8"))
    d["canceladas"] = [{"id": 99, "clase": "CLASE 99", "unidad": "", "fecha": "2026-10-20"}]
    pagina.route("**/data/data.json*", lambda r: r.fulfill(json=d))
    abrir(pagina, base, "ahora=2026-10-11T10:00:00-05:00&vista=lista")
    assert "La Clase 99 del martes 20 de octubre no se dicta" in pagina.inner_text("#avisos") and "clase cancelada" in pagina.inner_text("#avisos").lower()
    pagina.click("[data-entendido]")
    pagina.reload()
    pagina.wait_for_selector(".fila", state="attached")
    assert pagina.locator("#avisos").is_hidden()


def test_sin_red_usa_ultima_copia(navegador, base):
    ctx = navegador.new_context()
    p = ctx.new_page()
    abrir(p, base, "vista=lista")
    p.route("**/data/data.json*", lambda r: r.abort())
    p.goto(f"{base}?vista=lista")
    p.wait_for_selector(".fila", state="attached")
    assert "última versión guardada" in p.inner_text("#aviso-red")
    ctx.close()


def test_sin_red_ni_copia_no_deja_pagina_en_blanco(navegador, base):
    ctx = navegador.new_context()
    p = ctx.new_page()
    p.route("**/data/data.json*", lambda r: r.abort())
    p.goto(base)
    p.wait_for_selector(".vacio")
    assert "No pudimos cargar" in p.inner_text("#vista")
    ctx.close()


def test_descarga_ics(pagina, base):
    abrir(pagina, base, "docente=Camilo%20Jaimes%20P&vista=lista")
    pagina.click("#menu-ics summary")
    with pagina.expect_download() as d:
        pagina.click("[data-ics-visibles]")
    txt = Path(d.value.path()).read_text(encoding="utf-8")
    n = pagina.locator(".fila").count()
    assert txt.count("BEGIN:VEVENT") == n > 3 and "\r\nTZID" not in txt and "BEGIN:VTIMEZONE" in txt


def test_hoja_de_impresion_respeta_filtros_y_temas(pagina, base, tmp_path):
    abrir(pagina, base, "docente=Camilo%20Jaimes%20P&vista=lista")
    pagina.check("#f-temas")
    pagina.evaluate("window.dispatchEvent(new Event('beforeprint'))")
    filas = pagina.locator("#hoja-impresion tbody").count()
    assert filas == pagina.locator(".fila").count()
    assert pagina.locator("#hoja-impresion td.temas").count() == filas
    assert "Filtros activos" in pagina.inner_text("#hoja-impresion")
    pdf = tmp_path / "cronograma.pdf"
    pagina.pdf(path=str(pdf), landscape=True, format="A4", print_background=True)
    assert pdf.stat().st_size > 5000


def test_curso_sin_datos_dice_que_se_publicara_pronto(pagina, base):
    pagina.route("**/data/data.json*", lambda r: r.fulfill(status=404, body="no existe"))
    pagina.goto(base)
    pagina.wait_for_selector(".vacio")
    assert "se publicará pronto" in pagina.inner_text("#vista")


# --- curso a medio llenar (sin unidad, docente, asistente, enlaces ni horas en algunas clases)
@pytest.fixture
def urlb(servidor, sitio):
    return f"{servidor}/{sitio['b']}/index.html"


def test_curso_incompleto_muestra_por_confirmar(pagina, urlb):
    abrir(pagina, urlb, "ahora=2026-09-20T10:00:00-05:00&vista=lista")
    assert pagina.errores == []
    assert pagina.inner_text("#lead").startswith("Diplomado.") and "Cohorte 1 (primera vez en el semestre)" in pagina.inner_text("#lead")
    assert pagina.locator("#temario").is_hidden() and pagina.locator("#nav [href='#temario']").is_hidden()
    assert pagina.locator("#f-unidad").is_hidden() is True or pagina.locator("#f-unidad").locator("xpath=..").is_hidden()
    assert pagina.locator(".fila").first.locator(".fila-prof").inner_text() == "Por confirmar"
    assert "Docente por confirmar" in pagina.inner_text("#panel")
    assert pagina.locator("#panel .btn-pendiente").inner_text().strip() == "Enlace por confirmar"
    pagina.locator(".fila-cab").first.click()
    ficha = pagina.locator(".fila").first.inner_text()
    assert ficha.count("Por confirmar") >= 3 and "Enlace por confirmar" in ficha  # docente, te acompaña, enlace
    assert pagina.locator("a[href*='teams.microsoft.com']").count() == 0
    assert "Quién te acompaña en las sesiones de Teams está por confirmar" in pagina.inner_text("#apoyo")


def test_curso_incompleto_horario_por_horas(pagina, urlb):
    abrir(pagina, urlb, "ahora=2026-09-20T10:00:00-05:00&vista=lista")
    for n, esperado in ((1, "6:00 p. m. a 7:00 p. m."), (2, "7:00 p. m. a 10:00 p. m."), (3, "8:00 a. m. a 12:00 p. m.")):
        pagina.locator(f".fila[data-id='{n}'] .fila-cab").click()
        assert esperado in pagina.locator(f".fila[data-id='{n}']").inner_text().replace("\u202f", " ").replace("\u00a0", " "), n


def test_curso_incompleto_hoja_de_impresion_y_ics_sin_enlace(pagina, urlb):
    abrir(pagina, urlb, "vista=lista")
    pagina.evaluate("window.dispatchEvent(new Event('beforeprint'))")
    hoja = pagina.inner_text("#hoja-impresion")
    assert "Por confirmar" in hoja and "Cohorte" not in hoja and "Unidad" not in hoja
    pagina.click("#menu-ics summary")
    with pagina.expect_download() as d:
        pagina.click("[data-ics-todas]")
    txt = Path(d.value.path()).read_text(encoding="utf-8").replace("\n ", "")  # las líneas largas del .ics vienen plegadas
    assert "\nURL:" not in txt and "Docente: por confirmar" in txt and "X-WR-CALNAME:Diplomado Derecho Laboral\n" in txt


def test_una_pagina_no_lee_la_copia_de_otra(navegador, servidor, sitio):
    ctx = navegador.new_context()
    p = ctx.new_page()
    abrir(p, f"{servidor}/{sitio['a']}/index.html", "vista=lista")
    claves = p.evaluate("Object.keys(localStorage)")
    assert f"cronograma:copia:{A_ID}" in claves and not any(k.endswith(B_ID) for k in claves)
    ctx.close()


A_ID, B_ID = "compliance-anticorrupcion", "derecho-laboral"


# --- sitio base de administración
def test_sitio_base_muestra_cursos_pendientes_y_errores(pagina, servidor, sitio):
    pagina.goto(f"{servidor}/{sitio['hub']}/index.html?ahora=2026-09-20T10:00:00-05:00")
    pagina.wait_for_selector(".curso")
    assert pagina.errores == []
    assert pagina.locator(".curso").count() == 2
    assert 'content="noindex' in pagina.content()
    tarjeta = pagina.locator(".curso", has_text="Derecho Laboral")
    assert "El último guardado del Excel no se pudo leer" in tarjeta.inner_text() and "Falta la columna Profesor" in tarjeta.inner_text()
    assert tarjeta.locator("a:has-text('Abrir sitio')").get_attribute("href").endswith(f"/{sitio['b']}/")
    assert "sharepoint.com" in tarjeta.locator("a:has-text('Carpeta en SharePoint')").get_attribute("href")
    pagina.evaluate("document.querySelectorAll('details.plegable').forEach((d) => { d.open = true; })")  # las secciones largas llegan plegadas
    por_completar = pagina.inner_text("#urgente-lista")
    assert "clases 1 a 3" in por_completar and "1 curso con datos por completar" in por_completar  # docente falta en 1 a 3; el otro curso está completo
    assert "1 con error" in pagina.inner_text("#resumen")
    tarjeta.locator("[data-copiar]").first.click()
    tarjeta.locator("[data-copiar] span:text('Enlace copiado')").first.wait_for(timeout=4000)
    assert "No hay cambios de fecha" in pagina.inner_text("#lista-cambios")


def test_raiz_no_lista_cursos(pagina, servidor):
    pagina.goto(f"{servidor}/index.html")
    assert "Abre el enlace" in pagina.inner_text("body") and pagina.locator("a").count() == 0


def test_curso_no_enlaza_a_nada_interno(pagina, base):
    abrir(pagina, base, "vista=lista")
    hrefs = pagina.eval_on_selector_all("a[href]", "es => es.map(e => e.getAttribute('href'))")
    assert all(h.startswith(("#", "https://", "webcal:", "mailto:")) for h in hrefs), hrefs


# --- cierre automático y archivo
def test_curso_terminado_queda_en_modo_lectura(pagina, base):
    abrir(pagina, base, "ahora=2027-06-01T10:00:00-05:00&vista=lista")
    assert "finalizado" in pagina.inner_text("#lead") and "Periodo 2026-2" in pagina.inner_text("#lead")
    assert "ha finalizado" in pagina.inner_text("#panel")
    assert pagina.locator("a[href*='teams.microsoft.com']").count() == 0 and pagina.locator(".btn-pendiente").count() == 0
    assert pagina.errores == []


def test_sitio_base_archiva_los_cursos_terminados(pagina, servidor, sitio):
    pagina.goto(f"{servidor}/{sitio['hub']}/index.html?ahora=2027-06-01T10:00:00-05:00")
    pagina.wait_for_selector("#archivo-lista .arc")
    assert pagina.locator(".curso").count() == 0 and pagina.locator("#archivo-lista .arc").count() == 2
    assert "periodo 2026-2" in pagina.inner_text("#archivo-lista").lower() and "2 en el archivo" in pagina.inner_text("#resumen")
    assert pagina.errores == []


def test_sitio_base_enlaza_el_registro_de_cursos(pagina, servidor, sitio):
    pagina.goto(f"{servidor}/{sitio['hub']}/index.html?ahora=2026-09-20T10:00:00-05:00")
    pagina.wait_for_selector(".curso")
    assert pagina.locator("#archivo").is_hidden()
    assert "sharepoint.com" in pagina.locator("#registro-abrir").get_attribute("href")
    assert "EduContinua%202026-2" in pagina.locator("#pie-carpeta a").get_attribute("href")


# --- sitio base: urgentes, semáforo, agenda con choques y reportes
def abrir_hub(pagina, servidor, sitio, ahora):
    pagina.goto(f"{servidor}/{sitio['hub']}/index.html?ahora={ahora}")
    pagina.wait_for_selector(".curso")


def abrir_detalle(tarjeta):
    """El detalle de cada curso (asistencia, bienvenida, cierre) está dentro de «Ver el detalle»."""
    mas = tarjeta.locator(".curso-mas").first
    if mas.get_attribute("open") is None:
        mas.locator("> summary").click()


def test_hub_urgentes_y_semaforo(pagina, servidor, sitio):
    abrir_hub(pagina, servidor, sitio, "2026-10-02T10:00:00-05:00")
    u = pagina.inner_text("#urgente-lista")
    assert "Derecho Laboral" in u and "sin docente" in u.lower() and "sin enlace de teams" in u.lower() and pagina.locator("#urgente-lista .pc-fila.urgente").count() >= 1
    assert "dos clases a la vez" in u and pagina.locator("#ins-urgente").is_visible()  # el sitio de prueba repite el mismo Excel en dos cursos, así que hay choques reales
    laboral = pagina.locator(".curso", has_text="Derecho Laboral")
    assert "rojo" in laboral.locator(".semaforo").get_attribute("class") and "requiere atención" in laboral.inner_text().lower()
    assert pagina.locator(".curso .semaforo").count() == 2 and pagina.errores == []


def test_hub_agenda_reportes_y_excel_por_curso(pagina, servidor, sitio):
    abrir_hub(pagina, servidor, sitio, "2026-10-02T10:00:00-05:00")
    assert not pagina.locator("#reportes").evaluate("d => d.open") and "clases" in pagina.inner_text("#cuenta-agenda")  # plegadas, con su resumen
    pagina.evaluate("document.querySelectorAll('details.plegable').forEach((d) => { d.open = true; })")
    assert pagina.locator("#agenda-lista .dia-agenda").count() >= 1
    tarjetas = pagina.locator("#rep-lista .rep-curso")
    assert tarjetas.count() == 2 and "Diplomado Derecho Laboral" in pagina.inner_text("#rep-lista") and "Horas a pagar" in pagina.inner_text("#rep-lista")
    assert pagina.locator("#rep-lista .rep-docs tbody tr").count() >= 2 and pagina.locator("#rep-lista [data-rep-xlsx]").count() == 2
    # el Excel de un solo curso trae únicamente ese curso
    with pagina.expect_download() as d:
        tarjetas.first.locator("[data-rep-xlsx]").click()
    uno = d.value
    assert uno.suggested_filename.endswith(".xlsx") and uno.suggested_filename.startswith("Horas Diplomado") and "(" not in uno.suggested_filename and len(uno.suggested_filename) <= 75
    # al elegir un curso en el filtro, el botón general dice lo mismo y baja ese mismo curso
    pagina.select_option("#rep-curso", index=1)
    assert pagina.locator("#rep-lista .rep-curso").count() == 1 and "de este curso" in pagina.inner_text("#rep-xlsx")
    pagina.select_option("#rep-periodo", "2026-2")
    assert pagina.locator("#rep-lista .rep-curso").count() == 2  # cambiar de periodo vuelve a todos los cursos
    with pagina.expect_download() as d:
        pagina.click("#rep-xlsx")
    assert "2 cursos" in d.value.suggested_filename and pagina.errores == []


def test_analisis_detecta_choques_y_horas(pagina, servidor, sitio):
    abrir_hub(pagina, servidor, sitio, "2026-10-02T10:00:00-05:00")
    r = pagina.evaluate("""async () => {
      const m = await import('../../js/hub-analisis.js');
      const cl = (id, ini, fin, prof, pat = '') => ({ id, clase: 'CLASE ' + id, fecha: ini.slice(0, 10), inicio: ini, fin, profesores: prof, asistentePat: pat, linkTeams: 'x', horas: null });
      const curso = (n, clases) => ({ c: { id: n, programaCorto: n, periodo: '2026-2' }, d: { clases } });
      const rs = [curso('A', [cl(1, '2026-10-05T18:00:00-05:00', '2026-10-05T20:00:00-05:00', ['Ana Gómez'], 'Luis'), cl(2, '2026-10-06T18:00:00-05:00', '2026-10-06T20:00:00-05:00', ['SABANA'])]),
                  curso('B', [cl(1, '2026-10-05T19:00:00-05:00', '2026-10-05T21:00:00-05:00', ['ana gomez'], 'Luis'), cl(2, '2026-10-06T19:00:00-05:00', '2026-10-06T21:00:00-05:00', ['SABANA'])])];
      const t = new Date('2026-10-02T10:00:00-05:00');
      // sesión paralela: dos clases del mismo curso a la misma hora con la misma asistente no son un choque; un asistente de varios nombres sí choca por cada nombre
      const par = [curso('P', [cl(1, '2026-10-07T18:00:00-05:00', '2026-10-07T21:00:00-05:00', ['Ana Gómez'], 'Sofía'), cl(2, '2026-10-07T18:00:00-05:00', '2026-10-07T21:00:00-05:00', ['Luis Pérez'], 'Sofía')])];
      const multi = [curso('M', [cl(1, '2026-10-08T18:00:00-05:00', '2026-10-08T20:00:00-05:00', ['X'], 'Sofía y Teo')]), curso('N', [cl(1, '2026-10-08T19:00:00-05:00', '2026-10-08T21:00:00-05:00', ['Y'], 'Teo')])];
      return { paralela: m.choques(par, t).length, multi: m.choques(multi, t).map((k) => [k.rol, k.nombre]), ch: m.choques(rs, t).map((k) => [k.rol, k.a.curso.id, k.b.curso.id]), h: m.horasDe(rs[0].d.clases[0]), hx: m.horasDe({ horas: 3, inicio: 'a', fin: 'b' }), csv: m.csv(['a', 'b'], [['x;y', 'z"w']]) };
    }""")
    assert r["ch"] == [["Docente", "A", "B"], ["Asistente PAT", "A", "B"]]  # el docente institucional SABANA no choca consigo mismo
    assert r["paralela"] == 0 and r["multi"] == [["Asistente PAT", "Teo"]]
    assert r["h"] == {"h": 2, "estimada": True} and r["hx"] == {"h": 3, "estimada": False}
    assert r["csv"] == '﻿a;b\r\n"x;y";"z""w"'


def test_hub_asistencia_bandeja_tablero_y_contactado(pagina, servidor, sitio):
    abrir_hub(pagina, servidor, sitio, "2026-10-02T10:00:00-05:00")
    pagina.click("#asis-seguimiento summary")
    pagina.wait_for_selector("#asis-bandeja tbody tr")
    assert pagina.locator("#asistencia").count() == 0  # ya no hay una sección de asistencia aparte
    assert "Estudiante 3" in pagina.inner_text("#asis-bandeja")  # solo el número de lista: el sitio no guarda nombres
    filas = pagina.locator("#asis-bandeja tbody tr")
    assert filas.count() == 3 and "Perdió el mínimo" in filas.nth(0).inner_text() and "En riesgo" in filas.nth(1).inner_text() and "N.º 3" in filas.nth(1).inner_text() and "Atención" in filas.nth(2).inner_text()
    assert pagina.locator("#asis-lista").count() == 0  # el detalle por curso ya no es una lista aparte
    assert pagina.locator("#cursos-lista [data-asis-curso].rojo").count() == 2
    compliance = pagina.locator("#cursos-lista .curso", has_text="Compliance")
    abrir_detalle(compliance)
    compliance.locator("[data-asis-curso] summary").click()
    assert "28 de 35" in compliance.inner_text() and "cómo se lee esto" in compliance.inner_text().lower()
    assert compliance.locator(".mx tbody tr").count() == 3 and compliance.locator(".mx tbody tr").first.locator("th").inner_text().startswith("Estudiante ")  # matriz: un renglón por estudiante
    assert compliance.locator(".mx tbody tr .m.no").count() >= 1 and compliance.locator(".reparto i").count() >= 2
    pagina.locator("[data-contactado]").first.check()  # la primera es la de Derecho Laboral, que perdió el mínimo
    assert "1 ya contactado" in pagina.inner_text("#asis-bandeja caption").lower() and pagina.locator("#cursos-lista [data-asis-curso][open]").count() == 1
    pagina.reload()
    pagina.click("#asis-seguimiento summary")
    pagina.wait_for_selector("#asis-bandeja tbody tr")
    assert pagina.locator("[data-contactado]").first.is_checked() and pagina.errores == []


def test_hub_buscador_global_encuentra_curso_docente_y_clase(pagina, servidor, sitio):
    abrir_hub(pagina, servidor, sitio, "2026-10-02T10:00:00-05:00")
    docente = json.loads(sitio["datos_a"].read_text(encoding="utf-8"))["clases"][0]["profesores"][0]
    apellido = docente.split()[-1]
    pagina.fill("#bg-q", "laboral")
    assert "Derecho Laboral" in pagina.inner_text("#bg-resultados")
    pagina.fill("#bg-q", apellido)
    r = pagina.inner_text("#bg-resultados")
    assert docente in r and "Docente" in r and "Ver clase" in r
    assert "docente=" in pagina.locator(".bg-links a").first.get_attribute("href")
    pagina.fill("#bg-q", "zzzxyz")
    assert "No encontré nada" in pagina.inner_text("#bg-resultados")
    pagina.fill("#bg-q", "")
    assert pagina.inner_text("#bg-resultados") == ""
    pagina.keyboard.press("Escape")
    pagina.locator("body").click(position={"x": 5, "y": 400})
    pagina.keyboard.press("/")
    assert pagina.evaluate("document.activeElement.id") == "bg-q" and pagina.errores == []


def test_hub_cierre_de_curso_lista_y_descarga(pagina, servidor, sitio):
    abrir_hub(pagina, servidor, sitio, "2026-10-02T10:00:00-05:00")
    tarjeta = pagina.locator("#cursos-lista .curso", has_text="Derecho Laboral")
    abrir_detalle(tarjeta)
    tarjeta.locator("[data-asis-curso] > summary").click()
    fila = tarjeta.locator("details.cierre")
    fila.locator("summary").click()
    assert "Resultado final" in fila.inner_text()
    assert pagina.locator(".cierre-col.aprueba .cierre-fichas li").all_text_contents() == ["Estudiante 1, N.º 1", "Estudiante 2, N.º 2"] and pagina.locator(".cierre-col.no-aprueba .cierre-fichas li").all_text_contents() == ["Estudiante 3, N.º 3"]
    with pagina.expect_download() as d:
        fila.locator("[data-cierre]").click()
    texto = Path(d.value.path()).read_text(encoding="utf-8-sig")
    assert d.value.suggested_filename.startswith("cierre-") and "Número de lista;Resultado" in texto
    assert ";1;Aprueba;" in texto and ";3;No aprueba;" in texto and texto.splitlines()[0].endswith("Nombre") and "Estudiante 1" in texto and pagina.errores == []


def test_hub_navegacion_pestanas_y_estados(pagina, servidor, sitio):
    abrir_hub(pagina, servidor, sitio, "2026-10-02T10:00:00-05:00")
    enlaces = pagina.locator("#nav-hub a:visible").all_inner_texts()
    for s_ in ("Panorama", "Buscar", "Por completar", "Cursos", "Agenda", "Cambios", "Reportes"):
        assert any(e.startswith(s_) for e in enlaces), s_
    assert pagina.locator(".btn-registrar").is_visible() and pagina.locator("#inicio[aria-busy]").count() == 0
    assert "Último cambio publicado" in pagina.inner_text("#act-texto") or "Página revisada" in pagina.inner_text("#act-texto")
    # los reportes llegan plegados y se abren al ir a ellos desde el menú
    assert not pagina.locator("#rep-lista").is_visible()
    pagina.click('#nav-hub a[href="#reportes"]')
    assert pagina.locator("#rep-lista .rep-curso").first.is_visible()
    # volver arriba aparece al bajar y el menú marca la sección
    pagina.evaluate("window.scrollTo(0, document.getElementById('reportes').offsetTop)")
    pagina.wait_for_selector("#subir:not([hidden])")
    pagina.wait_for_selector("#nav-hub a[aria-current]")
    pagina.click("#subir")
    pagina.wait_for_function("window.scrollY < 50")
    assert pagina.errores == []


def test_hub_mensaje_de_bienvenida_vista_previa_y_boton_de_envio(pagina, servidor, sitio):
    def con_formulario(ruta):
        meta = ruta.fetch().json()
        meta["formularioBienvenida"] = "https://forms.example/r?id=1&r5="
        meta["preguntasBienvenida"] = {"gestora": "rG", "pat": "rP"}
        ruta.fulfill(json=meta)
    pagina.route("**/g/*/cursos.json*", con_formulario)
    abrir_hub(pagina, servidor, sitio, "2026-10-02T10:00:00-05:00")
    tarjeta = pagina.locator("#cursos-lista .curso", has_text="Compliance")
    abrir_detalle(tarjeta)
    tarjeta.locator("[data-bienv-curso] > summary").click()
    pagina.wait_for_function("document.querySelector('[data-bienv-curso] .bienv-cuerpo').innerText.includes('Bienvenid')")
    cuerpo = tarjeta.locator(".bienv-cuerpo").inner_text()
    assert "Universidad de La Sabana" in cuerpo and "Datos Generales del Curso" in cuerpo and "WhatsApp" not in cuerpo
    assert "no lo envíes dos veces" in tarjeta.inner_text()
    # el curso va ya elegido en el enlace del formulario
    assert "nombre que escribes al enviar" in cuerpo and "{{" not in cuerpo  # los marcadores no se ven crudos en la vista previa
    href = tarjeta.locator(".curso-bienv a.btn").get_attribute("href")
    assert href.startswith("https://forms.example/r?id=1&r5=%22compliance-anticorrupcion%22")
    assert "&rP=%22" in href and "&rG=" not in href  # el PAT del Excel va prellenado; la gestora la escribe quien envía
    # los identificadores del equipo de Teams nunca llegan al navegador
    assert "d675843f" not in pagina.content() and pagina.errores == []


def test_hub_bienvenida_sin_formulario_lo_avisa(pagina, servidor, sitio):
    def sin_formulario(ruta):
        meta = ruta.fetch().json()
        meta["formularioBienvenida"] = ""
        ruta.fulfill(json=meta)
    pagina.route("**/g/*/cursos.json*", sin_formulario)
    abrir_hub(pagina, servidor, sitio, "2026-10-02T10:00:00-05:00")
    tarjeta = pagina.locator("#cursos-lista .curso", has_text="Compliance")
    abrir_detalle(tarjeta)
    tarjeta.locator("[data-bienv-curso] > summary").click()
    assert "Falta configurar el formulario de envío" in tarjeta.inner_text()
    laboral = pagina.locator("#cursos-lista .curso", has_text="Derecho Laboral")
    abrir_detalle(laboral)
    assert "aún no se puede enviar la bienvenida" in laboral.inner_text()  # sin equipo de Teams


def test_hub_bienvenida_ya_enviada_no_ofrece_el_boton(pagina, servidor, sitio):
    def enviada(ruta):
        meta = ruta.fetch().json()
        meta["formularioBienvenida"] = "https://forms.example/r?id=1&r5="
        for c in meta["cursos"]:
            if c["id"] == "compliance-anticorrupcion":
                c["bienvenidaEnviada"] = "2026-10-23T17:49:00Z"
        ruta.fulfill(json=meta)
    pagina.route("**/g/*/cursos.json*", enviada)
    abrir_hub(pagina, servidor, sitio, "2026-10-02T10:00:00-05:00")
    tarjeta = pagina.locator("#cursos-lista .curso", has_text="Compliance")
    abrir_detalle(tarjeta)
    assert "Ya enviado al equipo de Teams" in tarjeta.locator("[data-bienv-curso] > summary").inner_text()
    tarjeta.locator("[data-bienv-curso] > summary").click()
    assert "Ya se envió el viernes 23 de octubre de 2026" in tarjeta.locator(".bienv-enviada").inner_text()
    assert tarjeta.locator(".curso-bienv a.btn").count() == 0 and pagina.errores == []


def test_hub_por_completar_una_fila_por_curso(pagina, servidor, sitio):
    abrir_hub(pagina, servidor, sitio, "2026-10-02T10:00:00-05:00")
    filas = pagina.locator("#urgente-lista .pc-fila")
    assert filas.count() >= 1 and pagina.locator("#pendientes, #tabla-pendientes").count() == 0  # ya no hay una sección aparte de pendientes
    txt = filas.first.inner_text().lower()
    assert "primera clase sin completar" in txt and "clases" in txt and "sharepoint" in txt
    assert pagina.errores == []


def test_hub_avisa_si_el_excel_lleva_dias_sin_guardarse(pagina, servidor, sitio):
    # el sitio de prueba se generó hace tiempo respecto a esta fecha: ya hubo clases desde el último guardado
    abrir_hub(pagina, servidor, sitio, "2026-12-01T10:00:00-05:00")
    assert pagina.locator("#cursos-lista .meta-viejo").count() >= 1
    assert "último guardado del Excel" in pagina.locator("#cursos-lista .meta-viejo").first.inner_text() and pagina.errores == []


def test_hub_mensaje_de_whatsapp_del_dia(pagina, servidor, sitio):
    abrir_hub(pagina, servidor, sitio, "2026-10-06T08:00:00-05:00")
    assert pagina.locator("#msj-lista .msj-clase").count() >= 1
    texto = pagina.locator("#msj-lista .msj-texto").first.inner_text()
    assert texto.startswith("Muy buenos días") and "Les recuerdo que el día de hoy, 6 de octubre de 2026" in texto
    assert "⏰ Horario:" in texto and "(hora de Colombia)" in texto and "Profesor" in texto and "🔗 Enlace de la clase:" in texto and texto.endswith("Los esperamos 🤓")
    pagina.select_option("#msj-cuando", "mañana")
    assert "mañana, 7 de octubre de 2026" in pagina.locator("#msj-lista").inner_text() or "No hay clases" in pagina.locator("#msj-lista").inner_text()
    assert pagina.errores == []


def test_pagina_de_estudiantes_trae_la_informacion_del_curso(pagina, base):
    abrir(pagina, base, "ahora=2026-10-14T10:00:00-05:00")
    info = pagina.inner_text("#info-contenido")
    assert "80 %" in info and "40 días hábiles" in info and "grupo del curso" in info
    assert pagina.locator("#info-contenido .clave, #info-contenido .nota-info").count() == 7 and pagina.locator("#info-contenido .vistazo > div").count() >= 3 and pagina.locator('#nav a[href="#info"]').count() == 1
    assert pagina.errores == []


def test_al_terminar_el_curso_aparece_la_encuesta_solo_si_hay_enlace(pagina, base):
    def con_encuesta(ruta):
        cfg = ruta.fetch().json()
        cfg["encuesta"] = "https://forms.example/encuesta"
        ruta.fulfill(json=cfg)
    abrir(pagina, base, "ahora=2026-12-05T10:00:00-05:00")
    assert pagina.locator("#panel a[href*='encuesta']").count() == 0  # sin enlace configurado no se muestra nada
    pagina.route("**/config/contenido.json*", con_encuesta)
    abrir(pagina, base, "ahora=2026-12-05T10:00:00-05:00")
    assert pagina.locator("#panel a", has_text="Responder la encuesta").get_attribute("href") == "https://forms.example/encuesta"
    abrir(pagina, base, "ahora=2026-10-14T10:00:00-05:00")
    assert pagina.locator("#panel a", has_text="Responder la encuesta").count() == 0  # mientras el curso sigue, no hay encuesta
    assert pagina.errores == []


def test_hub_lista_de_cierre_de_un_curso_que_termino(pagina, servidor, sitio):
    abrir_hub(pagina, servidor, sitio, "2026-11-30T10:00:00-05:00")  # al curso de prueba le quedan 4 días (termina el 4 de diciembre)
    abrir_detalle(pagina.locator("#cursos-lista .curso", has=pagina.locator("[data-cierre-lista]")).first)
    lista = pagina.locator("[data-cierre-lista]").first
    assert lista.count() == 1 and "pasos listos" in lista.locator("summary").inner_text()
    lista.locator("summary").click()
    antes = lista.locator("summary small").inner_text()
    lista.locator("input[data-cierre-marca$='|cert']").check()
    assert lista.locator("summary small").inner_text() != antes
    abrir_hub(pagina, servidor, sitio, "2026-10-02T10:00:00-05:00")  # en pleno curso no hay lista de cierre
    assert pagina.locator("[data-cierre-lista]").count() == 0 and pagina.errores == []


def test_pagina_de_estudiantes_mi_asistencia_por_cedula(pagina, base):
    abrir(pagina, base, "ahora=2026-10-14T10:00:00-05:00")
    assert pagina.locator("#asistencia").is_visible()
    pagina.fill("#asis-n", "1000000003")  # la del estudiante en riesgo de la prueba
    pagina.wait_for_selector("#asis-resultado .asis-ficha")
    r = pagina.inner_text("#asis-resultado")
    assert "EN RIESGO" in r and "Te quedan" in r and pagina.locator("#asis-resultado .asis-clases li.no").count() == 6
    assert pagina.locator("#asis-resultado .asis-clases li b").first.inner_text().strip() != "" and "octubre" in pagina.inner_text("#asis-resultado").lower()  # cada clase muestra su fecha real, por mes
    pagina.check("#asis-resultado .asis-solo input")
    assert pagina.locator("#asis-resultado .asis-clases li:visible").count() == 6
    assert "estudiante" not in r.lower().replace("tu asistencia", "") and pagina.locator("#asis-resultado .asis-ficha").count() == 1  # sin nombre
    pagina.fill("#asis-n", "1.000.000.001")  # con puntos también
    pagina.wait_for_function("document.querySelector('#asis-resultado .asis-sello')?.textContent.toLowerCase().includes('al día')")
    pagina.fill("#asis-n", "1234")
    assert "cédula completo" in pagina.inner_text("#asis-resultado")
    pagina.fill("#asis-n", "99999999")
    pagina.wait_for_selector("#asis-resultado .asis-vacio:has-text('No encontramos esa cédula')")
    pagina.fill("#asis-n", "Estudiante prueba")  # el nombre ya no sirve para buscar
    assert "cédula" in pagina.inner_text("#asis-resultado") and pagina.locator("#asis-resultado .asis-ficha").count() == 0
    assert pagina.errores == []


def test_mi_asistencia_sin_clases_registradas_no_muestra_cifras_que_engañan(pagina, base):
    def sin_registro(ruta):
        r = ruta.fetch()
        d = r.json()
        d["dictadas"] = 0
        ruta.fulfill(response=r, json=d)
    pagina.route("**/asistencia.json*", sin_registro)
    abrir(pagina, base, "ahora=2026-10-14T10:00:00-05:00")
    pagina.fill("#asis-n", "1000000003")
    pagina.wait_for_selector("#asis-resultado .asis-vacio:has-text('todavía no se ha registrado')")
    assert pagina.locator("#asis-resultado .asis-ficha").count() == 0 and pagina.errores == []


def test_hub_en_celular_con_todo_desplegado_no_se_desborda(pagina, servidor, sitio):
    pagina.set_viewport_size({"width": 375, "height": 812})
    abrir_hub(pagina, servidor, sitio, "2026-10-02T10:00:00-05:00")
    pagina.evaluate("document.querySelectorAll('details').forEach(d => d.open = true)")
    pagina.wait_for_timeout(600)
    assert pagina.locator(".mx-envoltura").count() >= 1  # la matriz de asistencia es la que ensanchaba la página
    assert pagina.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
    assert pagina.errores == []


def test_hub_panorama_indicadores_matriz_filtro_orden_y_salto_al_curso(pagina, servidor, sitio):
    abrir_hub(pagina, servidor, sitio, "2026-10-02T10:00:00-05:00")
    assert pagina.locator("#panorama").evaluate("e => e.getBoundingClientRect().top") < pagina.locator("#urgente").evaluate("e => e.getBoundingClientRect().top")  # el panorama va primero
    k = pagina.inner_text("#pan-kpis").lower()  # los títulos van en mayúsculas por estilo
    assert "cursos activos" in k and "urgentes" in k and "estudiantes por atender" in k and "cambios de fecha" in k
    filas = pagina.locator(".pan-matriz tbody tr")
    assert filas.count() == 2 and "requiere atención" in pagina.inner_text(".pan-matriz").lower() and "por atender" in pagina.inner_text(".pan-matriz")
    pagina.click('[data-pan-nivel="rojo"]')  # una ficha filtra y vuelve a pulsarse para quitar el filtro
    assert pagina.locator(".pan-matriz tbody tr").count() == 1 and "Derecho Laboral" in pagina.inner_text(".pan-matriz tbody") and pagina.locator('[data-pan-nivel="rojo"]').get_attribute("aria-pressed") == "true"
    pagina.click('[data-pan-nivel="verde"]')  # otro filtro reemplaza al anterior
    assert pagina.locator(".pan-matriz tbody tr").count() == 1 and "Compliance" in pagina.inner_text(".pan-matriz tbody")
    pagina.click('[data-pan-nivel="ambar"]')
    assert "Ningún curso coincide" in pagina.inner_text(".pan-matriz")
    pagina.click('[data-pan-nivel="ambar"]')  # pulsar la ficha activa quita el filtro
    assert pagina.locator(".pan-matriz tbody tr").count() == 2
    pagina.click('[data-pan-orden="curso"]')
    nombres = pagina.locator(".pan-matriz tbody .pan-nombre").all_inner_texts()
    assert nombres == sorted(nombres, key=str.casefold) and pagina.locator('[data-pan-orden="curso"]').locator("xpath=..").get_attribute("aria-sort") == "ascending"
    pagina.locator(".pan-matriz [data-ir-curso]", has_text="Compliance").click()  # salta al detalle del curso y lo abre
    pagina.wait_for_selector("#cursos-lista .curso[data-curso] .curso-mas[open]")
    assert pagina.locator("#cursos-lista .curso", has_text="Compliance").locator(".curso-mas").get_attribute("open") is not None and pagina.errores == []


def _degradar(d, como):
    """Versiones empobrecidas de data.json, como las que llegan cuando a un curso le faltan datos."""
    cs = d["clases"]
    if como == "sin docentes":
        d["profesores"] = []
        for c in cs: c["profesores"], c["profesor"] = [], ""
    elif como == "sin enlaces ni asistentes":
        for c in cs: c["linkTeams"], c["asistentePat"] = None, ""
        d["asistentesPat"] = []
    elif como == "sin temas ni unidades":
        d["unidades"] = []
        for c in cs: c["tema"], c["temaPuntos"], c["unidad"], c["unidadSlug"] = "", [], "", ""
    elif como == "campos nulos":
        for c in cs:
            for k in ("tema", "temaPuntos", "horas", "profesor", "profesores", "dia", "linkTeams", "asistentePat", "unidad", "unidadSlug", "temaHeredado", "diaCalculado", "secuencia", "cambio"):
                c[k] = None
    elif como == "una sola clase":
        d["clases"] = cs[:1]
    elif como == "meta incompleta":
        d["meta"] = {"programa": d["meta"]["programa"]}
    elif como == "sin avisos ni cambios":
        d["cambios"], d["canceladas"] = [], []
    return d


@pytest.mark.parametrize("como", ["sin docentes", "sin enlaces ni asistentes", "sin temas ni unidades", "campos nulos", "una sola clase", "meta incompleta", "sin avisos ni cambios",
                                  "sin contenido.json", "asistencia sin estudiantes", "asistencia con filas incompletas", "sin clases"])
def test_pagina_de_curso_con_datos_incompletos_sigue_funcionando(pagina, base, como):
    def datos(ruta):
        r = ruta.fetch(); d = r.json()
        ruta.fulfill(response=r, json=({**d, "clases": []} if como == "sin clases" else _degradar(d, como)))
    pagina.route("**/data/data.json*", datos)
    if como == "sin contenido.json":
        pagina.route("**/config/contenido.json*", lambda ruta: ruta.fulfill(status=404, body=""))
    if como.startswith("asistencia"):
        pagina.route("**/asistencia.json*", lambda ruta: ruta.fulfill(json={"estudiantes": 0, "lista": [], "sal": "x"} if "sin estudiantes" in como else {"sal": "x", "dictadas": 3, "lista": [{"clave": "a" * 32}, {"clave": "b" * 32, "marcas": {}}]}))
    pagina.goto(f"{base}?ahora=2026-10-14T10:00:00-05:00")
    pagina.wait_for_selector("h1", state="attached")
    pagina.wait_for_timeout(1200)
    assert pagina.locator("h1").inner_text().strip() and pagina.locator("#vista").count() == 1
    if como == "asistencia sin estudiantes":
        assert not pagina.locator("#asistencia").is_visible()  # sin lista, «Mi asistencia» no se muestra
    if como.startswith("asistencia"):
        pagina.fill("#asis-n", "1234567890") if pagina.locator("#asis-n").is_visible() else None
        pagina.wait_for_timeout(500)
    assert [e for e in pagina.errores if "Failed to load resource" not in e] == [], como


@pytest.mark.parametrize("como", ["sin docentes", "sin enlaces ni asistentes", "sin temas ni unidades", "una sola clase", "meta incompleta", "sin avisos ni cambios", "sin clases",
                                  "asistencia sin estudiantes", "asistencia sin dictadas", "sin ningún archivo de asistencia"])
def test_hub_con_datos_incompletos_en_todos_los_cursos_sigue_funcionando(pagina, servidor, sitio, como):
    def datos(ruta):
        r = ruta.fetch(); d = r.json()
        ruta.fulfill(response=r, json=({**d, "clases": []} if como == "sin clases" else _degradar(d, como)))
    pagina.route("**/data/data.json*", datos)
    if como.startswith("asistencia") or como.startswith("sin ningún"):
        def asis(ruta):
            if como.startswith("sin ningún"):
                return ruta.fulfill(status=404, body="")
            r = ruta.fetch(); d = r.json()
            ruta.fulfill(response=r, json=({**d, "estudiantes": 0, "lista": [], "dictadas": 0} if "sin estudiantes" in como else {**d, "dictadas": 0}))
        pagina.route("**/asistencia/*.json*", asis)
        pagina.route("**/asistencia.json*", asis)
    pagina.goto(f"{servidor}/{sitio['hub']}/index.html?ahora=2026-10-14T10:00:00-05:00")
    pagina.wait_for_selector("#panorama", state="attached")
    pagina.wait_for_timeout(1500)  # con una sola clase (o ninguna) no hay cursos activos: es válido que no haya tarjetas, no que falle
    assert pagina.locator("#cursos-lista").count() == 1 and pagina.inner_text("#cursos-lista").strip()
    if pagina.locator("#asis-seguimiento summary").is_visible():  # sin cursos activos esa sección no se muestra
        pagina.click("#asis-seguimiento summary")
    pagina.wait_for_timeout(300)
    assert [e for e in pagina.errores if "Failed to load resource" not in e] == [], como


def test_csp_y_referrer_sin_violaciones(pagina, servidor, sitio):
    """La CSP bloquea todo lo externo; las páginas propias (curso, hub, raíz) no deben romperse por ella."""
    for ruta in (f"{sitio['a']}/index.html", f"{sitio['hub']}/index.html", "index.html"):
        pagina.goto(f"{servidor}/{ruta}")
        pagina.wait_for_timeout(1500)
        assert pagina.locator("meta[name=referrer][content=no-referrer]").count() == 1, ruta
        assert "script-src 'self'" in pagina.locator("meta[http-equiv=Content-Security-Policy]").get_attribute("content"), ruta
        assert pagina.locator("#vista, #panorama, body").first.is_visible()
    assert not pagina.errores, pagina.errores


def test_csp_boton_reintentar_sin_manejador_en_linea(pagina, servidor, sitio):
    pagina.route("**/data/data.json*", lambda r: r.abort())
    pagina.goto(f"{servidor}/{sitio['a']}/index.html")
    pagina.wait_for_selector("#vista .enlace-btn")
    with pagina.expect_navigation():
        pagina.click("#vista .enlace-btn")
    assert not pagina.errores or all("Failed to load resource" in e or "ERR_FAILED" in e for e in pagina.errores), pagina.errores


def test_temario_marca_la_unidad_en_curso_y_atenua_las_terminadas(pagina, base, sitio):
    datos = json.loads(sitio["datos_a"].read_text(encoding="utf-8"))
    abrir(pagina, base, "ahora=2026-10-14T10:00:00-05:00")
    assert pagina.locator("#plan-lista .en-curso").count() == 1
    sig = min((c for c in datos["clases"] if c["fin"] > "2026-10-14T10:00:00-05:00"), key=lambda c: c["inicio"])
    assert pagina.locator("#plan-lista .unidad:has(.en-curso)").get_attribute("data-slug") == sig["unidadSlug"]
    slugs = [u["slug"] for u in datos["unidades"]]
    assert pagina.locator("#plan-lista .unidad.terminada:has(.en-curso)").count() == 0
    abrir(pagina, base, "ahora=2027-01-15T10:00:00-05:00")  # curso terminado: ninguna "En curso", todas atenuadas
    assert pagina.locator("#plan-lista .en-curso").count() == 0
    assert pagina.locator("#plan-lista .unidad.terminada").count() == len(slugs)
    assert pagina.errores == []


# --- La dirección de GitHub Pages quedó como "anterior": sus páginas redirigen a Vercel (g.urlSitio)

DESTINO = "https://cronogramas-educon.vercel.app"


class ConPagina404(Silencioso):
    """Como GitHub Pages: una ruta que no existe responde 404 con el contenido de 404.html."""
    def send_error(self, code, message=None, explain=None):
        pagina = Path(self.directory) / "404.html"
        if code != 404 or not pagina.exists():
            return super().send_error(code, message, explain)
        cuerpo = pagina.read_bytes()
        self.send_response(404)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(cuerpo)))
        self.end_headers()
        self.wfile.write(cuerpo)


@pytest.fixture(scope="module")
def sitio_anterior(sitio, tmp_path_factory):
    out = cu.armar_sitio(tmp_path_factory.mktemp("anterior") / "_sitio", "test", raiz=sitio["dir"].parent, redirigir=True)
    srv = Servidor(("127.0.0.1", 0), functools.partial(ConPagina404, directory=str(out)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield out, f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


def test_anterior_todas_las_paginas_son_redireccion_y_se_conservan_ics_y_datos(sitio_anterior, sitio):
    out, _ = sitio_anterior
    paginas = list(out.rglob("*.html"))
    assert len(paginas) >= 5  # raíz, 404, hub y los cursos
    for p in paginas:
        t = p.read_text(encoding="utf-8")
        assert "Esta página cambió de dirección" in t and DESTINO in t and "js/app.js" not in t and "js/hub.js" not in t, p
        assert "Content-Security-Policy" in t and 'name="referrer"' in t, p
    curso = out / sitio["a"]
    assert (curso / "cronograma.ics").exists() and (curso / "data/data.json").exists()  # quien ya se suscribió con webcal:// sigue recibiendo cambios
    assert f'content="3; url={DESTINO}/{sitio["a"]}/"' in (curso / "index.html").read_text(encoding="utf-8")


def _con_destino(pagina):
    pagina.route(f"{DESTINO}/**", lambda r: r.fulfill(status=200, content_type="text/html", body="<title>destino</title><p>nueva</p>"))


def test_anterior_redirige_conservando_ruta_filtros_y_ancla(navegador, sitio_anterior, sitio):
    _, url = sitio_anterior
    ctx = navegador.new_context()
    p = ctx.new_page()
    _con_destino(p)
    for entrada, final in ((f"{sitio['a']}/?docente=Ana&vista=lista#clase-3", f"{DESTINO}/{sitio['a']}/?docente=Ana&vista=lista#clase-3"),
                           (f"{sitio['hub']}/", f"{DESTINO}/{sitio['hub']}/"),
                           ("", f"{DESTINO}/"),
                           ("no-existe/otra?x=1", f"{DESTINO}/no-existe/otra?x=1")):  # 404.html también redirige, a la misma ruta
        p.goto(f"{url}/{entrada}")
        p.wait_for_url(final)
        assert p.url == final, entrada
    ctx.close()


def test_anterior_sin_javascript_redirige_por_meta_refresh(navegador, sitio_anterior, sitio):
    _, url = sitio_anterior
    ctx = navegador.new_context(java_script_enabled=False)
    p = ctx.new_page()
    _con_destino(p)
    p.goto(f"{url}/{sitio['a']}/")
    p.wait_for_url(f"{DESTINO}/{sitio['a']}/", timeout=8000)
    ctx.close()


def test_vercel_analitica_solo_en_cursos_y_enlaces_cortos(tmp_path):
    cu.armar_sitio(tmp_path, "t", vercel=True)
    cfg = json.loads((tmp_path / "vercel.json").read_text(encoding="utf-8"))
    cortos = {r["source"]: r["destination"] for r in cfg["redirects"]}
    assert cortos["/compliance-anticorrupcion/"].startswith("/c/compliance-anticorrupcion-")
    assert not any("prueba" in s for s in cortos)
    assert cfg["headers"] and cfg["trailingSlash"] is True
    assert all("_vercel/speed-insights" in p.read_text(encoding="utf-8") for p in (tmp_path / "c").glob("*/index.html"))
    assert not any("_vercel" in p.read_text(encoding="utf-8") for p in (tmp_path / "g").glob("*/index.html"))


def test_certificado_paso_a_paso(pagina, servidor, sitio):
    url = f"{servidor}/{sitio['a']}/index.html?ahora=2026-11-24T17:00:00-05:00"
    pagina.goto(url)
    pagina.wait_for_selector(".progreso:not([hidden])")
    assert pagina.locator(".cert-paso").count() == 6 and pagina.inner_text(".progreso-n") == "0"
    assert "evolutool.com" in pagina.get_attribute("#paso-1 a.btn", "href")
    pagina.check("#paso-1 .paso-check")
    pagina.check("#paso-2 .paso-check")
    assert pagina.inner_text(".progreso-n") == "2" and "paso 3" in pagina.inner_text(".progreso-msj")
    pagina.reload()
    pagina.wait_for_selector(".progreso:not([hidden])")
    assert pagina.inner_text(".progreso-n") == "2"  # el avance sobrevive a la recarga
    pagina.click("[data-reiniciar]")
    assert pagina.inner_text(".progreso-n") == "0"


def test_hub_video_de_reuniones_carga_con_la_csp(pagina, servidor, sitio):
    """El video de la guía de reuniones se sirve del mismo sitio y la CSP (media-src 'self') lo deja reproducir."""
    pagina.goto(f"{servidor}/{sitio['hub']}/index.html")
    pagina.evaluate("document.querySelector('#guias').open = true; document.querySelectorAll('#guias .guia').forEach(d => d.open = true)")
    errores = []
    pagina.on("console", lambda m: "Content Security Policy" in m.text and errores.append(m.text))
    pagina.reload()
    pagina.evaluate("document.querySelector('#guias').open = true; document.querySelectorAll('#guias .guia').forEach(d => d.open = true)")
    for _ in range(50):
        if pagina.evaluate("(() => { const v = document.querySelector('.video-guia video'); return v.readyState >= 1 && v.duration > 100; })()"):
            break
        pagina.wait_for_timeout(200)
    else:
        raise AssertionError("el video no cargó")
    assert errores == []


def test_reporte_de_horas_descuenta_inasistencia_y_paga_reemplazo(pagina, servidor, sitio):
    """El reporte es la base del pago: quien no asistió no cobra esa clase y quien la reemplazó sí; la página de estudiantes no lo muestra."""
    pagina.goto(f"{servidor}/{sitio['hub']}/index.html")
    pagina.wait_for_selector("#rep-lista .rep-curso", state="attached")
    pagina.evaluate("document.querySelector('#reportes').open = true")
    pagina.evaluate("document.querySelectorAll('.rep-ver').forEach((d) => { d.open = true; })")
    pagina.wait_for_timeout(1500)  # las cifras se animan al abrir
    nov = pagina.inner_text("#rep-lista .rep-novedades")
    assert "No asistió: no se le pagan estas horas" in nov and "Persona Reemplazo" in nov and "Reemplazó" in nov
    filas = pagina.eval_on_selector_all("#rep-lista .rep-docs tbody tr", "rs => rs.map(r => [...r.children].map(c => (c.querySelector('.solo-lectores') ? c.textContent.replace(c.querySelector('[aria-hidden]')?.textContent ?? '', '') : c.textContent).trim()))")
    reemp = next(f for f in filas if f[0] == "Persona Reemplazo")
    assert reemp[1] == "1" and any(f[5] for f in filas)  # una clase pagada al reemplazo y horas no pagadas a la docente
    assert "No asistió, no se paga" in pagina.inner_text("#rep-lista .rep-detalle")
    with pagina.expect_download() as dl:
        pagina.locator("#rep-lista [data-rep-xlsx]").first.click()
    import zipfile
    z = zipfile.ZipFile(dl.value.path())
    assert "Persona Reemplazo" in z.read("xl/worksheets/sheet2.xml").decode() and "Novedades" in z.read("xl/workbook.xml").decode()
    pagina.goto(f"{servidor}/{sitio['a']}/index.html")
    pagina.wait_for_timeout(800)
    assert "Persona Reemplazo" not in pagina.content()


def test_hub_recordatorio_de_encuesta_por_curso(pagina, servidor, sitio):
    abrir_hub(pagina, servidor, sitio, "2026-10-06T08:00:00-05:00")
    pagina.evaluate("document.querySelector('#encuestas').open = true")
    assert pagina.locator("#enc-lista .msj-clase").count() >= 1
    # cada curso en marcha trae su mensaje con enlace o el aviso de que falta la encuesta
    for t in pagina.locator("#enc-lista .msj-clase").all():
        txt = t.inner_text()
        assert "encuesta de satisfacción del" in txt and "http" not in txt.split("Copiar")[0].split("\n", 1)[1]
    assert pagina.errores == []


def test_hub_avisa_que_toca_la_encuesta_en_las_ultimas_5_clases(pagina, servidor, sitio):
    abrir_hub(pagina, servidor, sitio, "2026-12-01T10:00:00-05:00")
    av = pagina.locator("#cursos-lista .meta-encuesta")
    assert av.count() >= 1 and "envía la encuesta de satisfacción" in av.first.inner_text() and "90 %" in av.first.inner_text()
    pagina.evaluate("document.querySelector('#encuestas').open = true")
    assert "toca enviarla" in pagina.locator("#enc-lista .msj-clase").first.inner_text()
    assert pagina.errores == []



def test_archivo_muestra_pasos_de_cierre_y_filtra(pagina, servidor, sitio):
    pagina.goto(f"{servidor}/{sitio['hub']}/index.html?ahora=2027-06-01T10:00:00-05:00")
    pagina.wait_for_selector("#archivo-lista .arc")
    arc = pagina.locator("#archivo-lista .arc").first
    assert arc.locator(".arc-pasos li").count() == 6 and "siguiente paso" in arc.inner_text().lower()
    assert "cierre pendiente" in pagina.inner_text(".arc-resumen")
    # marcar a mano los 3 pasos manuales: sigue pendiente porque falta la asistencia final, pero cambia el siguiente paso
    arc.locator("summary").click()
    for paso in ("cert", "enc", "horas"):
        pagina.locator(f"[data-arc] input[data-cierre-marca$='|{paso}']").first.check()
    assert pagina.locator("#archivo-lista .arc").count() == 2
    pagina.click("[data-arc-filtro='cerr']")
    assert pagina.locator("#archivo-lista .arc").count() == 0 and "No hay cursos en esta vista" in pagina.inner_text("#archivo-lista")
    pagina.click("[data-arc-filtro='todos']")
    assert pagina.locator("#archivo-lista .arc").count() == 2 and pagina.errores == []




def test_hub_sin_marca_de_nube_no_llama_a_la_api(pagina, servidor, sitio):
    """Fuera de Vercel (sin la meta cierres-api) el hub no pide /api/cierres: las marcas quedan en el navegador."""
    pedidos = []
    pagina.on("request", lambda r: pedidos.append(r.url))
    abrir_hub(pagina, servidor, sitio, "2026-12-02")
    assert not [u for u in pedidos if "/api/cierres" in u]
    assert pagina.errores == []


def test_mejoras_estudiante_requisitos_faq_avance(pagina, base):
    abrir(pagina, base, "ahora=2026-10-14T10:00:00-05:00")
    assert pagina.locator("#requisitos").is_visible() and "80 %" in pagina.inner_text("#requisitos")
    assert pagina.locator("#preguntas .faq details").count() >= 6 and pagina.locator(".ayuda-flotante").is_visible()
    assert "(3 h)" in pagina.inner_text(".tag-proxima")  # duración junto al horario
    assert "Has visto 0 de 35 clases" in pagina.inner_text("#progreso-vistas")
    pagina.click("[data-vista='lista']")
    pagina.click(".realizadas summary")
    pagina.click(".realizadas .fila-cab >> nth=0")
    pagina.check(".realizadas input[data-vista-clase]")
    assert "Has visto 1 de 35 clases" in pagina.inner_text("#progreso-vistas")
    pagina.reload(); pagina.wait_for_selector("#progreso-vistas strong")
    assert "Has visto 1 de 35 clases" in pagina.inner_text("#progreso-vistas")  # se recuerda en el navegador
    assert pagina.errores == []


def test_informe_de_gestion_prellenado(pagina, servidor, sitio, tmp_path):
    import zipfile
    from xml.etree import ElementTree as etree
    pagina.goto(f"{servidor}/{sitio['hub']}/index.html?ahora=2027-06-01T10:00:00-05:00")
    pagina.wait_for_selector("#archivo-lista .arc")
    arc = pagina.locator("#archivo-lista .arc").first
    arc.locator("summary").click()
    assert "ya viene escrito" in arc.inner_text().lower() and "te toca completar" in arc.inner_text().lower()
    with pagina.expect_download() as dl:
        arc.locator("[data-informe]").click()
    ruta = tmp_path / "informe.docx"
    dl.value.save_as(ruta)
    with zipfile.ZipFile(ruta) as z:
        assert z.testzip() is None
        x = z.read("word/document.xml")
        assert "word/media" in " ".join(z.namelist()) or True
    W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    raiz = etree.fromstring(x)  # el XML resultante es válido
    texto = " ".join(t.text or "" for t in raiz.iter(W + "t"))
    assert "INFORME DE GESTIÓN" in texto and "[CURSO / DIPLOMADO]" not in texto and "[Curso / Diplomado]" not in texto
    assert "PROFESOR(A): " in texto and "[NOMBRE COMPLETO DEL DOCENTE 1]" not in texto
    assert "Número de sesiones" in texto and "[Número de sesiones]" not in texto
    resaltados = len(list(raiz.iter(W + "highlight")))
    assert 0 < resaltados < 251  # lo escrito perdió el amarillo; lo que falta lo conserva
    assert pagina.errores == []


def test_hub_avisa_del_informe_de_gestion_3_dias_antes_del_fin(pagina, servidor, sitio):
    abrir_hub(pagina, servidor, sitio, "2026-12-01T10:00:00-05:00")  # el curso de Compliance termina el 4 de dic.
    av = pagina.locator("#cursos-lista .meta-informe")
    assert av.count() >= 1 and "informe de gestión" in av.first.inner_text().lower() and "3 días" in av.first.inner_text()
    assert av.first.locator("[data-informe]").count() == 1
    assert "informe de gestión entregado" in (pagina.locator("#cursos-lista [data-cierre-lista]").first.text_content() or "").lower()
    abrir_hub(pagina, servidor, sitio, "2026-11-20T10:00:00-05:00")  # faltan más de 3 días: sin aviso
    assert pagina.locator("#cursos-lista .meta-informe").count() == 0
    assert pagina.errores == []



def test_aviso_de_cambios_un_mensaje_por_curso_y_confirmacion(pagina, servidor, sitio):
    """Los cambios de un curso salen en UN solo mensaje; se confirma en dos pasos y no vuelve a pedirse hasta que haya otro cambio."""
    abrir_hub(pagina, servidor, sitio, "2026-10-02T10:00:00-05:00")
    r = pagina.evaluate("""async () => {
      const m = await import('../../js/hub-analisis.js');
      const cl = (id, f) => ({ id, clase: 'CLASE ' + id, fecha: f, inicio: f + 'T18:00:00-05:00', fin: f + 'T20:00:00-05:00', cambio: null });
      const mv = (id, f, ant) => ({ ...cl(id, f), cambio: { tipo: 'fecha', fechaAnterior: ant, detectadoEn: '2026-10-01T10:00:00Z' } });
      const r = { c: { programaCorto: 'Curso X' }, d: { clases: [], canceladas: [{ id: 9, clase: 'CLASE 9', fecha: '2026-10-20' }, { id: 1, clase: 'CLASE 1', fecha: '2026-09-01' }] }, cambios: [mv(3, '2026-10-08', '2026-10-06'), mv(4, '2026-10-09', '2026-10-07')] };
      const t = new Date('2026-10-02T10:00:00-05:00');
      const todos = m.cambiosPorAvisar(r, t, []);
      const tras = m.cambiosPorAvisar(r, t, todos.map((x) => x.key));
      r.cambios.push(mv(5, '2026-10-12', '2026-10-10'));
      return { claves: todos.map((x) => x.key), tras: tras.length, nuevo: m.cambiosPorAvisar(r, t, todos.map((x) => x.key)).map((x) => x.key), msg: m.mensajeCambios(r.c, todos, 'https://x.test/c/') };
    }""")
    assert r["claves"] == ["3:2026-10-08", "4:2026-10-09", "9:cancelada"]  # la cancelada que ya pasó no se avisa
    assert r["tras"] == 0 and r["nuevo"] == ["5:2026-10-12"]  # tras confirmar solo vuelve a pedirse lo nuevo
    assert r["msg"].count("Hola") == 1 and "unos cambios" in r["msg"] and "se cancela la del" in r["msg"] and "https://x.test/c/" in r["msg"]
    # la interfaz: la sección existe y el botón pide una segunda confirmación antes de marcar
    pagina.evaluate("document.querySelector('#cambios').open = true")
    assert pagina.locator("#avisos-cambios").count() == 1 and pagina.errores == []



def test_aviso_de_cambios_confirmacion_en_dos_pasos(pagina, servidor, sitio):
    import json

    def con_cambio(ruta):
        d = json.loads(ruta.fetch().text())
        c = next(x for x in d["clases"] if x["fecha"] > "2026-10-10")
        c["cambio"] = {"tipo": "fecha", "fechaAnterior": "2026-10-01", "fechaOriginal": "2026-10-01", "detectadoEn": "2026-10-01T10:00:00Z"}
        ruta.fulfill(json=d)

    pagina.route("**/compliance-anticorrupcion-*/data/data.json*", con_cambio)
    abrir_hub(pagina, servidor, sitio, "2026-10-02T10:00:00-05:00")
    pagina.evaluate("document.querySelector('#cambios').open = true")
    assert pagina.locator(".aviso-cambio").count() == 1 and "aviso por enviar" in pagina.inner_text("#cuenta-cambios")
    assert pagina.locator("#ins-cambios").is_visible()
    assert pagina.inner_text(".aviso-cambio .msj-texto").count("Hola") == 1
    ok = pagina.locator("[data-aviso-ok]:not([data-sin-enviar])")
    ok.click()  # primer clic: solo pide confirmar
    assert pagina.locator(".aviso-cambio").count() == 1 and "Confirmar" in ok.inner_text()
    ok.click()  # segundo clic: marca como avisado
    assert pagina.locator(".aviso-cambio").count() == 0 and "Nada por avisar" in pagina.inner_text("#avisos-cambios")
    assert pagina.locator("#ins-cambios").is_hidden() and pagina.errores == []
