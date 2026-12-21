import { tx } from "../../server/db";
import { nuevaOrden } from "../../server/esquemas";
import { ruta, validar } from "../../server/http";

// Aparta asientos por 10 minutos. `clave` la genera la app una vez por intento de
// compra: si la solicitud se repite (doble clic, mala señal) devuelve la misma orden.
export const POST = ruta({}, async ({ usuario, cuerpo }) => {
  const d = validar(nuevaOrden, cuerpo);
  const orden = await tx(usuario!.id, async (c) => {
    const r = await c.query("select reservar_asientos($1, $2, $3, $4) as id", [d.graderiaId, d.eventoId, d.asientos, d.clave]);
    const { rows } = await c.query(
      `select o.id, o.estado, o.total_bs::float as total, o.vence_en as "venceEn", o.graderia_id as "graderiaId", o.evento as "eventoId",
              (select json_agg(json_build_object('numero', a.numero, 'zona', a.zona, 'precio', oa.precio_bs::float) order by a.id)
                 from orden_asientos oa join asientos a on a.id = oa.asiento_id where oa.orden_id = o.id) as asientos
         from ordenes o where o.id = $1`,
      [r.rows[0].id],
    );
    return rows[0];
  });
  return { datos: { orden }, status: 201 };
});
