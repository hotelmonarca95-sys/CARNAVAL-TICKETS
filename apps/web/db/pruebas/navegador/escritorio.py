import sys, json, time, re
from playwright.sync_api import sync_playwright
import os
B=os.environ.get("B","http://localhost:3111"); suf=str(int(time.time()))
res=[]; 
def ok(c,n,x=""):
    res.append(bool(c)); print(("OK    " if c else "FALLO ")+n+("" if c or not x else "  -> "+str(x)[:300]), flush=True)
with sync_playwright() as p:
    br=p.chromium.launch(args=["--no-sandbox"])
    externos=[]; errores=[]
    def ctx():
        c=br.new_context(viewport={"width":1280,"height":900}); pg=c.new_page()
        pg.on("request", lambda r: externos.append(r.url) if "qrserver" in r.url else None)
        pg.on("pageerror", lambda e: errores.append(str(e)))
        pg.on("console", lambda m: errores.append(pg.url+" :: "+m.text) if m.type=="error" and "Failed to load resource" not in m.text and "google" not in m.text.lower() and "gsi" not in m.text.lower() and "caret-color" not in m.text else None)
        return c,pg
    def registrar(pg,nombre,email):
        pg.get_by_role("button",name="Crear cuenta").click()
        pg.get_by_placeholder("Tu nombre").fill(nombre); pg.get_by_placeholder("tu@email.com").fill(email)
        pg.get_by_placeholder("••••••••").fill("clave-larga-123")
        pg.locator("form button[type=submit]").click()
    def entrar(pg,ident,clave):
        pg.goto(B+"/login"); pg.get_by_placeholder("tu@email.com").fill(ident); pg.get_by_placeholder("••••••••").fill(clave)
        pg.locator("form button[type=submit]").click()

    # --- visitante: plano y compra
    c1,a=ctx()
    a.goto(B+"/graderias/predio-212"); a.wait_for_selector("text=Continuar con la compra", timeout=60000)
    a.wait_for_timeout(1500)
    libres=a.locator("button.h-10.w-10:not([disabled])")
    n=libres.count(); real=__import__("subprocess").run(["psql","-h","/tmp/pg","-p","5544","-U","postgres","-Atc","select count(*) from asientos where graderia_id='predio-212' and evento='primerConvite' and estado='libre'",os.environ.get("DBN","ctweb2")],capture_output=True,text=True).stdout.strip(); ok(str(n)==real, f"el plano muestra como libres exactamente los asientos libres del servidor ({real})", n)
    a.screenshot(path="/tmp/t/cap/1-plano.png")
    libres.nth(0).click(); libres.nth(1).click()
    a.get_by_role("button",name="Continuar con la compra").click()
    a.wait_for_url(re.compile("/login"), timeout=30000)
    ok("redirect=" in a.url, "sin sesión, comprar lleva a ingresar", a.url)
    ok(a.locator("text=admin123").count()==0 and a.locator("text=modo demostración").count()==0, "el login ya no muestra cuentas ni claves de prueba")
    a.screenshot(path="/tmp/t/cap/2-login.png")
    registrar(a,"Ana Prueba",f"ana{suf}@prueba.test")
    a.wait_for_url(re.compile("/comprar"), timeout=30000); a.wait_for_selector("text=Generar código de pago")
    ok(a.locator("text=Ana Prueba").count()>0, "tras crear la cuenta vuelve a la compra con su selección")
    a.screenshot(path="/tmp/t/cap/3-resumen.png")
    a.get_by_role("button",name="Generar código de pago").click()
    a.wait_for_selector("text=Simular pago confirmado", timeout=30000)
    ok(a.locator("img[alt='Código QR de pago']").get_attribute("src").startswith("data:image/png"), "el QR se dibuja en el navegador (no en un servicio externo)")
    # otra persona ve esos asientos ocupados mientras se pagan
    c2,b=ctx()
    b.goto(B+"/graderias/predio-212"); b.wait_for_selector("text=Continuar con la compra", timeout=60000); b.wait_for_timeout(1500)
    ok(b.locator("button.h-10.w-10:not([disabled])").count()==n-2, "otra persona ve esos 2 asientos como ocupados mientras se pagan", b.locator("button.h-10.w-10:not([disabled])").count())
    a.get_by_role("button",name="Simular pago confirmado").click()
    a.wait_for_selector("text=Ver mis entradas", timeout=30000)
    a.screenshot(path="/tmp/t/cap/4-confirmada.png")
    a.get_by_role("button",name="Ver mis entradas").click(); a.wait_for_url(re.compile("/misAsientos")); a.wait_for_selector("text=Poner en Venta", timeout=30000)
    ok(a.locator("text=Poner en Venta").count()==2, "Mis entradas muestra las 2 entradas del servidor", a.locator("text=Poner en Venta").count())
    a.screenshot(path="/tmp/t/cap/5-mis-entradas.png", full_page=True)
    # recarga: los datos no dependen del navegador
    a.evaluate("localStorage.clear(); sessionStorage.clear()"); a.reload(); a.wait_for_selector("text=Poner en Venta", timeout=30000)
    ok(a.locator("text=Poner en Venta").count()==2, "borrando los datos del navegador, las entradas siguen ahí")
    qrs=a.evaluate("fetch('/api/entradas').then(r=>r.json()).then(j=>j.entradas.map(e=>e.codigoQR))")
    # QR
    a.locator("button:has-text('Ver QR'), button:has-text('QR')").first.click()
    a.wait_for_selector("img[alt='Código QR de la entrada']", timeout=15000)
    ok(a.locator("img[alt='Código QR de la entrada']").get_attribute("src").startswith("data:image/png"), "la entrada muestra su QR")
    a.screenshot(path="/tmp/t/cap/6-qr.png")
    a.keyboard.press("Escape"); a.locator("[role=dialog] button[aria-label='Cerrar'], [role=dialog] button:has-text('Cerrar')").first.click()
    # reventa
    a.locator("text=Poner en Venta").first.click(); a.wait_for_selector("text=Publicar en reventa")
    a.locator("[role=dialog] input[type=number]").fill("900")
    ok(a.get_by_role("button",name="Publicar",exact=True).is_disabled(), "no deja publicar más caro que el precio original")
    a.locator("[role=dialog] input[type=number]").fill("450")
    a.get_by_role("button",name="Publicar",exact=True).click()
    a.wait_for_selector("text=quedó publicada", timeout=15000)
    ok(a.locator("text=Poner en Venta").count()==1, "la entrada publicada queda marcada en reventa")
    # comprador de reventa
    b.goto(B+"/reventa"); b.wait_for_selector("text=Bs 450", timeout=30000)
    ok(True, "el mercado de reventa se ve sin cuenta")
    b.screenshot(path="/tmp/t/cap/7-reventa.png", full_page=True)
    b.locator("button:has-text('Comprar')").first.click(); b.wait_for_url(re.compile("/login"), timeout=15000)
    registrar(b,"Beto Prueba",f"beto{suf}@prueba.test"); b.wait_for_url(re.compile("/reventa"), timeout=30000); b.wait_for_selector("text=Bs 450")
    b.locator("button:has-text('Comprar')").first.click(); b.wait_for_selector("[role=dialog]")
    b.locator("[role=dialog] button").last.click()
    b.wait_for_selector("text=ya es tuya", timeout=20000)
    b.goto(B+"/misAsientos"); b.wait_for_selector("text=Poner en Venta", timeout=30000)
    ok(b.locator("text=Poner en Venta").count()==1, "el comprador de reventa recibe la entrada")
    a.reload(); a.wait_for_selector("text=Poner en Venta", timeout=30000); a.wait_for_timeout(800)
    ok(a.locator("text=Poner en Venta").count()==1 and a.locator("text=Fila").count()>=1, "al vendedor le queda 1 entrada")
    qrs_ana=a.evaluate("fetch('/api/entradas').then(r=>r.json()).then(j=>j.entradas.map(e=>e.codigoQR))")
    qr_viejo=[q for q in qrs if q not in qrs_ana][0]
    # cliente no entra a paneles
    a.goto(B+"/dashboard"); a.wait_for_url(re.compile("/graderias$"), timeout=20000)
    ok(True, "un cliente que abre /dashboard es devuelto a su página")
    a.goto(B+"/panel-graderia/verificar"); a.wait_for_url(re.compile("/graderias$"), timeout=20000)
    ok(True, "un cliente no puede abrir la pantalla de verificación")
    # visitante a página protegida
    c3,v=ctx(); v.goto(B+"/misAsientos"); v.wait_for_url(re.compile("/login"), timeout=20000); ok(True,"visitante sin sesión en Mis asientos va a ingresar")
    v.goto(B+"/"); v.wait_for_timeout(2500); v.screenshot(path="/tmp/t/cap/8-inicio.png")
    ok(v.locator("header >> text=Ingresar").count()>=1 and v.locator("header select").count()==0, "el encabezado ya no tiene el selector de rol; muestra Ingresar")
    # admin
    entrar(v,"admin@prueba.test","admin-prueba-123"); v.wait_for_url(re.compile("/dashboard"), timeout=20000)
    v.wait_for_selector("text=Ramiro Quispe", timeout=20000)
    v.locator("button:has-text('Ramiro Quispe')").first.click()
    v.get_by_placeholder(re.compile("Nombre, ubicaci")).first.fill("Experiencia Gold"); v.wait_for_timeout(800)
    v.screenshot(path="/tmp/t/cap/9-admin.png", full_page=True)
    if v.locator("button:has-text('Quitar')").count()>0:
        v.locator("button:has-text('Quitar')").first.click(); v.wait_for_timeout(1200)
        sin=v.evaluate("fetch('/api/admin/asignaciones').then(r=>r.json())")
        ok(not any(g['id']=='predio-212' for d in sin['duenos'] for g in d['graderias']), "el administrador puede quitar una asignación")
    v.locator("button:has-text('Asignar')").first.click(); v.wait_for_timeout(1200)
    asig=v.evaluate("fetch('/api/admin/asignaciones').then(r=>r.json())")
    ok(any(g['id']=='predio-212' for d in asig['duenos'] for g in d['graderias']), "el administrador asigna la gradería y queda guardada en el servidor", asig)
    v.locator("header >> text=Salir").first.click(); v.wait_for_url(B+"/", timeout=15000)
    ok(v.evaluate("fetch('/api/auth/yo').then(r=>r.json()).then(j=>j.usuario)") is None, "Salir cierra la sesión en el servidor")
    # dueño
    entrar(v,"ramiro","dueno-prueba-123"); v.wait_for_url(re.compile("/panel-graderia"), timeout=20000)
    v.wait_for_selector("text=Hola, Ramiro Quispe", timeout=60000); v.wait_for_timeout(2500)
    ok(v.locator("text=Experiencia Gold").count()>0, "el dueño ve en su panel la gradería que le asignó el administrador")
    v.screenshot(path="/tmp/t/cap/10-panel.png", full_page=True)
    v.goto(B+"/panel-graderia/verificar"); v.wait_for_selector("text=Iniciar escaneo", timeout=20000)
    v.screenshot(path="/tmp/t/cap/11-verificar.png")
    r1=v.evaluate("(q)=>fetch('/api/verificar',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({codigo:q})}).then(r=>r.json())", qr_viejo)
    r2=v.evaluate("(q)=>fetch('/api/verificar',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({codigo:q})}).then(r=>r.json())", qrs_ana[0])
    r3=v.evaluate("(q)=>fetch('/api/verificar',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({codigo:q})}).then(r=>r.json())", qrs_ana[0])
    ok(r1.get('motivo')=='QR_ANULADO_POR_REVENTA' and r2.get('valido') is True and r3.get('motivo')=='YA_USADA', "puerta: QR revendido anulado, QR bueno entra una vez, la segunda no", [r1,r2,r3])
    # --- el panel del dueño guarda en el servidor y el comprador lo ve ---
    def plano_srv():
        v.wait_for_timeout(1200)
        return v.evaluate("fetch('/api/graderias/predio-212/asientos?evento=primerConvite',{cache:'no-store'}).then(r=>r.json())")['asientos']
    v.goto(B+"/panel-graderia"); v.wait_for_selector("text=Experiencia Gold", timeout=60000); v.wait_for_timeout(2000)
    v.locator("article:has-text('Experiencia Gold') button:has-text('Ventas')").first.click()
    v.wait_for_selector("text=Crear fase de venta", timeout=20000); v.wait_for_timeout(800)
    vendidos={a['numero'] for a in plano_srv() if a['estado']!='libre'}
    botones=v.locator("[data-clave]:not([disabled])")
    clave=next(c for c in (botones.nth(i).get_attribute("data-clave") for i in range(min(botones.count(),60))) if c.split(":")[-1] not in vendidos)
    numero=clave.split(":")[-1]
    v.locator(f"[data-clave='{clave}']").click(); v.wait_for_timeout(300)
    v.get_by_role("button", name="Crear fase de venta").click(); v.wait_for_timeout(2500)
    cfg=v.evaluate("fetch('/api/panel/configuracion?graderias=predio-212').then(r=>r.json())")['graderias']['predio-212']['eventos']['primerConvite']
    ok(any(numero in f['numeros'] for f in cfg['fases']), f"la fase de venta creada en el panel queda guardada en el servidor ({numero})", cfg['fases'])
    pl=plano_srv(); libres_srv=[a['numero'] for a in pl if a['estado']=='libre']
    ok(libres_srv==[numero], "desde ese momento el servidor solo vende el asiento de la fase", libres_srv[:5])
    b.goto(B+"/graderias/predio-212"); b.wait_for_selector("text=Continuar con la compra", timeout=60000); b.wait_for_timeout(1500)
    ok(b.locator("button.h-10.w-10:not([disabled])").count()==1, "el comprador ve a la venta solo ese asiento", b.locator("button.h-10.w-10:not([disabled])").count())
    v.get_by_role("button", name="Reservar asientos").click(); v.wait_for_timeout(600)
    v.locator(f"[data-clave='{clave}']").click(); v.wait_for_timeout(300)
    v.get_by_role("button", name="Reservar asiento", exact=True).click(); v.wait_for_timeout(2500)
    est=next(a['estado'] for a in plano_srv() if a['numero']==numero)
    ok(est=="reservado", "el dueño se guarda el asiento desde el panel y el servidor lo saca de la venta", est)
    v.screenshot(path="/tmp/t/cap/12-panel-reserva.png", full_page=True)
    v.evaluate("localStorage.clear()"); v.reload(); v.wait_for_selector("text=Experiencia Gold", timeout=60000); v.wait_for_timeout(2000)
    cfg2=v.evaluate("fetch('/api/panel/configuracion?graderias=predio-212').then(r=>r.json())")['graderias']['predio-212']['eventos']['primerConvite']
    ok(cfg2['reservados'].get(numero,{}).get('reservado') is True and len(cfg2['fases'])==1, "borrando los datos del navegador, lo configurado sigue en el servidor")
    # se deja la gradería como estaba para las demás pruebas
    v.evaluate("""async ([f, n]) => {
      await fetch('/api/panel/graderias/predio-212/fases/' + f, {method: 'DELETE'});
      await fetch('/api/panel/graderias/predio-212/asientos', {method: 'POST', headers: {'content-type': 'application/json'},
        body: JSON.stringify({accion: 'liberar', numero: n, evento: 'primerConvite'})});
    }""", [cfg2['fases'][0]['id'], numero])
    ok(len(externos)==0, "ninguna entrada se envió a servicios externos de QR", externos[:2])
    open("/tmp/t/errores.txt","w").write("\n=====\n".join(errores))
    ok(len(errores)==0, "sin errores en la consola del navegador", [e[:120] for e in errores[:4]])
    br.close()
print(f"\n{sum(res)} de {len(res)} comprobaciones pasaron")
