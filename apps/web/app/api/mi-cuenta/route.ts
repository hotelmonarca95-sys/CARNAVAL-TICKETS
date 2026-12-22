import { pool, tx } from "../../server/db";
import { ErrorApi } from "../../server/errores";
import { miCuenta } from "../../server/esquemas";
import { ruta, validar } from "../../server/http";
import { anotarIntentoIp, exigirCupoIp, ipDe } from "../../server/ip";
import { verificarPassword } from "../../server/sesion";

// Cuenta bancaria donde la persona recibe sus pagos (dueños de gradería y
// vendedores de reventa). Nunca se devuelve el número completo.
export const GET = ruta({}, async ({ usuario }) => {
  const { rows } = await pool().query(
    `select banco_nombre as banco, banco_titular as titular, right(cuenta_banco, 4) as "terminaEn",
            cuenta_verificada(id) as verificada, cuenta_cambiada_en as "cambiadaEn"
       from usuarios where id = $1`,
    [usuario!.id],
  );
  return { datos: { cuenta: rows[0]?.terminaEn ? rows[0] : null } };
});

// Cambiarla pide la contraseña (si la cuenta tiene una) y la deja SIN
// verificar hasta que un administrador la confirme por llamada.
export const PUT = ruta({}, async ({ req, usuario, cuerpo }) => {
  const d = validar(miCuenta, cuerpo);
  const ip = ipDe(req);
  await exigirCupoIp(ip, "login_fallido");
  const { rows } = await pool().query("select password_hash from usuarios where id = $1", [usuario!.id]);
  const hash = rows[0]?.password_hash as string;
  if (hash !== "!" && !(d.password && (await verificarPassword(d.password, hash)))) {
    await anotarIntentoIp(ip, "login_fallido");
    throw new ErrorApi(401, "CREDENCIALES_INVALIDAS", "La contraseña no es correcta.");
  }
  await tx(usuario!.id, (c) => c.query("select guardar_mi_cuenta($1, $2, $3)", [d.banco, d.titular, d.numero]));
  return { datos: { ok: true, verificada: false } };
});
