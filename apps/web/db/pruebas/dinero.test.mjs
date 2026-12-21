// Revisión del dinero (diciembre 2026): pago doble, pagos desconocidos, tareas
// sin reloj, límites por IP, cuentas con correo ajeno y el panel de dinero.
// Corre contra el banco SIMULADO, con el servidor en modo banco (igual que
// pagos-qr.test.mjs). NUNCA contra producción.
// Uso: BASE=… BANCO=http://localhost:4555 DATABASE_URL=… CRON_SECRET=… node db/pruebas/dinero.test.mjs
import { createCipheriv, randomBytes } from "node:crypto";
import pg from "pg";

const BASE = process.env.BASE ?? "http://localhost:3000";
const BANCO = process.env.BANCO ?? "http://localhost:4555";
const CRON = process.env.CRON_SECRET ?? "";
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
let fallos = 0, pasos = 0;
const ok = (c, n, extra = "") => {
  pasos++;
  if (!c) fallos++;
  console.log((c ? "OK    " : "FALLO ") + n + (c || !extra ? "" : "  -> " + JSON.stringify(extra).slice(0, 400)));
};
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

async function pedir(metodo, ruta, { cuerpo, cookie, base = BASE, sinOrigen, cabeceras = {} } = {}) {
  const r = await fetch(base + ruta, {
    method: metodo,
    headers: { "content-type": "application/json", ...(sinOrigen ? {} : { origin: BASE }), ...(cookie ? { cookie } : {}), ...cabeceras },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  const json = await r.json().catch(() => null);
  return { status: r.status, json, cookie: (r.headers.get("set-cookie") ?? "").split(";")[0] };
}
const banco = (ruta, cuerpo, cabeceras) => pedir("POST", ruta, { cuerpo, base: BANCO, sinOrigen: true, cabeceras });
const estadoBanco = async () => (await pedir("GET", "/simulador/estado", { base: BANCO })).json;
const cron = () => fetch(BASE + "/api/cron/liberar", { headers: { authorization: "Bearer " + CRON } }).then((r) => r.json());
const fila = async (sql, p = []) => (await db.query(sql, p)).rows[0];

const suf = Date.now().toString(36);
let n = 0;
async function persona(nombre, cabeceras) {
  const u = `di${++n}_${suf}`;
  const r = await pedir("POST", "/api/auth/registro", {
    cuerpo: { nombre, usuario: u, email: `${u}@prueba.test`, password: "clave-larga-123" }, cabeceras,
  });
  return { cookie: r.cookie, id: r.json?.usuario?.id, nombre, usuario: u, email: `${u}@prueba.test`, status: r.status };
}
const G = "predio-213";
await esperar(1100);
const libres = (await pedir("GET", `/api/graderias/${G}/asientos?evento=carnaval`)).json.asientos
  .filter((a) => a.estado === "libre").map((a) => a.numero);
async function apartar(p, k) {
  const r = await pedir("POST", "/api/ordenes", {
    cookie: p.cookie,
    cuerpo: { graderiaId: G, eventoId: "carnaval", asientos: libres.splice(0, k), clave: "k" + Math.random().toString(36).slice(2) + Date.now() },
  });
  if (r.status !== 201) throw new Error("no se pudo apartar: " + JSON.stringify(r.json));
  return r.json.orden;
}
const entradasDe = async (p) => (await pedir("GET", "/api/entradas", { cookie: p.cookie })).json.entradas;
const qrDe = async (cobroId) => (await estadoBanco()).qrs.find((q) => q.transactionId === cobroId.replaceAll("-", ""));

// ---------------------------------------------------------------------------
console.log("\n— Pago doble de la misma compra");
const ana = await persona("Ana");
const o1 = await apartar(ana, 1);
const c1 = (await pedir("POST", `/api/ordenes/${o1.id}/cobro`, { cookie: ana.cookie })).json.cobro;
const qr1 = await qrDe(c1.cobroId);
// Simulamos la carrera rara: el primer cobro quedó anulado de nuestro lado pero su
// QR siguió vivo en el banco, y la persona generó otro.
await db.query("update cobros set estado = 'anulado', qr_anulado = true where id = $1", [c1.cobroId]);
const c2 = (await pedir("POST", `/api/ordenes/${o1.id}/cobro`, { cookie: ana.cookie })).json.cobro;
ok(c2 && c2.cobroId !== c1.cobroId, "se puede generar un segundo cobro para la misma compra");
const qr2 = await qrDe(c2.cobroId);
await banco("/simulador/pagar", { qrId: qr2.qrId });
await esperar(4200);
const est2 = (await pedir("GET", `/api/cobros/${c2.cobroId}`, { cookie: ana.cookie })).json.cobro;
ok(est2.estado === "pagado", "el pago del segundo QR entrega la compra", est2);
const r1 = await banco("/simulador/pagar", { qrId: qr1.qrId, avisar: true });
ok(r1.status === 200, "la persona también paga el primer QR (pagó dos veces)");
await pedir("POST", "/api/pagos/baneco/notificacion?clave=" + encodeURIComponent(process.env.AVISO_CLAVE ?? ""), {
  cuerpo: { payment: { qrId: qr1.qrId } }, sinOrigen: true,
});
const fc1 = await fila("select estado from cobros where id = $1", [c1.cobroId]);
ok(fc1.estado === "reembolsar", "el segundo pago queda MARCADO PARA DEVOLVER (no se da por bueno)", fc1);
ok((await fila("select count(*)::int n from auditoria where accion = 'pago_doble' and detalle->>'cobro' = $1", [c1.cobroId])).n === 1,
  "el pago doble queda en la auditoría");
ok((await entradasDe(ana)).length === 1, "Ana sigue con UNA sola entrada");

// ---------------------------------------------------------------------------
console.log("\n— Pago a un QR que no es de ningún cobro");
const LLAVE = "SimuladorLlave32CaracteresExacto";
const cifrar = (t) => {
  const iv = randomBytes(16);
  const c = createCipheriv("aes-256-cbc", Buffer.from(LLAVE), iv);
  return Buffer.concat([iv, c.update(t, "utf8"), c.final()]).toString("base64");
};
const tok = (await banco("/ApiGateway/api/authentication/authenticate", { userName: "simulador", password: cifrar("clave-del-simulador") })).json.token;
const ajeno = await banco("/ApiGateway/api/qrsimple/generateQR", {
  transactionId: "ajeno" + suf, accountCredit: cifrar("1000000001"), currency: "BOB", amount: 77,
  description: "QR hecho fuera de la app", dueDate: new Date().toISOString().slice(0, 10), singleUse: true, modifyAmount: false,
}, { authorization: "Bearer " + tok });
await banco("/simulador/pagar", { qrId: ajeno.json.qrId });
await db.query("update tareas set ultima = 'epoch' where nombre = 'conciliar'");
await cron();
ok((await fila("select count(*)::int n from auditoria where accion = 'pago_desconocido' and detalle->>'qr' = $1", [ajeno.json.qrId])).n === 1,
  "la conciliación encuentra el pago desconocido y lo anota para revisarlo");
await db.query("update tareas set ultima = 'epoch' where nombre = 'conciliar'");
await cron();
ok((await fila("select count(*)::int n from auditoria where accion = 'pago_desconocido' and detalle->>'qr' = $1", [ajeno.json.qrId])).n === 1,
  "conciliar otra vez no lo anota dos veces");

// ---------------------------------------------------------------------------
console.log("\n— Sin reloj programado: las tareas corren con el movimiento de la página");
const beto = await persona("Beto");
const o3 = await apartar(beto, 2);
const c3 = (await pedir("POST", `/api/ordenes/${o3.id}/cobro`, { cookie: beto.cookie })).json.cobro;
const qr3 = await qrDe(c3.cobroId);
await db.query("update cobros set vence_en = now() - interval '5 minutes' where id = $1", [c3.cobroId]);
await db.query("update ordenes set vence_en = now() - interval '5 minutes' where id = $1", [o3.id]);
await db.query(
  "update asientos set retenido_hasta = now() - interval '5 minutes' where id in (select asiento_id from orden_asientos where orden_id = $1)",
  [o3.id],
);
await db.query("update tareas set ultima = 'epoch' where nombre = 'cobros'");
await esperar(15_500); // cada servidor da como mucho un latido cada 15 s
await pedir("GET", `/api/graderias/${G}/asientos?evento=primerConvite`); // una visita cualquiera al plano
let fc3;
for (let i = 0; i < 20; i++) {
  await esperar(500);
  fc3 = await fila("select estado, qr_anulado from cobros where id = $1", [c3.cobroId]);
  if (fc3.qr_anulado) break;
}
ok(fc3.estado === "vencido" && fc3.qr_anulado, "una visita al plano vence el cobro y lo anula", fc3);
ok((await qrDe(c3.cobroId)).estado === 9, "el QR vencido quedó ANULADO en el banco: ya nadie lo puede pagar");
ok((await fila("select estado from ordenes where id = $1", [o3.id])).estado === "vencida", "la compra vencida se cerró");
ok((await banco("/simulador/pagar", { qrId: qr3.qrId })).status === 409, "pagar ese QR después es rechazado por el banco");

// ---------------------------------------------------------------------------
console.log("\n— Límite por conexión (IP)");
const ipA = { "x-real-ip": "10.9.8." + (Date.now() % 200) };
let ultima;
for (let i = 0; i < 16; i++) ultima = await persona("Robot", ipA);
ok(ultima.status === 429, "la cuenta 16 desde la misma conexión en una hora se rechaza", ultima.status);
const otraIp = await persona("Carla", { "x-real-ip": "10.7.7." + (Date.now() % 200) });
ok(otraIp.status === 201, "desde otra conexión se puede seguir creando cuentas");
const ipB = { "x-real-ip": "10.6.6." + (Date.now() % 200) };
let rl;
for (let i = 0; i < 41; i++) {
  rl = await pedir("POST", "/api/auth/login", { cuerpo: { identificador: `nadie${i}_${suf}`, password: "x" }, cabeceras: ipB });
}
ok(rl.status === 429, "41 contraseñas fallidas contra cuentas distintas desde una conexión: se frena", rl.status);

// ---------------------------------------------------------------------------
console.log("\n— Cuenta creada con un correo ajeno");
const intruso = await persona("Intruso");
ok((await pedir("GET", "/api/auth/yo", { cookie: intruso.cookie })).json.usuario?.id === intruso.id, "el intruso entra con la contraseña que inventó");
const idGoogle = (await fila("select ingreso_google($1, 'Dueña Real', $2) as id", [intruso.email, "duena-" + suf])).id;
ok(idGoogle === intruso.id, "la dueña real entra con Google a la misma cuenta");
ok((await pedir("GET", "/api/auth/yo", { cookie: intruso.cookie })).json.usuario === null, "la sesión del intruso quedó cerrada");
const reintento = await pedir("POST", "/api/auth/login", { cuerpo: { identificador: intruso.usuario, password: "clave-larga-123" } });
ok(reintento.status === 401, "la contraseña del intruso ya no sirve");
await db.query("select ingreso_google($1, 'Dueña Real', $2)", [intruso.email, "duena-" + suf]);
ok((await fila("select count(*)::int n from auditoria where accion = 'cuenta_verificada_por_google' and detalle->>'usuario' = $1", [intruso.id])).n === 1,
  "entrar con Google otra vez no vuelve a cerrar nada");
const idNuevo = (await fila("select ingreso_google($1, 'Nueva Persona', $2) as id", [`nueva_${suf}@gmail.test`, "nueva-" + suf])).id;
const nuevo = await fila("select * from usuarios where id = $1", [idNuevo]);
ok(nuevo.email_verificado && nuevo.password_hash === "!" && nuevo.rol === "cliente", "una cuenta nueva por Google nace verificada, sin contraseña y como cliente");

// ---------------------------------------------------------------------------
console.log("\n— Panel de dinero (solo administradores)");
const admin = await persona("Admin");
ok((await pedir("GET", "/api/admin/dinero", { cookie: admin.cookie })).status === 403, "un cliente no puede ver el dinero");
await db.query("update usuarios set rol = 'admin' where id = $1", [admin.id]);
const panel = (await pedir("GET", "/api/admin/dinero", { cookie: admin.cookie })).json;
ok(panel.reembolsos.some((r) => r.id === c1.cobroId) && panel.reembolsos.every((r) => !("password_hash" in r)), "el administrador ve el pago doble por devolver", panel);
ok(panel.desconocidos.some((d) => d.detalle.qr === ajeno.json.qrId), "el administrador ve el pago desconocido");

// ---------------------------------------------------------------------------
console.log("\n— Reglas del dinero en toda la base");
const inv = (await db.query(await import("node:fs").then((fs) => fs.readFileSync(new URL("./invariantes-dinero.sql", import.meta.url), "utf8")))).rows;
for (const r of inv) ok(Number(r.n) === 0, `regla: ${r.regla}`, r);

await db.end();
console.log(`\n${pasos - fallos} de ${pasos} pruebas pasaron`);
process.exit(fallos ? 1 : 0);
