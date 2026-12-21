// Prueba de punta a punta de las rutas /api contra una base de datos real.
// Uso:  BASE=http://localhost:3000 DATABASE_URL=postgres://... node db/pruebas/api.test.mjs
// Necesita el servidor corriendo con PAGOS_SIMULADOS=1 y la base recién sembrada.
import pg from "pg";

const BASE = process.env.BASE ?? "http://localhost:3000";
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
let fallos = 0, pasos = 0;
const ok = (cond, nombre, extra = "") => {
  pasos++;
  if (!cond) fallos++;
  console.log((cond ? "OK    " : "FALLO ") + nombre + (cond || !extra ? "" : "  -> " + extra));
};

// Un "navegador" mínimo: guarda su cookie de sesión entre llamadas.
function cliente() {
  let cookie = "";
  return async (metodo, ruta, cuerpo, cabeceras = {}) => {
    const r = await fetch(BASE + ruta, {
      method: metodo,
      headers: { "content-type": "application/json", origin: BASE, ...(cookie ? { cookie } : {}), ...cabeceras },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const sc = r.headers.get("set-cookie");
    if (sc) cookie = sc.split(";")[0];
    let json = null;
    try { json = await r.json(); } catch {}
    return { status: r.status, json, cabeceras: r.headers, setCookie: sc };
  };
}
const sufijo = Date.now().toString(36);
const cuenta = (n) => ({ nombre: "Prueba " + n, usuario: `${n}_${sufijo}`, email: `${n}_${sufijo}@prueba.test`, password: "clave-larga-" + n });
const G = "predio-212", EV = "carnaval";
const clave = () => "k-" + Math.random().toString(36).slice(2) + Date.now();

const ana = cliente(), beto = cliente(), dueno = cliente(), admin = cliente(), visita = cliente();

// ---------- Salud y sesión ----------
ok((await visita("GET", "/api/salud")).json?.ok === true, "salud: la base de datos responde");
let r = await ana("POST", "/api/auth/registro", cuenta("ana"));
ok(r.status === 201 && r.json.usuario.rol === "cliente" && !("password_hash" in r.json.usuario), "registro crea cuenta de cliente y no devuelve la contraseña");
ok(/HttpOnly/.test(r.setCookie) && /SameSite=Lax/.test(r.setCookie), "la cookie de sesión es HttpOnly y SameSite");
r = await visita("POST", "/api/auth/registro", { ...cuenta("ana"), rol: "admin" });
ok(r.status === 409, "no se puede registrar dos veces el mismo usuario");
r = await cliente()("POST", "/api/auth/registro", { ...cuenta("hacker"), rol: "admin" });
ok(r.status === 201 && r.json.usuario.rol === "cliente", "mandar rol=admin en el registro no sirve: queda como cliente");
ok((await ana("GET", "/api/auth/yo")).json.usuario?.usuario === cuenta("ana").usuario, "el servidor reconoce la sesión");
ok((await visita("GET", "/api/auth/yo")).json.usuario === null, "sin sesión, el servidor responde que no hay usuario");
r = await visita("POST", "/api/auth/login", { identificador: cuenta("ana").email, password: "incorrecta" });
ok(r.status === 401 && r.json.error.codigo === "CREDENCIALES_INVALIDAS", "contraseña incorrecta es rechazada");
r = await visita("POST", "/api/auth/login", { identificador: "no-existe@prueba.test", password: "x" });
ok(r.status === 401 && r.json.error.codigo === "CREDENCIALES_INVALIDAS", "usuario inexistente da la misma respuesta (no revela cuentas)");
r = await cliente()("POST", "/api/auth/login", { identificador: cuenta("ana").email, password: cuenta("ana").password });
ok(r.status === 200 && r.json.usuario?.usuario === cuenta("ana").usuario && !("password_hash" in r.json.usuario) && /HttpOnly/.test(r.setCookie ?? ""), "con la contraseña correcta entra, y la respuesta no trae la contraseña");
await beto("POST", "/api/auth/registro", cuenta("beto"));
await dueno("POST", "/api/auth/registro", cuenta("dueno"));
await admin("POST", "/api/auth/registro", cuenta("admin"));
// Los roles solo se cambian desde el servidor / la base de datos.
await db.query("update usuarios set rol = 'duenioGrad' where usuario = $1", [cuenta("dueno").usuario]);
await db.query("update usuarios set rol = 'admin' where usuario = $1", [cuenta("admin").usuario]);
const idDueno = (await db.query("select id from usuarios where usuario = $1", [cuenta("dueno").usuario])).rows[0].id;
const hash = (await db.query("select password_hash from usuarios where usuario = $1", [cuenta("ana").usuario])).rows[0].password_hash;
ok(hash.startsWith("scrypt$") && !hash.includes("clave-larga"), "la contraseña se guarda cifrada, no en texto");

// ---------- Plano y compra ----------
await new Promise((res) => setTimeout(res, 1100)); // plano fresco (se comparte 1 s entre visitas)
r = await visita("GET", `/api/graderias/${G}/asientos?evento=${EV}`);
ok(r.status === 200 && r.json.asientos.length === 351, "plano público de Experiencia Gold: 351 asientos");
ok(!JSON.stringify(r.json).includes("retenido_por") && /s-maxage/.test(r.cabeceras.get("cache-control")), "el plano no expone personas y se puede cachear");
const libres = r.json.asientos.filter((a) => a.estado === "libre").map((a) => a.numero);
const [s1, s2, s3, s4] = libres;
r = await visita("POST", "/api/ordenes", { graderiaId: G, eventoId: EV, asientos: [s1], clave: clave() });
ok(r.status === 401, "sin sesión no se puede apartar");
r = await ana("POST", "/api/ordenes", { graderiaId: G, eventoId: EV, asientos: [s1], clave: clave() }, { origin: "https://sitio-malo.example" });
ok(r.status === 403, "una solicitud desde otro sitio web es rechazada");
const k1 = clave();
r = await ana("POST", "/api/ordenes", { graderiaId: G, eventoId: EV, asientos: [s1, s2], clave: k1 });
const orden = r.json.orden;
ok(r.status === 201 && orden.total === 1000 && orden.asientos.length === 2, "Ana aparta 2 asientos: total Bs 1000");
r = await ana("POST", "/api/ordenes", { graderiaId: G, eventoId: EV, asientos: [s1, s2], clave: k1 });
ok(r.json.orden?.id === orden.id, "doble clic devuelve la misma orden");
r = await beto("POST", "/api/ordenes", { graderiaId: G, eventoId: EV, asientos: [s2, s3], clave: clave() });
ok(r.status === 409 && r.json.error.codigo === "ASIENTO_NO_DISPONIBLE", "Beto no puede tomar un asiento apartado");
await new Promise((res) => setTimeout(res, 1100)); // el plano se comparte 1 s entre visitas
r = await visita("GET", `/api/graderias/${G}/asientos?evento=${EV}`);
ok(r.json.asientos.find((a) => a.numero === s1).estado === "retenido", "el plano muestra los asientos de Ana como apartados");
ok(r.json.asientos.find((a) => a.numero === s3).estado === "libre", "todo o nada: el otro asiento de Beto quedó libre");
r = await visita("GET", `/api/graderias/${G}/asientos?evento=primerConvite`);
ok(r.json.asientos.find((a) => a.numero === s1).estado === "libre", "el mismo asiento sigue libre para el otro evento");
r = await beto("POST", `/api/ordenes/${orden.id}/pagar`);
ok(r.status === 404, "Beto no puede pagar ni tocar la orden de Ana");
r = await ana("POST", "/api/ordenes", { graderiaId: G, eventoId: EV, asientos: ["A1; drop table"], clave: clave() });
ok(r.status === 400, "un asiento con formato inválido es rechazado");
r = await ana("POST", `/api/ordenes/${orden.id}/pagar`);
ok(r.status === 200 && r.json.resultado === "PAGADA", "pago simulado confirma la orden");
r = await ana("POST", `/api/ordenes/${orden.id}/pagar`);
ok(r.json.resultado === "YA_PAGADA", "pagar dos veces no duplica entradas");

// ---------- Entradas y QR ----------
r = await ana("GET", "/api/entradas");
const entradas = r.json.entradas;
ok(entradas.length === 2 && entradas[0].codigoQR !== entradas[1].codigoQR && entradas[0].codigoQR.startsWith("CT1."), "Ana tiene 2 entradas con QR distintos");
ok(!/Prueba|ana_/.test(entradas[0].codigoQR), "el QR no lleva datos personales");
ok((await beto("GET", "/api/entradas")).json.entradas.length === 0, "Beto no ve las entradas de Ana");
const [e1, e2] = entradas;

// ---------- Puerta ----------
r = await ana("POST", "/api/verificar", { codigo: e1.codigoQR });
ok(r.status === 403, "un cliente no puede verificar entradas");
r = await dueno("POST", "/api/verificar", { codigo: e1.codigoQR });
ok(r.json.valido === false && r.json.motivo === "ES_DE_OTRA_GRADERIA", "un dueño no valida entradas de una gradería que no es suya");
r = await ana("POST", "/api/admin/asignaciones", { graderiaId: G, duenoId: idDueno });
ok(r.status === 403, "un cliente no puede asignar graderías");
r = await admin("POST", "/api/admin/asignaciones", { graderiaId: G, duenoId: idDueno });
ok(r.status === 200, "el administrador asigna la gradería al dueño");
r = await admin("GET", "/api/admin/asignaciones");
ok(r.json.duenos.some((d) => d.id === idDueno && d.graderias.some((g) => g.id === G)), "la asignación queda guardada en el servidor");
r = await dueno("POST", "/api/verificar", { codigo: e1.codigoQR.slice(0, -4) + "ffff" });
ok(r.json.motivo === "QR_INVALIDO", "QR con la firma alterada es rechazado");
r = await dueno("POST", "/api/verificar", { codigo: JSON.stringify({ v: 1, compraId: "TCK-1", graderiaNombre: "Experiencia Gold", zonaNombre: "Zona Unica", fila: "A", numero: "A-01", precio: 500, compradorNombre: "X", estado: "confirmada" }) });
ok(r.status === 400 || r.json.motivo === "QR_INVALIDO", "un QR del formato viejo (datos sin firma) ya no entra");
r = await dueno("POST", "/api/verificar", { codigo: e1.codigoQR, eventoId: "primerConvite" });
ok(r.json.motivo === "ES_PARA_OTRO_EVENTO", "una entrada de Carnaval no entra al Primer Convite");
r = await dueno("POST", "/api/verificar", { codigo: e1.codigoQR, eventoId: EV });
ok(r.json.valido === true && r.json.numero === e1.numero, "QR legítimo entra");
r = await dueno("POST", "/api/verificar", { codigo: e1.codigoQR, eventoId: EV });
ok(r.json.motivo === "YA_USADA", "el mismo QR no entra dos veces");

// ---------- Reventa ----------
r = await ana("POST", "/api/reventas", { entradaId: e2.id, precio: 900 });
ok(r.status === 400 && r.json.error.codigo === "PRECIO_FUERA_DE_RANGO", "no se puede revender más caro");
r = await beto("POST", "/api/reventas", { entradaId: e2.id, precio: 100 });
ok(r.status === 404, "Beto no puede publicar la entrada de Ana");
r = await ana("POST", "/api/reventas", { entradaId: e1.id, precio: 100 });
ok(r.status === 409, "no se revende una entrada ya usada");
r = await ana("POST", "/api/reventas", { entradaId: e2.id, precio: 450 });
const idRev = r.json.id;
ok(r.status === 201, "Ana publica su entrada a Bs 450");
r = await visita("GET", "/api/reventas");
const pub = r.json.reventas.find((x) => x.id === idRev);
ok(pub && pub.precioOriginal === 500 && !JSON.stringify(pub).includes(sufijo), "el mercado muestra la oferta sin datos del vendedor");
r = await dueno("POST", "/api/verificar", { codigo: e2.codigoQR, eventoId: EV });
ok(r.json.motivo === "ESTA_EN_REVENTA", "una entrada publicada no sirve para entrar");
r = await ana("POST", `/api/reventas/${idRev}/comprar`);
ok(r.status === 409, "Ana no puede comprarse su propia reventa");
r = await beto("POST", `/api/reventas/${idRev}/comprar`);
ok(r.json.resultado === "TRANSFERIDA", "Beto compra la reventa");
ok((await ana("GET", "/api/entradas")).json.entradas.length === 1, "la entrada ya no es de Ana");
const nueva = (await beto("GET", "/api/entradas")).json.entradas[0];
ok(nueva && nueva.codigoQR !== e2.codigoQR, "Beto recibe un QR nuevo");
r = await dueno("POST", "/api/verificar", { codigo: e2.codigoQR, eventoId: EV });
ok(r.json.motivo === "QR_ANULADO_POR_REVENTA", "el QR viejo de Ana queda anulado");
r = await dueno("POST", "/api/verificar", { codigo: nueva.codigoQR, eventoId: EV });
ok(r.json.valido === true, "el QR nuevo de Beto entra");

// ---------- Avalancha: 60 personas por el mismo asiento ----------
const gente = [];
for (let i = 0; i < 60; i++) { const c = cliente(); gente.push(c("POST", "/api/auth/registro", cuenta("m" + i)).then(() => c)); }
const multitud = await Promise.all(gente);
const res = await Promise.all(multitud.map((c) => c("POST", "/api/ordenes", { graderiaId: G, eventoId: EV, asientos: [s4], clave: clave() })));
const ganadores = res.filter((x) => x.status === 201).length, rechazados = res.filter((x) => x.status === 409).length;
ok(ganadores === 1 && rechazados === 59, `60 personas piden el mismo asiento a la vez: 1 lo obtiene, 59 rechazadas`, `ganadores=${ganadores} rechazados=${rechazados} otros=${res.map((x) => x.status).filter((s) => s !== 201 && s !== 409)}`);

// ---------- Freno a quien adivina contraseñas ----------
const flojo = cliente(); let bloqueado = false;
for (let i = 0; i < 10; i++) { const x = await flojo("POST", "/api/auth/login", { identificador: cuenta("beto").email, password: "adivino" + i }); if (x.status === 429) bloqueado = true; }
ok(bloqueado, "tras varios intentos fallidos el login se bloquea");

// ---------- Reglas de la base después de todo ----------
const inv = (await db.query(`select
  (select count(*) from (select asiento_id from entradas group by 1 having count(*) > 1) t)::int as dobles,
  (select count(*) from asientos a where estado = 'vendido' and not exists (select 1 from entradas e where e.asiento_id = a.id))::int as huerfanos,
  (select count(*) from auditoria)::int as auditoria`)).rows[0];
ok(inv.dobles === 0 && inv.huerfanos === 0, "ningún asiento con dos entradas ni vendido sin entrada");
ok(inv.auditoria >= 5, "las operaciones quedaron en la auditoría (" + inv.auditoria + ")");

await db.end();
console.log(`\n${pasos - fallos} de ${pasos} pruebas pasaron`);
process.exit(fallos ? 1 : 0);
