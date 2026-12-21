import { api, ApiError } from "@repo/auth";
import type { Compra } from "../../../../../packages/types/compra";
import type { EventoId } from "../../../../../packages/types/evento";

// Las compras viven en el servidor. Este archivo solo traduce entre lo que
// devuelve /api y la forma `Compra` que ya usan las pantallas.

// Una entrada del usuario tal como la muestra "Mis asientos": además de los
// datos de siempre trae si está publicada en reventa y si ya se usó.
export type CompraDeEntrada = Compra & {
  enReventa: boolean;
  reventaId: string | null;
  usadaEn: string | null;
};

type OrdenServidor = {
  id: string;
  estado: string;
  total: number;
  venceEn: string;
  graderiaId: string;
  eventoId: EventoId;
  asientos: { numero: string; zona: string; precio: number }[];
};

type EntradaServidor = {
  id: string;
  precio: number;
  enReventa: boolean;
  reventaId: string | null;
  usadaEn: string | null;
  deReventa: boolean;
  fecha: string;
  numero: string;
  fila: string;
  zona: string;
  zonaId: string;
  eventoId: EventoId;
  graderiaId: string;
  graderiaNombre: string;
  graderiaUbicacion: string | null;
  codigoQR: string;
};

// Si el celular reintenta la misma compra (doble toque, mala señal), el
// servidor reconoce esta clave y devuelve la misma orden en vez de crear otra.
function claveDeIntento(huella: string): string {
  const KEY = "tickest_clave_compra";
  try {
    const guardada = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as { huella: string; clave: string } | null;
    if (guardada?.huella === huella) return guardada.clave;
    const clave = crypto.randomUUID();
    sessionStorage.setItem(KEY, JSON.stringify({ huella, clave }));
    return clave;
  } catch {
    return crypto.randomUUID();
  }
}

function olvidarClaveDeIntento(): void {
  try {
    sessionStorage.removeItem("tickest_clave_compra");
  } catch {
    // sin almacenamiento
  }
}

// Aparta los asientos por 10 minutos y devuelve la compra "pendiente". El
// precio y el total son los del servidor, no los que tenía la página.
export async function registrarCompra(
  data: Omit<Compra, "id" | "fecha" | "estado" | "codigoQR">,
): Promise<Compra> {
  const numeros = data.asientos.map((a) => a.numero);
  const cuerpo = {
    graderiaId: data.graderiaId,
    eventoId: data.eventoId,
    asientos: numeros,
    clave: claveDeIntento(`${data.graderiaId}|${data.eventoId}|${[...numeros].sort().join(",")}`),
  };

  let orden: OrdenServidor;
  try {
    ({ orden } = await api<{ orden: OrdenServidor }>("POST", "/api/ordenes", cuerpo));
  } catch (e) {
    if (!(e instanceof ApiError) || e.codigo !== "YA_TIENE_ORDEN_PENDIENTE") throw e;
    // Quedó una compra anterior sin pagar (la persona volvió a elegir
    // asientos): se suelta esa y se aparta la nueva selección.
    const anterior = await api<{ orden: { id: string } | null }>("GET", "/api/ordenes");
    if (anterior.orden) await api("DELETE", `/api/ordenes/${anterior.orden.id}`);
    ({ orden } = await api<{ orden: OrdenServidor }>("POST", "/api/ordenes", cuerpo));
  }

  const porNumero = new Map(orden.asientos.map((a) => [a.numero, a]));
  return {
    ...data,
    id: orden.id,
    asientos: data.asientos.map((a) => ({ ...a, precio: porNumero.get(a.numero)?.precio ?? a.precio })),
    total: orden.total,
    fecha: new Date().toISOString(),
    estado: "pendiente",
    codigoQR: orden.id,
  };
}

// Suelta los asientos de una compra que no se va a pagar.
export async function cancelarCompra(id: string): Promise<void> {
  await api("DELETE", `/api/ordenes/${id}`);
  olvidarClaveDeIntento();
}

// Cobro con QR de una compra apartada. Con el banco conectado (`modo: "baneco"`)
// trae la imagen del QR que hay que pagar; en modo de prueba (`"simulado"`) no
// hay QR real y la pantalla ofrece el botón de pago simulado.
export type CobroQR = {
  cobroId: string;
  modo: "baneco" | "simulado";
  monto: number;
  venceEn: string;
  qrImagen: string | null;
};

export type EstadoCobro = "creado" | "pagado" | "vencido" | "anulado" | "reembolsar";

export async function iniciarPago(compraId: string): Promise<CobroQR> {
  const { cobro } = await api<{ cobro: CobroQR }>("POST", `/api/ordenes/${compraId}/cobro`);
  return cobro;
}

// El servidor le pregunta al banco si el QR ya se pagó (como mucho cada 4 s).
export async function estadoPago(cobroId: string): Promise<EstadoCobro> {
  const { cobro } = await api<{ cobro: { estado: EstadoCobro } }>("GET", `/api/cobros/${cobroId}`);
  return cobro.estado;
}

// Con el pago ya confirmado por el servidor, completa la compra con el QR de
// entrada que firmó el servidor.
export async function completarCompra(compra: Compra): Promise<Compra> {
  olvidarClaveDeIntento();
  const mias = await getMisCompras();
  const numeros = new Set(compra.asientos.map((a) => a.numero));
  const emitidas = mias.filter(
    (c) => c.graderiaId === compra.graderiaId && c.eventoId === compra.eventoId && numeros.has(c.asientos[0]?.numero ?? ""),
  );
  return { ...compra, estado: "confirmada", codigoQR: emitidas[0]?.codigoQR ?? compra.codigoQR };
}

// SOLO PRUEBAS: pago simulado. El servidor lo rechaza si el banco está conectado
// o si los pagos simulados están apagados.
export async function confirmarCompra(compra: Compra): Promise<Compra> {
  await api("POST", `/api/ordenes/${compra.id}/pagar`);
  return completarCompra(compra);
}

// Entradas del usuario que tiene la sesión abierta (el servidor decide quién
// es; no se le pasa ningún id). Cada entrada es una `Compra` de un asiento.
export async function getMisCompras(): Promise<CompraDeEntrada[]> {
  const { entradas } = await api<{ entradas: EntradaServidor[] }>("GET", "/api/entradas");
  return entradas.map((e) => ({
    id: e.id,
    userId: "",
    graderiaId: e.graderiaId,
    graderiaNombre: e.graderiaNombre,
    eventoId: e.eventoId,
    asientos: [{ id: e.id, fila: e.fila, numero: e.numero, precio: e.precio, zonaId: e.zonaId, zonaNombre: e.zona }],
    total: e.precio,
    estado: "confirmada",
    codigoQR: e.codigoQR,
    fecha: e.fecha,
    origen: e.deReventa ? "reventa" : "compra",
    enReventa: e.enReventa,
    reventaId: e.reventaId,
    usadaEn: e.usadaEn,
  }));
}

// Ventas de una gradería para los paneles del dueño y los reportes. Esos
// paneles todavía no leen del servidor, así que por ahora no hay ventas que
// mostrar ahí (antes eran datos de prueba guardados en el navegador).
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function getComprasByGraderia(_graderiaId: string, _eventoId?: EventoId): Compra[] {
  return [];
}
