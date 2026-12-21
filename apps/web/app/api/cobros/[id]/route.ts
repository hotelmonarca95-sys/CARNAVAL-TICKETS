import { estadoCobro } from "../../../server/cobros";
import { ErrorApi } from "../../../server/errores";
import { uuid } from "../../../server/esquemas";
import { ruta } from "../../../server/http";
import { latido } from "../../../server/tareas";

// La pantalla de pago pregunta cada pocos segundos si el QR ya se pagó.
export const GET = ruta<{ id: string }>({}, async ({ usuario, params }) => {
  if (!uuid.safeParse(params.id).success) throw new ErrorApi(404, "COBRO_NO_ENCONTRADO", "No encontramos ese pago.");
  latido();
  return { datos: { cobro: await estadoCobro(usuario!.id, params.id) } };
});
