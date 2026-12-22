import { tx } from "../../../../../server/db";
import { ErrorApi } from "../../../../../server/errores";
import { accionAsiento, graderiaId } from "../../../../../server/esquemas";
import { ruta, validar } from "../../../../../server/http";

// Un asiento puntual: marcarlo roto / habilitarlo (vale para los dos eventos),
// o guardárselo el dueño / soltarlo (por evento).
export const POST = ruta<{ id: string }>({ roles: ["duenioGrad", "admin"] }, async ({ usuario, cuerpo, params }) => {
  const id = graderiaId.safeParse(params.id);
  if (!id.success) throw new ErrorApi(400, "DATOS_INVALIDOS", "Gradería no válida.");
  const d = validar(accionAsiento, cuerpo);
  await tx(usuario!.id, (c) => {
    switch (d.accion) {
      case "inhabilitar": return c.query("select inhabilitar_asiento($1, $2, $3)", [id.data, d.numero, d.motivo]);
      case "habilitar": return c.query("select habilitar_asiento($1, $2)", [id.data, d.numero]);
      case "reservar": return c.query("select reservar_para_dueno($1, $2, $3)", [id.data, d.evento, d.numero]);
      case "liberar": return c.query("select liberar_de_dueno($1, $2, $3)", [id.data, d.evento, d.numero]);
    }
  });
  return { datos: { ok: true } };
});
