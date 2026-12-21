import os, re, time, json, urllib.request
from playwright.sync_api import sync_playwright
B=os.environ.get("B","http://localhost:3111"); BANCO=os.environ.get("BANCO","http://localhost:4555"); suf=str(int(time.time()))
res=[]
def ok(c,n,x=""):
    res.append(bool(c)); print(("OK    " if c else "FALLO ")+n+("" if c or not x else "  -> "+str(x)[:300]), flush=True)
def banco(ruta, cuerpo=None):
    req=urllib.request.Request(BANCO+ruta, data=json.dumps(cuerpo).encode() if cuerpo is not None else None, headers={"content-type":"application/json"}, method="POST" if cuerpo is not None else "GET")
    return json.loads(urllib.request.urlopen(req).read())
def ultimo_qr(monto):
    qs=[q for q in banco("/simulador/estado")["qrs"] if q["estado"]==0 and q["amount"]==monto]
    return qs[-1]
with sync_playwright() as p:
    br=p.chromium.launch(args=["--no-sandbox"])
    errores=[]
    def nueva(movil=False):
        c=br.new_context(viewport={"width":390,"height":844} if movil else {"width":1280,"height":900}, is_mobile=movil, has_touch=movil)
        pg=c.new_page(); pg.on("pageerror", lambda e: errores.append(str(e)[:200])); return pg
    def registrar(pg, nombre, email):
        pg.get_by_role("button",name="Crear cuenta").click()
        pg.get_by_placeholder("Tu nombre").fill(nombre); pg.get_by_placeholder("tu@email.com").fill(email)
        pg.get_by_placeholder("••••••••").fill("clave-larga-123"); pg.locator("form button[type=submit]").click()
    # --- compra en celular
    a=nueva(True)
    a.goto(B+"/graderias/predio-212"); a.wait_for_selector("text=Continuar con la compra", timeout=60000); a.wait_for_timeout(1500)
    libres=a.locator("button.h-10.w-10:not([disabled])"); libres.nth(20).tap(); libres.nth(21).tap()
    a.get_by_role("button",name="Continuar con la compra").tap(); a.wait_for_url(re.compile("/login"))
    registrar(a,"Rosa Celular",f"rosa{suf}@prueba.test")
    a.wait_for_selector("text=Generar código de pago", timeout=30000)
    a.get_by_role("button",name="Generar código de pago").tap()
    a.wait_for_selector("img[alt='Código QR de pago']", timeout=30000)
    src=a.locator("img[alt='Código QR de pago']").get_attribute("src")
    ok(src.startswith("data:image/png;base64,iVBOR"), "la pantalla muestra el QR que generó el banco")
    ok(a.locator("text=Simular pago confirmado").count()==0, "con el banco conectado ya no aparece el botón de pago simulado")
    ok(a.locator("text=Guardar QR para pagar desde este celular").count()==1, "se puede guardar el QR para pagarlo desde el mismo celular")
    ok(a.locator("text=Esperando tu pago").count()==1 and a.locator("text=Válido hasta las").count()==1, "muestra que espera el pago y hasta qué hora vale")
    a.wait_for_timeout(500); a.screenshot(path="/tmp/t/cap/p1-qr-banco.png")
    w=a.evaluate("document.documentElement.scrollWidth"); ok(w<=391, "la pantalla de pago no se sale del celular", w)
    total=float(re.search(r"Bs ([0-9.]+)", a.locator("p.font-mono.text-\\[20px\\]").inner_text()).group(1))
    qr=ultimo_qr(total)
    banco("/simulador/pagar", {"qrId": qr["qrId"]})   # sin aviso: la página debe detectarlo consultando
    a.wait_for_selector("text=Comprobante de pago", timeout=20000)
    ok(True, "al pagar en el banco, la página pasa sola al comprobante")
    a.screenshot(path="/tmp/t/cap/p2-comprobante.png")
    a.goto(B+"/misAsientos"); a.wait_for_selector("text=Poner en Venta", timeout=30000)
    ok(a.locator("text=Poner en Venta").count()==2, "las 2 entradas aparecen en Mis entradas")
    # --- reventa
    a.locator("text=Poner en Venta").first.tap(); a.locator("[role=dialog] input[type=number]").fill("320")
    a.get_by_role("button",name="Publicar",exact=True).tap(); a.wait_for_selector("text=quedó publicada", timeout=15000)
    b=nueva()
    b.goto(B+"/login?redirect=%2Freventa"); b.wait_for_timeout(1500); registrar(b,"Tomás Compra",f"tomas{suf}@prueba.test")
    b.wait_for_url(re.compile("/reventa"), timeout=30000); b.wait_for_selector("text=Bs 320", timeout=30000)
    b.locator("button:has-text('Comprar')").first.click(); b.wait_for_selector("[role=dialog]")
    b.locator("[role=dialog] button:has-text('Confirmar compra')").click()
    b.wait_for_selector("[role=dialog] img[alt='Código QR de pago']", timeout=20000)
    ok(b.locator("[role=dialog] >> text=Paga con QR").count()==1 and b.locator("[role=dialog] >> text=Apartada para ti").count()==1, "en la reventa, el diálogo muestra el QR del banco y que está apartada")
    b.screenshot(path="/tmp/t/cap/p3-reventa-qr.png")
    c=nueva(); c.goto(B+"/reventa"); c.wait_for_timeout(2500)
    ok(c.locator("text=Bs 320").count()==0, "mientras Tomás paga, otra persona no la ve en el mercado")
    qr=ultimo_qr(320.0)
    banco("/simulador/pagar", {"qrId": qr["qrId"], "avisar": True})
    b.wait_for_selector("text=La entrada ya es tuya", timeout=20000)
    ok(True, "al pagar, el diálogo se cierra solo y confirma la compra")
    b.goto(B+"/misAsientos"); b.wait_for_selector("text=Poner en Venta", timeout=30000)
    ok(b.locator("text=Poner en Venta").count()==1, "Tomás tiene la entrada en Mis entradas")
    ok(not errores, "sin errores de la página", errores)
    br.close()
print(f"\n{sum(res)} de {len(res)} comprobaciones pasaron")
