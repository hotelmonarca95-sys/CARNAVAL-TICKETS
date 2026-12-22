import type { Graderia } from "../../../../../packages/types/graderia";

import { configDe, editar, enviar } from "./servidor";

export type RegistroAsiento = {
  eliminado: boolean;
  motivo: string | null;
};

// Por número de asiento (fila+columna), no por zona: es un defecto físico de
// la butaca, así que vale para Primer Convite y Carnaval a la vez. Vive en el
// servidor (ver servidor.ts).
export function leerAsientosEliminados(graderiaId: string): Record<string, RegistroAsiento> {
  return Object.fromEntries(
    Object.entries(configDe(graderiaId).inhabilitados).map(([numero, motivo]) => [numero, { eliminado: true, motivo }]),
  );
}

// Sin límite de veces: un asiento puede eliminarse y volver a habilitarse
// tantas veces como haga falta (se rompe, se arregla, se rompe de nuevo).
export function eliminarAsiento(graderiaId: string, numero: string, motivo: string): void {
  editar(graderiaId, (c) => {
    c.inhabilitados[numero] = motivo;
  });
  void enviar(graderiaId, "POST", "/asientos", { accion: "inhabilitar", numero, motivo });
}

export function habilitarAsiento(graderiaId: string, numero: string): void {
  editar(graderiaId, (c) => {
    delete c.inhabilitados[numero];
  });
  void enviar(graderiaId, "POST", "/asientos", { accion: "habilitar", numero });
}

// Se aplica después de aplicarDisponibilidad(): una eliminación siempre
// gana, incluso si el asiento está dentro de una fase de venta activa.
export function aplicarAsientosEliminados(graderia: Graderia): Graderia {
  const registro = leerAsientosEliminados(graderia.id);
  if (Object.keys(registro).length === 0) return graderia;

  return {
    ...graderia,
    zonas: graderia.zonas.map((zona) => ({
      ...zona,
      asientos: zona.asientos.map((asiento) => {
        const reg = registro[asiento.numero];
        if (!reg?.eliminado) return asiento;
        return { ...asiento, motivoInhabilitado: reg.motivo, estado: "inhabilitado" as const };
      }),
    })),
  };
}
