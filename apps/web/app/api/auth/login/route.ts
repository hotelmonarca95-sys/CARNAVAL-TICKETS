import { pool } from "../../../server/db";
import { ErrorApi } from "../../../server/errores";
import { login } from "../../../server/esquemas";
import { ruta, validar } from "../../../server/http";
import { anotarIntentoIp, exigirCupoIp, ipDe } from "../../../server/ip";
import { abrirSesion, cifrarPassword, verificarPassword } from "../../../server/sesion";

const MAX_FALLOS = 8; // en 15 minutos, por usuario o correo
let hashDeRelleno: Promise<string> | null = null;

export const POST = ruta({ sesion: "ninguna" }, async ({ req, cuerpo }) => {
  const d = validar(login, cuerpo);
  const db = pool();
  // Además del freno por cuenta, un freno por conexión: quien prueba la misma
  // contraseña contra muchas cuentas distintas también se detiene.
  const ip = ipDe(req);
  await exigirCupoIp(ip, "login_fallido");

  const fallos = await db.query(
    "select count(*)::int as n from intentos_login where clave = $1 and not exito and creado_en > now() - interval '15 minutes'",
    [d.identificador],
  );
  if (fallos.rows[0].n >= MAX_FALLOS) {
    throw new ErrorApi(429, "DEMASIADOS_INTENTOS", "Demasiados intentos. Espera 15 minutos y vuelve a probar.");
  }

  const { rows } = await db.query(
    "select id, usuario, email, nombre, celular, rol, password_hash from usuarios where usuario = $1 or email = $1",
    [d.identificador],
  );
  const u = rows[0];
  // Si el usuario no existe se verifica igual contra un hash de relleno, para que
  // la respuesta tarde lo mismo y no revele qué cuentas existen.
  hashDeRelleno ??= cifrarPassword("relleno-sin-uso");
  const correcto = await verificarPassword(d.password, u?.password_hash ?? (await hashDeRelleno));

  await db.query("insert into intentos_login (clave, exito) values ($1, $2)", [d.identificador, Boolean(u && correcto)]);
  if (!u || !correcto) {
    await anotarIntentoIp(ip, "login_fallido");
    throw new ErrorApi(401, "CREDENCIALES_INVALIDAS", "Usuario o contraseña incorrectos.");
  }

  const cookie = await abrirSesion(u.id);
  const usuario: Record<string, unknown> = { ...u };
  delete usuario.password_hash;
  return { datos: { usuario }, cabeceras: { "set-cookie": cookie } };
});
