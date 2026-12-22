import { pool, tx } from "../../../server/db";
import { nuevaLiquidacion } from "../../../server/esquemas";
import { ruta, validar } from "../../../server/http";

// Panel de liquidaciones (solo administradores): cuánto hay por liquidar en cada
// gradería con dueño y el historial de liquidaciones.
export const GET = ruta({ roles: ["admin"] }, async () => {
  const db = pool();
  const [graderias, liquidaciones] = await Promise.all([
    db.query(
      `select g.id, g.nombre,
              json_build_object('id', u.id, 'nombre', u.nombre, 'celular', u.celular, 'banco', u.banco_nombre,
                                'titular', u.banco_titular, 'terminaEn', right(u.cuenta_banco, 4),
                                'verificada', cuenta_verificada(u.id), 'cambiadaEn', u.cuenta_cambiada_en) as dueno,
              (select json_build_object('comisionPct', c.comision_pct::float, 'retencionPct', c.retencion_pct::float)
                 from condiciones_graderia c where c.graderia_id = g.id) as condiciones,
              (select json_build_object('compras', count(*), 'ventas', coalesce(sum(monto), 0)::float,
                                        'costoMedios', coalesce(sum(costo), 0)::float)
                 from compras_por_liquidar(g.id)) as "porLiquidar",
              (select coalesce(sum(retencion_bs), 0)::float from liquidaciones l
                where l.graderia_id = g.id and l.tipo = 'ventas' and l.estado = 'pagada' and l.retencion_liberada_en is null) as "retencionPorLiberar"
         from graderias g join usuarios u on u.id = g.dueno_id
        order by g.id`,
    ),
    db.query(
      `select l.id, l.graderia_id as "graderiaId", l.tipo, l.estado, l.compras, l.ventas_bs::float as ventas,
              l.costo_medios_bs::float as "costoMedios", l.comision_bs::float as comision, l.retencion_bs::float as retencion,
              l.neto_bs::float as neto, l.comision_pct::float as "comisionPct", l.retencion_pct::float as "retencionPct",
              l.banco_nombre as banco, l.banco_titular as titular,
              -- el número completo solo hace falta para transferir (ya aprobada)
              case when l.estado = 'aprobada' then l.cuenta_banco else right(l.cuenta_banco, 4) end as cuenta,
              p.nombre as "preparadaPor", l.preparada_en as "preparadaEn", a.nombre as "aprobadaPor", l.aprobada_en as "aprobadaEn",
              l.pagada_en as "pagadaEn", l.referencia_pago as referencia, l.motivo_anulacion as "motivoAnulacion"
         from liquidaciones l
         join usuarios p on p.id = l.preparada_por
         left join usuarios a on a.id = l.aprobada_por
        order by l.preparada_en desc limit 300`,
    ),
  ]);
  return { datos: { graderias: graderias.rows, liquidaciones: liquidaciones.rows } };
});

// Prepara una liquidación (ventas nuevas, o devolver la retención después del Carnaval).
export const POST = ruta({ roles: ["admin"] }, async ({ usuario, cuerpo }) => {
  const d = validar(nuevaLiquidacion, cuerpo);
  const id = await tx(usuario!.id, async (c) => {
    const { rows } = await c.query("select preparar_liquidacion($1, $2) as id", [d.graderiaId, d.tipo]);
    return rows[0].id as string;
  });
  return { datos: { id }, status: 201 };
});
