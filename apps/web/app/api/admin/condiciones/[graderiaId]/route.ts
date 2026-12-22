import { tx } from "../../../../server/db";
import { ErrorApi } from "../../../../server/errores";
import { condiciones, graderiaId } from "../../../../server/esquemas";
import { ruta, validar } from "../../../../server/http";

// Comisión de Carnaval Tickets y retención acordadas con el dueño de esa gradería.
export const PUT = ruta<{ graderiaId: string }>({ roles: ["admin"] }, async ({ usuario, cuerpo, params }) => {
  const id = graderiaId.safeParse(params.graderiaId);
  if (!id.success) throw new ErrorApi(400, "DATOS_INVALIDOS", "Gradería no válida.");
  const d = validar(condiciones, cuerpo);
  await tx(usuario!.id, (c) => c.query("select fijar_condiciones($1, $2, $3)", [id.data, d.comisionPct, d.retencionPct]));
  return { datos: { ok: true } };
});
