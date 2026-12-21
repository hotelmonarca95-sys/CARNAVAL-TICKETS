// Pagos con criptomonedas de punta a punta, contra el procesador SIMULADO
// (db/pruebas/cripto-simulado.mjs) y el banco simulado. NUNCA contra producción.
// El servidor corre en modo banco y además con:
//   CRIPTO_URL=http://localhost:4566 CRIPTO_PERMITIR_HTTP=1 CRIPTO_API_KEY=llave-simulador-cripto
//   CRIPTO_IPN_SECRETO=secreto-ipn-del-simulador-cripto CRIPTO_TASA_BS_USD=6.96
// Uso: BASE=… BANCO=… CRIPTO=http://localhost:4566 DATABASE_URL=… CRON_SECRET=… node db/pruebas/cripto.test.mjs
import pg from "pg";

const BASE = process.env.BASE ?? "http://localhost:3000";
const BANCO = process.env.BANCO ?? "http://localhost:4555";
const CRIPTO = process.env.CRIPTO ?? "http://localhost:4566";
const CRON = process.env.CRON_SECRET ?? "";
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
const sim = (ruta, cuerpo) => pedir("POST", ruta, { cuerpo, base: CRIPTO, sinOrigen: true });
const estadoSim = async () => (await pedir("GET", "/simulador/estado", { base: CRIPTO })).json;
const pagoSim = async (cobroId) => (await estadoSim()).pagos.find((p) => p.order_id === cobroId);
const cron = () => fetch(BASE + "/api/cron/liberar", { headers: { authorization: "Bearer " + CRON } }).then((r) => r.json());
const fila = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const auditoria = async (accion, cobro) => (await fila("select count(*)::int n from auditoria where accion = $1 and detalle->>'cobro' = $2", [accion, cobro])).n;

const suf = Date.now().toString(36);
let n = 0;
async function persona(nombre) {
  const u = `cr${++n}_${suf}`;
  const r = await pedir("POST", "/api/auth/registro", { cuerpo: { nombre, usuario: u, email: `${u}@prueba.test`, password: "clave-larga-123" } });
  return { cookie: r.cookie, id: r.json.usuario.id };
}
const G = "predio-214";
await esperar(1100);
const libres = (await pedir("GET", `/api/graderias/${G}/asientos?evento=carnaval`)).json.asientos.filter((a) => a.estado === "libre").map((a) => a.numero);
async function apartar(p, k) {
  const r = await pedir("POST", "/api/ordenes", { cookie: p.cookie, cuerpo: { graderiaId: G, eventoId: "carnaval", asientos: libres.splice(0, k), clave: "k" + Math.random().toString(36).slice(2) + Date.now() } });
  if (r.status !== 201) throw new Error("no se pudo apartar: " + JSON.stringify(r.json));
  return r.json.orden;
}
const pagarCon = (p, orden, medio) => pedir("POST", `/api/ordenes/${orden.id}/cobro`, { cookie: p.cookie, cuerpo: medio ? { medio } : undefined });
const entradasDe = async (p) => (await pedir("GET", "/api/entradas", { cookie: p.cookie })).json.entradas;
const cobro = async (p, id) => (await pedir("GET", `/api/cobros/${id}`, { cookie: p.cookie })).json?.cobro;
const vencer = async (orden, cobroId) => {
  await db.query("update cobros set vence_en = now() - interval '5 minutes' where id = $1", [cobroId]);
  await db.query("update ordenes set vence_en = now() - interval '5 minutes' where id = $1", [orden.id]);
  await db.query("update asientos set retenido_hasta = now() - interval '5 minutes' where id in (select asiento_id from orden_asientos where orden_id = $1)", [orden.id]);
};
const TASA = 6.96;

// ---------------------------------------------------------------------------
console.log("\n— Qué se acepta");
const medios = (await pedir("GET", "/api/pagos/cripto/medios")).json;
ok(medios.disponible && medios.tasaBsUsd === TASA && medios.medios.length === 6, "la app ofrece USDT (TRON, Ethereum, Polygon), USDC, Bitcoin y Lightning a una tasa fija", medios);

// ---------------------------------------------------------------------------
console.log("\n— Pago completo con USDT por la red TRON");
const ana = await persona("Ana");
const o1 = await apartar(ana, 2);
let r = await pagarCon(ana, o1, "USDT/TRON");
const c1 = r.json?.cobro;
const usd1 = Math.round((o1.total / TASA) * 100) / 100;
ok(r.status === 200 && c1.modo === "cripto" && c1.cripto.usd === usd1 && c1.cripto.monto === usd1 && c1.cripto.red === "TRON",
  `la compra de Bs ${o1.total} se cobra exactamente ${usd1} USDT por la red TRON`, r.json);
ok(/^T[A-Za-z0-9]{33}$/.test(c1.cripto.direccion) && Buffer.from(c1.qrImagen, "base64").subarray(1, 4).toString() === "PNG",
  "la persona recibe la dirección TRON y su QR dibujado por la app");
r = await pagarCon(ana, o1, "USDT/TRON");
ok(r.json?.cobro?.cobroId === c1.cobroId && r.json.cobro.cripto.direccion === c1.cripto.direccion, "recargar la página muestra la misma dirección (no crea otro pago)");
r = await pedir("POST", `/api/ordenes/${o1.id}/cobro`, { cookie: ana.cookie, cuerpo: { medio: "DOGE/DOGE" } });
ok(r.status === 400, "una moneda que no aceptamos se rechaza");
const p1 = await pagoSim(c1.cobroId);
await sim("/simulador/pagar", { id: p1.payment_id });
await esperar(4200);
ok((await cobro(ana, c1.cobroId)).estado === "creado" && (await entradasDe(ana)).length === 0,
  "mientras la red no confirma, NO se entregan entradas");
await sim("/simulador/confirmar", { id: p1.payment_id });
await esperar(4200);
ok((await cobro(ana, c1.cobroId)).estado === "pagado", "cuando la red confirma, la pantalla detecta el pago consultando al procesador");
ok((await entradasDe(ana)).length === 2, "Ana recibe sus 2 entradas");

// ---------------------------------------------------------------------------
console.log("\n— Avisos del procesador");
r = await sim("/simulador/aviso", { cuerpo: { payment_id: p1.payment_id, order_id: c1.cobroId, payment_status: "finished" }, firma: "ab".repeat(64) });
ok(r.json.status === 401, "un aviso con firma falsa se descarta");
r = await sim("/simulador/aviso", { cuerpo: { payment_id: p1.payment_id, order_id: c1.cobroId }, secreto: "otro-secreto-que-no-es-el-nuestro" });
ok(r.json.status === 401, "un aviso firmado con otro secreto se descarta");
r = await sim("/simulador/aviso", { cuerpo: { payment_id: p1.payment_id, order_id: c1.cobroId }, firma: null });
ok(r.json.status === 401, "un aviso sin firma se descarta");
const beto = await persona("Beto");
const o2 = await apartar(beto, 1);
const c2 = (await pagarCon(beto, o2, "USDT/TRON")).json.cobro;
const p2 = await pagoSim(c2.cobroId);
r = await sim("/simulador/aviso", { cuerpo: { payment_id: p2.payment_id, order_id: c2.cobroId, payment_status: "finished", actually_paid: 999 } });
ok(r.json.status === 200 && (await fila("select estado from cobros where id = $1", [c2.cobroId])).estado === "creado",
  "un aviso BIEN firmado que dice 'pagado' pero no lo está: no entrega nada (se consulta al procesador)");

// ---------------------------------------------------------------------------
console.log("\n— Bitcoin con aviso inmediato");
const o3 = await apartar(beto, 1).catch(async () => null);
// Beto ya tiene una compra en curso: la cambia a Bitcoin
const c3r = await pagarCon(beto, o2, "BTC/BITCOIN");
const c3 = c3r.json?.cobro;
ok(c3 && c3.cobroId !== c2.cobroId && c3.cripto.moneda === "BTC" && c3.cripto.monto === Number((c3.cripto.usd / 100000).toFixed(8)) && /^bc1q/.test(c3.cripto.direccion),
  "cambiar a Bitcoin crea un pago nuevo por el monto exacto en BTC", c3r.json);
ok((await fila("select estado from cobros where id = $1", [c2.cobroId])).estado === "anulado", "el pago en USDT anterior queda anulado");
await sim("/simulador/tasa", { btc: 50000 });
r = await pagarCon(beto, o2, "BTC/BITCOIN");
ok(r.json.cobro.cripto.monto === c3.cripto.monto, "si el precio del bitcoin cambia, el monto pedido NO cambia (quedó fijo)");
await sim("/simulador/tasa", { btc: 100000 });
const p3 = await pagoSim(c3.cobroId);
r = await sim("/simulador/pagar", { id: p3.payment_id, confirmar: true, avisar: true });
ok(r.json.respuestaAviso?.status === 200, "el procesador avisa con firma válida");
ok((await fila("select estado from cobros where id = $1", [c3.cobroId])).estado === "pagado" && (await entradasDe(beto)).length === 1,
  "con el aviso, Beto recibe su entrada al instante");
await sim("/simulador/pagar", { id: p2.payment_id, confirmar: true, avisar: true });
ok((await fila("select estado from cobros where id = $1", [c2.cobroId])).estado === "reembolsar" && (await entradasDe(beto)).length === 1,
  "si además paga el USDT anulado, ese pago queda PARA DEVOLVER y no recibe una entrada de más");
ok(o3 === null, "(nadie puede tener dos compras en curso a la vez)");

// ---------------------------------------------------------------------------
console.log("\n— Pagó de menos");
const caro = await persona("Carla");
const o4 = await apartar(caro, 1);
const c4 = (await pagarCon(caro, o4, "USDT/POLYGON")).json.cobro;
const p4 = await pagoSim(c4.cobroId);
await sim("/simulador/pagar", { id: p4.payment_id, monto: c4.cripto.monto / 2, confirmar: true });
await esperar(4200);
ok((await cobro(caro, c4.cobroId)).estado === "creado", "con la mitad pagada y tiempo restante, se espera a que complete");
await vencer(o4, c4.cobroId);
await db.query("update tareas set ultima = 'epoch'");
await cron();
ok((await fila("select estado from cobros where id = $1", [c4.cobroId])).estado === "reembolsar" && (await entradasDe(caro)).length === 0,
  "al vencer, lo pagado de menos queda PARA DEVOLVER y no se entrega nada");
ok(await auditoria("pago_cripto_incorrecto", c4.cobroId) === 1, "queda en la auditoría con lo esperado y lo pagado");

// ---------------------------------------------------------------------------
console.log("\n— Pagó de más");
const dani = await persona("Dani");
const o5 = await apartar(dani, 1);
const c5 = (await pagarCon(dani, o5, "USDC/ETHEREUM")).json.cobro;
const p5 = await pagoSim(c5.cobroId);
await sim("/simulador/pagar", { id: p5.payment_id, monto: c5.cripto.monto * 1.5, confirmar: true, avisar: true });
ok((await fila("select estado from cobros where id = $1", [c5.cobroId])).estado === "pagado" && (await entradasDe(dani)).length === 1, "pagar de más entrega la entrada");
ok(await auditoria("pago_cripto_de_mas", c5.cobroId) === 1, "y la diferencia queda anotada para devolver");

// ---------------------------------------------------------------------------
console.log("\n— Red equivocada");
const eva = await persona("Eva");
const o6 = await apartar(eva, 1);
const c6 = (await pagarCon(eva, o6, "USDT/TRON")).json.cobro;
const p6 = await pagoSim(c6.cobroId);
await sim("/simulador/pagar", { id: p6.payment_id, moneda: "usdterc20", confirmar: true, avisar: true });
ok((await fila("select estado from cobros where id = $1", [c6.cobroId])).estado === "reembolsar" && (await entradasDe(eva)).length === 0,
  "pagar USDT por otra red que la pedida queda PARA DEVOLVER");

// ---------------------------------------------------------------------------
console.log("\n— Pago tardío");
const fede = await persona("Fede");
const o7 = await apartar(fede, 1);
const c7 = (await pagarCon(fede, o7, "USDT/TRON")).json.cobro;
const p7 = await pagoSim(c7.cobroId);
await vencer(o7, c7.cobroId);
await db.query("update tareas set ultima = 'epoch'");
await cron();
ok((await fila("select estado from ordenes where id = $1", [o7.id])).estado === "vencida", "la compra vencida suelta sus asientos");
ok(!(await fila("select qr_anulado from cobros where id = $1", [c7.cobroId])).qr_anulado, "pero el pago cripto se sigue vigilando (no se puede anular en la cadena)");
await sim("/simulador/pagar", { id: p7.payment_id, confirmar: true });
await db.query("update tareas set ultima = 'epoch'");
await cron();
ok((await fila("select estado from cobros where id = $1", [c7.cobroId])).estado === "reembolsar" && (await entradasDe(fede)).length === 0,
  "si paga tarde, el dinero queda PARA DEVOLVER");
const vencido = await persona("Gabi");
const o8 = await apartar(vencido, 1);
const c8 = (await pagarCon(vencido, o8, "USDT/TRON")).json.cobro;
await sim("/simulador/vencer", { id: (await pagoSim(c8.cobroId)).payment_id });
await vencer(o8, c8.cobroId);
await db.query("update tareas set ultima = 'epoch'");
await cron();
ok((await fila("select qr_anulado from cobros where id = $1", [c8.cobroId])).qr_anulado, "un pago vencido sin dinero deja de vigilarse");

// ---------------------------------------------------------------------------
console.log("\n— Del QR del banco a cripto");
const hugo = await persona("Hugo");
const o9 = await apartar(hugo, 1);
const qrBanco = (await pagarCon(hugo, o9)).json.cobro;
ok(qrBanco.modo === "baneco", "primero pide el QR del banco");
const c9 = (await pagarCon(hugo, o9, "BTC/LIGHTNING")).json.cobro;
ok(c9.modo === "cripto" && /^lnbc/.test(c9.cripto.direccion), "después cambia a Bitcoin Lightning");
await db.query("update tareas set ultima = 'epoch'");
await cron();
const qrEnBanco = (await pedir("GET", "/simulador/estado", { base: BANCO })).json.qrs.find((q) => q.transactionId === qrBanco.cobroId.replaceAll("-", ""));
ok(qrEnBanco?.estado === 9, "el QR del banco que ya no se usa quedó ANULADO en el banco", qrEnBanco);
await sim("/simulador/pagar", { id: (await pagoSim(c9.cobroId)).payment_id, confirmar: true, avisar: true });
ok((await entradasDe(hugo)).length === 1, "paga por Lightning y recibe su entrada");

// ---------------------------------------------------------------------------
console.log("\n— Reglas del dinero en toda la base");
const inv = (await db.query(await import("node:fs").then((fs) => fs.readFileSync(new URL("./invariantes-dinero.sql", import.meta.url), "utf8")))).rows;
for (const x of inv) ok(Number(x.n) === 0, `regla: ${x.regla}`, x);

await db.end();
console.log(`\n${pasos - fallos} de ${pasos} pruebas pasaron`);
process.exit(fallos ? 1 : 0);
