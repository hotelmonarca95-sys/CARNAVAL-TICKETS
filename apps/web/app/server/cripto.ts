// Cobros con criptomonedas a través de un procesador de pagos cripto.
//
// Se modeló sobre la API de NOWPayments (crear pago → dirección y monto exacto →
// aviso firmado con HMAC-SHA512 → consulta del estado), que es el esquema que usan
// casi todos los procesadores (CoinGate, BitPay, Plisio…). Cambiar de procesador
// es cambiar SOLO este archivo; el resto de la app no sabe con cuál trabaja.
//
// Variables de entorno (en Vercel, nunca en GitHub):
//   CRIPTO_URL          dirección de la API del procesador
//   CRIPTO_API_KEY      llave de la API
//   CRIPTO_IPN_SECRETO  secreto con el que el procesador firma sus avisos
//   CRIPTO_TASA_BS_USD  bolivianos por dólar que se usan para fijar el precio
//   CRIPTO_PERMITIR_HTTP solo pruebas locales
import { createHmac, timingSafeEqual } from "node:crypto";

export class ErrorCripto extends Error {}

// Monedas y redes que se aceptan. La red importa: USDT en TRON y USDT en Ethereum
// son direcciones distintas; si la persona manda por la red equivocada, el
// procesador no lo ve. Los códigos son los de NOWPayments: confirmarlos con el
// procesador que se contrate.
export const MEDIOS = {
  "USDT/TRON": { moneda: "USDT", red: "TRON", codigo: "usdttrc20", nombre: "USDT (red TRON)" },
  "USDT/ETHEREUM": { moneda: "USDT", red: "ETHEREUM", codigo: "usdterc20", nombre: "USDT (red Ethereum)" },
  "USDT/POLYGON": { moneda: "USDT", red: "POLYGON", codigo: "usdtmatic", nombre: "USDT (red Polygon)" },
  "USDC/ETHEREUM": { moneda: "USDC", red: "ETHEREUM", codigo: "usdc", nombre: "USDC (red Ethereum)" },
  "BTC/BITCOIN": { moneda: "BTC", red: "BITCOIN", codigo: "btc", nombre: "Bitcoin" },
  "BTC/LIGHTNING": { moneda: "BTC", red: "LIGHTNING", codigo: "btcln", nombre: "Bitcoin Lightning" },
} as const;
export type Medio = keyof typeof MEDIOS;
const porCodigo = new Map<string, (typeof MEDIOS)[Medio]>(Object.values(MEDIOS).map((m) => [m.codigo, m]));

function config() {
  const c = {
    url: (process.env.CRIPTO_URL ?? "").replace(/\/+$/, ""),
    llave: process.env.CRIPTO_API_KEY ?? "",
    secreto: process.env.CRIPTO_IPN_SECRETO ?? "",
    tasa: Number(process.env.CRIPTO_TASA_BS_USD ?? ""),
  };
  if (!c.url || !c.llave || c.secreto.length < 16 || !(c.tasa > 0)) {
    throw new ErrorCripto("Faltan o están mal las variables CRIPTO_*");
  }
  if (!c.url.startsWith("https://") && process.env.NODE_ENV === "production" && !process.env.CRIPTO_PERMITIR_HTTP) {
    throw new ErrorCripto("CRIPTO_URL debe usar https");
  }
  return c;
}

export function criptoConfigurado(): boolean {
  try {
    config();
    return true;
  } catch {
    return false;
  }
}
export const tasaBsUsd = () => config().tasa;

async function llamar(metodo: "GET" | "POST", ruta: string, cuerpo?: unknown): Promise<Record<string, unknown>> {
  const c = config();
  const inicio = Date.now();
  let r: Response;
  try {
    r = await fetch(c.url + ruta, {
      method: metodo,
      headers: { "content-type": "application/json", "x-api-key": c.llave },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
  } catch (e) {
    console.log(JSON.stringify({ nivel: "warn", cripto: true, ruta: ruta.split("/").slice(0, 3).join("/"), status: "sin_respuesta" }));
    throw new ErrorCripto(`El procesador cripto no respondió (${(e as Error).name})`);
  }
  console.log(JSON.stringify({
    nivel: r.ok ? "info" : "warn", cripto: true, metodo, ruta: ruta.split("/").slice(0, 3).join("/"), status: r.status, ms: Date.now() - inicio,
  }));
  const json = (await r.json().catch(() => null)) as Record<string, unknown> | null;
  if (!r.ok || !json) throw new ErrorCripto(`El procesador cripto respondió ${r.status}`);
  return json;
}

export type FacturaCripto = { id: string; direccion: string; monto: number; moneda: string; red: string };

// Crea el pago en el procesador: precio fijo en dólares, monto exacto en la cripto elegida.
export async function crearPagoCripto(p: { cobroId: string; usd: number; medio: Medio; descripcion: string }): Promise<FacturaCripto> {
  const m = MEDIOS[p.medio];
  const r = await llamar("POST", "/v1/payment", {
    price_amount: p.usd,
    price_currency: "usd",
    pay_currency: m.codigo,
    order_id: p.cobroId,
    order_description: p.descripcion.slice(0, 100),
    is_fixed_rate: true, // el monto en cripto queda fijo mientras dura el cobro
  });
  const id = r.payment_id == null ? "" : String(r.payment_id);
  if (!/^[A-Za-z0-9-]{1,40}$/.test(id) || typeof r.pay_address !== "string" || typeof r.pay_amount !== "number"
      || r.pay_currency !== m.codigo || Number(r.price_amount) !== p.usd || r.order_id !== p.cobroId) {
    throw new ErrorCripto("El procesador devolvió un pago que no coincide con lo pedido");
  }
  if (!/^[A-Za-z0-9:]{10,200}$/.test(r.pay_address)) throw new ErrorCripto("Dirección de pago inválida");
  return { id, direccion: r.pay_address, monto: r.pay_amount, moneda: m.moneda, red: m.red };
}

export type EstadoCripto = {
  estado: "esperando" | "confirmando" | "pagado" | "parcial" | "vencido" | "fallido";
  pagado: number;
  moneda: string | null;
  red: string | null;
  usd: number;
  referencia: string | null;
  cobroId: string;
};

const ESTADOS: Record<string, EstadoCripto["estado"]> = {
  waiting: "esperando",
  confirming: "confirmando",
  confirmed: "pagado",
  sending: "pagado",
  finished: "pagado",
  partially_paid: "parcial",
  expired: "vencido",
  failed: "fallido",
  refunded: "fallido",
};

// Lo único en lo que se confía: la respuesta del procesador a NUESTRA consulta.
export async function consultarPagoCripto(id: string): Promise<EstadoCripto> {
  if (!/^[A-Za-z0-9-]{1,40}$/.test(id)) throw new ErrorCripto("id de pago inválido");
  const r = await llamar("GET", `/v1/payment/${encodeURIComponent(id)}`);
  if (String(r.payment_id) !== id) throw new ErrorCripto("El procesador respondió por otro pago");
  const m = porCodigo.get(String(r.pay_currency ?? ""));
  return {
    estado: ESTADOS[String(r.payment_status)] ?? "esperando",
    pagado: typeof r.actually_paid === "number" ? r.actually_paid : Number(r.actually_paid ?? 0),
    moneda: m?.moneda ?? null,
    red: m?.red ?? null,
    usd: Number(r.price_amount),
    referencia: typeof r.payin_hash === "string" && r.payin_hash ? r.payin_hash : null,
    cobroId: String(r.order_id ?? ""),
  };
}

// Aviso del procesador: viene firmado. Se comprueba la firma (HMAC-SHA512 del
// JSON con las llaves ordenadas) y, aun así, solo se usa como señal para consultar.
function ordenar(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(ordenar);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, ordenar((v as Record<string, unknown>)[k])]));
  }
  return v;
}
export function firmaCripto(cuerpo: unknown, secreto = config().secreto): string {
  return createHmac("sha512", secreto).update(JSON.stringify(ordenar(cuerpo))).digest("hex");
}
export function firmaValida(cuerpo: unknown, firma: string | null): boolean {
  if (!firma || !/^[0-9a-f]{128}$/i.test(firma)) return false;
  const esperada = Buffer.from(firmaCripto(cuerpo), "hex");
  const recibida = Buffer.from(firma, "hex");
  return esperada.length === recibida.length && timingSafeEqual(esperada, recibida);
}
