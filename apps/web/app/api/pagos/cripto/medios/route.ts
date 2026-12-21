import { criptoDisponible } from "../../../../server/cobros";
import { MEDIOS, tasaBsUsd } from "../../../../server/cripto";
import { ruta } from "../../../../server/http";

// Qué criptomonedas se aceptan y a qué tasa (para mostrarlo en la pantalla de pago).
export const GET = ruta({ sesion: "ninguna" }, async () => {
  if (!criptoDisponible()) return { datos: { disponible: false, medios: [] } };
  return {
    datos: {
      disponible: true,
      tasaBsUsd: tasaBsUsd(),
      medios: Object.entries(MEDIOS).map(([id, m]) => ({ id, moneda: m.moneda, red: m.red, nombre: m.nombre })),
    },
  };
});
