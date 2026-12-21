import { ruta } from "../../../server/http";

// Quién soy según el servidor. La app debe confiar en esto y no en localStorage.
export const GET = ruta({ sesion: "opcional" }, async ({ usuario }) => ({ datos: { usuario } }));
