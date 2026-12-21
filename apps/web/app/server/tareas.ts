// Tareas de fondo que NO pueden depender de un solo reloj:
//   - consultar al banco los cobros pendientes (por si el aviso no llegó),
//   - vencer cobros y anular sus QR en el banco (para que nadie pague tarde),
//   - soltar los asientos que nadie pagó.
// Las dispara el reloj programado (/api/cron/liberar) y, además, el propio
// movimiento de la página: cada visita al plano, cada compra y cada consulta de
// pago le "da un latido". La base reparte turnos, así que corren como mucho una
// vez cada 30 segundos aunque haya miles de visitas.
import { after } from "next/server";
import { procesarCobros } from "./cobros";
import { pool } from "./db";

let corriendo = false;

export async function ejecutarTareas(origen: "reloj" | "latido") {
  const db = pool();
  const { rows } = await db.query("select tomar_turno('cobros', interval '30 seconds') as ok");
  if (!rows[0].ok && origen === "latido") return null;
  const inicio = Date.now();
  const cobros = await procesarCobros();
  const lib = await db.query("select liberar_vencidas() as liberados");
  const r = { liberados: lib.rows[0].liberados as number, ...cobros };
  console.log(JSON.stringify({ nivel: "info", tarea: "tareas_de_fondo", origen, ...r, ms: Date.now() - inicio }));
  return r;
}

// Para llamar desde una ruta: se ejecuta DESPUÉS de responder, así la persona
// no espera. Un error aquí nunca rompe la respuesta.
let ultimoIntento = 0;

export function latido() {
  // Cada servidor pregunta a la base como mucho una vez cada 15 s, para no
  // sumarle una consulta a cada una de las miles de visitas al plano.
  const ahora = Date.now();
  if (corriendo || ahora - ultimoIntento < 15_000) return;
  ultimoIntento = ahora;
  try {
    after(async () => {
      if (corriendo) return;
      corriendo = true;
      try {
        await ejecutarTareas("latido");
      } catch (e) {
        console.error(JSON.stringify({ nivel: "error", tarea: "tareas_de_fondo", detalle: (e as Error).message }));
      } finally {
        corriendo = false;
      }
    });
  } catch {
    // fuera de una solicitud (pruebas): no se hace nada
  }
}
