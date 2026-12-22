// Panel del dueño de gradería, de punta a punta, contra el servidor (modo de
// pagos simulados). Comprueba que lo que el dueño configura (fases, precios,
// zonas, asientos rotos o guardados) llega de verdad a lo que el comprador ve
// y paga, y que nadie más puede cambiarlo.
// Uso: BASE=http://localhost:3201 DATABASE_URL=… node db/pruebas/panel.test.mjs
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

const suf = Date.now().toString(36);
let n = 0;
async function persona(nombre, rol) {
  const u = `pa${++n}_${suf}`;
  const r = await pedir("POST", "/api/auth/registro", { cuerpo: { nombre, usuario: u, email: `${u}@prueba.test`, password: "clave-larga-123" } });
  if (rol) await db.query("update usuarios set rol = $1 where id = $2", [rol, r.json.usuario.id]);
  return { cookie: r.cookie, id: r.json.usuario.id };
}

const G = "predio-216", OTRA = "predio-210", EV = "carnaval";
const admin = await persona("Admin panel", "admin");
const dueno = await persona("Dueña Rosa", "duenioGrad");
const otroDueno = await persona("Otro dueño", "duenioGrad");
const cliente = await persona("Cliente Luis");
const cliente2 = await persona("Cliente Marta");
await pedir("POST", "/api/admin/asignaciones", { cookie: admin.cookie, cuerpo: { graderiaId: G, duenoId: dueno.id } });
await pedir("POST", "/api/admin/asignaciones", { cookie: admin.cookie, cuerpo: { graderiaId: OTRA, duenoId: otroDueno.id } });

const panel = (p, metodo, ruta, cuerpo) => pedir(metodo, `/api/panel/graderias/${G}${ruta}`, { cookie: p.cookie, cuerpo });
const plano = async (ev = EV) => {
  await esperar(1100); // el plano tiene una memoria de 1 segundo
  return (await pedir("GET", `/api/graderias/${G}/asientos?evento=${ev}`)).json;
};
const asiento = (pl, numero) => pl.asientos.find((a) => a.numero === numero);
const comprar = (p, numeros, ev = EV) =>
  pedir("POST", "/api/ordenes", { cookie: p.cookie, cuerpo: { graderiaId: G, eventoId: ev, asientos: numeros, clave: "k" + Math.random().toString(36).slice(2) } });
const cancelar = (p, orden) => pedir("DELETE", `/api/ordenes/${orden.id}`, { cookie: p.cookie });
const hoy = new Date(Date.now() - 4 * 3600_000).toISOString().slice(0, 10); // fecha de Bolivia
const enDias = (d) => new Date(Date.now() - 4 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);

// ---------------------------------------------------------------------------
console.log("\n— Sin configurar, todo está a la venta al precio del catálogo");
let pl = await plano();
const precioCatalogo = asiento(pl, "A-05").precio;
ok(pl.asientos.every((a) => a.estado === "libre") && pl.zonas === null, `los ${pl.asientos.length} asientos están libres`);

// ---------------------------------------------------------------------------
console.log("\n— Quién puede tocar el panel");
let r = await panel(cliente, "POST", "/fases", { evento: EV, nombre: "X", fechaInicio: hoy, fechaFin: hoy, numeros: ["A-01"] });
ok(r.status === 403, "un comprador no puede crear fases de venta");
r = await panel(otroDueno, "POST", "/fases", { evento: EV, nombre: "X", fechaInicio: hoy, fechaFin: hoy, numeros: ["A-01"] });
ok(r.status === 403, "el dueño de OTRA gradería no puede crear fases aquí");
r = await panel(otroDueno, "POST", "/asientos", { accion: "inhabilitar", numero: "A-01", motivo: "sabotaje" });
ok(r.status === 403, "ni marcar asientos rotos");
r = await pedir("POST", `/api/panel/graderias/${G}/fases`, { cuerpo: { evento: EV, nombre: "X", fechaInicio: hoy, fechaFin: hoy, numeros: ["A-01"] } });
ok(r.status === 401, "sin sesión, nada");

// ---------------------------------------------------------------------------
console.log("\n— Fase de venta con precio propio");
r = await panel(dueno, "POST", "/fases", {
  evento: EV, nombre: "Preventa 1", fechaInicio: hoy, fechaFin: enDias(7), precioVenta: 123.5,
  numeros: ["A-01", "A-02", "A-03", "A-04", "A-05", "A-06"],
});
const fase1 = r.json?.id;
ok(r.status === 201 && fase1, "la dueña crea una preventa de 6 asientos a Bs 123,50", r.json);
pl = await plano();
ok(asiento(pl, "A-01").estado === "libre" && asiento(pl, "A-01").precio === 123.5, "esos asientos se ven libres a Bs 123,50");
ok(asiento(pl, "B-01").estado === "inhabilitado", "los que no están en la fase ya no se venden");
r = await comprar(cliente, ["A-01", "A-02"]);
ok(r.status === 201 && r.json.orden.total === 247, "el comprador paga el precio de la fase (2 × 123,50 = 247)", r.json);
const ordenLuis = r.json.orden;
r = await comprar(cliente2, ["B-01"]);
ok(r.status === 409, "nadie puede comprar un asiento que está fuera de la fase", r.json);
r = await panel(dueno, "POST", "/fases", { evento: EV, nombre: "Mala", fechaInicio: hoy, fechaFin: hoy, numeros: ["Z-99"] });
ok(r.status === 400, "una fase con un asiento que no existe se rechaza");
r = await panel(dueno, "POST", "/fases", { evento: EV, nombre: "Mala", fechaInicio: enDias(3), fechaFin: hoy, numeros: ["A-07"] });
ok(r.status === 400, "una fase que termina antes de empezar se rechaza");

console.log("\n— Editar, cerrar y borrar fases");
r = await panel(dueno, "PUT", `/fases/${fase1}`, {
  evento: EV, nombre: "Preventa 1", fechaInicio: hoy, fechaFin: enDias(7), precioVenta: null,
  numeros: ["A-01", "A-02", "A-03", "A-04", "A-05", "A-06", "A-07"],
});
pl = await plano();
ok(r.status === 200 && asiento(pl, "A-07").estado === "libre" && asiento(pl, "A-05").precio === precioCatalogo,
  "al editarla (sin precio propio) vuelve al precio de la zona y suma el A-07");
r = await pedir("PUT", `/api/panel/graderias/${OTRA}/fases/${fase1}`, {
  cookie: otroDueno.cookie, cuerpo: { evento: EV, nombre: "robo", fechaInicio: hoy, fechaFin: hoy, numeros: ["A-01"] },
});
ok(r.status === 404, "no se puede editar una fase usando la dirección de otra gradería");
r = await panel(dueno, "POST", `/fases/${fase1}/finalizar`);
pl = await plano();
ok(r.status === 200 && asiento(pl, "A-03").estado === "inhabilitado" && asiento(pl, "A-01").estado === "retenido",
  "al finalizarla, lo no vendido se cierra; lo que alguien está pagando sigue suyo");
const fase2 = (await panel(dueno, "POST", "/fases", { evento: EV, nombre: "Futura", fechaInicio: enDias(10), fechaFin: enDias(20), numeros: ["C-01"] })).json.id;
pl = await plano();
ok(asiento(pl, "C-01").estado === "inhabilitado", "una fase que empieza en el futuro todavía no vende");
await panel(dueno, "DELETE", `/fases/${fase2}`);
await panel(dueno, "DELETE", `/fases/${fase1}`);
pl = await plano();
ok(asiento(pl, "A-03").estado === "libre" && asiento(pl, "B-01").estado === "libre", "sin fases, vuelve todo a la venta");
await cancelar(cliente, ordenLuis);

// ---------------------------------------------------------------------------
console.log("\n— Asiento roto");
r = await panel(dueno, "POST", "/asientos", { accion: "inhabilitar", numero: "D-04", motivo: "Butaca rota" });
pl = await plano();
const conv = await plano("primerConvite");
ok(r.status === 200 && asiento(pl, "D-04").estado === "inhabilitado" && asiento(pl, "D-04").motivo === "Butaca rota" &&
   asiento(conv, "D-04").estado === "inhabilitado", "queda fuera de venta en los dos eventos, con su motivo");
r = await comprar(cliente2, ["D-04"]);
ok(r.status === 409, "nadie lo puede comprar");
await panel(dueno, "POST", "/asientos", { accion: "habilitar", numero: "D-04" });
pl = await plano();
ok(asiento(pl, "D-04").estado === "libre", "al arreglarlo vuelve a la venta");

console.log("\n— Asiento que el dueño se guarda (una sola vez por evento)");
r = await panel(dueno, "POST", "/asientos", { accion: "reservar", numero: "E-01", evento: EV });
pl = await plano();
ok(r.status === 200 && asiento(pl, "E-01").estado === "reservado", "la dueña se guarda el E-01");
r = await comprar(cliente2, ["E-01"]);
ok(r.status === 409, "un comprador no puede comprarlo");
await panel(dueno, "POST", "/asientos", { accion: "liberar", numero: "E-01", evento: EV });
pl = await plano();
ok(asiento(pl, "E-01").estado === "libre", "al soltarlo vuelve a la venta");
r = await panel(dueno, "POST", "/asientos", { accion: "reservar", numero: "E-01", evento: EV });
ok(r.status === 409 && r.json.error.codigo === "RESERVA_YA_USADA", "no se lo puede volver a guardar en el mismo evento", r.json);
r = await panel(dueno, "POST", "/asientos", { accion: "reservar", numero: "E-01", evento: "primerConvite" });
ok(r.status === 200, "en el otro evento sí puede");
const ordenMarta = (await comprar(cliente2, ["E-02"])).json.orden;
r = await panel(dueno, "POST", "/asientos", { accion: "reservar", numero: "E-02", evento: EV });
ok(r.status === 409 && r.json.error.codigo === "ASIENTO_NO_DISPONIBLE", "no puede guardarse un asiento que alguien está pagando");
await cancelar(cliente2, ordenMarta);

// ---------------------------------------------------------------------------
console.log("\n— Zonas y precios");
const todos = pl.asientos.map((a) => a.numero);
const filaA = todos.filter((x) => x.startsWith("A-"));
r = await panel(dueno, "PUT", "/zonas", { evento: EV, zonas: [{ id: "vip", nombre: "VIP", color: "#C71F1F", precio: 500, numeros: filaA }] });
ok(r.status === 400 && r.json.error.codigo === "ZONAS_INCOMPLETAS", "unas zonas que no cubren toda la gradería se rechazan");
r = await panel(dueno, "PUT", "/zonas", {
  evento: EV,
  zonas: [
    { id: "vip", nombre: "VIP", color: "#C71F1F", precio: 500, numeros: filaA },
    { id: "general", nombre: "General", color: "#1E64A8", precio: 150, numeros: [...todos.filter((x) => !x.startsWith("A-")), "A-01"] },
  ],
});
ok(r.status === 400, "un asiento en dos zonas a la vez se rechaza");
r = await panel(dueno, "PUT", "/zonas", {
  evento: EV,
  zonas: [
    { id: "vip", nombre: "VIP", color: "#C71F1F", precio: 500, numeros: filaA },
    { id: "general", nombre: "General", color: "#1E64A8", precio: 150, numeros: todos.filter((x) => !x.startsWith("A-")) },
  ],
});
pl = await plano();
ok(r.status === 200 && pl.zonas?.length === 2 && asiento(pl, "A-03").zonaId === "vip" && asiento(pl, "A-03").precio === 500 &&
   asiento(pl, "C-03").zonaId === "general" && asiento(pl, "C-03").precio === 150, "la fila A queda VIP a Bs 500 y el resto General a Bs 150");
r = await comprar(cliente, ["A-03", "C-03"]);
ok(r.status === 201 && r.json.orden.total === 650, "el comprador paga los precios nuevos (500 + 150)", r.json);
await cancelar(cliente, r.json.orden);
const conv2 = await plano("primerConvite");
ok(conv2.zonas === null && asiento(conv2, "A-03").precio === precioCatalogo, "las zonas de Carnaval no cambian las del Convite");

// ---------------------------------------------------------------------------
console.log("\n— Lo que ve el panel");
r = await pedir("GET", `/api/panel/configuracion?graderias=${G},${OTRA}`);
const cfg = r.json?.graderias?.[G];
ok(r.status === 200 && cfg.eventos.carnaval.zonas.length === 2 && cfg.eventos.carnaval.zonas[0].numeros.length === filaA.length &&
   cfg.eventos.carnaval.reservados["E-01"]?.reservaUnicaUsada === true && cfg.eventos.carnaval.reservados["E-01"].reservado === false &&
   cfg.eventos.primerConvite.reservados["E-01"]?.reservado === true, "el panel recibe zonas y asientos guardados por evento", cfg);
r = await pedir("GET", `/api/panel/configuracion?graderias=${"x,".repeat(401)}`);
ok(r.status === 400, "no se pueden pedir cientos de graderías inventadas");
const aud = await fila(
  `select count(*) filter (where accion = 'fase_creada')::int f, count(*) filter (where accion = 'zonas_guardadas')::int z,
          count(*) filter (where accion = 'asiento_reservado_dueno')::int rs
     from auditoria where actor_id = $1`, [dueno.id]);
ok(aud.f >= 2 && aud.z === 1 && aud.rs === 2, "cada cambio de la dueña queda en la auditoría", aud);

console.log("\n— Reglas del dinero en toda la base");
const inv = (await db.query(await import("node:fs").then((fs) => fs.readFileSync(new URL("./invariantes-dinero.sql", import.meta.url), "utf8")))).rows;
for (const x of inv) ok(Number(x.n) === 0, `regla: ${x.regla}`, x);

await db.end();
console.log(`\n${pasos - fallos} de ${pasos} pruebas pasaron`);
process.exit(fallos ? 1 : 0);
