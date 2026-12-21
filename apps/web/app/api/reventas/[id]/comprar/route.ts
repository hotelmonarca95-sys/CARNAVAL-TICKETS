import { tx } from "../../../../server/db";
import { ErrorApi } from "../../../../server/errores";
import { uuid } from "../../../../server/esquemas";
import { ruta } from "../../../../server/http";

// COMPRA DE REVENTA CON PAGO SIMULADO, solo para pruebas (PAGOS_SIMULADOS=1).
// En producción la transferencia la dispara el aviso de pago del banco o pasarela.
export const POST = ruta<{ id: string }>({}, async ({ usuario, params }) => {
  if (process.env.PAGOS_SIMULADOS !== "1") {
    throw new ErrorApi(501, "PAGOS_NO_CONFIGURADOS", "Los pagos todavía no están habilitados.");
  }
  if (!uuid.safeParse(params.id).success) throw new ErrorApi(404, "REVENTA_NO_ENCONTRADA", "No encontramos esa publicación.");
  const resultado = await tx(usuario!.id, async (c) => {
    const r = await c.query("select confirmar_reventa($1, $2, $3) as r", [params.id, usuario!.id, `simulado-${params.id}-${usuario!.id}`]);
    return r.rows[0].r as string;
  });
  if (resultado === "REEMBOLSAR") {
    throw new ErrorApi(409, "REVENTA_NO_DISPONIBLE", "Esa entrada ya no está disponible.");
  }
  return { datos: { resultado } };
});
