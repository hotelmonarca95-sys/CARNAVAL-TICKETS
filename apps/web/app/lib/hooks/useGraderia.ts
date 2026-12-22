"use client";

import { useEffect, useState } from "react";
import type { Graderia } from "../../../../../packages/types/graderia";
import type { EventoId } from "../../../../../packages/types/evento";
import { graderias as graderiasBase } from "../compra/enriquecer-graderias";
import { aplicarZonasEditadas } from "../panel-graderia/zonas-editadas";
import { aplicarAsientosVendidos } from "../compra/asientos-vendidos";
import { aplicarDisponibilidad } from "../panel-graderia/disponibilidad";
import { aplicarAsientosEliminados } from "../panel-graderia/asientos-eliminados";
import { aplicarAsientosReservados } from "../panel-graderia/asientos-reservados";
import { aplicarReventaActiva } from "../reventa/reventa";
import { leerAsignaciones } from "../admin/asignaciones";
import { cargarConfiguracion } from "../panel-graderia/servidor";
import { api } from "@repo/auth";
import type { EstadoAsiento } from "../../../../../packages/types/asiento";

export type UseGraderiasResult = {
  graderias: Graderia[];
  cargando: boolean;
};

function calcularGraderias(eventoId?: EventoId, graderiaId?: string | null): Graderia[] {
  const catalogo =
    graderiaId === null
      ? []
      : graderiaId
        ? graderiasBase.filter((graderia) => graderia.id === graderiaId)
        : graderiasBase;
  const asignaciones = leerAsignaciones();
  const conDueno =
    Object.keys(asignaciones).length === 0
      ? catalogo
      : catalogo.map((graderia) => {
          const duenoId = asignaciones[graderia.id];
          return duenoId ? { ...graderia, duenoId } : graderia;
        });

  return conDueno
    .map((graderia) => aplicarZonasEditadas(graderia, eventoId))
    .map((graderia) => aplicarAsientosVendidos(graderia, eventoId))
    .map((graderia) => aplicarDisponibilidad(graderia, eventoId))
    .map(aplicarAsientosEliminados)
    .map((graderia) => aplicarAsientosReservados(graderia, eventoId))
    .map((graderia) => aplicarReventaActiva(graderia, eventoId));
}

// Combina el catálogo estático de graderías con: (1) asignaciones de dueño
// hechas desde /dashboard, (2) zonas redefinidas por el dueño, (3) asientos
// ya vendidos (compras confirmadas), (4) fases de venta activas, (5)
// asientos eliminados, (6) asientos reservados por el dueño (una sola vez) y
// (7) publicaciones activas en el mercado de reventa. Se calcula en un
// efecto porque localStorage solo existe en el cliente.
//
// El estado inicial es [] (no graderiasBase): si arrancara con el catálogo
// crudo, el HTML renderizado en el servidor (y el primer frame en el
// cliente, antes de que corra este efecto) mostraría todos los asientos
// "disponible" sin pasar por ninguna de las capas de arriba. cargando deja
// que cada página muestre un estado de carga en vez de ese catálogo sin
// procesar.
//
// eventoId filtra la disponibilidad (asientos vendidos/revendidos) a un solo
// evento — Primer Convite y Carnaval de Oruro se venden por separado, así
// que un asiento ocupado en uno puede seguir disponible en el otro. Sin
// eventoId (paneles de dueño/admin, que no distinguen evento) se considera
// ocupado si se vendió para cualquiera de los dos.
//
// refreshKey permite forzar un recálculo sin recargar la página: útil
// dentro de la MISMA pestaña (ej. el panel del dueño, después de guardar un
// modal). Para reflejar ediciones del dueño en la vista del cliente (otra
// pestaña, u otra sesión de navegador) también escuchamos:
// - "storage": el navegador lo dispara automáticamente en las demás
//   pestañas cuando cambia localStorage (nunca en la que hizo el cambio).
// - "focus": cubre volver a una pestaña que quedó abierta, por si el
//   cambio se hizo en otra ventana que no dispara "storage" (misma
//   pestaña reutilizada, DevTools, etc.).
export function useGraderias(
  eventoId?: EventoId,
  refreshKey: number = 0,
  graderiaId?: string | null,
): UseGraderiasResult {
  const [graderias, setGraderias] = useState<Graderia[]>([]);
  const [cargando, setCargando] = useState(true);

  useEffect(() => {
    let vigente = true;
    // Graderías cuya configuración hace falta traer del servidor: la que se
    // está comprando, o las que administra esta cuenta (panel, reportes).
    const ids = () => (graderiaId ? [graderiaId] : graderiaId === null ? [] : Object.keys(leerAsignaciones()));

    function recalcular() {
      if (!vigente) return;
      try {
        setGraderias(calcularGraderias(eventoId, graderiaId));
      } catch (error) {
        console.error("No se pudo calcular la disponibilidad; se muestra el catálogo base.", error);
        const catalogoBase =
          graderiaId === null
            ? []
            : graderiaId
              ? graderiasBase.filter((graderia) => graderia.id === graderiaId)
              : graderiasBase;
        setGraderias(catalogoBase);
      } finally {
        setCargando(false);
      }
    }
    // soloFaltantes: tras un cambio de asignaciones solo se piden las nuevas.
    async function traerYRecalcular(soloFaltantes: boolean) {
      await cargarConfiguracion(ids(), soloFaltantes).catch((e) =>
        console.error("No se pudo traer la configuración de las graderías.", e),
      );
      recalcular();
    }
    const alVolver = () => void traerYRecalcular(false);
    const alCambiarAsignaciones = () => void traerYRecalcular(true);

    void traerYRecalcular(false);
    window.addEventListener("tickest:panel", recalcular);
    window.addEventListener("storage", alCambiarAsignaciones);
    window.addEventListener("focus", alVolver);
    return () => {
      vigente = false;
      window.removeEventListener("tickest:panel", recalcular);
      window.removeEventListener("storage", alCambiarAsignaciones);
      window.removeEventListener("focus", alVolver);
    };
  }, [eventoId, refreshKey, graderiaId]);

  return { graderias, cargando };
}

// El catálogo público solo necesita datos generales, no crear miles de
// objetos de asientos. Los planos completos se materializan en el detalle.
export function useGraderiasResumen(): UseGraderiasResult {
  const [graderias, setGraderias] = useState<Graderia[]>([]);
  const [cargando, setCargando] = useState(true);

  useEffect(() => {
    setGraderias(
      graderiasBase.map((graderia) => ({
        ...graderia,
        zonas: graderia.zonas.map((zona) => ({ ...zona, asientos: [] })),
      })),
    );
    setCargando(false);
  }, []);

  return { graderias, cargando };
}


type AsientoServidor = {
  numero: string;
  zonaId: string;
  zona: string;
  precio: number;
  estado: "libre" | "retenido" | "vendido" | "bloqueado" | "reventa" | "reservado" | "inhabilitado";
  motivo: string | null;
};
type ZonaServidor = { id: string; nombre: string; color: string; precio: number };

const ESTADO_EN_PLANO: Record<AsientoServidor["estado"], EstadoAsiento> = {
  libre: "disponible",
  // apartado por otra persona mientras paga: no se puede elegir
  retenido: "ocupado",
  vendido: "ocupado",
  bloqueado: "inhabilitado",
  reventa: "revendido",
  // el dueño de la gradería se lo guardó
  reservado: "ocupado",
  // roto, cerrado o fuera de la fase de venta del dueño
  inhabilitado: "inhabilitado",
};

// Plano de UNA gradería para la venta: la forma (filas, columnas, zonas)
// sale del catálogo, y la disponibilidad y el precio de cada asiento salen
// del servidor, que es el único que sabe qué se vendió. Se vuelve a consultar
// cada pocos segundos y al volver a la pestaña, para que un asiento que otra
// persona acaba de tomar deje de verse libre.
export function useGraderiaEnVenta(eventoId: EventoId, graderiaId: string): UseGraderiasResult & { error: string | null } {
  const [graderias, setGraderias] = useState<Graderia[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let vigente = true;
    const base = graderiasBase.find((graderia) => graderia.id === graderiaId);
    setCargando(true);
    setError(null);

    async function actualizar() {
      if (!base) {
        if (vigente) {
          setGraderias([]);
          setCargando(false);
        }
        return;
      }
      try {
        const { asientos, zonas: zonasDueno } = await api<{ asientos: AsientoServidor[]; zonas: ZonaServidor[] | null }>(
          "GET",
          `/api/graderias/${encodeURIComponent(graderiaId)}/asientos?evento=${eventoId}`,
        );
        if (!vigente) return;
        const porNumero = new Map(asientos.map((asiento) => [asiento.numero, asiento]));
        const conEstado = (asiento: Graderia["zonas"][number]["asientos"][number]) => {
          const real = porNumero.get(asiento.numero);
          // Un asiento que el servidor no conoce no se puede vender.
          if (!real) return { ...asiento, estado: "inhabilitado" as const };
          return {
            ...asiento,
            precio: real.precio,
            estado: ESTADO_EN_PLANO[real.estado],
            ...(real.motivo ? { motivoInhabilitado: real.motivo } : {}),
          };
        };
        const zonas = zonasDueno
          ? // El dueño redefinió las zonas: se agrupan los asientos del catálogo
            // (que dan la forma) según la zona que dice el servidor.
            zonasDueno.map((zona, indice) => {
              const deZona = base.zonas
                .flatMap((z) => z.asientos)
                .filter((asiento) => porNumero.get(asiento.numero)?.zonaId === zona.id)
                .map((asiento, orden) => ({ ...conEstado(asiento), orden: orden + 1 }));
              return {
                id: zona.id,
                nombre: zona.nombre,
                color: zona.color,
                orden: indice + 1,
                capacidad: deZona.length,
                precioBase: zona.precio,
                asientos: deZona,
              };
            })
          : base.zonas.map((zona) => ({ ...zona, asientos: zona.asientos.map(conEstado) }));
        const hayAlgoEnVenta = zonas.some((zona) => zona.asientos.some((asiento) => asiento.estado === "disponible"));
        const estado = hayAlgoEnVenta ? "disponible" : base.estado === "disponible" ? "agotado" : base.estado;
        const precios = zonas.map((zona) => zona.precioBase);
        setGraderias([
          {
            ...base,
            zonas,
            estado,
            ...(zonasDueno && precios.length
              ? { precioMin: Math.min(...precios), precioMax: Math.max(...precios), colorMapa: zonas[0]!.color }
              : {}),
          },
        ]);
        setError(null);
      } catch (e) {
        if (!vigente) return;
        // Sin respuesta del servidor no se muestra nada como disponible.
        setGraderias((actual) =>
          actual.length > 0
            ? actual
            : [
                {
                  ...base,
                  zonas: base.zonas.map((zona) => ({
                    ...zona,
                    asientos: zona.asientos.map((asiento) => ({ ...asiento, estado: "inhabilitado" as const })),
                  })),
                },
              ],
        );
        setError(e instanceof Error ? e.message : "No se pudo cargar la disponibilidad.");
      } finally {
        if (vigente) setCargando(false);
      }
    }

    actualizar();
    const reloj = window.setInterval(() => {
      if (document.visibilityState === "visible") actualizar();
    }, 10000);
    window.addEventListener("focus", actualizar);
    return () => {
      vigente = false;
      window.clearInterval(reloj);
      window.removeEventListener("focus", actualizar);
    };
  }, [eventoId, graderiaId]);

  return { graderias, cargando, error };
}
