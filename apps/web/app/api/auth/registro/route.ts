import { pool } from "../../../server/db";
import { ErrorApi } from "../../../server/errores";
import { registro } from "../../../server/esquemas";
import { ruta, validar } from "../../../server/http";
import { anotarIntentoIp, exigirCupoIp, ipDe } from "../../../server/ip";
import { abrirSesion, cifrarPassword } from "../../../server/sesion";

// Crea una cuenta de cliente. El rol nunca viene del navegador: siempre es "cliente".
// Límite por conexión: un programa no puede fabricar miles de cuentas.
export const POST = ruta({ sesion: "ninguna" }, async ({ req, cuerpo }) => {
  const d = validar(registro, cuerpo);
  const ip = ipDe(req);
  await exigirCupoIp(ip, "registro");
  await anotarIntentoIp(ip, "registro");
  const hash = await cifrarPassword(d.password);
  try {
    const { rows } = await pool().query(
      `insert into usuarios (usuario, email, nombre, celular, password_hash)
       values ($1, $2, $3, $4, $5) returning id, usuario, email, nombre, celular, rol`,
      [d.usuario, d.email, d.nombre, d.celular ?? null, hash],
    );
    const cookie = await abrirSesion(rows[0].id);
    return { datos: { usuario: rows[0] }, status: 201, cabeceras: { "set-cookie": cookie } };
  } catch (e) {
    if ((e as { code?: string }).code === "23505") {
      throw new ErrorApi(409, "USUARIO_YA_EXISTE", "Ya existe una cuenta con ese usuario o correo.");
    }
    throw e;
  }
});
