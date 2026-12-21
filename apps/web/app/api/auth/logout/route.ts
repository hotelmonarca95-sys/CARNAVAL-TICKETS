import { ruta } from "../../../server/http";
import { cerrarSesion } from "../../../server/sesion";

export const POST = ruta({ sesion: "ninguna" }, async ({ req }) => {
  const cookie = await cerrarSesion(req);
  return { datos: { ok: true }, cabeceras: { "set-cookie": cookie } };
});
