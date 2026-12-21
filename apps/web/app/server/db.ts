// Conexión a PostgreSQL. Solo se usa desde el servidor (rutas /api).
import { Pool, type PoolClient } from "pg";

const global_ = globalThis as unknown as { __ctPool?: Pool };

export function pool(): Pool {
  if (!global_.__ctPool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("Falta la variable DATABASE_URL");
    global_.__ctPool = new Pool({
      connectionString: url,
      // En Vercel cada instancia abre pocas conexiones; el pool grande lo pone el
      // "pooler" de la base de datos (PgBouncer / Supavisor), no este proceso.
      max: Number(process.env.DB_POOL_MAX ?? 5),
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 5_000,
      statement_timeout: 10_000,
    });
  }
  return global_.__ctPool;
}

// Ejecuta `fn` dentro de una transacción en la que la base de datos sabe quién
// es el usuario (app.uid()). Si algo falla, no queda nada a medias.
export async function tx<T>(uid: string | null, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool().connect();
  try {
    await c.query("begin");
    await c.query("select set_config('app.user_id', $1, true)", [uid ?? ""]);
    const r = await fn(c);
    await c.query("commit");
    return r;
  } catch (e) {
    try {
      await c.query("rollback");
    } catch {
      // la conexión ya estaba rota; el error original es el que importa
    }
    throw e;
  } finally {
    c.release();
  }
}
