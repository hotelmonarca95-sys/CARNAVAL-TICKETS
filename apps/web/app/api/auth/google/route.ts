import { z } from "zod";
import { pool, tx } from "../../../server/db";
import { ErrorApi } from "../../../server/errores";
import { identidadDeGoogle } from "../../../server/google";
import { ruta, validar } from "../../../server/http";
import { abrirSesion } from "../../../server/sesion";

const cuerpoGoogle = z.object({ credential: z.string().min(20).max(4096) });

// Ingreso con Google. El servidor comprueba la firma del token contra las claves
// públicas de Google; el navegador no decide quién es el usuario.
export const POST = ruta({ sesion: "ninguna" }, async ({ cuerpo }) => {
  const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  if (!clientId) throw new ErrorApi(501, "GOOGLE_NO_CONFIGURADO", "El ingreso con Google todavía no está habilitado.");
  const d = validar(cuerpoGoogle, cuerpo);
  const identidad = await identidadDeGoogle(d.credential, clientId);
  if (!identidad) throw new ErrorApi(401, "CREDENCIALES_INVALIDAS", "No pudimos comprobar tu cuenta de Google.");

  // Cuenta nueva: siempre cliente, sin contraseña ("!" no es válida), solo
  // entra con Google. Cuenta existente cuyo correo nadie había comprobado: la
  // base borra la contraseña anterior y cierra sus sesiones, porque quien la
  // creó pudo haber usado un correo ajeno (ver ingreso_google en 0004).
  const base = identidad.email.split("@")[0]!.replace(/[^a-z0-9._-]/g, "").slice(0, 20) || "usuario";
  const sugerido = `${base.length >= 3 ? base : base + "000"}-${identidad.sub.slice(-6).toLowerCase().replace(/[^a-z0-9]/g, "0")}`;
  const id = await tx(null, async (c) => {
    const r = await c.query("select ingreso_google($1, $2, $3) as id", [identidad.email, identidad.nombre, sugerido]);
    return r.rows[0].id as string;
  });
  const { rows } = await pool().query("select id, usuario, email, nombre, celular, rol from usuarios where id = $1", [id]);
  const cookie = await abrirSesion(id);
  return { datos: { usuario: rows[0] }, cabeceras: { "set-cookie": cookie } };
});
