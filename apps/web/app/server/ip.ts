// Dirección IP de quien llama y límite de intentos por IP.
// En Vercel, x-real-ip y x-forwarded-for los pone la propia plataforma (no el
// navegador), así que no se pueden falsificar desde afuera.
import { pool } from "./db";
import { ErrorApi } from "./errores";

export function ipDe(req: Request): string {
  const real = req.headers.get("x-real-ip")?.trim();
  if (real) return real.slice(0, 64);
  const reenviada = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (reenviada || "desconocida").slice(0, 64);
}

type Accion = "registro" | "login_fallido";

const LIMITES: Record<Accion, { max: number; ventana: string; mensaje: string }> = {
  // Una familia o una oficina pueden compartir IP: los límites son holgados para
  // personas y cortos para un programa que crea cuentas o prueba contraseñas.
  registro: { max: 15, ventana: "1 hour", mensaje: "Se crearon demasiadas cuentas desde esta conexión. Intenta en una hora." },
  login_fallido: { max: 40, ventana: "15 minutes", mensaje: "Demasiados intentos desde esta conexión. Espera 15 minutos." },
};

// Sin cabeceras de la plataforma (servidor propio sin proxy, pruebas locales) no
// hay forma confiable de saber la IP: no se limita por IP, solo por cuenta.
// En Vercel las cabeceras siempre vienen.
// Lo mismo para la propia máquina (127.0.0.1 / ::1): en Vercel una persona nunca
// llega con esa dirección; solo pasa en pruebas locales.
const sinIp = (ip: string) => ip === "desconocida" || /^(127\.|::1$|::ffff:127\.)/.test(ip);

export async function exigirCupoIp(ip: string, accion: Accion): Promise<void> {
  if (sinIp(ip)) return;
  const l = LIMITES[accion];
  const { rows } = await pool().query("select permitir_ip($1, $2, $3, $4::interval) as ok", [ip, accion, l.max, l.ventana]);
  if (!rows[0].ok) throw new ErrorApi(429, "DEMASIADOS_INTENTOS", l.mensaje);
}

export async function anotarIntentoIp(ip: string, accion: Accion): Promise<void> {
  if (sinIp(ip)) return;
  await pool().query("insert into intentos_ip (ip, accion) values ($1, $2)", [ip, accion]);
}
