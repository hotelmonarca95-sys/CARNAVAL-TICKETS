import { pool, tx } from "../../../server/db";
import { asignacion } from "../../../server/esquemas";
import { ruta, validar } from "../../../server/http";

// Dueños y las graderías que tiene asignadas cada uno. Solo administradores.
export const GET = ruta({ roles: ["admin"] }, async () => {
  const { rows } = await pool().query(
    `select u.id, u.nombre, u.celular,
            coalesce(json_agg(json_build_object('id', g.id, 'nombre', g.nombre, 'ubicacion', g.ubicacion) order by g.id)
                     filter (where g.id is not null), '[]') as graderias
       from usuarios u left join graderias g on g.dueno_id = u.id
      where u.rol = 'duenioGrad'
      group by u.id order by u.nombre`,
  );
  return { datos: { duenos: rows } };
});

// Asigna una gradería a un dueño, o la deja sin dueño con duenoId = null.
export const POST = ruta({ roles: ["admin"] }, async ({ usuario, cuerpo }) => {
  const d = validar(asignacion, cuerpo);
  await tx(usuario!.id, (c) => c.query("select asignar_graderia($1, $2)", [d.graderiaId, d.duenoId]));
  return { datos: { ok: true } };
});
