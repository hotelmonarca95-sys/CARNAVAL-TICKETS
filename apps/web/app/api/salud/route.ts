import { pool } from "../../server/db";

// ¿Está vivo el sistema? Comprueba de verdad que la base de datos responde.
export async function GET() {
  const inicio = Date.now();
  try {
    await pool().query("select 1");
    return Response.json({ ok: true, db_ms: Date.now() - inicio }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ ok: false }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
