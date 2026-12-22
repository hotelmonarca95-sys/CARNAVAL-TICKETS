import { tx } from "../../../../../server/db";
import { ErrorApi } from "../../../../../server/errores";
import { uuid } from "../../../../../server/esquemas";
import { ruta } from "../../../../../server/http";

// El administrador confirma (por llamada al dueño) que la cuenta registrada es suya.
export const POST = ruta<{ usuarioId: string }>({ roles: ["admin"] }, async ({ usuario, params }) => {
  const id = uuid.safeParse(params.usuarioId);
  if (!id.success) throw new ErrorApi(400, "DATOS_INVALIDOS", "Usuario no válido.");
  await tx(usuario!.id, (c) => c.query("select verificar_cuenta($1)", [id.data]));
  return { datos: { ok: true } };
});
