import { z } from "zod";
import { pool } from "../../../server/db";
import { ErrorApi } from "../../../server/errores";
import { graderiaId } from "../../../server/esquemas";
import { ruta } from "../../../server/http";

// Lo que cada dueño configuró en sus graderías (zonas y precios, fases de venta,
// asientos rotos o guardados) y qué asientos ya están ocupados. Es lo mismo que
// cualquiera puede ver en el plano: no incluye datos de personas.
// ?graderias=a,b,c  (hasta 400)
const lista = z.array(graderiaId).min(1).max(400);

type Evento = {
  zonas: { id: string; nombre: string; color: string; precio: number; numeros: string[] }[] | null;
  fases: { id: string; nombre: string; fechaInicio: string; fechaFin: string; precioVenta: number | null; finalizada: boolean; numeros: string[] }[];
  cerrados: string[];
  reservados: Record<string, { reservado: boolean; reservaUnicaUsada: boolean }>;
  ocupados: string[];
};
type Config = { inhabilitados: Record<string, string>; eventos: { primerConvite: Evento; carnaval: Evento } };

const vacio = (): Evento => ({ zonas: null, fases: [], cerrados: [], reservados: {}, ocupados: [] });

export const GET = ruta({ sesion: "ninguna" }, async ({ req }) => {
  const ids = lista.safeParse((new URL(req.url).searchParams.get("graderias") ?? "").split(",").filter(Boolean));
  if (!ids.success) throw new ErrorApi(400, "DATOS_INVALIDOS", "Lista de graderías no válida.");
  const g = [...new Set(ids.data)];
  const db = pool();
  const [zonas, fases, cerrados, asientos] = await Promise.all([
    db.query(
      `select z.graderia_id, z.evento, z.id, z.nombre, z.color, z.precio_bs::float as precio,
              coalesce((select array_agg(a.numero order by a.id) from asientos a
                         where a.graderia_id = z.graderia_id and a.evento = z.evento and a.zona_id = z.id), '{}') as numeros
         from zonas_graderia z where z.graderia_id = any($1) order by z.graderia_id, z.evento, z.orden`, [g]),
    db.query(
      `select f.graderia_id, f.evento, f.id, f.nombre, to_char(f.fecha_inicio, 'YYYY-MM-DD') as "fechaInicio",
              to_char(f.fecha_fin, 'YYYY-MM-DD') as "fechaFin", f.precio_bs::float as "precioVenta", f.finalizada,
              coalesce((select array_agg(numero order by numero) from fase_asientos where fase_id = f.id), '{}') as numeros
         from fases_venta f where f.graderia_id = any($1) order by f.creada_en`, [g]),
    db.query(`select distinct graderia_id, evento, numero from asientos_cerrados where graderia_id = any($1)`, [g]),
    db.query(
      `select a.graderia_id, a.evento, a.numero, a.inhabilitado_motivo, a.reservado_dueno, a.reserva_usada,
              (a.estado = 'vendido' or (a.estado = 'retenido' and a.retenido_hasta >= now()) or coalesce(e.en_reventa, false)) as ocupado
         from asientos a left join entradas e on e.asiento_id = a.id
        where a.graderia_id = any($1)
          and (a.inhabilitado_motivo is not null or a.reserva_usada or a.estado in ('vendido', 'retenido'))`, [g]),
  ]);

  const out: Record<string, Config> = {};
  const de = (id: string) => (out[id] ??= { inhabilitados: {}, eventos: { primerConvite: vacio(), carnaval: vacio() } });
  const ev = (id: string, e: string) => de(id).eventos[e as "carnaval" | "primerConvite"];
  for (const z of zonas.rows) (ev(z.graderia_id, z.evento).zonas ??= []).push({ id: z.id, nombre: z.nombre, color: z.color, precio: z.precio, numeros: z.numeros });
  for (const f of fases.rows) ev(f.graderia_id, f.evento).fases.push({
    id: f.id, nombre: f.nombre, fechaInicio: f.fechaInicio, fechaFin: f.fechaFin, precioVenta: f.precioVenta, finalizada: f.finalizada, numeros: f.numeros,
  });
  for (const c of cerrados.rows) ev(c.graderia_id, c.evento).cerrados.push(c.numero);
  for (const a of asientos.rows) {
    if (a.inhabilitado_motivo) de(a.graderia_id).inhabilitados[a.numero] = a.inhabilitado_motivo;
    if (a.reserva_usada) ev(a.graderia_id, a.evento).reservados[a.numero] = { reservado: a.reservado_dueno, reservaUnicaUsada: true };
    if (a.ocupado) ev(a.graderia_id, a.evento).ocupados.push(a.numero);
  }
  return { datos: { graderias: out }, cabeceras: { "cache-control": "no-store" } };
});
