import { pool, tx } from "../../server/db";
import { nuevaOrden } from "../../server/esquemas";
import { ruta, validar } from "../../server/http";
import { latido } from "../../server/tareas";

// Mi compra en curso (si hay una sin pagar y sin vencer), para poder retomarla o cancelarla.
export const GET = ruta({}, async ({ usuario }) => {
  const { rows } = await pool().query(
    `select id, total_bs::float as total, vence_en as "venceEn", graderia_id as "graderiaId", evento as "eventoId"
       from ordenes where comprador_id = $1 and estado = 'pendiente' and vence_en > now()`,
    [usuario!.id],
  );
  return { datos: { orden: rows[0] ?? null } };
});

// Aparta asientos por 10 minutos. `clave` la genera la app una vez por intento de
// compra: si la solicitud se repite (doble clic, mala señal) devuelve la misma orden.
export const POST = ruta({}, async ({ usuario, cuerpo }) => {
  const d = validar(nuevaOrden, cuerpo);
  latido();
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
