import { pool } from "../../../../server/db";
import { ErrorApi } from "../../../../server/errores";
import { evento, graderiaId } from "../../../../server/esquemas";
import { ruta } from "../../../../server/http";
import { latido } from "../../../../server/tareas";

// Estado de los asientos de una gradería para un evento. Es público y no incluye
// ningún dato de personas: solo si cada asiento está libre u ocupado y su precio.
// Se puede cachear unos segundos: con mucha gente mirando el mismo plano, casi
// todas las visitas las responde la caché y no la base de datos.
// Memoria corta (1 segundo) por gradería y evento, dentro de cada servidor. Si 300
// personas piden el mismo plano en el mismo segundo, la base responde una sola vez y
// todas reciben esa misma respuesta. No afecta la venta: quién se queda con un
// asiento lo decide siempre la base de datos al apartar.
const MEMORIA_MS = 1000;
const memoria = new Map<string, { hasta: number; json: Promise<string> }>();

async function leerPlano(graderia: string, ev: string): Promise<string> {
  // plano_venta aplica todo lo que configuró el dueño (zonas, fases, asientos
  // rotos o guardados): es la misma regla que usa la base al apartar.
  const [{ rows }, zonas] = await Promise.all([
    pool().query(
      `select numero, zona_id as "zonaId", zona, precio::float as precio, estado, motivo
         from plano_venta($1, $2) order by asiento_id`,
      [graderia, ev],
    ),
    pool().query(
      `select id, nombre, color, precio_bs::float as precio from zonas_graderia
        where graderia_id = $1 and evento = $2 order by orden`,
      [graderia, ev],
    ),
  ]);
  if (rows.length === 0) throw new ErrorApi(404, "GRADERIA_NO_ENCONTRADA", "No encontramos esa gradería.");
  return JSON.stringify({
    graderiaId: graderia, eventoId: ev, asientos: rows,
    // Solo si el dueño redefinió las zonas: para dibujarlas con su nombre y color.
    zonas: zonas.rows.length ? zonas.rows : null,
  });
}

export const GET = ruta<{ id: string }>({ sesion: "ninguna" }, async ({ req, params }) => {
  const id = graderiaId.safeParse(params.id);
  const ev = evento.safeParse(new URL(req.url).searchParams.get("evento"));
  if (!id.success || !ev.success) throw new ErrorApi(400, "DATOS_INVALIDOS", "Gradería o evento no válidos.");

  latido();
  const clave = `${id.data}|${ev.data}`;
  const ahora = Date.now();
  let guardado = memoria.get(clave);
  if (!guardado || guardado.hasta < ahora) {
    if (memoria.size > 2000) memoria.clear(); // 364 graderías x 2 eventos como máximo
    guardado = { hasta: ahora + MEMORIA_MS, json: leerPlano(id.data, ev.data) };
    memoria.set(clave, guardado);
    // Un error (base caída, gradería inexistente) no se guarda.
    guardado.json.catch(() => memoria.delete(clave));
  }
  return {
    jsonListo: await guardado.json,
    cabeceras: { "cache-control": "public, s-maxage=3, stale-while-revalidate=10" },
  };
});
