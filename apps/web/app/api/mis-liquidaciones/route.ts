import { pool } from "../../server/db";
import { ruta } from "../../server/http";

// El dueño ve, por cada gradería suya, cuánto vendió, cuánto falta liquidar,
// cuánto está retenido y cada pago que se le hizo.
export const GET = ruta({ roles: ["duenioGrad"] }, async ({ usuario }) => {
  const db = pool();
  const [graderias, liquidaciones] = await Promise.all([
    db.query(
      `select g.id, g.nombre,
              (select json_build_object('compras', count(*), 'ventas', coalesce(sum(o.total_bs), 0)::float)
                 from ordenes o where o.graderia_id = g.id and o.estado = 'pagada') as vendido,
              (select json_build_object('compras', count(*), 'ventas', coalesce(sum(monto), 0)::float)
                 from compras_por_liquidar(g.id)) as "porLiquidar",
              (select coalesce(sum(retencion_bs), 0)::float from liquidaciones l
                where l.graderia_id = g.id and l.tipo = 'ventas' and l.estado = 'pagada' and l.retencion_liberada_en is null) as retenido,
              (select json_build_object('comisionPct', c.comision_pct::float, 'retencionPct', c.retencion_pct::float)
                 from condiciones_graderia c where c.graderia_id = g.id) as condiciones
         from graderias g where g.dueno_id = $1 order by g.id`,
      [usuario!.id],
    ),
    db.query(
      `select id, graderia_id as "graderiaId", tipo, estado, compras, ventas_bs::float as ventas,
              costo_medios_bs::float as "costoMedios", comision_bs::float as comision, retencion_bs::float as retencion,
              neto_bs::float as neto, right(cuenta_banco, 4) as "terminaEn", preparada_en as "preparadaEn",
              pagada_en as "pagadaEn", referencia_pago as referencia
         from liquidaciones where dueno_id = $1 and estado <> 'anulada' order by preparada_en desc limit 200`,
      [usuario!.id],
    ),
  ]);
  return { datos: { graderias: graderias.rows, liquidaciones: liquidaciones.rows } };
});
