import type { FaseDraft } from "../../../../../packages/types/graderiaDueno";
import type { Graderia } from "../../../../../packages/types/graderia";
import { EVENTOS, type EventoId } from "../../../../../packages/types/evento";

import { graderias as catalogo } from "../compra/enriquecer-graderias";
import { editar, enviar, eventoDe, numeroDeClave } from "./servidor";

type Disponibilidad = {
  fases: FaseDraft[];
  asientosNoDisponibles: string[];
};

// Las fases de venta (por gradería Y evento) viven en el servidor, guardadas
// por número de asiento. El panel trabaja con claves "zonaId:numero": aquí se
// traducen usando las zonas vigentes (las del dueño o, si no tiene, las del
// catálogo).
function zonaDeNumero(graderiaId: string, eventoId: EventoId): Map<string, string> {
  const mapa = new Map<string, string>();
  const propias = eventoDe(graderiaId, eventoId).zonas;
  if (propias) {
    for (const zona of propias) for (const numero of zona.numeros) mapa.set(numero, zona.id);
    return mapa;
  }
  const base = catalogo.find((graderia) => graderia.id === graderiaId);
  for (const zona of base?.zonas ?? []) for (const asiento of zona.asientos) mapa.set(asiento.numero, zona.id);
  return mapa;
}

function aClaves(numeros: string[], zonas: Map<string, string>): string[] {
  return numeros.map((numero) => claveAsiento(zonas.get(numero) ?? "z1", numero));
}

// Una fase recién creada tiene un id provisorio hasta que responde el servidor.
const idsReales = new Map<string, Promise<string | null>>();
async function idReal(faseId: string): Promise<string | null> {
  return idsReales.get(faseId) ?? faseId;
}

// Clave estable de un asiento dentro de una gradería. No usamos Asiento.id
// porque los asientos de graderías reales se generan con crypto.randomUUID()
// en cada carga del módulo (data/graderia.ts): ese id cambia entre recargas
// y no sirve como clave persistida. zona.id + numero sí es estable.
export function claveAsiento(zonaId: string, numero: string): string {
  return `${zonaId}:${numero}`;
}

export function leerDisponibilidad(graderiaId: string, eventoId: EventoId): Disponibilidad {
  const ev = eventoDe(graderiaId, eventoId);
  const zonas = zonaDeNumero(graderiaId, eventoId);
  return {
    fases: ev.fases.map((fase) => ({
      id: fase.id,
      nombre: fase.nombre,
      fechaInicio: fase.fechaInicio,
      fechaFin: fase.fechaFin,
      asientos: aClaves(fase.numeros, zonas),
      finalizada: fase.finalizada,
      precioVenta: fase.precioVenta,
    })),
    asientosNoDisponibles: aClaves(ev.cerrados, zonas),
  };
}

export function crearFase(graderiaId: string, eventoId: EventoId, fase: FaseDraft): void {
  const numeros = fase.asientos.map(numeroDeClave);
  editar(graderiaId, (c) => {
    c.eventos[eventoId].fases.push({
      id: fase.id,
      nombre: fase.nombre,
      fechaInicio: fase.fechaInicio,
      fechaFin: fase.fechaFin,
      precioVenta: fase.precioVenta ?? null,
      finalizada: false,
      numeros,
    });
  });
  idsReales.set(
    fase.id,
    enviar<{ id: string }>(graderiaId, "POST", "/fases", {
      evento: eventoId,
      nombre: fase.nombre,
      fechaInicio: fase.fechaInicio,
      fechaFin: fase.fechaFin,
      precioVenta: fase.precioVenta ?? null,
      numeros,
    }).then((r) => r?.id ?? null),
  );
}

// No toca `id` ni `finalizada`: editar una fase no la reabre ni le cambia la
// identidad, solo sus datos (nombre, fechas, asientos, precio).
export function actualizarFase(
  graderiaId: string,
  eventoId: EventoId,
  faseId: string,
  cambios: Omit<FaseDraft, "id" | "finalizada">,
): void {
  const numeros = cambios.asientos.map(numeroDeClave);
  editar(graderiaId, (c) => {
    c.eventos[eventoId].fases = c.eventos[eventoId].fases.map((fase) =>
      fase.id === faseId
        ? { ...fase, nombre: cambios.nombre, fechaInicio: cambios.fechaInicio, fechaFin: cambios.fechaFin, precioVenta: cambios.precioVenta ?? null, numeros }
        : fase,
    );
  });
  void idReal(faseId).then((id) => {
    if (!id) return;
    void enviar(graderiaId, "PUT", `/fases/${id}`, {
      evento: eventoId,
      nombre: cambios.nombre,
      fechaInicio: cambios.fechaInicio,
      fechaFin: cambios.fechaFin,
      precioVenta: cambios.precioVenta ?? null,
      numeros,
    });
  });
}

export function finalizarFase(graderiaId: string, eventoId: EventoId, faseId: string): void {
  editar(graderiaId, (c) => {
    const ev = c.eventos[eventoId];
    const fase = ev.fases.find((item) => item.id === faseId);
    if (!fase) return;
    fase.finalizada = true;
    ev.cerrados = Array.from(new Set([...ev.cerrados, ...fase.numeros]));
  });
  void idReal(faseId).then((id) => {
    if (id) void enviar(graderiaId, "POST", `/fases/${id}/finalizar`);
  });
}

export function eliminarFase(graderiaId: string, eventoId: EventoId, faseId: string): void {
  editar(graderiaId, (c) => {
    const ev = c.eventos[eventoId];
    const fase = ev.fases.find((item) => item.id === faseId);
    if (!fase) return;
    ev.fases = ev.fases.filter((item) => item.id !== faseId);
    ev.cerrados = ev.cerrados.filter((numero) => !fase.numeros.includes(numero));
  });
  void idReal(faseId).then((id) => {
    if (id) void enviar(graderiaId, "DELETE", `/fases/${id}`);
  });
}

// Fecha de HOY en el huso horario local, como "YYYY-MM-DD". No usar
// toISOString() acá: esa siempre da la fecha en UTC, y Bolivia es UTC-4 —
// en horario de tarde/noche ya cae en el día siguiente en UTC, lo que
// descartaba como "vencidas" fases recién creadas con fecha de hoy.
function hoyLocal(): string {
  const ahora = new Date();
  const anio = ahora.getFullYear();
  const mes = String(ahora.getMonth() + 1).padStart(2, "0");
  const dia = String(ahora.getDate()).padStart(2, "0");
  return `${anio}-${mes}-${dia}`;
}

export function faseActiva(fase: FaseDraft): boolean {
  if (fase.finalizada) return false;
  const hoy = hoyLocal();
  return fase.fechaInicio <= hoy && hoy <= fase.fechaFin;
}

// Un asiento está a la venta salvo que el dueño lo haya cerrado
// explícitamente (asientosNoDisponibles) o esté fuera de una fase de venta
// que el dueño sí configuró para esa gradería. Sin fases configuradas, todo
// queda abierto por defecto (habilitado para la venta) hasta que el dueño
// empiece a gestionar fases desde su panel — recién ahí se restringe a lo
// que la fase activa permita. Se aplica igual sobre graderías reales y
// creadas por un dueño, tanto en el panel como en las páginas del cliente,
// para que ambos vean lo mismo.
// eventoId filtra las fases de un solo evento. Sin eventoId (paneles que no
// distinguen evento, ej. el badge "disponible/agotado" del catálogo público)
// se combinan las fases de Primer Convite y Carnaval de Oruro: un asiento
// cuenta como en venta si está habilitado para cualquiera de los dos.
export function aplicarDisponibilidad(graderia: Graderia, eventoId?: EventoId): Graderia {
  const eventos = eventoId ? [eventoId] : EVENTOS.map((evento) => evento.id);
  const fases: FaseDraft[] = [];
  const cerrados = new Set<string>();
  for (const evento of eventos) {
    const disponibilidad = leerDisponibilidad(graderia.id, evento);
    fases.push(...disponibilidad.fases);
    for (const clave of disponibilidad.asientosNoDisponibles) cerrados.add(clave);
  }
  // Mapa (no Set) para saber, además de que un asiento está en venta ahora,
  // de qué fase viene — es la que decide si el precio se mantiene (zona) o
  // se reemplaza por el de la fase.
  const faseActivaDeClave = new Map<string, FaseDraft>();
  for (const fase of fases.filter(faseActiva)) {
    for (const clave of fase.asientos) faseActivaDeClave.set(clave, fase);
  }
  const sinFasesConfiguradas = fases.length === 0;

  const zonas = graderia.zonas.map((zona) => ({
    ...zona,
    asientos: zona.asientos.map((asiento) => {
      if (asiento.estado === "ocupado" || asiento.estado === "revendido") return asiento;
      const clave = claveAsiento(zona.id, asiento.numero);
      // Estar en una fase activa gana sobre un cierre viejo: si el dueño
      // metió este asiento en una fase nueva, esa es justamente la forma de
      // volver a habilitarlo tras quedar sin vender en una fase anterior.
      const fase = faseActivaDeClave.get(clave);
      if (fase) {
        const precio = fase.precioVenta ?? asiento.precio;
        return { ...asiento, estado: "disponible" as const, precio };
      }
      if (cerrados.has(clave)) return { ...asiento, estado: "inhabilitado" as const };
      const enVenta = sinFasesConfiguradas;
      return { ...asiento, estado: enVenta ? ("disponible" as const) : ("inhabilitado" as const) };
    }),
  }));

  const hayAlgoEnVenta = zonas.some((zona) =>
    zona.asientos.some((asiento) => asiento.estado === "disponible"),
  );

  // El badge de la gradería tiene que reflejar si HOY hay algo a la venta,
  // en ambos sentidos: si nada está en venta, no puede quedar "disponible";
  // si el dueño abrió una fase, tiene que poder salir de "agotado" aunque el
  // dato original lo marcara así (ese estado venía de la fuente externa,
  // previo a que existiera un dueño gestionando fases acá).
  const estado = hayAlgoEnVenta ? "disponible" : graderia.estado === "disponible" ? "proximamente" : graderia.estado;

  return { ...graderia, zonas, estado };
}
