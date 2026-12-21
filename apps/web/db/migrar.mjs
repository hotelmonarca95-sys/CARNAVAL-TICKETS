// Instala o actualiza la base de datos: aplica, en orden y una sola vez, los
// archivos de db/migrations/ y la carga inicial de graderías. Lo corre Vercel
// antes de cada publicación (ver "build" en package.json); también se puede
// correr a mano:  DATABASE_URL=... node db/migrar.mjs
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const aqui = dirname(fileURLToPath(import.meta.url));
// Para migrar conviene la conexión directa (sin "pooler") si existe.
const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.POSTGRES_URL_NON_POOLING ?? process.env.DATABASE_URL;

if (!url) {
  if (process.env.VERCEL) {
    console.error("migrar: falta DATABASE_URL. Conecta una base de datos al proyecto en Vercel (Storage).");
    process.exit(1);
  }
  console.log("migrar: sin DATABASE_URL, no se toca ninguna base (build local).");
  process.exit(0);
}

const pasos = [
  ...readdirSync(join(aqui, "migrations"))
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .sort()
    .map((f) => ({ nombre: f, ruta: join(aqui, "migrations", f) })),
  { nombre: "seed_graderias", ruta: join(aqui, "seed", "graderias.sql") },
];

const c = new pg.Client({ connectionString: url, statement_timeout: 300_000 });
await c.connect();
try {
  // Si dos publicaciones corren a la vez, la segunda espera a la primera.
  await c.query("select pg_advisory_lock(727272)");
  await c.query(`create table if not exists migraciones (
    nombre text primary key, aplicada_en timestamptz not null default now())`);
  const { rows } = await c.query("select nombre from migraciones");
  const hechas = new Set(rows.map((r) => r.nombre));
  for (const p of pasos) {
    if (hechas.has(p.nombre)) continue;
    const inicio = Date.now();
    await c.query("begin");
    try {
      await c.query(readFileSync(p.ruta, "utf8"));
      await c.query("insert into migraciones (nombre) values ($1)", [p.nombre]);
      await c.query("commit");
    } catch (e) {
      await c.query("rollback");
      console.error(`migrar: FALLÓ ${p.nombre}: ${e.message}`);
      process.exit(1);
    }
    console.log(`migrar: aplicado ${p.nombre} (${Date.now() - inicio} ms)`);
  }
  console.log("migrar: base de datos al día");
} finally {
  await c.end();
}
