import { tx } from "../../../../server/db";
import { ErrorApi } from "../../../../server/errores";
import { accionLiquidacion, uuid } from "../../../../server/esquemas";
import { ruta, validar } from "../../../../server/http";

// Aprobar (otra persona que la que preparó), marcar pagada (con la referencia
// de la transferencia) o anular.
export const POST = ruta<{ id: string }>({ roles: ["admin"] }, async ({ usuario, cuerpo, params }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new ErrorApi(400, "DATOS_INVALIDOS", "Liquidación no válida.");
  const d = validar(accionLiquidacion, cuerpo);
  await tx(usuario!.id, (c) => {
    switch (d.accion) {
      case "aprobar": return c.query("select aprobar_liquidacion($1)", [id.data]);
      case "pagada": return c.query("select marcar_liquidacion_pagada($1, $2)", [id.data, d.referencia]);
      case "anular": return c.query("select anular_liquidacion($1, $2)", [id.data, d.motivo]);
    }
  });
  return { datos: { ok: true } };
});
