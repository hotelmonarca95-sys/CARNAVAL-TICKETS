import os, re, time
from playwright.sync_api import sync_playwright
B=os.environ.get("B","http://localhost:3112"); suf=str(int(time.time()))
res=[]
def ok(c,n,x=""):
    res.append(bool(c)); print(("OK    " if c else "FALLO ")+n+("" if c or not x else "  -> "+str(x)[:300]), flush=True)
with sync_playwright() as p:
    br=p.chromium.launch(args=["--no-sandbox"])
    c=br.new_context(viewport={"width":390,"height":844}, device_scale_factor=2, is_mobile=True, has_touch=True,
        user_agent="Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36")
    pg=c.new_page(); errores=[]
    pg.on("pageerror", lambda e: errores.append(str(e)[:200]))
    def ancho(nombre):
        w=pg.evaluate("document.documentElement.scrollWidth")
        ok(w<=391, f"{nombre}: no se sale de la pantalla del celular", w)
    for ruta,nombre in [("/","Inicio"),("/graderias","Graderías"),("/recorrido","Tiempo real"),("/programa","Rol de entrada"),("/danzas","Danzas"),("/reventa","Reventa"),("/login","Ingresar")]:
        pg.goto(B+ruta); pg.wait_for_timeout(2500); ancho(nombre)
    pg.screenshot(path="/tmp/t/cap/m1-login.png")
    pg.goto(B+"/graderias/predio-212"); pg.wait_for_selector("text=Continuar con la compra", timeout=60000); pg.wait_for_timeout(1500)
    ancho("Plano de asientos"); pg.screenshot(path="/tmp/t/cap/m2-plano.png")
    libres=pg.locator("button.h-10.w-10:not([disabled])")
    libres.nth(5).tap(); libres.nth(6).tap()
    ok(pg.locator("text=Continuar con la compra").is_enabled(), "en el celular se eligen asientos tocando")
    pg.get_by_role("button",name="Continuar con la compra").tap()
    pg.wait_for_url(re.compile("/login"), timeout=30000)
    pg.get_by_role("button",name="Crear cuenta").tap()
    pg.get_by_placeholder("Tu nombre").fill("Lucía Celular"); pg.get_by_placeholder("70000000").fill("71234567")
    pg.get_by_placeholder("tu@email.com").fill(f"lucia{suf}@prueba.test"); pg.get_by_placeholder("••••••••").fill("clave-larga-123")
    pg.locator("form button[type=submit]").tap()
    pg.wait_for_selector("text=Generar código de pago", timeout=30000); ancho("Resumen de compra")
    pg.screenshot(path="/tmp/t/cap/m3-resumen.png", full_page=True)
    pg.get_by_role("button",name="Generar código de pago").tap(); pg.wait_for_selector("text=Simular pago confirmado", timeout=30000)
    pg.get_by_role("button",name="Simular pago confirmado").tap(); pg.wait_for_selector("text=Ver mis entradas", timeout=30000)
    ok(True, "en el celular se completa la compra")
    pg.get_by_role("button",name="Ver mis entradas").tap(); pg.wait_for_selector("text=Poner en Venta", timeout=30000)
    ancho("Mis entradas"); ok(pg.locator("text=Poner en Venta").count()==2, "Mis entradas muestra las 2 entradas")
    pg.locator("button:has-text('QR')").first.tap(); pg.wait_for_selector("img[alt='Código QR de la entrada']", timeout=15000); pg.wait_for_timeout(500)
    caja=pg.locator("img[alt='Código QR de la entrada']").bounding_box()
    ok(caja and caja["x"]>=0 and caja["x"]+caja["width"]<=390 and caja["width"]>=180, "el QR se ve completo y de buen tamaño en el celular", caja)
    pg.screenshot(path="/tmp/t/cap/m4-qr.png")
    pg.locator("[role=dialog] button:has-text('Cerrar')").last.tap()
    pg.locator("button[aria-label='Abrir menú']").tap(); pg.wait_for_timeout(500)
    pg.screenshot(path="/tmp/t/cap/m5-menu.png")
    ok(pg.locator("#mobile-menu >> text=Lucía Celular").count()==1, "el menú del celular muestra quién está conectado")
    pg.locator("#mobile-menu >> text=Salir").tap(); pg.wait_for_url(B+"/", timeout=15000)
    ok(pg.evaluate("fetch('/api/auth/yo').then(r=>r.json()).then(j=>j.usuario)") is None, "Salir desde el celular cierra la sesión")
    ok(not errores, "sin errores de la página en el celular", errores)
    br.close()
print(f"\n{sum(res)} de {len(res)} comprobaciones pasaron")
