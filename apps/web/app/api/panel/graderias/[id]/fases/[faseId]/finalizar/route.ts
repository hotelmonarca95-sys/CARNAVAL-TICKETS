import { tx } from "../../../../../../../server/db";
import { ruta } from "../../../../../../../server/http";
import { faseDe } from "../../../../../../../server/panel";

// Cierra la fase: lo que no se vendió deja de estar a la venta.
export const POST = ruta<{ id: string; faseId: string }>({ roles: ["duenioGrad", "admin"] }, async ({ usuario, params }) => {
  const fase = await faseDe(params);
  await tx(usuario!.id, (c) => c.query("select finalizar_fase($1)", [fase]));
  return { datos: { ok: true } };
});
