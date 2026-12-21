import { api } from "@repo/auth";

// Qué dueño administra cada gradería lo decide el servidor (lo asigna el
// administrador). Acá solo queda una copia para pintar los paneles: cambiarla
// a mano no da permisos, porque cada operación la comprueba el servidor.
const STORAGE_KEY = "tickest_asignaciones_dueno";

// graderiaId -> duenoId
type Asignaciones = Record<string, string>;

export type DuenoDeGraderia = { id: string; name: string; numeroCelular: string };

function guardarCopia(asignaciones: Asignaciones): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(asignaciones));
  // Avisa a los paneles abiertos (useGraderias escucha este evento) para que
  // vuelvan a calcular con las asignaciones recién traídas.
  window.dispatchEvent(new Event("storage"));
}

export function leerAsignaciones(): Asignaciones {
  if (typeof window === "undefined") return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

// Administrador: todos los dueños y qué graderías tiene cada uno.
export async function cargarAsignaciones(): Promise<{ duenos: DuenoDeGraderia[]; asignaciones: Asignaciones }> {
  const { duenos } = await api<{
    duenos: { id: string; nombre: string; celular: string | null; graderias: { id: string }[] }[];
  }>("GET", "/api/admin/asignaciones");
  const asignaciones: Asignaciones = {};
  for (const dueno of duenos) for (const graderia of dueno.graderias) asignaciones[graderia.id] = dueno.id;
  guardarCopia(asignaciones);
  return {
    duenos: duenos.map((d) => ({ id: d.id, name: d.nombre, numeroCelular: d.celular ?? "" })),
    asignaciones,
  };
}

// Dueño: solo sus propias graderías.
export async function cargarMisGraderias(duenoId: string): Promise<void> {
  const { graderias } = await api<{ graderias: string[] }>("GET", "/api/mis-graderias");
  guardarCopia(Object.fromEntries(graderias.map((id) => [id, duenoId])));
}

export async function asignarGraderia(graderiaId: string, duenoId: string): Promise<void> {
  await api("POST", "/api/admin/asignaciones", { graderiaId, duenoId });
}

export async function desasignarGraderia(graderiaId: string): Promise<void> {
  await api("POST", "/api/admin/asignaciones", { graderiaId, duenoId: null });
}
