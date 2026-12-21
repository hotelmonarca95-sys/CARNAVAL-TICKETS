import { tx } from "../../server/db";
import { verificar } from "../../server/esquemas";
import { ruta, validar } from "../../server/http";

// Control en puerta. Consulta la base de datos y marca la entrada como usada en la
// misma operación: el mismo QR no entra dos veces, y un QR inventado no entra nunca.
export const POST = ruta({ roles: ["duenioGrad", "admin"] }, async ({ usuario, cuerpo }) => {
  const d = validar(verificar, cuerpo);
  const resultado = await tx(usuario!.id, async (c) => {
    const r = await c.query("select verificar_entrada($1, $2) as r", [d.codigo, d.eventoId ?? null]);
    return r.rows[0].r;
  });
  return { datos: resultado };
});
