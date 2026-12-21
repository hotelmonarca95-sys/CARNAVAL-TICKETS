import { tx } from "../../../server/db";
import { ErrorApi } from "../../../server/errores";
import { uuid } from "../../../server/esquemas";
import { ruta } from "../../../server/http";

// Retira una publicación propia; la entrada vuelve a servir para entrar.
export const DELETE = ruta<{ id: string }>({}, async ({ usuario, params }) => {
  if (!uuid.safeParse(params.id).success) throw new ErrorApi(404, "REVENTA_NO_ENCONTRADA", "No encontramos esa publicación.");
  await tx(usuario!.id, (c) => c.query("select cancelar_reventa($1)", [params.id]));
  return { datos: { ok: true } };
});
