import { aErrorApi, ErrorApi } from "../../../../server/errores";
import { iniciarCobro, pagarSimulado, proveedorPagos } from "../../../../server/cobros";
import { pool, tx } from "../../../../server/db";
import { uuid } from "../../../../server/esquemas";
import { ruta } from "../../../../server/http";

// PAGO SIMULADO, solo para pruebas: funciona únicamente con PAGOS_SIMULADOS=1 y
// sin banco configurado. Hace lo mismo que haría el banco: crea el cobro y lo
// confirma. Con el banco real, el pago se confirma consultando al banco.
export const POST = ruta<{ id: string }>({}, async ({ usuario, params }) => {
  if (proveedorPagos() !== "simulado") {
    throw new ErrorApi(501, "PAGOS_NO_CONFIGURADOS", "Los pagos simulados no están habilitados.");
  }
  if (!uuid.safeParse(params.id).success) throw new ErrorApi(404, "ORDEN_NO_ENCONTRADA", "No encontramos esa compra.");
  const { rows } = await pool().query("select estado from ordenes where id = $1 and comprador_id = $2", [params.id, usuario!.id]);
  if (!rows[0]) throw new ErrorApi(404, "ORDEN_NO_ENCONTRADA", "No encontramos esa compra.");
  if (rows[0].estado === "pagada") return { datos: { resultado: "YA_PAGADA" } };

  let cobroId: string;
  try {
    cobroId = (await iniciarCobro(usuario!.id, "orden", params.id, "Pago simulado")).cobroId;
  } catch (e) {
    if (aErrorApi(e).codigo !== "ORDEN_VENCIDA") throw e;
    // Igual que un pago real que llega tarde: queda anotado para devolver.
    await tx(usuario!.id, (c) => c.query("select confirmar_pago($1, $2)", [params.id, "simulado-" + params.id]));
    throw e;
  }
  const r = await pagarSimulado(cobroId);
  if (r === "REEMBOLSAR") {
    throw new ErrorApi(409, "ORDEN_VENCIDA", "El tiempo para pagar se acabó y los asientos ya no están apartados.");
  }
  return { datos: { resultado: "PAGADA" } };
});
