// Muchas personas usando la web a la vez (servidor real + base real). NUNCA contra producción.
// Uso: BASE=http://localhost:3000 DATABASE_URL=... PERSONAS=1500 node db/pruebas/carga/web.mjs
// Crea las cuentas y sesiones directo en la base (para no medir el cifrado de contraseñas),
// y después: 1) gente mirando el plano, 2) avalancha de compras, 3) ráfaga de ingresos.
import { createHash, randomBytes, scryptSync } from "node:crypto";
import { Agent, setGlobalDispatcher } from "undici";
import pg from "pg";

setGlobalDispatcher(new Agent({ connections: 2000, pipelining: 1, keepAliveTimeout: 30_000 }));
const BASE = process.env.BASE ?? "http://localhost:3000";
const PERSONAS = Number(process.env.PERSONAS ?? 1500);
const G = process.env.GRADERIA ?? "predio-4";
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
const suf = Date.now().toString(36);

const p = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]) : 0; };
const chequeos = [];
const resumen = (nombre, tiempos, estados, ms) => {
  const cuenta = {};
  for (const e of estados) cuenta[e] = (cuenta[e] ?? 0) + 1;
  chequeos.push([!Object.keys(cuenta).some((k) => /^5|sin respuesta/.test(k)), `${nombre}: sin errores del servidor`]);
  console.log(`${nombre}: ${tiempos.length} solicitudes en ${(ms / 1000).toFixed(1)} s (${Math.round(tiempos.length / (ms / 1000))}/s) · ` +
    `mediana ${p(tiempos, 0.5)} ms · p95 ${p(tiempos, 0.95)} ms · máx ${p(tiempos, 1)} ms · respuestas ${JSON.stringify(cuenta)}`);
  return cuenta;
};
async function pedir(metodo, ruta, cookie, cuerpo) {
  const t = performance.now();
  try {
    const r = await fetch(BASE + ruta, {
      method: metodo,
      headers: { "content-type": "application/json", origin: BASE, ...(cookie ? { cookie } : {}) },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const json = await r.json().catch(() => null);
    return { status: r.status, json, ms: performance.now() - t };
  } catch (e) {
    return { status: "sin respuesta", json: null, ms: performance.now() - t, error: String(e) };
  }
}

// --- cuentas y sesiones de prueba ---
const personas = [];
for (let i = 0; i < PERSONAS; i += 500) {
  const lote = Array.from({ length: Math.min(500, PERSONAS - i) }, (_, k) => {
    const token = randomBytes(32).toString("base64url");
    return { token, n: i + k, hash: createHash("sha256").update(token).digest() };
  });
  const { rows } = await db.query(
    `insert into usuarios (usuario, email, nombre, password_hash)
     select 'w' || n || '_${suf}', 'w' || n || '_${suf}@prueba.test', 'Persona ' || n, '!' from unnest($1::int[]) n returning id`,
    [lote.map((x) => x.n)],
  );
  await db.query(
    `insert into sesiones (token_hash, usuario_id, expira_en) select * , now() + interval '1 day' from unnest($1::bytea[], $2::uuid[])`,
    [lote.map((x) => x.hash), rows.map((r) => r.id)],
  );
  lote.forEach((x, k) => personas.push({ cookie: "ct_sesion=" + x.token, id: rows[k].id }));
}
console.log(`${personas.length} personas con sesión abierta · gradería ${G}\n`);

// --- 1) Mirando el plano ---
{
  const tiempos = [], estados = [];
  const fin = Date.now() + 15_000, inicio = Date.now();
  await Promise.all(Array.from({ length: 300 }, async () => {
    while (Date.now() < fin) {
      const r = await pedir("GET", `/api/graderias/${G}/asientos?evento=carnaval`);
      tiempos.push(r.ms); estados.push(r.status);
    }
  }));
  resumen("1) 300 personas recargando el plano durante 15 s", tiempos, estados, Date.now() - inicio);
}

// --- 2) Avalancha de compras: todos al mismo tiempo, 1 a 3 asientos cada uno ---
const { json: plano } = await pedir("GET", `/api/graderias/${G}/asientos?evento=carnaval`);
const nums = plano.asientos.filter((a) => a.estado === "libre").map((a) => a.numero);
{
  const tiempos = [], estados = [], pagos = [];
  const inicio = Date.now();
  await Promise.all(personas.map(async (yo) => {
    // Cada uno insiste hasta 3 veces eligiendo otros asientos si se los ganan.
    for (let intento = 0; intento < 3; intento++) {
      const k = 1 + Math.floor(Math.random() * 3), desde = Math.floor(Math.random() * (nums.length - k));
      const r = await pedir("POST", "/api/ordenes", yo.cookie, { graderiaId: G, eventoId: "carnaval", asientos: nums.slice(desde, desde + k), clave: randomBytes(9).toString("hex") });
      tiempos.push(r.ms); estados.push(r.status);
      if (r.status === 201) {
        const pago = await pedir("POST", `/api/ordenes/${r.json.orden.id}/pagar`, yo.cookie);
        pagos.push(pago.ms); estados.push("pago " + pago.status);
        return;
      }
      if (r.status !== 409) return;
    }
  }));
  const c = resumen(`2) ${personas.length} personas comprando a la vez (apartar)`, tiempos, estados, Date.now() - inicio);
  console.log(`   pagos: ${pagos.length} · mediana ${p(pagos, 0.5)} ms · p95 ${p(pagos, 0.95)} ms`);
  const errores = Object.entries(c).filter(([k]) => /^5|sin respuesta|pago 5/.test(k));
  console.log(errores.length ? `   ERRORES: ${JSON.stringify(errores)}` : "   sin errores del servidor");
}

// --- 3) Ráfaga de ingresos con contraseña (lo más caro: cifrado scrypt) ---
{
  const N = 150, hash = (() => { const sal = randomBytes(16); return `scrypt$16384$8$1$${sal.toString("base64")}$${scryptSync("clave-larga-123", sal, 64, { N: 16384, r: 8, p: 1 }).toString("base64")}`; })();
  await db.query(`update usuarios set password_hash = $1 where usuario like 'w%_${suf}' and usuario in (select 'w' || n || '_${suf}' from generate_series(0, $2 - 1) n)`, [hash, N]);
  const tiempos = [], estados = [], inicio = Date.now();
  await Promise.all(Array.from({ length: N }, async (_, n) => {
    const r = await pedir("POST", "/api/auth/login", null, { identificador: `w${n}_${suf}`, password: "clave-larga-123" });
    tiempos.push(r.ms); estados.push(r.status);
  }));
  resumen(`3) ${N} personas ingresando con contraseña en el mismo segundo`, tiempos, estados, Date.now() - inicio);
}

// --- Reglas después de todo ---
const { rows } = await db.query(`select
  (select count(*) from (select asiento_id from entradas group by 1 having count(*) > 1) t)::int as dobles,
  (select count(*) from asientos a where estado = 'vendido' and not exists (select 1 from entradas e where e.asiento_id = a.id))::int as sin_entrada,
  (select count(*) from asientos where graderia_id = $1 and evento = 'carnaval' and estado = 'vendido')::int as vendidos,
  (select count(*) from entradas)::int as entradas`, [G]);
console.log(`\nReglas: asientos con dos entradas = ${rows[0].dobles} · vendidos sin entrada = ${rows[0].sin_entrada} · vendidos en ${G} = ${rows[0].vendidos} · entradas = ${rows[0].entradas}`);
chequeos.push([rows[0].dobles === 0, "ningún asiento con dos entradas"], [rows[0].sin_entrada === 0, "ningún asiento vendido sin entrada"]);
for (const [c, n] of chequeos) console.log((c ? "OK    " : "FALLO ") + n);
await db.end();
const bien = chequeos.filter(([c]) => c).length;
console.log(`\n${bien} de ${chequeos.length} pruebas pasaron`);
process.exit(bien === chequeos.length ? 0 : 1);
