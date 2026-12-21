// Pagos con QR de punta a punta, contra el banco SIMULADO (db/pruebas/banco-simulado.mjs).
// El servidor debe correr con:
//   PAGOS_PROVEEDOR=baneco BANECO_URL=http://localhost:4555/ApiGateway BANECO_USUARIO=simulador
//   BANECO_PASSWORD=clave-del-simulador BANECO_LLAVE_AES=SimuladorLlave32CaracteresExacto
//   BANECO_CUENTA=1000000001 BANECO_AVISO_CLAVE=<clave> CRON_SECRET=<secreto>
// Uso: BASE=… BANCO=http://localhost:4555 DATABASE_URL=… CRON_SECRET=… AVISO_CLAVE=… node db/pruebas/pagos-qr.test.mjs
import pg from "pg";

const BASE = process.env.BASE ?? "http://localhost:3000";
const BANCO = process.env.BANCO ?? "http://localhost:4555";
const CRON = process.env.CRON_SECRET ?? "";
const AVISO = `${BASE}/api/pagos/baneco/notificacion?clave=${encodeURIComponent(process.env.AVISO_CLAVE ?? "")}`;
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
let fallos = 0, pasos = 0;
const ok = (c, n, extra = "") => {
  pasos++;
  if (!c) fallos++;
  console.log((c ? "OK    " : "FALLO ") + n + (c || !extra ? "" : "  -> " + JSON.stringify(extra).slice(0, 400)));
};
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

async function pedir(metodo, ruta, { cuerpo, cookie, base = BASE, sinOrigen } = {}) {
  const r = await fetch(base + ruta, {
    method: metodo,
    headers: { "content-type": "application/json", ...(sinOrigen ? {} : { origin: BASE }), ...(cookie ? { cookie } : {}) },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  const json = await r.json().catch(() => null);
  return { status: r.status, json, cookie: (r.headers.get("set-cookie") ?? "").split(";")[0] };
}
const banco = (ruta, cuerpo) => pedir("POST", ruta, { cuerpo, base: BANCO, sinOrigen: true });
const estadoBanco = async () => (await pedir("GET", "/simulador/estado", { base: BANCO })).json;
const cron = () => fetch(BASE + "/api/cron/liberar", { headers: { authorization: "Bearer " + CRON } }).then((r) => r.json());

const suf = Date.now().toString(36);
let n = 0;
async function persona(nombre) {
  const u = `qr${++n}_${suf}`;
  const r = await pedir("POST", "/api/auth/registro", { cuerpo: { nombre, usuario: u, email: `${u}@prueba.test`, password: "clave-larga-123" } });
  return { cookie: r.cookie, id: r.json.usuario.id, nombre };
}
const G = "predio-212";
await esperar(1100);
const libres = (await pedir("GET", `/api/graderias/${G}/asientos?evento=carnaval`)).json.asientos.filter((a) => a.estado === "libre").map((a) => a.numero);
const tomar = (k) => libres.splice(0, k);
async function apartar(p, k) {
  const r = await pedir("POST", "/api/ordenes", { cookie: p.cookie, cuerpo: { graderiaId: G, eventoId: "carnaval", asientos: tomar(k), clave: "k" + Math.random().toString(36).slice(2) + Date.now() } });
  if (r.status !== 201) throw new Error("no se pudo apartar: " + JSON.stringify(r.json));
  return r.json.orden;
}
const entradasDe = async (p) => (await pedir("GET", "/api/entradas", { cookie: p.cookie })).json.entradas;
const cobro = async (p, id) => (await pedir("GET", `/api/cobros/${id}`, { cookie: p.cookie })).json?.cobro;
const auditoria = async (accion, campo, valor) =>
  (await db.query(`select count(*)::int n from auditoria where accion = $1 and detalle->>$2 = $3`, [accion, campo, valor])).rows[0].n;

// ---------- Compra normal: el pago se detecta consultando al banco ----------
console.log("\n— Compra pagada con QR (sin aviso del banco)");
const ana = await persona("Ana");
const o1 = await apartar(ana, 2);
let r = await pedir("POST", `/api/ordenes/${o1.id}/cobro`, { cookie: ana.cookie });
const c1 = r.json?.cobro;
ok(r.status === 200 && c1.modo === "baneco" && c1.monto === o1.total && /^[A-Za-z0-9+/=]{100,}$/.test(c1.qrImagen ?? ""), "el banco genera un QR por el total exacto de la compra", r.json);
const pngOk = Buffer.from(c1.qrImagen, "base64").subarray(1, 4).toString() === "PNG";
ok(pngOk, "la imagen del QR es un PNG válido");
r = await pedir("POST", `/api/ordenes/${o1.id}/cobro`, { cookie: ana.cookie });
ok(r.json?.cobro?.cobroId === c1.cobroId && r.json.cobro.qrImagen === c1.qrImagen, "recargar la página muestra el mismo QR (no genera otro)");
let banc = await estadoBanco();
const qr1 = banc.qrs.find((q) => q.amount === o1.total && q.estado === 0 && q.transactionId === c1.cobroId.replaceAll("-", ""));
ok(qr1 && qr1.currency === "BOB", "el banco recibió la cuenta cifrada, moneda BOB, un solo uso y monto fijo");
ok((await cobro(ana, c1.cobroId)).estado === "creado", "antes de pagar, el cobro está pendiente");
const pedro = await persona("Pedro");
ok((await pedir("GET", `/api/cobros/${c1.cobroId}`, { cookie: pedro.cookie })).status === 404, "otra persona no puede ver el cobro ni su QR");
r = await pedir("POST", `/api/ordenes/${o1.id}/pagar`, { cookie: ana.cookie });
ok(r.status === 501, "con el banco conectado, el botón de pago simulado no funciona");
await banco("/simulador/pagar", { qrId: qr1.qrId });
await esperar(4100);
const est1 = await cobro(ana, c1.cobroId);
ok(est1.estado === "pagado", "la pantalla de pago detecta el pago consultando al banco", est1);
ok((await entradasDe(ana)).length === 2, "Ana recibe sus 2 entradas");

// ---------- Aviso del banco ----------
console.log("\n— Aviso de pago del banco");
const beto = await persona("Beto");
const o2 = await apartar(beto, 1);
const c2 = (await pedir("POST", `/api/ordenes/${o2.id}/cobro`, { cookie: beto.cookie })).json.cobro;
const qr2 = (await estadoBanco()).qrs.find((q) => q.transactionId === c2.cobroId.replaceAll("-", ""));
r = await pedir("POST", "/api/pagos/baneco/notificacion", { cuerpo: { payment: { qrId: qr2.qrId, amount: o2.total } }, sinOrigen: true });
ok(r.status === 401, "un aviso sin la clave acordada se descarta");
r = await pedir("POST", "/api/pagos/baneco/notificacion?clave=" + encodeURIComponent(process.env.AVISO_CLAVE ?? ""), { cuerpo: { payment: { qrId: qr2.qrId, amount: o2.total, transactionId: "999" } }, sinOrigen: true, cookie: beto.cookie });
ok(r.json?.responseCode === 0 && (await cobro(beto, c2.cobroId)).estado === "creado", "un aviso FALSO (el QR no está pagado en el banco) no entrega nada", r.json);
ok((await entradasDe(beto)).length === 0, "Beto sigue sin entradas tras el aviso falso");
r = await pedir("POST", "/api/pagos/baneco/notificacion?clave=" + encodeURIComponent(process.env.AVISO_CLAVE ?? ""), { cuerpo: { payment: { qrId: "000000000000000000" } }, sinOrigen: true });
ok(r.json?.responseCode === 1, "un aviso de un QR que no es nuestro se rechaza");
r = await pedir("POST", "/api/pagos/baneco/notificacion?clave=" + encodeURIComponent(process.env.AVISO_CLAVE ?? ""), { cuerpo: { payment: { qrId: "1' or '1'='1" } }, sinOrigen: true });
ok(r.status === 400, "un aviso con datos raros se rechaza");
r = await banco("/simulador/pagar", { qrId: qr2.qrId, avisar: true });
ok(r.json?.respuestaAviso?.json?.responseCode === 0, "el banco paga y avisa; el servidor responde lo que pide el documento", r.json?.respuestaAviso);
ok((await cobro(beto, c2.cobroId)).estado === "pagado" && (await entradasDe(beto)).length === 1, "con el aviso, Beto recibe su entrada al instante");
r = await banco("/simulador/pagar", { qrId: qr2.qrId, avisar: true });
ok(r.status === 409, "el mismo QR no se puede pagar dos veces (un solo uso)");
await pedir("POST", "/api/pagos/baneco/notificacion?clave=" + encodeURIComponent(process.env.AVISO_CLAVE ?? ""), { cuerpo: { payment: { qrId: qr2.qrId } }, sinOrigen: true });
ok((await entradasDe(beto)).length === 1, "si el banco avisa dos veces, no se duplican entradas");

// ---------- Monto distinto ----------
console.log("\n— Monto distinto");
const carla = await persona("Carla");
const o3 = await apartar(carla, 1);
const c3 = (await pedir("POST", `/api/ordenes/${o3.id}/cobro`, { cookie: carla.cookie })).json.cobro;
const qr3 = (await estadoBanco()).qrs.find((q) => q.transactionId === c3.cobroId.replaceAll("-", ""));
await banco("/simulador/pagar", { qrId: qr3.qrId, monto: 1, avisar: true });
const e3 = await cobro(carla, c3.cobroId);
ok(e3.estado === "reembolsar" && (await entradasDe(carla)).length === 0, "si llega un monto distinto, no se entregan entradas y se marca para devolver", e3);
ok((await auditoria("pago_monto_distinto", "cobro", c3.cobroId)) === 1, "queda anotado en la auditoría con el monto esperado y el recibido");

// ---------- Vencimiento ----------
console.log("\n— Tiempo vencido");
const dani = await persona("Dani");
const o4 = await apartar(dani, 2);
const c4 = (await pedir("POST", `/api/ordenes/${o4.id}/cobro`, { cookie: dani.cookie })).json.cobro;
const qr4 = (await estadoBanco()).qrs.find((q) => q.transactionId === c4.cobroId.replaceAll("-", ""));
await db.query("update ordenes set vence_en = now() - interval '5 minutes' where id = $1", [o4.id]);
await db.query("update cobros set vence_en = now() - interval '5 minutes' where id = $1", [c4.cobroId]);
let rc = await cron();
ok(rc.ok && rc.anulados >= 1, "la tarea programada vence el cobro y anula el QR en el banco", rc);
ok((await estadoBanco()).qrs.find((q) => q.qrId === qr4.qrId).estado === 9, "el banco tiene ese QR anulado");
r = await banco("/simulador/pagar", { qrId: qr4.qrId });
ok(r.status === 409, "nadie puede pagar un QR anulado");
r = await pedir("POST", `/api/ordenes/${o4.id}/cobro`, { cookie: dani.cookie });
ok(r.status === 409 && r.json.error.codigo === "ORDEN_VENCIDA", "una compra vencida ya no genera QR", r.json);

console.log("\n— Pago justo cuando vence");
const eva = await persona("Eva");
const o5 = await apartar(eva, 1);
const c5 = (await pedir("POST", `/api/ordenes/${o5.id}/cobro`, { cookie: eva.cookie })).json.cobro;
const qr5 = (await estadoBanco()).qrs.find((q) => q.transactionId === c5.cobroId.replaceAll("-", ""));
await db.query("update ordenes set vence_en = now() - interval '5 minutes' where id = $1", [o5.id]);
await db.query("update cobros set vence_en = now() - interval '5 minutes' where id = $1", [c5.cobroId]);
await db.query("update asientos set retenido_hasta = now() - interval '5 minutes' where retenido_por = $1", [eva.id]);
await db.query("select liberar_vencidas()");
await banco("/simulador/pagar", { qrId: qr5.qrId }); // pagó en el último segundo, sin aviso
rc = await cron();
ok((await cobro(eva, c5.cobroId)).estado === "reembolsar", "si pagó cuando los asientos ya se habían soltado, el cobro queda para devolver", await cobro(eva, c5.cobroId));
ok((await entradasDe(eva)).length === 0, "y no recibe entradas de asientos que ya no eran suyos");

// ---------- Reventa con QR ----------
console.log("\n— Reventa pagada con QR");
const entradaAna = (await entradasDe(ana))[0];
const pub = await pedir("POST", "/api/reventas", { cookie: ana.cookie, cuerpo: { entradaId: entradaAna.id, precio: 300 } });
const fede = await persona("Fede"), gabi = await persona("Gabi");
r = await pedir("POST", `/api/reventas/${pub.json.id}/cobro`, { cookie: fede.cookie });
const c6 = r.json?.cobro;
ok(r.status === 200 && c6.monto === 300 && c6.qrImagen, "comprar una reventa genera un QR por su precio", r.json);
r = await pedir("POST", `/api/reventas/${pub.json.id}/cobro`, { cookie: gabi.cookie });
ok(r.status === 409 && r.json.error.codigo === "REVENTA_APARTADA", "mientras Fede paga, Gabi no puede tomarla");
await esperar(1100);
ok(!(await pedir("GET", "/api/reventas", { cookie: gabi.cookie })).json.reventas.some((x) => x.id === pub.json.id), "y el mercado no se la muestra a Gabi");
r = await pedir("DELETE", `/api/reventas/${pub.json.id}`, { cookie: ana.cookie });
ok(r.status === 409, "Ana no puede retirarla mientras Fede la está pagando");
r = await pedir("POST", `/api/reventas/${pub.json.id}/cobro`, { cookie: ana.cookie });
ok(r.status === 409, "Ana no puede comprarse su propia reventa");
const qr6 = (await estadoBanco()).qrs.find((q) => q.transactionId === c6.cobroId.replaceAll("-", ""));
await banco("/simulador/pagar", { qrId: qr6.qrId, avisar: true });
ok((await cobro(fede, c6.cobroId)).estado === "pagado", "al pagar, el cobro de la reventa se confirma");
const deFede = await entradasDe(fede);
ok(deFede.length === 1 && deFede[0].codigoQR !== entradaAna.codigoQR, "Fede recibe la entrada con un QR nuevo");
ok(!(await entradasDe(ana)).some((e) => e.id === entradaAna.id), "la entrada ya no es de Ana");

console.log("\n— Reventa abandonada");
const entradaAna2 = (await entradasDe(ana))[0];
const pub2 = await pedir("POST", "/api/reventas", { cookie: ana.cookie, cuerpo: { entradaId: entradaAna2.id, precio: 250 } });
const c7 = (await pedir("POST", `/api/reventas/${pub2.json.id}/cobro`, { cookie: gabi.cookie })).json.cobro;
await db.query("update reventas set retenida_hasta = now() - interval '5 minutes' where id = $1", [pub2.json.id]);
await db.query("update cobros set vence_en = now() - interval '5 minutes' where id = $1", [c7.cobroId]);
await cron();
r = await pedir("POST", `/api/reventas/${pub2.json.id}/cobro`, { cookie: fede.cookie });
ok(r.status === 200 && r.json.cobro.cobroId !== c7.cobroId, "si Gabi no pagó a tiempo, otra persona puede comprarla", r.json);
const qr7 = (await estadoBanco()).qrs.find((q) => q.transactionId === c7.cobroId.replaceAll("-", ""));
ok(qr7.estado === 9, "y el QR viejo de Gabi quedó anulado en el banco");

// ---------- Fallas del banco ----------
console.log("\n— Fallas del banco");
const hugo = await persona("Hugo");
const o8 = await apartar(hugo, 1);
await banco("/simulador/fallar", { veces: 1 });
r = await pedir("POST", `/api/ordenes/${o8.id}/cobro`, { cookie: hugo.cookie });
ok(r.status === 502 && r.json.error.codigo === "BANCO_NO_DISPONIBLE", "si el banco no responde, se avisa con un mensaje claro", r.json);
r = await pedir("POST", `/api/ordenes/${o8.id}/cobro`, { cookie: hugo.cookie });
ok(r.status === 200 && r.json.cobro.qrImagen, "al reintentar, el QR se genera bien");
await banco("/simulador/vencer-tokens", {});
r = await pedir("GET", `/api/cobros/${r.json.cobro.cobroId}`, { cookie: hugo.cookie });
ok(r.status === 200 && r.json.cobro.estado === "creado", "si el banco vence la sesión, el servidor vuelve a autenticarse solo", r.json);
const dobles = await Promise.all([1, 2, 3].map(async () => {
  const p = await persona("Iris");
  return p;
}));
const iris = dobles[0];
const o9 = await apartar(iris, 1);
const tres = await Promise.all([1, 2, 3].map(() => pedir("POST", `/api/ordenes/${o9.id}/cobro`, { cookie: iris.cookie })));
const ids = new Set(tres.filter((x) => x.status === 200).map((x) => x.json.cobro.cobroId));
ok(ids.size === 1, "tres pestañas pidiendo el QR a la vez reciben el mismo cobro", tres.map((x) => x.status));
const vivos = (await estadoBanco()).qrs.filter((q) => q.transactionId === [...ids][0]?.replaceAll("-", "") && q.estado === 0);
ok(vivos.length === 1, "en el banco queda un solo QR pagable para esa compra", vivos.length);

// ---------- Reglas finales ----------
const { rows: [f] } = await db.query(`select
  (select count(*) from (select asiento_id from entradas group by 1 having count(*) > 1) t)::int dobles,
  (select count(*) from cobros where estado = 'pagado' and referencia_banco is null)::int pagados_sin_ref,
  (select count(*) from (select orden_id from cobros where estado = 'creado' and orden_id is not null group by 1 having count(*) > 1) t)::int cobros_dobles`);
ok(f.dobles === 0 && f.pagados_sin_ref === 0 && f.cobros_dobles === 0, "reglas: sin entradas dobles, todo pago con referencia del banco, un cobro vivo por compra", f);

await db.end();
console.log(`\n${pasos - fallos} de ${pasos} pruebas pasaron`);
process.exit(fallos ? 1 : 0);
