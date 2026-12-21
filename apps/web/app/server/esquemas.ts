// Formas válidas de lo que llega del navegador. Todo lo que no cumple se rechaza.
import { z } from "zod";

export const evento = z.enum(["primerConvite", "carnaval"]);
export const graderiaId = z.string().regex(/^[a-z0-9-]{1,40}$/);
export const numeroAsiento = z.string().regex(/^[A-Z]-[0-9]{2,3}$/);
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
export { uuid };

export const registro = z.object({
  nombre: z.string().trim().min(2).max(80),
  usuario: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,30}$/),
  email: z.string().trim().toLowerCase().max(120).regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/),
  celular: z.string().trim().regex(/^\+?[0-9 ]{7,20}$/).optional(),
  password: z.string().min(8).max(200),
});

export const login = z.object({
  identificador: z.string().trim().toLowerCase().min(3).max(120),
  password: z.string().min(1).max(200),
});

export const nuevaOrden = z.object({
  graderiaId,
  eventoId: evento,
  asientos: z.array(numeroAsiento).min(1).max(10),
  clave: z.string().min(8).max(80),
});

export const verificar = z.object({
  codigo: z.string().min(1).max(120),
  eventoId: evento.optional(),
});

export const nuevaReventa = z.object({ entradaId: uuid, precio: z.number().positive().max(100000) });
export const asignacion = z.object({ graderiaId, duenoId: uuid.nullable() });
