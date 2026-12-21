import { tx } from "../../../../server/db";
import { ErrorApi } from "../../../../server/errores";
import { uuid } from "../../../../server/esquemas";
import { ruta } from "../../../../server/http";

// PAGO SIMULADO, solo para pruebas. Está apagado salvo que PAGOS_SIMULADOS=1.
// En producción esta ruta se reemplaza por el aviso (webhook) del banco o la
// pasarela, que es quien llama a confirmar_pago. El comprador nunca debe poder
// confirmar su propio pago.
export const POST = ruta<{ id: string }>({}, async ({ usuario, params }) => {
  if (process.env.PAGOS_SIMULADOS !== "1") {
    throw new ErrorApi(501, "PAGOS_NO_CONFIGURADOS", "Los pagos todavía no están habilitados.");
  }
  if (!uuid.safeParse(params.id).success) throw new ErrorApi(404, "ORDEN_NO_ENCONTRADA", "No encontramos esa compra.");

  const resultado = await tx(usuario!.id, async (c) => {
    const mia = await c.query("select 1 from ordenes where id = $1 and comprador_id = $2", [params.id, usuario!.id]);
    if (mia.rowCount === 0) throw new ErrorApi(404, "ORDEN_NO_ENCONTRADA", "No encontramos esa compra.");
    const r = await c.query("select confirmar_pago($1, $2) as resultado", [params.id, "simulado-" + params.id]);
    return r.rows[0].resultado as string;
  });
  if (resultado === "REEMBOLSAR") {
    throw new ErrorApi(409, "ORDEN_VENCIDA", "El tiempo para pagar se acabó y los asientos ya no están apartados.");
  }
  return { datos: { resultado } };
});
