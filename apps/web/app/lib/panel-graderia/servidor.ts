import { api } from "@repo/auth";
import type { EventoId } from "../../../../../packages/types/evento";

// Lo que el dueño configura en sus graderías vive en el SERVIDOR (antes vivía
// solo en su navegador y no llegaba a los compradores). Este módulo guarda una
// copia en memoria para que las pantallas del panel lean al instante, y manda
// cada cambio al servidor. Si el servidor lo rechaza (otra persona compró el
// asiento, no es su gradería, etc.) se vuelve a traer lo que dice el servidor
// y se avisa con el evento "tickest:panel-error".

export type EventoServidor = {
  zonas: { id: string; nombre: string; color: string; precio: number; numeros: string[] }[] | null;
  fases: {
    id: string;
    nombre: string;
    fechaInicio: string;
    fechaFin: string;
    precioVenta: number | null;
    finalizada: boolean;
    numeros: string[];
  }[];
  cerrados: string[];
  reservados: Record<string, { reservado: boolean; reservaUnicaUsada: boolean }>;
  ocupados: string[];
};
export type ConfigServidor = {
  inhabilitados: Record<string, string>;
  eventos: Record<EventoId, EventoServidor>;
};

const vacio = (): EventoServidor => ({ zonas: null, fases: [], cerrados: [], reservados: {}, ocupados: [] });
const nuevaConfig = (): ConfigServidor => ({ inhabilitados: {}, eventos: { primerConvite: vacio(), carnaval: vacio() } });

const cache = new Map<string, ConfigServidor>();

export function configDe(graderiaId: string): ConfigServidor {
  return cache.get(graderiaId) ?? nuevaConfig();
}

export function eventoDe(graderiaId: string, eventoId: EventoId): EventoServidor {
  return configDe(graderiaId).eventos[eventoId];
}

// Cambia la copia en memoria (para que la pantalla lo muestre ya).
export function editar(graderiaId: string, cambio: (c: ConfigServidor) => void): void {
  const c = cache.get(graderiaId) ?? nuevaConfig();
  cambio(c);
  cache.set(graderiaId, c);
}

// Trae del servidor la configuración de estas graderías.
// soloFaltantes: no vuelve a pedir las que ya están en memoria.
export async function cargarConfiguracion(graderiaIds: string[], soloFaltantes = false): Promise<void> {
  const ids = [...new Set(graderiaIds)].filter((id) => !soloFaltantes || !cache.has(id));
  for (let i = 0; i < ids.length; i += 400) {
    const lote = ids.slice(i, i + 400);
    const { graderias } = await api<{ graderias: Record<string, ConfigServidor> }>(
      "GET",
      `/api/panel/configuracion?graderias=${lote.map(encodeURIComponent).join(",")}`,
    );
    for (const id of lote) cache.set(id, graderias[id] ?? nuevaConfig());
  }
}

function avisar(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event("tickest:panel"));
}

// Manda un cambio al servidor. Devuelve una promesa por si alguien quiere
// esperarla; las pantallas actuales no necesitan hacerlo.
export function enviar<T = unknown>(
  graderiaId: string,
  metodo: "POST" | "PUT" | "DELETE",
  ruta: string,
  cuerpo?: unknown,
): Promise<T | null> {
  avisar();
  return api<T>(metodo, `/api/panel/graderias/${encodeURIComponent(graderiaId)}${ruta}`, cuerpo)
    .then(async (r) => {
      await cargarConfiguracion([graderiaId]).catch(() => {});
      avisar();
      return r;
    })
    .catch(async (e: unknown) => {
      await cargarConfiguracion([graderiaId]).catch(() => {});
      avisar();
      const mensaje = e instanceof Error ? e.message : "No se pudo guardar el cambio.";
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("tickest:panel-error", { detail: mensaje }));
      }
      return null;
    });
}

// "A-01" <-> celda "0:1" del editor de zonas (fila 0-indexada, asiento 1-indexado).
const LETRAS = "ABCDEFGHI".split("");
export function numeroACelda(numero: string): string {
  const [letra, col] = numero.split("-") as [string, string];
  const fila = LETRAS.indexOf(letra);
  return `${fila >= 0 ? fila : letra.charCodeAt(0) - 65}:${Number(col)}`;
}
export function celdaANumero(celda: string): string {
  const [fila, asiento] = celda.split(":").map(Number) as [number, number];
  const letra = LETRAS[fila] ?? String.fromCharCode(65 + fila);
  return `${letra}-${String(asiento).padStart(2, "0")}`;
}

// La clave del panel es "zonaId:numero"; el servidor solo usa el número.
export function numeroDeClave(clave: string): string {
  return clave.slice(clave.lastIndexOf(":") + 1);
}
