// Liquidaciones a los dueños de gradería, de punta a punta (modo de pagos
// simulados). Comprueba el cálculo, que cada compra se pague una sola vez, la
// cuenta verificada, la doble firma y la retención.
// Uso: BASE=http://localhost:3201 DATABASE_URL=… node db/pruebas/liquidaciones.test.mjs
import pg from "pg";

const BASE = process.env.BASE ?? "http://localhost:3000";
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
let fallos = 0, pasos = 0;
const ok = (c, n, extra = "") => {
  pasos++;
  if (!c) fallos++;
  console.log((c ? "OK    " : "FALLO ") + n + (c || !extra ? "" : "  -> " + JSON.stringify(extra).slice(0, 400)));
};
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
async function pedir(metodo, ruta, { cuerpo, cookie } = {}) {
  const r = await fetch(BASE + ruta, {
    method: metodo,
    headers: { "content-type": "application/json", origin: BASE, ...(cookie ? { cookie } : {}) },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  const json = await r.json().catch(() => null);
  return { status: r.status, json, cookie: (r.headers.get("set-cookie") ?? "").split(";")[0] };
}
const fila = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const redondo = (x) => Math.round(x * 100) / 100;

const suf = Date.now().toString(36);
let n = 0;
async function persona(nombre, rol) {
  const u = `li${++n}_${suf}`;
  const r = await pedir("POST", "/api/auth/registro", { cuerpo: { nombre, usuario: u, email: `${u}@prueba.test`, password: "clave-larga-123" } });
  if (rol) await db.query("update usuarios set rol = $1 where id = $2", [rol, r.json.usuario.id]);
  return { cookie: r.cookie, id: r.json.usuario.id };
}

const G = "predio-213", EV = "carnaval";
const carol = await persona("Carol Admin", "admin");
const guille = await persona("Guillermo Admin", "admin");
const dueno = await persona("Don Teófilo", "duenioGrad");
const otroDueno = await persona("Otra Dueña", "duenioGrad");
const compradora = await persona("Compradora Eva");
await pedir("POST", "/api/admin/asignaciones", { cookie: carol.cookie, cuerpo: { graderiaId: G, duenoId: dueno.id } });

await esperar(1100);
const libres = (await pedir("GET", `/api/graderias/${G}/asientos?evento=${EV}`)).json.asientos.filter((a) => a.estado === "libre");
const precio = libres[0].precio;
async function comprarYPagar(k) {
  const r = await pedir("POST", "/api/ordenes", {
    cookie: compradora.cookie,
    cuerpo: { graderiaId: G, eventoId: EV, asientos: libres.splice(0, k).map((a) => a.numero), clave: "k" + Math.random().toString(36).slice(2) },
  });
  const p = await pedir("POST", `/api/ordenes/${r.json.orden.id}/pagar`, { cookie: compradora.cookie });
  if (p.status !== 200) throw new Error("no se pudo pagar: " + JSON.stringify(p.json));
  return r.json.orden;
}
const adm = (p, metodo, ruta, cuerpo) => pedir(metodo, ruta, { cookie: p.cookie, cuerpo });
const panel = async () => (await adm(carol, "GET", "/api/admin/liquidaciones")).json;
const deG = (pn) => pn.graderias.find((g) => g.id === G);
const preparar = (p, tipo = "ventas") => adm(p, "POST", "/api/admin/liquidaciones", { graderiaId: G, tipo });
const accion = (p, id, cuerpo) => adm(p, "POST", `/api/admin/liquidaciones/${id}`, cuerpo);
const codigo = (r) => r.json?.error?.codigo;

// ---------------------------------------------------------------------------
console.log("\n— Ventas de la gradería");
await comprarYPagar(1);
await comprarYPagar(2);
let pn = await panel();
ok(deG(pn)?.porLiquidar.compras === 2 && deG(pn).porLiquidar.ventas === 3 * precio, `hay 2 compras (Bs ${3 * precio}) por liquidar al dueño`, deG(pn));
let r = await adm(compradora, "GET", "/api/admin/liquidaciones");
ok(r.status === 403, "un comprador no ve el panel de liquidaciones");
r = await adm(dueno, "POST", "/api/admin/liquidaciones", { graderiaId: G, tipo: "ventas" });
ok(r.status === 403, "un dueño no puede prepararse su propia liquidación");

console.log("\n— Cuenta bancaria del dueño");
r = await preparar(carol);
ok(r.status === 409 && codigo(r) === "CUENTA_SIN_VERIFICAR", "sin cuenta verificada no se puede liquidar", r.json);
r = await adm(dueno, "PUT", "/api/mi-cuenta", { banco: "Banco de Prueba", titular: "Teófilo Mamani", numero: "1000 2000 3000", password: "otra-clave" });
ok(r.status === 401, "cambiar la cuenta pide la contraseña correcta");
r = await adm(dueno, "PUT", "/api/mi-cuenta", { banco: "Banco de Prueba", titular: "Teófilo Mamani", numero: "1000 2000 3000", password: "clave-larga-123" });
ok(r.status === 200 && r.json.verificada === false, "el dueño registra su cuenta (queda sin verificar)");
r = await adm(dueno, "GET", "/api/mi-cuenta");
ok(r.json.cuenta?.terminaEn === "3000" && !JSON.stringify(r.json).includes("100020003000"), "la app nunca devuelve el número completo, solo los últimos 4");
const aud = await fila("select detalle from auditoria where accion = 'cuenta_bancaria_cambiada' and actor_id = $1", [dueno.id]);
ok(aud && !JSON.stringify(aud.detalle).includes("100020003000"), "la auditoría tampoco guarda el número completo");
r = await adm(dueno, "POST", `/api/admin/cuentas/${dueno.id}/verificar`);
ok(r.status === 403, "el dueño no puede verificar su propia cuenta");
r = await adm(carol, "POST", `/api/admin/cuentas/${dueno.id}/verificar`);
ok(r.status === 200 && deG(await panel()).dueno.verificada === true, "un administrador la verifica (después de llamarlo)");

console.log("\n— Condiciones de la gradería");
r = await preparar(carol);
ok(r.status === 409 && codigo(r) === "SIN_CONDICIONES", "sin comisión ni retención fijadas no se puede liquidar");
r = await adm(dueno, "PUT", `/api/admin/condiciones/${G}`, { comisionPct: 0, retencionPct: 0 });
ok(r.status === 403, "el dueño no puede bajarse la comisión");
r = await adm(carol, "PUT", `/api/admin/condiciones/${G}`, { comisionPct: 10, retencionPct: 15 });
ok(r.status === 200, "el administrador fija comisión 10% y retención 15%");

// ---------------------------------------------------------------------------
console.log("\n— Preparar, aprobar y pagar");
r = await preparar(carol);
const liq1 = r.json?.id;
let l = (await panel()).liquidaciones.find((x) => x.id === liq1);
const vent = 3 * precio, com = redondo(vent * 0.1), ret = redondo((vent - com) * 0.15);
ok(r.status === 201 && l.ventas === vent && l.costoMedios === 0 && l.comision === com && l.retencion === ret && l.neto === redondo(vent - com - ret),
  `cálculo: ventas ${vent} − comisión ${com} − retención ${ret} = neto ${redondo(vent - com - ret)}`, l);
r = await preparar(guille);
ok(r.status === 409 && codigo(r) === "LIQUIDACION_ABIERTA", "no se puede preparar otra mientras esa no termine");
await comprarYPagar(1);
ok(deG(await panel()).porLiquidar.compras === 1, "una compra nueva queda para la próxima liquidación");
r = await accion(carol, liq1, { accion: "aprobar" });
ok(r.status === 409 && codigo(r) === "DOBLE_FIRMA", "quien la preparó no puede aprobarla");
r = await accion(guille, liq1, { accion: "pagada", referencia: "TRF-1" });
ok(r.status === 409, "no se puede marcar pagada sin aprobar");

console.log("\n— Si el dueño cambia la cuenta en el medio");
await adm(dueno, "PUT", "/api/mi-cuenta", { banco: "Banco de Prueba", titular: "Teófilo Mamani", numero: "999988887777", password: "clave-larga-123" });
r = await accion(guille, liq1, { accion: "aprobar" });
ok(r.status === 409 && codigo(r) === "CUENTA_CAMBIO", "no se puede aprobar: la cuenta ya no es la verificada");
r = await accion(guille, liq1, { accion: "anular", motivo: "" });
ok(r.status === 400, "anular pide un motivo");
r = await accion(guille, liq1, { accion: "anular", motivo: "El dueño cambió de cuenta" });
ok(r.status === 200 && deG(await panel()).porLiquidar.compras === 3, "al anularla, sus compras vuelven a quedar por liquidar");
await adm(guille, "POST", `/api/admin/cuentas/${dueno.id}/verificar`);
r = await preparar(carol);
const liq2 = r.json?.id;
r = await accion(guille, liq2, { accion: "aprobar" });
l = (await panel()).liquidaciones.find((x) => x.id === liq2);
ok(r.status === 200 && l.estado === "aprobada" && l.compras === 3 && l.cuenta === "999988887777",
  "otra persona la aprueba; recién ahí se muestra la cuenta completa para transferir", l);
r = await accion(carol, liq2, { accion: "pagada", referencia: "" });
ok(r.status === 400, "marcarla pagada pide la referencia de la transferencia");
r = await accion(carol, liq2, { accion: "pagada", referencia: "TRF-000123" });
ok(r.status === 200, "se marca pagada con la referencia");
r = await accion(carol, liq2, { accion: "anular", motivo: "me arrepentí" });
ok(r.status === 409, "una liquidación pagada ya no se puede anular");
r = await preparar(carol);
ok(r.status === 409 && codigo(r) === "NADA_QUE_LIQUIDAR", "cada compra se liquida una sola vez");

console.log("\n— Devolución de la retención después del Carnaval");
const retenido = (await panel()).liquidaciones.find((x) => x.id === liq2).retencion;
ok(deG(await panel()).retencionPorLiberar === retenido && retenido > 0, `quedan Bs ${retenido} retenidos`);
r = await preparar(carol, "retencion");
const liq3 = r.json?.id;
l = (await panel()).liquidaciones.find((x) => x.id === liq3);
ok(r.status === 201 && l.tipo === "retencion" && l.neto === retenido, "la liquidación de retención devuelve exactamente lo retenido", l);
await accion(guille, liq3, { accion: "aprobar" });
await accion(guille, liq3, { accion: "pagada", referencia: "TRF-000124" });
r = await preparar(carol, "retencion");
ok(r.status === 409 && codigo(r) === "NADA_QUE_LIQUIDAR" && deG(await panel()).retencionPorLiberar === 0, "la retención no se devuelve dos veces");

// ---------------------------------------------------------------------------
console.log("\n— Lo que ve el dueño");
r = await adm(dueno, "GET", "/api/mis-liquidaciones");
const mia = r.json?.graderias?.find((g) => g.id === G);
ok(r.status === 200 && mia.vendido.ventas === 4 * precio && mia.porLiquidar.compras === 0 && mia.retenido === 0 &&
   r.json.liquidaciones.filter((x) => x.estado === "pagada").length === 2 && r.json.liquidaciones.every((x) => x.estado !== "anulada"),
  "el dueño ve lo vendido, lo pagado y lo retenido de su gradería", r.json);
ok(!JSON.stringify(r.json).includes("999988887777"), "y su cuenta solo por los últimos 4 dígitos");
r = await adm(otroDueno, "GET", "/api/mis-liquidaciones");
ok(r.status === 200 && r.json.graderias.length === 0 && r.json.liquidaciones.length === 0, "otro dueño no ve nada de esta gradería");
r = await adm(compradora, "GET", "/api/mis-liquidaciones");
ok(r.status === 403, "un comprador no tiene liquidaciones");
const a = await fila(
  `select count(*) filter (where accion = 'liquidacion_preparada')::int p, count(*) filter (where accion = 'liquidacion_aprobada')::int ap,
          count(*) filter (where accion = 'liquidacion_pagada')::int pg, count(*) filter (where accion = 'liquidacion_anulada')::int an
     from auditoria where detalle->>'graderia' = $1 or detalle->>'liquidacion' in ($2, $3, $4)`, [G, liq1, liq2, liq3]);
ok(a.p === 3 && a.ap === 2 && a.pg === 2 && a.an === 1, "cada paso queda en la auditoría", a);

console.log("\n— Reglas del dinero en toda la base");
const inv = (await db.query(await import("node:fs").then((fs) => fs.readFileSync(new URL("./invariantes-dinero.sql", import.meta.url), "utf8")))).rows;
for (const x of inv) ok(Number(x.n) === 0, `regla: ${x.regla}`, x);

await db.end();
console.log(`\n${pasos - fallos} de ${pasos} pruebas pasaron`);
process.exit(fallos ? 1 : 0);
