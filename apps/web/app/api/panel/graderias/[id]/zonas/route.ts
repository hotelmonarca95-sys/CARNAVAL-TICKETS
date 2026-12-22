import { tx } from "../../../../../server/db";
import { ErrorApi } from "../../../../../server/errores";
import { graderiaId, guardarZonas } from "../../../../../server/esquemas";
import { ruta, validar } from "../../../../../server/http";

// El dueño redefine las zonas (y sus precios) de su gradería para un evento.
export const PUT = ruta<{ id: string }>({ roles: ["duenioGrad", "admin"], maxCuerpo: 120_000 }, async ({ usuario, cuerpo, params }) => {
  const id = graderiaId.safeParse(params.id);
  if (!id.success) throw new ErrorApi(400, "DATOS_INVALIDOS", "Gradería no válida.");
  const d = validar(guardarZonas, cuerpo);
  await tx(usuario!.id, (c) => c.query("select guardar_zonas($1, $2, $3)", [id.data, d.evento, JSON.stringify(d.zonas)]));
  return { datos: { ok: true } };
});
