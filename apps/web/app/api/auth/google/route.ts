import { z } from "zod";
import { pool } from "../../../server/db";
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

  const db = pool();
  const campos = "id, usuario, email, nombre, celular, rol";
  let { rows } = await db.query(`select ${campos} from usuarios where email = $1`, [identidad.email]);
  if (rows.length === 0) {
    // Cuenta nueva: siempre cliente. "!" no es una contraseña válida, así que
    // esta cuenta solo puede entrar con Google.
    const base = identidad.email.split("@")[0]!.replace(/[^a-z0-9._-]/g, "").slice(0, 20) || "usuario";
    const usuario = `${base.length >= 3 ? base : base + "000"}-${identidad.sub.slice(-6)}`;
    ({ rows } = await db.query(
      `insert into usuarios (usuario, email, nombre, password_hash) values ($1, $2, $3, '!')
       on conflict (email) do update set email = excluded.email returning ${campos}`,
      [usuario, identidad.email, identidad.nombre],
    ));
  }
  const cookie = await abrirSesion(rows[0].id);
  return { datos: { usuario: rows[0] }, cabeceras: { "set-cookie": cookie } };
});
