import { tx } from "../../server/db";
import { ruta } from "../../server/http";

// Mis entradas, cada una con su código QR firmado. Solo las del usuario que pregunta.
export const GET = ruta({}, async ({ usuario }) => {
  const entradas = await tx(usuario!.id, async (c) => {
    const { rows } = await c.query(
      `select e.id, e.precio_bs::float as precio, e.en_reventa as "enReventa", e.usada_en as "usadaEn",
              e.version > 1 as "deReventa", e.creado_en as fecha,
              a.numero, a.fila, a.zona, a.zona_id as "zonaId", a.evento as "eventoId",
              (select r.id from reventas r where r.entrada_id = e.id and r.estado = 'activa') as "reventaId",
              g.id as "graderiaId", g.nombre as "graderiaNombre", g.ubicacion as "graderiaUbicacion",
              qr_de_entrada(e.id) as "codigoQR"
         from entradas e
         join asientos a on a.id = e.asiento_id
         join graderias g on g.id = a.graderia_id
        where e.titular_id = $1
        order by e.creado_en desc, a.id
        limit 200`,
      [usuario!.id],
    );
    return rows;
  });
  return { datos: { entradas } };
});
