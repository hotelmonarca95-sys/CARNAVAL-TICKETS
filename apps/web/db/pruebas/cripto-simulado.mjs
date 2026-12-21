// Procesador de pagos cripto SIMULADO (imita la API de NOWPayments) para pruebas.
// Nunca mueve dinero ni toca una blockchain.
// Uso:  PUERTO=4566 AVISO_URL="http://localhost:3000/api/pagos/cripto/notificacion" node db/pruebas/cripto-simulado.mjs
// Credenciales falsas del simulador: llave "llave-simulador-cripto", secreto IPN "secreto-ipn-del-simulador-cripto".
// Rutas extra solo del simulador:
//   POST /simulador/pagar      {id, monto?, avisar?, confirmar?, moneda?}  la persona manda cripto
//   POST /simulador/confirmar  {id, avisar?}   la red confirma (pagado completo → finished; de menos → partially_paid)
//   POST /simulador/vencer     {id, avisar?}   el pago vence en el procesador
//   POST /simulador/tasa       {btc}           cambia el precio del bitcoin
//   POST /simulador/aviso      {cuerpo, firma?} manda un aviso a mano (para probar firmas)
//   GET  /simulador/estado
import { createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";

const PUERTO = Number(process.env.PUERTO ?? 4566);
const AVISO_URL = process.env.AVISO_URL ?? "";
const LLAVE = "llave-simulador-cripto";
const SECRETO = "secreto-ipn-del-simulador-cripto";
const tasas = { usdttrc20: 1, usdterc20: 1, usdtmatic: 1, usdc: 1, btc: 100000, btcln: 100000 };
const decimales = { usdttrc20: 6, usdterc20: 6, usdtmatic: 6, usdc: 6, btc: 8, btcln: 8 };
const pagos = new Map();
let secuencia = 5000000000;

const ordenar = (v) =>
  Array.isArray(v) ? v.map(ordenar)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, ordenar(v[k])])) : v;
const firmar = (cuerpo, secreto = SECRETO) => createHmac("sha512", secreto).update(JSON.stringify(ordenar(cuerpo))).digest("hex");

function direccion(moneda) {
  const r = randomBytes(20).toString("hex");
  if (moneda === "btc") return "bc1q" + r.slice(0, 38);
  if (moneda === "btcln") return "lnbc" + r + r;
  if (moneda === "usdttrc20") {
    // Las direcciones TRON tienen 34 caracteres en base58 y empiezan con T.
    const b58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    return "T" + [...randomBytes(33)].map((x) => b58[x % 58]).join("");
  }
  return "0x" + r;
}
const publico = (p) => ({ ...p });

async function avisar(p, extra = {}) {
  if (!AVISO_URL) return null;
  const cuerpo = { ...publico(p), ...extra };
  const r = await fetch(AVISO_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "x-nowpayments-sig": firmar(cuerpo) },
    body: JSON.stringify(cuerpo),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

const leer = (req) => new Promise((ok) => {
  let b = "";
  req.on("data", (d) => (b += d));
  req.on("end", () => { try { ok(b ? JSON.parse(b) : {}); } catch { ok({}); } });
});

createServer(async (req, res) => {
  const responder = (s, j) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(j)); };
  try {
    const ruta = new URL(req.url, "http://x").pathname;

    // ---- controles del simulador ----
    if (ruta === "/simulador/estado") return responder(200, { pagos: [...pagos.values()], tasas });
    if (ruta === "/simulador/tasa") { Object.assign(tasas, { btc: (await leer(req)).btc, btcln: tasas.btcln }); return responder(200, { tasas }); }
    if (ruta === "/simulador/aviso") {
      const { cuerpo, firma, secreto } = await leer(req);
      const r = await fetch(AVISO_URL, {
        method: "POST",
        headers: { "content-type": "application/json", ...(firma === null ? {} : { "x-nowpayments-sig": firma ?? firmar(cuerpo, secreto) }) },
        body: JSON.stringify(cuerpo),
      });
      return responder(200, { status: r.status, json: await r.json().catch(() => null) });
    }
    if (ruta.startsWith("/simulador/")) {
      const b = await leer(req);
      const p = pagos.get(String(b.id));
      if (!p) return responder(404, { error: "pago desconocido" });
      if (ruta === "/simulador/pagar") {
        if (["finished", "expired"].includes(p.payment_status)) return responder(409, { error: "el pago ya terminó" });
        p.actually_paid = Number((Number(p.actually_paid) + Number(b.monto ?? p.pay_amount)).toFixed(decimales[p.pay_currency]));
        if (b.moneda) p.pay_currency = b.moneda; // la persona pagó en otra moneda o red
        p.payin_hash = randomBytes(32).toString("hex");
        p.payment_status = "confirming";
      } else if (ruta === "/simulador/confirmar") {
        p.payment_status = p.actually_paid >= p.pay_amount ? "finished" : "partially_paid";
      } else if (ruta === "/simulador/vencer") {
        p.payment_status = "expired";
      }
      if (b.confirmar) p.payment_status = p.actually_paid >= p.pay_amount ? "finished" : "partially_paid";
      p.updated_at = new Date().toISOString();
      const respuestaAviso = b.avisar ? await avisar(p) : null;
      return responder(200, { ok: true, pago: p, respuestaAviso });
    }

    // ---- API ----
    if (req.headers["x-api-key"] !== LLAVE) return responder(403, { message: "Invalid api key" });
    if (req.method === "POST" && ruta === "/v1/payment") {
      const b = await leer(req);
      if (!(b.price_amount > 0) || b.price_currency !== "usd" || !(b.pay_currency in tasas) || !b.order_id) {
        return responder(400, { message: "datos inválidos" });
      }
      const id = String(secuencia++);
      const p = {
        payment_id: id, payment_status: "waiting", pay_address: direccion(b.pay_currency),
        price_amount: b.price_amount, price_currency: "usd", pay_currency: b.pay_currency,
        pay_amount: Number((b.price_amount / tasas[b.pay_currency]).toFixed(decimales[b.pay_currency])),
        actually_paid: 0, order_id: b.order_id, order_description: b.order_description, payin_hash: null,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      };
      pagos.set(id, p);
      return responder(201, publico(p));
    }
    const m = ruta.match(/^\/v1\/payment\/([A-Za-z0-9-]+)$/);
    if (req.method === "GET" && m) {
      const p = pagos.get(m[1]);
      return p ? responder(200, publico(p)) : responder(404, { message: "not found" });
    }
    responder(404, { message: "ruta no encontrada" });
  } catch (e) {
    responder(500, { message: String(e) });
  }
}).listen(PUERTO, () => console.log(`Procesador cripto simulado en http://localhost:${PUERTO}`));
