import { pool } from "../../../../server/db";
import { ErrorApi } from "../../../../server/errores";
import { evento, graderiaId } from "../../../../server/esquemas";
import { ruta } from "../../../../server/http";

// Estado de los asientos de una gradería para un evento. Es público y no incluye
// ningún dato de personas: solo si cada asiento está libre u ocupado y su precio.
// Se puede cachear unos segundos: con mucha gente mirando el mismo plano, casi
// todas las visitas las responde la caché y no la base de datos.
export const GET = ruta<{ id: string }>({ sesion: "ninguna" }, async ({ req, params }) => {
  const id = graderiaId.safeParse(params.id);
  const ev = evento.safeParse(new URL(req.url).searchParams.get("evento"));
  if (!id.success || !ev.success) throw new ErrorApi(400, "DATOS_INVALIDOS", "Gradería o evento no válidos.");

  const { rows } = await pool().query(
    `select a.numero, a.zona_id as "zonaId", a.zona, a.precio_bs::float as precio,
            case when e.en_reventa then 'reventa'
                 when a.estado = 'retenido' and a.retenido_hasta < now() then 'libre'
                 else a.estado end as estado
       from asientos a
       left join entradas e on e.asiento_id = a.id
      where a.graderia_id = $1 and a.evento = $2
      order by a.id`,
    [id.data, ev.data],
  );
  if (rows.length === 0) throw new ErrorApi(404, "GRADERIA_NO_ENCONTRADA", "No encontramos esa gradería.");
  return {
    datos: { graderiaId: id.data, eventoId: ev.data, asientos: rows },
    cabeceras: { "cache-control": "public, s-maxage=3, stale-while-revalidate=10" },
  };
});
