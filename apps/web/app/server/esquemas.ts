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

// ---- Panel del dueño de gradería ----
const fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((t) => !Number.isNaN(Date.parse(t + "T00:00:00Z")), "fecha");
const numeros = z.array(numeroAsiento).max(5000);
const precio = z.number().nonnegative().max(100000);
export const guardarZonas = z.object({
  evento,
  zonas: z.array(z.object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
    nombre: z.string().trim().min(1).max(60),
    color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
    precio,
    numeros: numeros.min(1),
  }).strict()).min(1).max(30),
}).strict();
export const faseVenta = z.object({
  evento,
  nombre: z.string().trim().min(1).max(80),
  fechaInicio: fecha,
  fechaFin: fecha,
  precioVenta: precio.positive().nullable().optional(),
  numeros: numeros.min(1),
}).strict().refine((f) => f.fechaFin >= f.fechaInicio, { message: "fechas" });
export const accionAsiento = z.discriminatedUnion("accion", [
  z.object({ accion: z.literal("inhabilitar"), numero: numeroAsiento, motivo: z.string().trim().min(1).max(200) }).strict(),
  z.object({ accion: z.literal("habilitar"), numero: numeroAsiento }).strict(),
  z.object({ accion: z.literal("reservar"), numero: numeroAsiento, evento }).strict(),
  z.object({ accion: z.literal("liberar"), numero: numeroAsiento, evento }).strict(),
]);

// ---- Cuenta para recibir pagos y liquidaciones ----
export const miCuenta = z.object({
  banco: z.string().trim().min(2).max(60),
  titular: z.string().trim().min(2).max(80),
  numero: z.string().trim().regex(/^[0-9 -]{6,30}$/),
  password: z.string().min(1).max(200).optional(),
}).strict();
export const condiciones = z.object({
  comisionPct: z.number().min(0).max(50),
  retencionPct: z.number().min(0).max(100),
}).strict();
export const nuevaLiquidacion = z.object({ graderiaId, tipo: z.enum(["ventas", "retencion"]) }).strict();
export const accionLiquidacion = z.discriminatedUnion("accion", [
  z.object({ accion: z.literal("aprobar") }).strict(),
  z.object({ accion: z.literal("pagada"), referencia: z.string().trim().min(3).max(80) }).strict(),
  z.object({ accion: z.literal("anular"), motivo: z.string().trim().min(3).max(200) }).strict(),
]);
