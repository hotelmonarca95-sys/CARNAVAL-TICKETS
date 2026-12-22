import { tx } from "../../../../../server/db";
import { ErrorApi } from "../../../../../server/errores";
import { faseVenta, graderiaId } from "../../../../../server/esquemas";
import { ruta, validar } from "../../../../../server/http";

// Nueva fase de venta: qué asientos, entre qué fechas y a qué precio.
export const POST = ruta<{ id: string }>({ roles: ["duenioGrad", "admin"], maxCuerpo: 60_000 }, async ({ usuario, cuerpo, params }) => {
  const id = graderiaId.safeParse(params.id);
  if (!id.success) throw new ErrorApi(400, "DATOS_INVALIDOS", "Gradería no válida.");
  const d = validar(faseVenta, cuerpo);
  const faseId = await tx(usuario!.id, async (c) => {
    const { rows } = await c.query("select crear_fase($1, $2, $3, $4, $5, $6, $7) as id", [
      id.data, d.evento, d.nombre, d.fechaInicio, d.fechaFin, d.precioVenta ?? null, d.numeros,
    ]);
    return rows[0].id as string;
  });
  return { datos: { id: faseId }, status: 201 };
});
