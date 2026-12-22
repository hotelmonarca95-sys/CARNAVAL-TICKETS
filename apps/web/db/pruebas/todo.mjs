// =====================================================================
// TODAS LAS PRUEBAS con un solo comando.
//
// Arma un ambiente limpio y desechable (nunca toca producción):
//   1. Dos bases de datos nuevas (modo "pago simulado" y modo "banco"),
//      con todas las migraciones y las graderías.
//   2. El banco simulado (imita la API de Banco Económico) y el procesador
//      cripto simulado (imita la API de NOWPayments).
//   3. Dos servidores de la app: uno con pago simulado y otro conectado al
//      banco simulado.
// Corre todas las pruebas, revisa las reglas del dinero en ambas bases y
// muestra un resumen. Sale con código 1 si algo falló.
//
// Uso, desde apps/web:
//   node db/pruebas/todo.mjs                 # API, seguridad, pagos, dinero, reglas
//   node db/pruebas/todo.mjs --navegador     # + pruebas en navegador (escritorio, celular, pago)
//   node db/pruebas/todo.mjs --carga         # + 300 personas comprando a la vez
//   node db/pruebas/todo.mjs --sin-compilar  # usa la compilación que ya existe (.next)
// Variable PG_ADMIN: conexión a un PostgreSQL donde se puedan crear bases
// (por defecto el de desarrollo local).
// =====================================================================
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = new Set(process.argv.slice(2));
const PG_ADMIN = process.env.PG_ADMIN ?? "postgresql://postgres@/postgres?host=/tmp/pg&port=5544";
const PUERTO_SIM = 3201, PUERTO_BANCO = 3202, PUERTO_SIMULADOR = 4555, PUERTO_CRIPTO = 4566;
const CRON = "cron-de-prueba-" + Date.now();
const AVISO = "aviso-de-prueba-" + Date.now();
const procesos = [];
const resultados = [];

// Misma conexión, otra base: se cambia solo el nombre después de la última "/".
const urlDe = (base) => PG_ADMIN.replace(/\/[^/?@]*(\?|$)/, `/${base}$1`);
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const titulo = (t) => console.log(`\n\x1b[1m━━ ${t}\x1b[0m`);

async function baseNueva(nombre) {
  const admin = new pg.Client({ connectionString: PG_ADMIN });
  await admin.connect();
  await admin.query(`drop database if exists ${nombre} with (force)`);
  await admin.query(`create database ${nombre}`);
  await admin.end();
  const r = spawnSync("node", ["db/migrar.mjs"], { cwd: WEB, env: { ...process.env, DATABASE_URL: urlDe(nombre) }, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`No se pudo preparar ${nombre}:\n${r.stdout}\n${r.stderr}`);
  return urlDe(nombre);
}

function lanzar(nombre, comando, argumentos, env) {
  const p = spawn(comando, argumentos, { cwd: WEB, env: { ...process.env, ...env }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let salida = "";
  p.stdout.on("data", (d) => (salida = (salida + d).slice(-20000)));
  p.stderr.on("data", (d) => (salida = (salida + d).slice(-20000)));
  procesos.push({ nombre, p, salida: () => salida });
  return p;
}

async function esperarPuerto(url, segundos = 60) {
  for (let i = 0; i < segundos * 4; i++) {
    try {
      const r = await fetch(url);
      if (r.status < 500) return;
    } catch {
      // todavía no arranca
    }
    await esperar(250);
  }
  throw new Error("No arrancó: " + url);
}

// Corre una prueba, muestra su salida y anota cuántas pasaron.
function correr(nombre, comando, argumentos, env = {}) {
  titulo(nombre);
  const inicio = Date.now();
  const r = spawnSync(comando, argumentos, { cwd: WEB, env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: 50e6, timeout: 15 * 60_000 });
  const texto = (r.stdout ?? "") + (r.stderr ?? "");
  const lineas = texto.split("\n");
  for (const l of lineas) if (/^(FALLO|— |\s*$)/.test(l) || /pasaron/.test(l) || /Error/.test(l)) console.log(l);
  const m = texto.match(/(\d+) de (\d+) (?:pruebas|comprobaciones) pasaron/);
  const pasaron = m ? Number(m[1]) : 0;
  const total = m ? Number(m[2]) : 0;
  const fallidas = lineas.filter((l) => l.startsWith("FALLO")).map((l) => l.slice(6, 140));
  resultados.push({ nombre, pasaron, total, ok: Boolean(m) && pasaron === total && r.status === 0, segundos: Math.round((Date.now() - inicio) / 1000), fallidas });
  if (!m) console.log(texto.slice(-3000));
}

async function reglas(nombre, url) {
  titulo(`Reglas del dinero y de los asientos (${nombre})`);
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  const sql = [
    readFileSync(join(WEB, "db/pruebas/invariantes-dinero.sql"), "utf8"),
    readFileSync(join(WEB, "db/pruebas/carga/invariantes.sql"), "utf8"),
  ];
  let total = 0, pasaron = 0;
  const fallidas = [];
  for (const q of sql) {
    for (const fila of (await db.query(q)).rows) {
      const n = Number(fila.n ?? fila.count);
      total++;
      if (n === 0) pasaron++;
      else fallidas.push(`${fila.regla}: ${n}`);
      console.log((n === 0 ? "OK    " : "FALLO ") + fila.regla + (n ? ` (${n})` : ""));
    }
  }
  await db.end();
  resultados.push({ nombre: `Reglas (${nombre})`, pasaron, total, ok: pasaron === total, segundos: 0, fallidas });
}

// Administrador y dueño que usan las pruebas de navegador. Existen solo en la base
// de prueba desechable; se crean por la API y el rol se pone en la base.
async function cuentasDePrueba(base, url) {
  const cuentas = [
    { nombre: "Admin Prueba", usuario: "admin", email: "admin@prueba.test", password: "admin-prueba-123", rol: "admin" },
    { nombre: "Ramiro Quispe", usuario: "ramiro", email: "ramiro@prueba.test", password: "dueno-prueba-123", rol: "duenioGrad" },
  ];
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  for (const c of cuentas) {
    const { rol, ...datos } = c;
    await fetch(base + "/api/auth/registro", {
      method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify(datos),
    });
    await db.query("update usuarios set rol = $1 where usuario = $2", [rol, c.usuario]);
  }
  await db.end();
}

function apagar() {
  for (const { p } of procesos) {
    try {
      process.kill(-p.pid, "SIGTERM");
    } catch {
      // ya terminó
    }
  }
}
process.on("SIGINT", () => {
  apagar();
  process.exit(130);
});

try {
  titulo("Preparando bases de datos limpias");
  const dbSim = await baseNueva("ct_prueba_sim");
  const dbBanco = await baseNueva("ct_prueba_banco");
  console.log("listas: ct_prueba_sim y ct_prueba_banco");

  if (!args.has("--sin-compilar")) {
    titulo("Compilando la app (next build)");
    const b = spawnSync("npx", ["next", "build"], { cwd: WEB, encoding: "utf8", maxBuffer: 50e6 });
    if (b.status !== 0) throw new Error("La compilación falló:\n" + (b.stdout + b.stderr).slice(-4000));
    console.log("compilada");
  }

  titulo("Arrancando banco simulado y servidores");
  lanzar("banco simulado", "node", ["db/pruebas/banco-simulado.mjs"], {
    PUERTO: String(PUERTO_SIMULADOR),
    AVISO_URL: `http://localhost:${PUERTO_BANCO}/api/pagos/baneco/notificacion?clave=${AVISO}`,
  });
  lanzar("procesador cripto simulado", "node", ["db/pruebas/cripto-simulado.mjs"], {
    PUERTO: String(PUERTO_CRIPTO),
    AVISO_URL: `http://localhost:${PUERTO_BANCO}/api/pagos/cripto/notificacion`,
  });
  const comun = { NODE_ENV: "production", CRON_SECRET: CRON, PAGOS_PROVEEDOR: "", VENTA_REAL: "" };
  lanzar("servidor simulado", "npx", ["next", "start", "-p", String(PUERTO_SIM)], {
    ...comun, DATABASE_URL: dbSim, PAGOS_SIMULADOS: "1",
  });
  lanzar("servidor banco", "npx", ["next", "start", "-p", String(PUERTO_BANCO)], {
    ...comun, DATABASE_URL: dbBanco, PAGOS_SIMULADOS: "", PAGOS_PROVEEDOR: "baneco",
    BANECO_URL: `http://localhost:${PUERTO_SIMULADOR}/ApiGateway`, BANECO_PERMITIR_HTTP: "1",
    BANECO_USUARIO: "simulador", BANECO_PASSWORD: "clave-del-simulador",
    BANECO_LLAVE_AES: "SimuladorLlave32CaracteresExacto", BANECO_CUENTA: "1000000001", BANECO_AVISO_CLAVE: AVISO,
    CRIPTO_URL: `http://localhost:${PUERTO_CRIPTO}`, CRIPTO_PERMITIR_HTTP: "1", CRIPTO_API_KEY: "llave-simulador-cripto",
    CRIPTO_IPN_SECRETO: "secreto-ipn-del-simulador-cripto", CRIPTO_TASA_BS_USD: "6.96",
  });
  await esperarPuerto(`http://localhost:${PUERTO_SIMULADOR}/simulador/estado`);
  await esperarPuerto(`http://localhost:${PUERTO_CRIPTO}/simulador/estado`);
  await esperarPuerto(`http://localhost:${PUERTO_SIM}/api/salud`);
  await esperarPuerto(`http://localhost:${PUERTO_BANCO}/api/salud`);
  console.log("todo arriba");

  const SIM = { BASE: `http://localhost:${PUERTO_SIM}`, DATABASE_URL: dbSim, CRON_SECRET: CRON };
  const BAN = { BASE: `http://localhost:${PUERTO_BANCO}`, BANCO: `http://localhost:${PUERTO_SIMULADOR}`, CRIPTO: `http://localhost:${PUERTO_CRIPTO}`, DATABASE_URL: dbBanco, CRON_SECRET: CRON, AVISO_CLAVE: AVISO };

  correr("Comprobador de tokens de Google", "bun", ["run", "db/pruebas/google.test.ts"]);
  correr("API de punta a punta", "node", ["db/pruebas/api.test.mjs"], SIM);
  correr("Seguridad y casos raros", "node", ["db/pruebas/api-seguridad.test.mjs"], SIM);
  correr("Panel del dueño: fases, precios, zonas, asientos rotos y guardados", "node", ["db/pruebas/panel.test.mjs"], SIM);
  correr("Liquidaciones a los dueños: cálculo, cuenta verificada, doble firma, retención", "node", ["db/pruebas/liquidaciones.test.mjs"], SIM);
  correr("Pagos con QR del banco", "node", ["db/pruebas/pagos-qr.test.mjs"], BAN);
  correr("Dinero: pago doble, pagos desconocidos, tareas, límites, cuentas", "node", ["db/pruebas/dinero.test.mjs"], BAN);
  correr("Criptomonedas: USDT, USDC, Bitcoin y Lightning", "node", ["db/pruebas/cripto.test.mjs"], BAN);

  if (args.has("--navegador")) {
    mkdirSync("/tmp/t/cap", { recursive: true });
    await cuentasDePrueba(SIM.BASE, dbSim);
    correr("Navegador: computadora", "python3", ["db/pruebas/navegador/escritorio.py"], { B: SIM.BASE, DBN: "ct_prueba_sim" });
    correr("Navegador: celular", "python3", ["db/pruebas/navegador/celular.py"], { B: SIM.BASE });
    correr("Navegador: pago con QR", "python3", ["db/pruebas/navegador/pago-qr.py"], { B: BAN.BASE, BANCO: BAN.BANCO });
  }
  if (args.has("--carga")) {
    correr("Carga: 300 personas comprando a la vez", "node", ["db/pruebas/carga/web.mjs"], { ...SIM, PERSONAS: "300" });
  }

  await reglas("modo simulado", dbSim);
  await reglas("modo banco", dbBanco);
} catch (e) {
  console.error("\n\x1b[31m" + (e instanceof Error ? e.message : String(e)) + "\x1b[0m");
  for (const { nombre, salida } of procesos) console.error(`\n--- últimas líneas de ${nombre} ---\n` + salida().slice(-2000));
  resultados.push({ nombre: "Preparación", pasaron: 0, total: 1, ok: false, segundos: 0, fallidas: [String(e).slice(0, 200)] });
} finally {
  apagar();
}

titulo("RESUMEN");
let todoBien = true;
for (const r of resultados) {
  todoBien &&= r.ok;
  console.log(`${r.ok ? "\x1b[32m✔" : "\x1b[31m✘"}\x1b[0m ${r.nombre.padEnd(66)} ${String(r.pasaron).padStart(4)} / ${String(r.total).padEnd(4)} ${r.segundos ? r.segundos + " s" : ""}`);
  for (const f of r.fallidas) console.log(`     ↳ ${f}`);
}
const suma = resultados.reduce((a, r) => [a[0] + r.pasaron, a[1] + r.total], [0, 0]);
console.log(`\n${todoBien ? "\x1b[32mTODO BIEN" : "\x1b[31mHAY FALLAS"}\x1b[0m — ${suma[0]} de ${suma[1]} comprobaciones pasaron`);
process.exit(todoBien ? 0 : 1);
