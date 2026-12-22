import { pool } from "./db";
import { ErrorApi } from "./errores";
import { graderiaId, uuid } from "./esquemas";

// La fase tiene que ser de la gradería de la dirección (y la base comprueba que sea del dueño).
export async function faseDe(params: { id: string; faseId: string }): Promise<string> {
  const g = graderiaId.safeParse(params.id);
  const f = uuid.safeParse(params.faseId);
  if (!g.success || !f.success) throw new ErrorApi(400, "DATOS_INVALIDOS", "Datos no válidos.");
  const { rows } = await pool().query("select 1 from fases_venta where id = $1 and graderia_id = $2", [f.data, g.data]);
  if (!rows[0]) throw new ErrorApi(404, "FASE_NO_ENCONTRADA", "No encontramos esa fase de venta.");
  return f.data;
}
