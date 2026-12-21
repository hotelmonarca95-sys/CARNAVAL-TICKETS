// Genera db/seed/graderias.sql a partir del catálogo real de la app (app/data/graderia.ts).
// Uso, desde apps/web:   bun run db/generar-seed.ts
import { writeFileSync } from "node:fs";
import { graderias } from "../app/data/graderia";

const q = (v: string | null | undefined) =>
  v == null ? "null" : "'" + String(v).replace(/'/g, "''") + "'";

const filas = graderias.map(
  (g) =>
    `  (${q(g.id)}, ${q(g.codigo)}, ${q(g.nombre)}, ${q(g.ubicacion)}, ${Number(g.metrosLineales)}, ${Number(g.precioMin)}, ${q(g.estado)})`,
);

const sql = `-- Generado por db/generar-seed.ts a partir de app/data/graderia.ts. No editar a mano.
-- ${graderias.length} graderías. Se puede volver a ejecutar: no duplica nada.
insert into graderias (id, codigo, nombre, ubicacion, metros_lineales, precio_base, estado) values
${filas.join(",\n")}
on conflict (id) do nothing;

-- Crea los asientos de cada gradería para los dos eventos.
select count(*) as graderias, sum(generar_asientos(id)) as asientos_creados from graderias;
`;

writeFileSync(new URL("./seed/graderias.sql", import.meta.url), sql);
console.log(`graderias: ${graderias.length}, capacidad total: ${graderias.reduce((a, g) => a + g.capacidad, 0)}`);
