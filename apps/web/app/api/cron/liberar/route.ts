import { timingSafeEqual } from "node:crypto";
import { procesarCobros } from "../../../server/cobros";
import { pool } from "../../../server/db";

// Tarea programada (cada minuto): suelta los asientos de compras que nadie pagó a
// tiempo y limpia sesiones vencidas. Vercel Cron manda "Authorization: Bearer <CRON_SECRET>".
export async function GET(req: Request) {
  const secreto = process.env.CRON_SECRET ?? "";
  const recibido = Buffer.from(req.headers.get("authorization") ?? "");
  const esperado = Buffer.from("Bearer " + secreto);
  if (!secreto || recibido.length !== esperado.length || !timingSafeEqual(recibido, esperado)) {
    return Response.json({ error: { codigo: "NO_AUTORIZADO" } }, { status: 401 });
  }
  const inicio = Date.now();
  // Primero los cobros con QR (consultar pagados, vencer y anular en el banco),
  // después se sueltan los asientos de compras que nadie pagó.
  const cobros = await procesarCobros();
  const { rows } = await pool().query("select liberar_vencidas() as liberados");
  console.log(JSON.stringify({ nivel: "info", tarea: "liberar_vencidas", liberados: rows[0].liberados, ...cobros, ms: Date.now() - inicio }));
  return Response.json({ ok: true, liberados: rows[0].liberados, ...cobros }, { headers: { "cache-control": "no-store" } });
}
