import { api } from "@repo/auth";
import type { Reventa } from "../../../../../packages/types/reventa";
import type { Graderia } from "../../../../../packages/types/graderia";
import type { EventoId } from "../../../../../packages/types/evento";
import type { CobroQR } from "../compra/compra";

// El mercado de reventa vive en el servidor: él comprueba que la entrada sea
// de quien la publica, que el precio no supere el original, y al venderse
// pasa la entrada al comprador con un QR nuevo (el anterior deja de servir).

// Publicación del mercado. `mia` indica si la publicó el usuario de esta
// sesión; el servidor no revela quién es el vendedor.
export type ReventaPublicada = Reventa & { mia: boolean };

type ReventaServidor = {
  id: string;
  precio: number;
  precioOriginal: number;
  fecha: string;
  asientoNumero: string;
  asientoFila: string;
  zonaNombre: string;
  eventoId: EventoId;
  graderiaId: string;
  graderiaNombre: string;
  graderiaUbicacion: string | null;
  mia: boolean | null;
};

export async function listarReventasActivas(): Promise<ReventaPublicada[]> {
  const { reventas } = await api<{ reventas: ReventaServidor[] }>("GET", "/api/reventas");
  return reventas.map((r) => ({
    id: r.id,
    asientoId: "",
    vendedorId: "",
    precio: r.precio,
    estado: "activa",
    fecha: r.fecha,
    eventoId: r.eventoId,
    graderiaId: r.graderiaId,
    graderiaNombre: r.graderiaNombre,
    graderiaUbicacion: r.graderiaUbicacion ?? "Ruta oficial del Carnaval de Oruro",
    zonaNombre: r.zonaNombre,
    asientoFila: r.asientoFila,
    asientoNumero: r.asientoNumero,
    precioOriginal: r.precioOriginal,
    mia: r.mia === true,
  }));
}

// Publica una entrada propia. `entradaId` es el id de la entrada (Compra.id
// en "Mis asientos").
export async function registrarReventa(entradaId: string, precio: number): Promise<string> {
  const { id } = await api<{ id: string }>("POST", "/api/reventas", { entradaId, precio });
  return id;
}

export async function cancelarReventa(id: string): Promise<void> {
  await api("DELETE", `/api/reventas/${id}`);
}

// Aparta la publicación 10 minutos para esta persona y devuelve el QR del banco
// (o, en modo de prueba, `modo: "simulado"`).
export async function iniciarPagoReventa(id: string): Promise<CobroQR> {
  const { cobro } = await api<{ cobro: CobroQR }>("POST", `/api/reventas/${id}/cobro`);
  return cobro;
}

// SOLO PRUEBAS: compra con pago simulado (el servidor la rechaza con el banco conectado).
export async function comprarReventa(id: string): Promise<void> {
  await api("POST", `/api/reventas/${id}/comprar`);
}

// El plano que ve el cliente ya recibe del servidor qué asientos están en
// reventa; esta capa quedó solo para los paneles que aún usan datos locales.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function aplicarReventaActiva(graderia: Graderia, _eventoId?: EventoId): Graderia {
  return graderia;
}
