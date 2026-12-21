// Conexión con Banco Económico, servicio "QR Connect" (documento v1.4.0).
// Solo se usa desde el servidor. Ningún dato de aquí llega al navegador salvo la
// imagen del QR.
//
// Variables de entorno (en Vercel, nunca en GitHub):
//   BANECO_URL           https://apimktdesa.baneco.com.bo/ApiGateway  (pruebas) / la de producción
//   BANECO_USUARIO       usuario asignado por el banco
//   BANECO_PASSWORD      contraseña asignada por el banco (se envía cifrada)
//   BANECO_LLAVE_AES     llave de encriptación de 32 caracteres
//   BANECO_CUENTA        cuenta donde se abonan los cobros
//   BANECO_SUCURSAL      (opcional) código de sucursal, máximo 5 caracteres
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export type PagoBanco = {
  qrId: string;
  transactionId: string;
  amount: number;
  currency: string;
  senderName: string;
  senderBankCode: string;
};
export type EstadoQR = { estado: "pendiente" | "pagado" | "anulado"; pagos: PagoBanco[] };

export class ErrorBanco extends Error {}

function config() {
  const c = {
    url: (process.env.BANECO_URL ?? "").replace(/\/+$/, ""),
    usuario: process.env.BANECO_USUARIO ?? "",
    password: process.env.BANECO_PASSWORD ?? "",
    llave: process.env.BANECO_LLAVE_AES ?? "",
    cuenta: process.env.BANECO_CUENTA ?? "",
    sucursal: process.env.BANECO_SUCURSAL ?? "",
  };
  if (!c.url || !c.usuario || !c.password || !c.cuenta || Buffer.byteLength(c.llave) !== 32) {
    throw new ErrorBanco("Faltan o están mal las variables BANECO_*");
  }
  if (!c.url.startsWith("https://") && process.env.NODE_ENV === "production" && !process.env.BANECO_PERMITIR_HTTP) {
    throw new ErrorBanco("BANECO_URL debe usar https");
  }
  return c;
}

export function banecoConfigurado(): boolean {
  try {
    config();
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Cifrado. El banco usa AES-256-CBC con la llave tal cual (32 caracteres), un
// vector aleatorio de 16 bytes delante y el resultado en base64. Lo comprobamos
// con el ejemplo del documento: "1234" ↔ "KJAzqjmwjxIOqVo5J3IH0/7fGmNdzuyszrlqexVSeos=".
// El banco ofrece una API para cifrar, pero recibe la llave en la dirección
// (queda en registros y proxies); por eso ciframos aquí.
// ---------------------------------------------------------------------------
export function cifrar(texto: string, llave: string): string {
  const iv = randomBytes(16);
  const c = createCipheriv("aes-256-cbc", Buffer.from(llave, "utf8"), iv);
  return Buffer.concat([iv, c.update(texto, "utf8"), c.final()]).toString("base64");
}

export function descifrar(b64: string, llave: string): string {
  const datos = Buffer.from(b64, "base64");
  const d = createDecipheriv("aes-256-cbc", Buffer.from(llave, "utf8"), datos.subarray(0, 16));
  return Buffer.concat([d.update(datos.subarray(16)), d.final()]).toString("utf8");
}

// ---------------------------------------------------------------------------
// Llamadas
// ---------------------------------------------------------------------------
type RespuestaBanco = { responseCode?: number; message?: string } & Record<string, unknown>;

async function llamar(metodo: "GET" | "POST" | "DELETE", ruta: string, cuerpo?: unknown, token?: string): Promise<RespuestaBanco> {
  const { url } = config();
  const inicio = Date.now();
  let r: Response;
  try {
    r = await fetch(url + ruta, {
      method: metodo,
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
  } catch (e) {
    registrar(metodo, ruta, "sin_respuesta", Date.now() - inicio);
    throw new ErrorBanco(`El banco no respondió (${(e as Error).name})`);
  }
  registrar(metodo, ruta, r.status, Date.now() - inicio);
  if (r.status === 401) throw new TokenVencido();
  const texto = await r.text().catch(() => "");
  let json: RespuestaBanco | null = null;
  try {
    json = JSON.parse(texto) as RespuestaBanco;
  } catch {
    json = null;
  }
  if (!r.ok || !json) {
    // Para saber POR QUÉ falló (firewall del banco, datos mal, etc.) guardamos el
    // comienzo de la respuesta, tapando números largos y textos tipo token.
    const pista = texto
      .slice(0, 300)
      .replace(/[A-Za-z0-9+/=_-]{24,}/g, "[oculto]")
      .replace(/\d{6,}/g, "[num]")
      .replace(/\s+/g, " ");
    console.log(JSON.stringify({
      nivel: "warn", banco: "baneco", ruta: ruta.split("/").slice(0, 4).join("/"), status: r.status,
      tipo: r.headers.get("content-type"), servidor: r.headers.get("server"), pista,
    }));
    throw new ErrorBanco(`El banco respondió ${r.status}`);
  }
  return json;
}

function registrar(metodo: string, ruta: string, status: number | string, ms: number) {
  // Sin tokens, cuentas ni montos en los registros. Solo la ruta base.
  const base = ruta.replace(/\/[0-9]{6,}$/, "/:id").replace(/\/[0-9]{8}$/, "/:fecha");
  console.log(JSON.stringify({ nivel: status === 200 ? "info" : "warn", banco: "baneco", metodo, ruta: base, status, ms }));
}

class TokenVencido extends ErrorBanco {}

// Token del banco, guardado en memoria de este servidor hasta poco antes de vencer.
let token: { valor: string; hasta: number } | null = null;
let pidiendo: Promise<string> | null = null;

async function obtenerToken(forzar = false): Promise<string> {
  if (!forzar && token && token.hasta > Date.now()) return token.valor;
  if (pidiendo) return pidiendo;
  pidiendo = (async () => {
    const c = config();
    const r = await llamar("POST", "/api/authentication/authenticate", {
      userName: c.usuario,
      password: cifrar(c.password, c.llave),
    });
    if (r.responseCode !== 0 || typeof r.token !== "string") {
      throw new ErrorBanco(`El banco rechazó las credenciales (código ${r.responseCode ?? "?"})`);
    }
    token = { valor: r.token, hasta: venceDelToken(r.token) };
    return r.token;
  })();
  try {
    return await pidiendo;
  } finally {
    pidiendo = null;
  }
}

// Si el token es un JWT se usa su vencimiento (menos 60 s); si no, 10 minutos.
function venceDelToken(t: string): number {
  try {
    const exp = JSON.parse(Buffer.from(t.split(".")[1] ?? "", "base64url").toString()).exp;
    if (typeof exp === "number") return Math.min(exp * 1000 - 60_000, Date.now() + 60 * 60_000);
  } catch {
    // no es JWT
  }
  return Date.now() + 10 * 60_000;
}

async function conToken(metodo: "GET" | "POST" | "DELETE", ruta: string, cuerpo?: unknown): Promise<RespuestaBanco> {
  try {
    return await llamar(metodo, ruta, cuerpo, await obtenerToken());
  } catch (e) {
    if (!(e instanceof TokenVencido)) throw e;
    return llamar(metodo, ruta, cuerpo, await obtenerToken(true));
  }
}

// Fecha de hoy en Bolivia (UTC-4), formato yyyy-MM-dd.
function fechaBolivia(d: Date): string {
  return new Date(d.getTime() - 4 * 3600_000).toISOString().slice(0, 10);
}

// 7.2 Generar QR de un solo uso, por el importe exacto.
export async function generarQR(p: { transaccion: string; monto: number; descripcion: string; vence: Date }) {
  const c = config();
  const r = await conToken("POST", "/api/qrsimple/generateQR", {
    transactionId: p.transaccion,
    accountCredit: cifrar(c.cuenta, c.llave),
    currency: "BOB",
    amount: Math.round(p.monto * 100) / 100,
    description: p.descripcion.slice(0, 60),
    dueDate: fechaBolivia(p.vence),
    singleUse: true,
    modifyAmount: false,
    ...(c.sucursal ? { branchCode: c.sucursal.slice(0, 5) } : {}),
  });
  if (r.responseCode !== 0 || typeof r.qrId !== "string" || typeof r.qrImage !== "string") {
    throw new ErrorBanco(`El banco no generó el QR (código ${r.responseCode ?? "?"})`);
  }
  if (!/^[A-Za-z0-9+/=]+$/.test(r.qrImage) || r.qrImage.length > 190_000) {
    throw new ErrorBanco("El banco devolvió una imagen de QR inválida");
  }
  return { qrId: r.qrId, imagen: r.qrImage };
}

function aPago(p: Record<string, unknown>): PagoBanco | null {
  if (typeof p.qrId !== "string" || p.transactionId == null || typeof p.amount !== "number") return null;
  return {
    qrId: p.qrId,
    transactionId: String(p.transactionId),
    amount: p.amount,
    currency: String(p.currency ?? ""),
    senderName: String(p.senderName ?? ""),
    senderBankCode: String(p.senderBankCode ?? ""),
  };
}

// 7.4 Estado de un QR (v2). El documento escribe el campo de dos formas.
export async function consultarQR(qrId: string): Promise<EstadoQR> {
  if (!/^[A-Za-z0-9-]{1,40}$/.test(qrId)) throw new ErrorBanco("qrId inválido");
  const r = await conToken("GET", `/api/qrsimple/v2/statusQR/${encodeURIComponent(qrId)}`);
  if (r.responseCode !== 0) throw new ErrorBanco(`El banco no pudo consultar el QR (código ${r.responseCode ?? "?"})`);
  const codigo = (r.statusQRCode ?? r.statusQrCode) as number | undefined;
  const lista = Array.isArray(r.payment) ? r.payment : r.payment ? [r.payment] : [];
  const pagos = (lista as Record<string, unknown>[]).map(aPago).filter((p): p is PagoBanco => p !== null && p.qrId === qrId);
  if (codigo === 1) return { estado: "pagado", pagos };
  if (codigo === 9) return { estado: "anulado", pagos: [] };
  return { estado: "pendiente", pagos: [] };
}

// 7.3 Anular un QR que ya no se debe poder pagar.
export async function anularQR(qrId: string): Promise<void> {
  const r = await conToken("DELETE", "/api/qrsimple/cancelQR", { qrId });
  if (r.responseCode !== 0) throw new ErrorBanco(`El banco no anuló el QR (código ${r.responseCode ?? "?"})`);
}

// 7.6 Pagos recibidos en un día (para conciliar). Fecha en formato yyyyMMdd.
export async function pagosDelDia(fecha: Date): Promise<PagoBanco[]> {
  const dia = fechaBolivia(fecha).replaceAll("-", "");
  const r = await conToken("GET", `/api/qrsimple/v2/paidQR/${dia}`);
  if (r.responseCode !== 0) throw new ErrorBanco(`El banco no devolvió los pagos (código ${r.responseCode ?? "?"})`);
  const lista = Array.isArray(r.paymentList) ? (r.paymentList as Record<string, unknown>[]) : [];
  return lista.map(aPago).filter((p): p is PagoBanco => p !== null);
}
