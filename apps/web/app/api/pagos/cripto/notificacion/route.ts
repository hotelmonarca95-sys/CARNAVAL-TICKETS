import { z } from "zod";
import { avisoCripto } from "../../../../server/cobros";
import { ErrorCripto, firmaValida } from "../../../../server/cripto";
import { ruta } from "../../../../server/http";

// Aviso de pago del procesador cripto (IPN). Viene firmado con HMAC-SHA512 en la
// cabecera x-nowpayments-sig: sin firma válida se descarta. Aun con firma válida,
// no se usa lo que dice: solo se toma el id del pago y se le pregunta al
// procesador por su API si está pagado, cuánto, en qué moneda y por qué red.
const aviso = z.object({
  payment_id: z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^[A-Za-z0-9-]{1,40}$/)),
  order_id: z.string().uuid(),
}).passthrough();

export const POST = ruta({ sesion: "ninguna", origenLibre: true }, async ({ req, cuerpo }) => {
  if (!firmaValida(cuerpo, req.headers.get("x-nowpayments-sig"))) {
    return { datos: { ok: false, motivo: "firma" }, status: 401 };
  }
  const d = aviso.safeParse(cuerpo);
  if (!d.success) return { datos: { ok: false, motivo: "datos" }, status: 400 };
  try {
    const conocido = await avisoCripto(d.data.payment_id, d.data.order_id);
    return { datos: { ok: conocido }, status: conocido ? 200 : 404 };
  } catch (e) {
    if (e instanceof ErrorCripto) return { datos: { ok: false, motivo: "reintentar" }, status: 503 };
    throw e;
  }
});
