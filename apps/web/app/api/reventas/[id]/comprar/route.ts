import { ErrorApi } from "../../../../server/errores";
import { iniciarCobro, pagarSimulado, proveedorPagos } from "../../../../server/cobros";
import { uuid } from "../../../../server/esquemas";
import { ruta } from "../../../../server/http";

// COMPRA DE REVENTA CON PAGO SIMULADO, solo para pruebas (PAGOS_SIMULADOS=1, sin banco).
export const POST = ruta<{ id: string }>({}, async ({ usuario, params }) => {
  if (proveedorPagos() !== "simulado") {
    throw new ErrorApi(501, "PAGOS_NO_CONFIGURADOS", "Los pagos simulados no están habilitados.");
  }
  if (!uuid.safeParse(params.id).success) throw new ErrorApi(404, "REVENTA_NO_ENCONTRADA", "No encontramos esa publicación.");
  const { cobroId } = await iniciarCobro(usuario!.id, "reventa", params.id, "Pago simulado");
  const r = await pagarSimulado(cobroId);
  if (r === "REEMBOLSAR") throw new ErrorApi(409, "REVENTA_NO_DISPONIBLE", "Esa entrada ya no está disponible.");
  return { datos: { resultado: "TRANSFERIDA" } };
});
