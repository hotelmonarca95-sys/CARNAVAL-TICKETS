import { pool, tx } from "../../server/db";
import { nuevaReventa } from "../../server/esquemas";
import { ruta, validar } from "../../server/http";

// Mercado de reventa. No muestra quién vende: solo el asiento y el precio.
export const GET = ruta({ sesion: "opcional" }, async ({ usuario }) => {
  const { rows } = await pool().query(
    `select r.id, r.precio_bs::float as precio, e.precio_bs::float as "precioOriginal", r.creado_en as fecha,
            a.numero as "asientoNumero", a.fila as "asientoFila", a.zona as "zonaNombre", a.evento as "eventoId",
            g.id as "graderiaId", g.nombre as "graderiaNombre", g.ubicacion as "graderiaUbicacion",
            (r.vendedor_id = $1) as mia
       from reventas r
       join entradas e on e.id = r.entrada_id
       join asientos a on a.id = e.asiento_id
       join graderias g on g.id = a.graderia_id
      where r.estado = 'activa'
        -- la que otra persona está pagando ahora no se muestra
        and (r.retenida_hasta is null or r.retenida_hasta < now() or r.retenida_por = $1)
      order by r.creado_en desc
      limit 200`,
    [usuario?.id ?? null],
  );
  return { datos: { reventas: rows } };
});

// Publica una entrada propia. La base de datos impide un precio mayor al original.
export const POST = ruta({}, async ({ usuario, cuerpo }) => {
  const d = validar(nuevaReventa, cuerpo);
  const id = await tx(usuario!.id, async (c) => {
    const r = await c.query("select publicar_reventa($1, $2) as id", [d.entradaId, d.precio]);
    return r.rows[0].id as string;
  });
  return { datos: { id }, status: 201 };
});
