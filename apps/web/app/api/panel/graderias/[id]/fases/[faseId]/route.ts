import { tx } from "../../../../../../server/db";
import { faseVenta } from "../../../../../../server/esquemas";
import { ruta, validar } from "../../../../../../server/http";
import { faseDe } from "../../../../../../server/panel";

export const PUT = ruta<{ id: string; faseId: string }>({ roles: ["duenioGrad", "admin"], maxCuerpo: 60_000 }, async ({ usuario, cuerpo, params }) => {
  const fase = await faseDe(params);
  const d = validar(faseVenta, cuerpo);
  await tx(usuario!.id, (c) =>
    c.query("select actualizar_fase($1, $2, $3, $4, $5, $6)", [fase, d.nombre, d.fechaInicio, d.fechaFin, d.precioVenta ?? null, d.numeros]),
  );
  return { datos: { ok: true } };
});

export const DELETE = ruta<{ id: string; faseId: string }>({ roles: ["duenioGrad", "admin"] }, async ({ usuario, params }) => {
  const fase = await faseDe(params);
  await tx(usuario!.id, (c) => c.query("select eliminar_fase($1)", [fase]));
  return { datos: { ok: true } };
});
