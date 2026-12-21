import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { ErrorBanco } from "../../../../server/baneco";
import { avisoDePago } from "../../../../server/cobros";
import { ruta } from "../../../../server/http";

// Aviso de pago de Banco Económico (7.5 "notifyPaymentQR").
// El aviso no viene firmado, así que NO se usa lo que dice: solo se toma el
// qrId y se le pregunta al banco por su propia API si ese QR está pagado y por
// cuánto. Un aviso falso, a lo sumo, provoca una consulta.
// Si se configura BANECO_AVISO_CLAVE, la dirección registrada en el banco debe
// llevar ?clave=<ese valor> y los avisos sin ella se descartan.
const aviso = z.object({
  payment: z.object({ qrId: z.string().regex(/^[A-Za-z0-9-]{1,40}$/) }).passthrough(),
}).passthrough();

const respuesta = (responseCode: number, message: string) => ({ datos: { responseCode, message } });

function claveValida(req: Request): boolean {
  const esperada = process.env.BANECO_AVISO_CLAVE;
  if (!esperada) return true;
  const recibida = Buffer.from(new URL(req.url).searchParams.get("clave") ?? "");
  const e = Buffer.from(esperada);
  return recibida.length === e.length && timingSafeEqual(recibida, e);
}

export const POST = ruta({ sesion: "ninguna", origenLibre: true }, async ({ req, cuerpo }) => {
  if (!claveValida(req)) return { ...respuesta(1, "No autorizado"), status: 401 };
  const d = aviso.safeParse(cuerpo);
  if (!d.success) return { ...respuesta(1, "Datos inválidos"), status: 400 };
  try {
    const conocido = await avisoDePago(d.data.payment.qrId);
    return conocido ? respuesta(0, "") : respuesta(1, "QR desconocido");
  } catch (e) {
    if (e instanceof ErrorBanco) return { ...respuesta(1, "Reintentar"), status: 503 };
    throw e;
  }
});
