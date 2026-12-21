// Comprueba un "ID token" de Google (el que entrega el botón "Continuar con Google").
// Sin esta comprobación cualquiera podría fabricar un token con el correo de otra persona.
import { createPublicKey, createVerify } from "node:crypto";

export type ClaveJwk = { kid: string; kty: string; n: string; e: string; alg?: string };
export type IdentidadGoogle = { sub: string; email: string; nombre: string };

const EMISORES = ["accounts.google.com", "https://accounts.google.com"];
const URL_CLAVES = "https://www.googleapis.com/oauth2/v3/certs";

let cache: { claves: ClaveJwk[]; hasta: number } | null = null;

async function clavesDeGoogle(): Promise<ClaveJwk[]> {
  if (cache && cache.hasta > Date.now()) return cache.claves;
  const r = await fetch(URL_CLAVES, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error("No se pudieron leer las claves de Google");
  const claves = ((await r.json()) as { keys: ClaveJwk[] }).keys;
  cache = { claves, hasta: Date.now() + 60 * 60 * 1000 };
  return claves;
}

const deB64 = (s: string) => Buffer.from(s, "base64url");

// Devuelve la identidad si el token es auténtico, o null si no lo es. No lanza.
export function comprobarToken(token: string, claves: ClaveJwk[], clientId: string, ahoraMs = Date.now()): IdentidadGoogle | null {
  try {
    const partes = token.split(".");
    if (partes.length !== 3) return null;
    const [c, p, f] = partes as [string, string, string];
    const cabecera = JSON.parse(deB64(c).toString("utf8")) as { alg?: string; kid?: string };
    if (cabecera.alg !== "RS256") return null; // nunca "none" ni HS256
    const clave = claves.find((k) => k.kid === cabecera.kid && k.kty === "RSA");
    if (!clave) return null;
    const publica = createPublicKey({ key: { kty: "RSA", n: clave.n, e: clave.e }, format: "jwk" });
    if (!createVerify("RSA-SHA256").update(`${c}.${p}`).verify(publica, deB64(f))) return null;

    const d = JSON.parse(deB64(p).toString("utf8")) as Record<string, unknown>;
    const ahora = ahoraMs / 1000;
    if (typeof d.iss !== "string" || !EMISORES.includes(d.iss)) return null;
    if (d.aud !== clientId) return null;
    if (typeof d.exp !== "number" || d.exp < ahora - 30) return null;
    if (typeof d.iat === "number" && d.iat > ahora + 300) return null;
    if (d.email_verified !== true && d.email_verified !== "true") return null;
    if (typeof d.sub !== "string" || typeof d.email !== "string") return null;
    const email = d.email.toLowerCase();
    const nombre = typeof d.name === "string" && d.name.trim().length >= 2 ? d.name.trim().slice(0, 80) : email.split("@")[0]!;
    return { sub: d.sub, email, nombre: nombre.length >= 2 ? nombre : "Usuario" };
  } catch {
    return null;
  }
}

export async function identidadDeGoogle(token: string, clientId: string): Promise<IdentidadGoogle | null> {
  return comprobarToken(token, await clavesDeGoogle(), clientId);
}
