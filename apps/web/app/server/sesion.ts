// Contraseñas y sesiones. La cookie guarda un token al azar; la base, solo su huella.
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { pool } from "./db";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, o: object) => Promise<Buffer>;
const N = 16384, R = 8, P = 1, LARGO = 64;
export const COOKIE = "ct_sesion";
const DIAS_SESION = 7;

export type Usuario = {
  id: string;
  usuario: string;
  email: string;
  nombre: string;
  celular: string | null;
  rol: "cliente" | "duenioGrad" | "admin";
};

export async function cifrarPassword(password: string): Promise<string> {
  const sal = randomBytes(16);
  const h = await scrypt(password, sal, LARGO, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${sal.toString("base64")}$${h.toString("base64")}`;
}

export async function verificarPassword(password: string, guardado: string): Promise<boolean> {
  const [alg, n, r, p, sal, hash] = guardado.split("$");
  if (alg !== "scrypt" || !n || !r || !p || !sal || !hash) return false;
  const esperado = Buffer.from(hash, "base64");
  const h = await scrypt(password, Buffer.from(sal, "base64"), esperado.length, { N: +n, r: +r, p: +p });
  return h.length === esperado.length && timingSafeEqual(h, esperado);
}

const huella = (token: string) => createHash("sha256").update(token).digest();

function cabeceraCookie(valor: string, maxAge: number): string {
  const seguro = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${COOKIE}=${valor}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${seguro}`;
}

export async function abrirSesion(usuarioId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool().query(
    "insert into sesiones (token_hash, usuario_id, expira_en) values ($1, $2, now() + make_interval(days => $3))",
    [huella(token), usuarioId, DIAS_SESION],
  );
  return cabeceraCookie(token, DIAS_SESION * 86400);
}

function tokenDe(req: Request): string | null {
  const cab = req.headers.get("cookie") ?? "";
  for (const parte of cab.split(";")) {
    const [k, ...v] = parte.trim().split("=");
    if (k === COOKIE) return v.join("=") || null;
  }
  return null;
}

export async function cerrarSesion(req: Request): Promise<string> {
  const token = tokenDe(req);
  if (token) await pool().query("delete from sesiones where token_hash = $1", [huella(token)]);
  return cabeceraCookie("", 0);
}

export async function usuarioDe(req: Request): Promise<Usuario | null> {
  const token = tokenDe(req);
  if (!token || token.length > 100) return null;
  const { rows } = await pool().query<Usuario>(
    `select u.id, u.usuario, u.email, u.nombre, u.celular, u.rol
       from sesiones s join usuarios u on u.id = s.usuario_id
      where s.token_hash = $1 and s.expira_en > now()`,
    [huella(token)],
  );
  return rows[0] ?? null;
}
