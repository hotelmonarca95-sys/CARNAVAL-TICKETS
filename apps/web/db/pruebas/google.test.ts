// Prueba del comprobador de tokens de Google con una clave propia (no llama a Google).
// Uso, desde apps/web:  bun run db/pruebas/google.test.ts
import { createSign, generateKeyPairSync } from "node:crypto";
import { comprobarToken, type ClaveJwk } from "../../app/server/google";

const par = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otro = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = par.publicKey.export({ format: "jwk" }) as { n: string; e: string };
const claves: ClaveJwk[] = [{ kid: "k1", kty: "RSA", n: jwk.n, e: jwk.e }];
const CLIENTE = "mi-app.apps.googleusercontent.com";
const ahora = Math.floor(Date.now() / 1000);
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

function token(datos: Record<string, unknown>, cabecera: Record<string, unknown> = { alg: "RS256", kid: "k1" }, llave = par.privateKey) {
  const cuerpo = `${b64(cabecera)}.${b64(datos)}`;
  return `${cuerpo}.${createSign("RSA-SHA256").update(cuerpo).sign(llave).toString("base64url")}`;
}
const bueno = { iss: "https://accounts.google.com", aud: CLIENTE, exp: ahora + 600, iat: ahora, sub: "123456789", email: "Ana@Gmail.com", email_verified: true, name: "Ana Pérez" };

let fallos = 0;
const ok = (c: boolean, n: string) => { if (!c) fallos++; console.log((c ? "OK    " : "FALLO ") + n); };

const r = comprobarToken(token(bueno), claves, CLIENTE);
ok(r?.email === "ana@gmail.com" && r.nombre === "Ana Pérez" && r.sub === "123456789", "token auténtico es aceptado");
ok(comprobarToken(token(bueno, undefined, otro.privateKey), claves, CLIENTE) === null, "firmado con otra clave: rechazado");
ok(comprobarToken(`${b64({ alg: "none", kid: "k1" })}.${b64(bueno)}.`, claves, CLIENTE) === null, "sin firma (alg none): rechazado");
const partes = token(bueno).split(".");
ok(comprobarToken(`${partes[0]}.${b64({ ...bueno, email: "admin@tickest.com" })}.${partes[2]}`, claves, CLIENTE) === null, "correo cambiado después de firmar: rechazado");
ok(comprobarToken(token({ ...bueno, aud: "otra-app" }), claves, CLIENTE) === null, "token emitido para otra aplicación: rechazado");
ok(comprobarToken(token({ ...bueno, iss: "https://evil.example" }), claves, CLIENTE) === null, "emisor que no es Google: rechazado");
ok(comprobarToken(token({ ...bueno, exp: ahora - 3600 }), claves, CLIENTE) === null, "token vencido: rechazado");
ok(comprobarToken(token({ ...bueno, email_verified: false }), claves, CLIENTE) === null, "correo sin verificar: rechazado");
ok(comprobarToken(token(bueno, { alg: "RS256", kid: "desconocida" }), claves, CLIENTE) === null, "clave desconocida: rechazado");
ok(comprobarToken("no-es-un-token", claves, CLIENTE) === null, "texto cualquiera: rechazado");
console.log(`\n${10 - fallos} de 10 pruebas pasaron`);
process.exit(fallos ? 1 : 0);
