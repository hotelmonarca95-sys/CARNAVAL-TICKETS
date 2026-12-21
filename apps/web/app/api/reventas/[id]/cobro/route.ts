import { iniciarCobro } from "../../../../server/cobros";
import { ErrorApi } from "../../../../server/errores";
import { uuid } from "../../../../server/esquemas";
import { ruta } from "../../../../server/http";

// Comprar una reventa: la aparta 10 minutos para esta persona y devuelve el QR.
export const POST = ruta<{ id: string }>({}, async ({ usuario, params }) => {
  if (!uuid.safeParse(params.id).success) throw new ErrorApi(404, "REVENTA_NO_ENCONTRADA", "No encontramos esa publicación.");
  return { datos: { cobro: await iniciarCobro(usuario!.id, "reventa", params.id, "Carnaval Tickets reventa de entrada") } };
});
