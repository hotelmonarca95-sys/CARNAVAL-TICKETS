import { timingSafeEqual } from "node:crypto";
import { ejecutarTareas } from "../../../server/tareas";

// Tarea programada (cada minuto): consulta cobros pendientes en el banco, vence
// y anula los QR viejos, suelta asientos que nadie pagó y limpia sesiones.
// El reloj manda "Authorization: Bearer <CRON_SECRET>" (Vercel Cron o cualquier
// otro servicio de reloj). Si el reloj falla, las mismas tareas corren con el
// movimiento de la página (ver server/tareas.ts).
export async function GET(req: Request) {
  const secreto = process.env.CRON_SECRET ?? "";
  const recibido = Buffer.from(req.headers.get("authorization") ?? "");
  const esperado = Buffer.from("Bearer " + secreto);
  if (!secreto || recibido.length !== esperado.length || !timingSafeEqual(recibido, esperado)) {
    return Response.json({ error: { codigo: "NO_AUTORIZADO" } }, { status: 401 });
  }
  const r = await ejecutarTareas("reloj");
  return Response.json({ ok: true, ...r }, { headers: { "cache-control": "no-store" } });
}
