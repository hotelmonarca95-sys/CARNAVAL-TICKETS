import { pool } from "../../server/db";
import { ruta } from "../../server/http";

// Graderías que administra el dueño que pregunta. Solo las suyas.
export const GET = ruta({ roles: ["duenioGrad"] }, async ({ usuario }) => {
  const { rows } = await pool().query("select id from graderias where dueno_id = $1 order by id", [usuario!.id]);
  return { datos: { graderias: rows.map((r) => r.id as string) } };
});
