// Banco Económico SIMULADO, para probar los pagos con QR sin el banco real.
// Imita las rutas del documento "Especificaciones Técnicas QR Connect v1.4.0".
// Uso:  PUERTO=4555 AVISO_URL="http://localhost:3000/api/pagos/baneco/notificacion?clave=..." node db/pruebas/banco-simulado.mjs
// Credenciales del simulador (inventadas, NO son las del banco):
//   BANECO_USUARIO=simulador  BANECO_PASSWORD=clave-del-simulador
//   BANECO_LLAVE_AES=SimuladorLlave32CaracteresExacto  BANECO_CUENTA=1000000001
// Rutas extra solo del simulador: POST /simulador/pagar, /simulador/fallar, /simulador/vencer-tokens, GET /simulador/estado
import { createDecipheriv, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import QRCode from "qrcode";

const USUARIO = "simulador", PASSWORD = "clave-del-simulador", LLAVE = "SimuladorLlave32CaracteresExacto", CUENTA = "1000000001";
const PUERTO = Number(process.env.PUERTO ?? 4555);
const AVISO_URL = process.env.AVISO_URL ?? "";

const tokens = new Set();
const qrs = new Map(); // qrId -> { qrId, transactionId, amount, currency, description, branchCode, estado: 0|1|9, pago }
let fallasPendientes = 0;
let secuencia = 1;
const llamadas = [];

function descifrar(b64) {
  const d = Buffer.from(b64, "base64");
  const x = createDecipheriv("aes-256-cbc", Buffer.from(LLAVE), d.subarray(0, 16));
  return Buffer.concat([x.update(d.subarray(16)), x.final()]).toString("utf8");
}
const ok = (extra = {}) => ({ responseCode: 0, message: "", ...extra });
const error = (codigo, mensaje) => ({ responseCode: codigo, message: mensaje });

async function leer(req) {
  let t = "";
  for await (const c of req) t += c;
  return t ? JSON.parse(t) : {};
}

const servidor = createServer(async (req, res) => {
  const responder = (status, json) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(json));
  };
  try {
    const url = new URL(req.url, "http://x");
    const ruta = url.pathname.replace(/^\/ApiGateway/, "");
    llamadas.push(`${req.method} ${ruta.replace(/\/[0-9]+$/, "/:id")}`);

    // ---- controles del simulador ----
    if (ruta === "/simulador/estado") return responder(200, { qrs: [...qrs.values()], tokens: tokens.size, llamadas });
    if (ruta === "/simulador/fallar") { fallasPendientes = (await leer(req)).veces ?? 1; return responder(200, { ok: true }); }
    if (ruta === "/simulador/vencer-tokens") { tokens.clear(); return responder(200, { ok: true }); }
    if (ruta === "/simulador/pagar") {
      const { qrId, monto, avisar = false, aviso = null } = await leer(req);
      const qr = qrs.get(qrId);
      if (!qr) return responder(404, { error: "QR desconocido" });
      if (qr.estado !== 0) return responder(409, { error: qr.estado === 9 ? "QR anulado: el banco rechaza el pago" : "QR ya pagado" });
      const ahora = new Date(Date.now() - 4 * 3600_000).toISOString();
      qr.estado = 1;
      qr.pago = {
        qrId, transactionId: String(500000000 + secuencia++), paymentDate: ahora.slice(0, 10) + "T00:00:00",
        paymentTime: ahora.slice(11, 19), currency: qr.currency, amount: monto ?? qr.amount, senderBankCode: "1016",
        senderName: "PEDRO PEREZ", senderDocumentId: "0", senderAccount: "******1913", description: qr.description,
        branchCode: qr.branchCode ?? "",
      };
      let respuestaAviso = null;
      if (avisar && AVISO_URL) {
        const r = await fetch(AVISO_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(aviso ?? { payment: qr.pago }) });
        respuestaAviso = { status: r.status, json: await r.json().catch(() => null) };
      }
      return responder(200, { ok: true, pago: qr.pago, respuestaAviso });
    }

    if (fallasPendientes > 0) { fallasPendientes--; res.destroy(); return; }

    // ---- 6.1 autenticación ----
    if (req.method === "POST" && ruta === "/api/authentication/authenticate") {
      const { userName, password } = await leer(req);
      let clave = "";
      try { clave = descifrar(password ?? ""); } catch {}
      if (userName !== USUARIO || clave !== PASSWORD) return responder(200, { ...error(1, "Credenciales inválidas"), token: "" });
      const t = randomBytes(24).toString("base64url");
      tokens.add(t);
      return responder(200, ok({ token: t }));
    }

    const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    if (!tokens.has(token)) return responder(401, { message: "Unauthorized" });

    // ---- 7.2 generar QR ----
    if (req.method === "POST" && ruta === "/api/qrsimple/generateQR") {
      const b = await leer(req);
      let cuenta = "";
      try { cuenta = descifrar(b.accountCredit ?? ""); } catch {}
      if (cuenta !== CUENTA) return responder(200, error(2, "Cuenta inválida"));
      if (!b.transactionId || typeof b.amount !== "number" || b.amount <= 0 || b.currency !== "BOB" || !/^\d{4}-\d{2}-\d{2}$/.test(b.dueDate ?? "")) {
        return responder(200, error(3, "Datos inválidos"));
      }
      if (b.singleUse !== true || b.modifyAmount !== false) return responder(200, error(4, "Se esperaba QR de un solo uso y monto fijo"));
      const qrId = "2612" + String(Date.now()).slice(-8) + String(secuencia++).padStart(8, "0");
      const png = await QRCode.toBuffer(`BANECO-SIM|${qrId}|${b.amount}`, { width: 300 });
      qrs.set(qrId, { qrId, transactionId: b.transactionId, amount: b.amount, currency: b.currency, description: b.description, branchCode: b.branchCode, dueDate: b.dueDate, estado: 0, pago: null });
      return responder(200, ok({ qrId, qrImage: png.toString("base64") }));
    }

    // ---- 7.4 estado ----
    const est = ruta.match(/^\/api\/qrsimple\/v2\/statusQR\/(.+)$/);
    if (req.method === "GET" && est) {
      const qr = qrs.get(decodeURIComponent(est[1]));
      if (!qr) return responder(200, error(5, "QR no encontrado"));
      return responder(200, ok({ statusQrCode: qr.estado, payment: qr.pago ? [qr.pago] : [] }));
    }

    // ---- 7.3 anular ----
    if (req.method === "DELETE" && ruta === "/api/qrsimple/cancelQR") {
      const { qrId } = await leer(req);
      const qr = qrs.get(qrId);
      if (!qr) return responder(200, error(5, "QR no encontrado"));
      if (qr.estado === 1) return responder(200, error(6, "QR pagado, no se puede anular"));
      qr.estado = 9;
      return responder(200, ok());
    }

    // ---- 7.6 pagados del día ----
    const dia = ruta.match(/^\/api\/qrsimple\/v2\/paidQR\/(\d{8})$/);
    if (req.method === "GET" && dia) {
      return responder(200, ok({ paymentList: [...qrs.values()].filter((q) => q.pago).map((q) => q.pago) }));
    }

    responder(404, { message: "Ruta no encontrada" });
  } catch (e) {
    responder(500, { message: String(e) });
  }
});
servidor.listen(PUERTO, () => console.log(`Banco simulado en http://localhost:${PUERTO}`));
