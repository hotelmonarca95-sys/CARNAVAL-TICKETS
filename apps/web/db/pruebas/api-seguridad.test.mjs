// Ataques y casos raros contra las rutas /api, con una base real.
// Uso: BASE=http://localhost:3000 DATABASE_URL=... CRON_SECRET=... node db/pruebas/api-seguridad.test.mjs
// El servidor debe correr con PAGOS_SIMULADOS=1 y el mismo CRON_SECRET. NUNCA contra producción.
import pg from "pg";

const BASE = process.env.BASE ?? "http://localhost:3000";
const CRON = process.env.CRON_SECRET ?? "";
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
let fallos = 0, pasos = 0;
const ok = (c, n, extra = "") => {
  pasos++;
  if (!c) fallos++;
  console.log((c ? "OK    " : "FALLO ") + n + (c || !extra ? "" : "  -> " + JSON.stringify(extra).slice(0, 300)));
};

async function pedir(metodo, ruta, { cuerpo, cookie, cabeceras = {}, crudo } = {}) {
  const r = await fetch(BASE + ruta, {
    method: metodo,
    headers: { "content-type": "application/json", origin: BASE, ...(cookie ? { cookie } : {}), ...cabeceras },
    body: crudo ?? (cuerpo === undefined ? undefined : JSON.stringify(cuerpo)),
  });
  let json = null;
  const texto = await r.text();
  try { json = JSON.parse(texto); } catch {}
  return { status: r.status, json, texto, h: r.headers, cookie: (r.headers.get("set-cookie") ?? "").split(";")[0] };
}
const suf = Date.now().toString(36);
let n = 0;
async function cuenta(nombre = "Prueba") {
  const u = `s${++n}_${suf}`;
  const r = await pedir("POST", "/api/auth/registro", { cuerpo: { nombre, usuario: u, email: `${u}@prueba.test`, password: "clave-larga-123" } });
  if (r.status !== 201) throw new Error("no se pudo crear la cuenta de prueba: " + r.texto);
  return { cookie: r.cookie, id: r.json.usuario.id, usuario: u };
}
const G = "predio-212";
await new Promise((res) => setTimeout(res, 1100)); // plano fresco (se comparte 1 s entre visitas)
let libres = (await pedir("GET", `/api/graderias/${G}/asientos?evento=carnaval`)).json.asientos.filter((a) => a.estado === "libre").map((a) => a.numero);
const tomar = (k) => libres.splice(0, k);
const clave = () => "k-" + Math.random().toString(36).slice(2) + Date.now();
const comprar = async (c, nums) => {
  const o = await pedir("POST", "/api/ordenes", { cookie: c.cookie, cuerpo: { graderiaId: G, eventoId: "carnaval", asientos: nums, clave: clave() } });
  if (o.status !== 201) return o;
  await pedir("POST", `/api/ordenes/${o.json.orden.id}/pagar`, { cookie: c.cookie });
  return o;
};

// ---------- Sesión ----------
console.log("\n— Sesión");
let r = await pedir("GET", "/api/entradas", { cookie: "ct_sesion=inventada123" });
ok(r.status === 401, "una cookie inventada no abre sesión");
r = await pedir("GET", "/api/entradas", { cookie: "ct_sesion=" + "A".repeat(5000) });
ok(r.status === 401, "una cookie gigante no rompe el servidor");
const ana = await cuenta("Ana");
const login1 = await pedir("POST", "/api/auth/login", { cuerpo: { identificador: ana.usuario, password: "clave-larga-123" } });
const login2 = await pedir("POST", "/api/auth/login", { cuerpo: { identificador: ana.usuario, password: "clave-larga-123" } });
ok(login1.cookie && login1.cookie !== login2.cookie && login1.cookie !== ana.cookie, "cada ingreso entrega una sesión nueva y distinta");
await pedir("POST", "/api/auth/logout", { cookie: login1.cookie });
r = await pedir("GET", "/api/entradas", { cookie: login1.cookie });
ok(r.status === 401, "después de Salir, esa cookie ya no sirve aunque alguien la haya copiado");
r = await pedir("GET", "/api/entradas", { cookie: login2.cookie });
ok(r.status === 200, "salir en un dispositivo no cierra la sesión de otro");
await db.query("update sesiones set expira_en = now() - interval '1 minute'");
r = await pedir("GET", "/api/entradas", { cookie: login2.cookie });
ok(r.status === 401, "una sesión vencida es rechazada");
const ana2 = await pedir("POST", "/api/auth/login", { cuerpo: { identificador: ana.usuario.toUpperCase(), password: "clave-larga-123" } });
ok(ana2.status === 200, "el usuario se reconoce sin importar mayúsculas");
ana.cookie = ana2.cookie;
const hashGoogle = await pedir("POST", "/api/auth/login", { cuerpo: { identificador: ana.usuario, password: "!" } });
ok(hashGoogle.status === 401, "la contraseña '!' (cuentas creadas con Google) no permite entrar");

// ---------- Inyección y datos raros ----------
console.log("\n— Inyección y datos raros");
r = await pedir("POST", "/api/auth/login", { cuerpo: { identificador: "' or '1'='1' --", password: "' or '1'='1" } });
ok(r.status === 401, "inyección SQL en el login no entra");
r = await pedir("GET", `/api/graderias/${encodeURIComponent("predio-212' or '1'='1")}/asientos?evento=carnaval`);
ok(r.status === 400, "inyección SQL en la dirección de una gradería es rechazada");
r = await pedir("GET", `/api/graderias/${encodeURIComponent("../../etc/passwd")}/asientos?evento=carnaval`);
ok(r.status === 400 || r.status === 404, "una ruta con ../ no sale de donde debe", r.status);
r = await pedir("GET", `/api/graderias/${G}/asientos?evento=${encodeURIComponent("carnaval' --")}`);
ok(r.status === 400, "evento inventado es rechazado");
r = await pedir("POST", "/api/ordenes", { cookie: ana.cookie, cuerpo: { graderiaId: G, eventoId: "carnaval", asientos: ["A-01'); delete from entradas; --"], clave: clave() } });
ok(r.status === 400, "inyección en un número de asiento es rechazada");
const xss = await pedir("POST", "/api/auth/registro", { cuerpo: { nombre: "<img src=x onerror=alert(1)>", usuario: `x_${suf}`, email: `x_${suf}@prueba.test`, password: "clave-larga-123" } });
ok(xss.status === 201 && (await pedir("GET", "/api/auth/yo", { cookie: xss.cookie })).h.get("content-type").includes("application/json"),
  "un nombre con código HTML se guarda como texto y se devuelve como JSON (React lo muestra escapado)");
r = await pedir("POST", "/api/auth/registro", { cuerpo: { nombre: "A".repeat(81), usuario: `y_${suf}`, email: `y_${suf}@prueba.test`, password: "clave-larga-123" } });
ok(r.status === 400, "nombre demasiado largo es rechazado");
r = await pedir("POST", "/api/auth/registro", { cuerpo: { nombre: "Corto", usuario: `z_${suf}`, email: `z_${suf}@prueba.test`, password: "1234567" } });
ok(r.status === 400, "contraseña de menos de 8 caracteres es rechazada");
r = await pedir("POST", "/api/auth/registro", { cuerpo: { nombre: "Mal correo", usuario: `w_${suf}`, email: "no-es-correo", password: "clave-larga-123" } });
ok(r.status === 400, "correo mal escrito es rechazado");
r = await pedir("POST", "/api/ordenes", { cookie: ana.cookie, crudo: "{esto no es json" });
ok(r.status === 400 && r.json?.error?.codigo === "JSON_INVALIDO", "cuerpo que no es JSON es rechazado");
r = await pedir("POST", "/api/ordenes", { cookie: ana.cookie, crudo: JSON.stringify({ relleno: "x".repeat(30000) }) });
ok(r.status === 413, "una solicitud gigante es rechazada");
r = await pedir("POST", "/api/ordenes", { cookie: ana.cookie, cuerpo: [1, 2, 3] });
ok(r.status === 400, "un arreglo en vez de un objeto es rechazado");
r = await pedir("POST", "/api/reventas", { cookie: ana.cookie, cuerpo: { entradaId: "00000000-0000-0000-0000-000000000000", precio: -5 } });
ok(r.status === 400, "precio negativo es rechazado");
ok(!/at |\.ts:|node_modules|pg_|select /i.test(JSON.stringify(r.json)), "los errores no muestran detalles internos del servidor");

// ---------- Origen (otro sitio web) ----------
console.log("\n— Solicitudes desde otro sitio");
for (const [ruta, cuerpo] of [["/api/ordenes", { graderiaId: G, eventoId: "carnaval", asientos: ["A-01"], clave: clave() }], ["/api/auth/logout", {}], ["/api/reventas", { entradaId: "00000000-0000-0000-0000-000000000000", precio: 1 }]]) {
  r = await pedir("POST", ruta, { cookie: ana.cookie, cuerpo, cabeceras: { origin: "https://sitio-malo.example" } });
  ok(r.status === 403, `otro sitio no puede usar ${ruta} con la sesión de la persona`);
}
r = await pedir("POST", "/api/ordenes", { cookie: ana.cookie, cuerpo: {}, cabeceras: { origin: "null" } });
ok(r.status === 403, "origen 'null' (iframes aislados) es rechazado");

// ---------- Límites de compra ----------
console.log("\n— Límites de compra");
r = await pedir("POST", "/api/ordenes", { cookie: ana.cookie, cuerpo: { graderiaId: G, eventoId: "carnaval", asientos: libres.slice(0, 11), clave: clave() } });
ok(r.status === 400, "no se pueden apartar más de 10 asientos de una vez");
r = await pedir("POST", "/api/ordenes", { cookie: ana.cookie, cuerpo: { graderiaId: G, eventoId: "carnaval", asientos: [libres[0], libres[0]], clave: clave() } });
ok(r.status === 400, "un asiento repetido en el mismo pedido es rechazado");
r = await pedir("POST", "/api/ordenes", { cookie: ana.cookie, cuerpo: { graderiaId: "predio-51", eventoId: "carnaval", asientos: ["A-01"], clave: clave() } });
ok(r.status === 409, "un asiento bloqueado (gradería no habilitada) no se puede comprar", r.json);
r = await pedir("POST", "/api/ordenes", { cookie: ana.cookie, cuerpo: { graderiaId: G, eventoId: "carnaval", asientos: ["Z-99"], clave: clave() } });
ok(r.status === 409 || r.status === 400, "un asiento que no existe no se puede comprar", r.status);
const o1 = await pedir("POST", "/api/ordenes", { cookie: ana.cookie, cuerpo: { graderiaId: G, eventoId: "carnaval", asientos: tomar(2), clave: clave() } });
r = await pedir("POST", "/api/ordenes", { cookie: ana.cookie, cuerpo: { graderiaId: G, eventoId: "carnaval", asientos: tomar(2), clave: clave() } });
ok(o1.status === 201 && r.status === 409 && r.json.error.codigo === "YA_TIENE_ORDEN_PENDIENTE", "no se puede acaparar: una compra sin pagar a la vez por persona");
r = await pedir("GET", "/api/ordenes", { cookie: ana.cookie });
ok(r.json.orden?.id === o1.json.orden.id, "la persona puede ver su compra en curso");
const total = o1.json.orden.asientos.reduce((s, a) => s + a.precio, 0);
ok(o1.json.orden.total === total, "el total lo calcula el servidor con sus precios");

// ---------- Datos de otra persona ----------
console.log("\n— Datos de otra persona");
const beto = await cuenta("Beto");
r = await pedir("DELETE", `/api/ordenes/${o1.json.orden.id}`, { cookie: beto.cookie });
const sigue = (await pedir("GET", "/api/ordenes", { cookie: ana.cookie })).json.orden;
ok(r.status >= 400 && r.status < 500 && sigue?.id === o1.json.orden.id, "Beto no puede cancelar la compra de Ana (y la de Ana sigue en pie)", r.status);
r = await pedir("POST", `/api/ordenes/${o1.json.orden.id}/pagar`, { cookie: beto.cookie });
ok(r.status === 404, "Beto no puede pagar la compra de Ana");
r = await pedir("GET", "/api/ordenes", { cookie: beto.cookie });
ok(r.json.orden === null, "Beto no ve la compra en curso de Ana");
await pedir("POST", `/api/ordenes/${o1.json.orden.id}/pagar`, { cookie: ana.cookie });
const entradasAna = (await pedir("GET", "/api/entradas", { cookie: ana.cookie })).json.entradas;
const rv = await pedir("POST", "/api/reventas", { cookie: ana.cookie, cuerpo: { entradaId: entradasAna[0].id, precio: 100 } });
r = await pedir("DELETE", `/api/reventas/${rv.json.id}`, { cookie: beto.cookie });
ok(r.status === 404, "Beto no puede retirar la publicación de Ana");
r = await pedir("POST", "/api/reventas", { cookie: ana.cookie, cuerpo: { entradaId: entradasAna[0].id, precio: 90 } });
ok(r.status === 409, "la misma entrada no se puede publicar dos veces");
r = await pedir("GET", "/api/admin/asignaciones", { cookie: beto.cookie });
ok(r.status === 403, "un cliente no ve la lista de dueños");
r = await pedir("GET", "/api/mis-graderias", { cookie: beto.cookie });
ok(r.status === 403, "un cliente no puede pedir graderías de dueño");
const lista = (await pedir("GET", "/api/reventas")).json.reventas;
ok(lista.every((x) => !("vendedorId" in x) && x.mia === null), "el mercado público no muestra quién vende");
const vistaAna = (await pedir("GET", "/api/reventas", { cookie: ana.cookie })).json.reventas.find((x) => x.id === rv.json.id);
const vistaBeto = (await pedir("GET", "/api/reventas", { cookie: beto.cookie })).json.reventas.find((x) => x.id === rv.json.id);
ok(vistaAna.mia === true && vistaBeto.mia === false, "cada uno sabe solo si la publicación es suya");

// ---------- Reventa: carreras y estados ----------
console.log("\n— Reventa");
const carla = await cuenta("Carla");
const dobles = await Promise.all([beto, carla].map((c) => pedir("POST", `/api/reventas/${rv.json.id}/comprar`, { cookie: c.cookie })));
const ganadores = dobles.filter((x) => x.status === 200 && x.json.resultado === "TRANSFERIDA");
ok(ganadores.length === 1, "dos personas compran la misma reventa a la vez: solo una se la lleva", dobles.map((x) => x.json));
r = await pedir("POST", `/api/reventas/${rv.json.id}/comprar`, { cookie: carla.cookie });
ok(r.status !== 200 || r.json.resultado !== "TRANSFERIDA", "una reventa ya vendida no se vende otra vez", r.json);
r = await pedir("DELETE", `/api/reventas/${rv.json.id}`, { cookie: ana.cookie });
ok(r.status >= 400, "Ana no puede retirar una publicación que ya se vendió", r.status);
const rv2 = await pedir("POST", "/api/reventas", { cookie: ana.cookie, cuerpo: { entradaId: entradasAna[1].id, precio: 200 } });
await pedir("DELETE", `/api/reventas/${rv2.json.id}`, { cookie: ana.cookie });
r = await pedir("POST", `/api/reventas/${rv2.json.id}/comprar`, { cookie: beto.cookie });
ok(r.status >= 400, "una publicación retirada ya no se puede comprar", r.status);
r = await pedir("GET", "/api/entradas", { cookie: ana.cookie });
ok(r.json.entradas.some((e) => e.id === entradasAna[1].id && !e.enReventa), "al retirar la publicación, la entrada vuelve a ser normal");

// ---------- Vencimiento y pago tardío ----------
console.log("\n— Compras que vencen");
const dani = await cuenta("Dani");
const sitio = tomar(2);
const oD = await pedir("POST", "/api/ordenes", { cookie: dani.cookie, cuerpo: { graderiaId: G, eventoId: "carnaval", asientos: sitio, clave: clave() } });
// El plano se comparte 1 segundo entre visitas simultáneas: se espera ese segundo.
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
await esperar(1100);
let plano = (await pedir("GET", `/api/graderias/${G}/asientos?evento=carnaval`)).json.asientos;
ok(sitio.every((s) => plano.find((a) => a.numero === s).estado === "retenido"), "mientras Dani paga, sus asientos se ven ocupados");
await db.query("update ordenes set vence_en = now() - interval '5 minutes' where id = $1", [oD.json.orden.id]);
await db.query("update asientos set retenido_hasta = now() - interval '5 minutes' where retenido_por = $1", [dani.id]);
await esperar(1100);
plano = (await pedir("GET", `/api/graderias/${G}/asientos?evento=carnaval`)).json.asientos;
ok(sitio.every((s) => plano.find((a) => a.numero === s).estado === "libre"), "al pasar los 10 minutos, el plano los muestra libres aunque la tarea no haya corrido");
r = await pedir("GET", "/api/cron/liberar");
ok(r.status === 401, "la tarea programada sin clave es rechazada");
r = await pedir("GET", "/api/cron/liberar", { cabeceras: { authorization: "Bearer clave-equivocada" } });
ok(r.status === 401, "la tarea programada con clave equivocada es rechazada");
r = await pedir("GET", "/api/cron/liberar", { cabeceras: { authorization: "Bearer " + CRON } });
ok(r.status === 200 && r.json.liberados >= 2, "la tarea programada suelta los asientos vencidos", r.json);
const eva = await cuenta("Eva");
const oE = await comprar(eva, sitio);
ok(oE.status === 201, "otra persona puede comprar esos asientos liberados");
r = await pedir("POST", `/api/ordenes/${oD.json.orden.id}/pagar`, { cookie: dani.cookie });
ok(r.status === 409 && r.json?.error?.codigo === "ORDEN_VENCIDA", "si Dani paga tarde, se le avisa que el tiempo se acabó (el banco recibe 'devolver')", r.json);
const { rows: tarde } = await db.query("select count(*)::int n from auditoria where accion in ('pago_tardio','pago_sin_asientos') and detalle->>'orden' = $1", [oD.json.orden.id]);
ok(tarde[0].n === 1, "el pago tardío queda anotado para devolver el dinero");
r = await pedir("GET", "/api/entradas", { cookie: dani.cookie });
ok(r.json.entradas.length === 0, "y Dani no recibe entradas de asientos que ya son de Eva");
r = await pedir("GET", "/api/entradas", { cookie: eva.cookie });
ok(r.json.entradas.length === 2, "Eva conserva sus 2 entradas");

// ---------- Puerta ----------
console.log("\n— Puerta");
await db.query("update usuarios set rol = 'admin' where id = $1", [carla.id]); // Carla hace de administradora en la puerta
const qrEva = r.json.entradas[0].codigoQR;
r = await pedir("POST", "/api/verificar", { cookie: eva.cookie, cuerpo: { codigo: qrEva } });
ok(r.status === 403, "la dueña de una entrada no puede marcarla como usada ella misma");
const partes = qrEva.split(".");
r = await pedir("POST", "/api/verificar", { cookie: carla.cookie, cuerpo: { codigo: `${partes[0]}.${partes[1]}.${Number(partes[2]) + 1}.${partes[3]}` } });
ok(r.status === 403 || r.json?.motivo === "QR_INVALIDO", "cambiar la versión del QR invalida la firma", r.json ?? r.status);

// ---------- Cabeceras ----------
console.log("\n— Cabeceras");
r = await pedir("GET", "/api/entradas", { cookie: eva.cookie });
ok(r.h.get("cache-control") === "no-store", "las entradas de una persona no se guardan en cachés intermedias");
ok(r.h.get("x-request-id"), "cada respuesta lleva un número de solicitud para rastrear errores");
r = await pedir("GET", "/api/auth/yo", { cookie: eva.cookie });
ok(!("password_hash" in (r.json.usuario ?? {})), "'quién soy' no devuelve la contraseña cifrada");
const pagina = await fetch(BASE + "/login");
const cab = (k) => pagina.headers.get(k);
ok(cab("x-frame-options") || /frame-ancestors/.test(cab("content-security-policy") ?? ""), "las páginas no se pueden meter dentro de otro sitio (clickjacking)", { xfo: cab("x-frame-options") });
ok(cab("x-content-type-options") === "nosniff", "el navegador no adivina tipos de archivo", cab("x-content-type-options"));
ok(cab("referrer-policy"), "las direcciones internas no se filtran a otros sitios (Referrer-Policy)", cab("referrer-policy"));
ok(!cab("x-powered-by"), "el servidor no anuncia qué tecnología usa", cab("x-powered-by"));

await db.end();
console.log(`\n${pasos - fallos} de ${pasos} pruebas pasaron`);
process.exit(fallos ? 1 : 0);
