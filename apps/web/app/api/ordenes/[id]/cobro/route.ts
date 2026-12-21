import { iniciarCobro } from "../../../../server/cobros";
import { pool } from "../../../../server/db";
import { ErrorApi } from "../../../../server/errores";
import { uuid } from "../../../../server/esquemas";
import { ruta } from "../../../../server/http";

// Pagar una compra apartada: devuelve el QR del banco (o, en pruebas, el modo simulado).
export const POST = ruta<{ id: string }>({}, async ({ usuario, params }) => {
  if (!uuid.safeParse(params.id).success) throw new ErrorApi(404, "ORDEN_NO_ENCONTRADA", "No encontramos esa compra.");
  const { rows } = await pool().query(
    `select count(*)::int as n, min(g.nombre) as graderia from orden_asientos oa
       join ordenes o on o.id = oa.orden_id join graderias g on g.id = o.graderia_id
      where oa.orden_id = $1 and o.comprador_id = $2`,
    [params.id, usuario!.id],
  );
  const n = rows[0]?.n ?? 0;
  const descripcion = `Carnaval Tickets ${n} asiento${n === 1 ? "" : "s"} ${rows[0]?.graderia ?? ""}`.trim();
  return { datos: { cobro: await iniciarCobro(usuario!.id, "orden", params.id, descripcion) } };
});
