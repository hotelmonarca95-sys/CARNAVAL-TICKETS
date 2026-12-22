import type { Graderia } from "../../../../../packages/types/graderia";
import type { Asiento } from "../../../../../packages/types/asiento";
import { EVENTOS, type EventoId } from "../../../../../packages/types/evento";
import { claveAsiento } from "./disponibilidad";
import { graderias as catalogo } from "../compra/enriquecer-graderias";

function zonaDelCatalogo(graderiaId: string, numero: string): string {
  const base = catalogo.find((graderia) => graderia.id === graderiaId);
  for (const zona of base?.zonas ?? []) if (zona.asientos.some((a) => a.numero === numero)) return zona.id;
  return "z1";
}

import { editar, enviar, eventoDe, numeroDeClave } from "./servidor";

export type RegistroReserva = {
  reservado: boolean;
  // El dueño solo puede reservar un asiento UNA vez por evento. Queda en true
  // para siempre apenas se reserva, incluso después de liberarlo. Lo controla
  // el servidor (ver servidor.ts).
  reservaUnicaUsada: boolean;
};

// Por gradería Y evento, con clave "zonaId:numero" como usa el panel.
export function leerAsientosReservados(graderiaId: string, eventoId: EventoId): Record<string, RegistroReserva> {
  const reservados = eventoDe(graderiaId, eventoId).reservados;
  const resultado: Record<string, RegistroReserva> = {};
  const porNumero = new Map(Object.entries(reservados));
  if (porNumero.size === 0) return resultado;
  // Las claves llevan la zona vigente de cada asiento.
  const zonas = eventoDe(graderiaId, eventoId).zonas;
  const zonaDe = new Map<string, string>();
  if (zonas) for (const zona of zonas) for (const numero of zona.numeros) zonaDe.set(numero, zona.id);
  for (const [numero, reg] of porNumero) {
    const zonaId = zonaDe.get(numero) ?? zonaDelCatalogo(graderiaId, numero);
    resultado[claveAsiento(zonaId, numero)] = reg;
  }
  return resultado;
}

export function reservarAsiento(graderiaId: string, eventoId: EventoId, clave: string): void {
  const numero = numeroDeClave(clave);
  const actual = eventoDe(graderiaId, eventoId).reservados[numero];
  if (actual?.reservaUnicaUsada) return;
  editar(graderiaId, (c) => {
    c.eventos[eventoId].reservados[numero] = { reservado: true, reservaUnicaUsada: true };
  });
  void enviar(graderiaId, "POST", "/asientos", { accion: "reservar", numero, evento: eventoId });
}

export function liberarAsiento(graderiaId: string, eventoId: EventoId, clave: string): void {
  const numero = numeroDeClave(clave);
  const actual = eventoDe(graderiaId, eventoId).reservados[numero];
  if (!actual) return;
  editar(graderiaId, (c) => {
    c.eventos[eventoId].reservados[numero] = { ...actual, reservado: false };
  });
  void enviar(graderiaId, "POST", "/asientos", { accion: "liberar", numero, evento: eventoId });
}

// Se aplica igual que las demás capas: un asiento reservado por el dueño
// queda tomado para el catálogo — se muestra "ocupado" (como si estuviera
// vendido) en vez de "inhabilitado", porque conceptualmente el dueño se lo
// quedó, no es que todavía no esté a la venta.
//
// eventoId filtra la reserva de un solo evento. Sin eventoId (paneles que no
// distinguen evento) un asiento cuenta como tomado si está reservado para
// cualquiera de los dos.
export function aplicarAsientosReservados(graderia: Graderia, eventoId?: EventoId): Graderia {
  const eventos = eventoId ? [eventoId] : EVENTOS.map((evento) => evento.id);
  const reservado = new Set<string>();
  for (const evento of eventos) {
    const registro = leerAsientosReservados(graderia.id, evento);
    for (const [clave, reg] of Object.entries(registro)) {
      if (reg.reservado) reservado.add(clave);
    }
  }
  if (reservado.size === 0) return graderia;

  return {
    ...graderia,
    zonas: graderia.zonas.map((zona) => ({
      ...zona,
      asientos: zona.asientos.map((asiento) => {
        if (!reservado.has(claveAsiento(zona.id, asiento.numero))) return asiento;
        return {
          ...asiento,
          motivoInhabilitado: "Reservado por el dueño de la gradería",
          estado: "ocupado" as const,
        };
      }),
    })),
  };
}

export type AsientoReservado = {
  graderiaId: string;
  graderiaNombre: string;
  graderiaUbicacion: string;
  zonaId: string;
  zonaNombre: string;
  eventoId: EventoId;
  asiento: Asiento;
};

// Todos los asientos que el dueño tiene reservados ahora mismo para UN
// evento puntual, en cualquiera de las graderías que administra. `graderias`
// tiene que venir de useGraderias(eventoId) con ese mismo evento (ya con
// duenoId resuelto Y con las zonas/precios de ese evento — el dueño puede
// haber redefinido zonas distintas por evento, así que no alcanza con pasar
// cualquier snapshot); acá solo se lee directamente el store de reservas
// para no depender de que el estado ya esté en "ocupado" (que también podría
// deberse a una venta real). Para juntar los dos eventos, llamar dos veces
// (una por cada id de EVENTOS) y concatenar.
export function listarAsientosReservadosDeDueno(
  graderias: Graderia[],
  duenoId: string,
  eventoId: EventoId,
): AsientoReservado[] {
  const propias = graderias.filter((graderia) => graderia.duenoId === duenoId);
  const resultado: AsientoReservado[] = [];

  for (const graderia of propias) {
    const registro = leerAsientosReservados(graderia.id, eventoId);
    for (const zona of graderia.zonas) {
      for (const asiento of zona.asientos) {
        if (!registro[claveAsiento(zona.id, asiento.numero)]?.reservado) continue;
        resultado.push({
          graderiaId: graderia.id,
          graderiaNombre: graderia.nombre,
          graderiaUbicacion: graderia.ubicacion,
          zonaId: zona.id,
          zonaNombre: zona.nombre,
          eventoId,
          asiento,
        });
      }
    }
  }

  return resultado;
}
