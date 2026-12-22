// Envoltura común de todas las rutas /api: quién llama, validación, errores y registro.
import { randomUUID } from "node:crypto";
import type { ZodType } from "zod";
import { aErrorApi, ErrorApi } from "./errores";
import { usuarioDe, type Usuario } from "./sesion";

type Rol = Usuario["rol"];
type Contexto<P> = { req: Request; params: P; usuario: Usuario | null; cuerpo: unknown; rid: string };
// `jsonListo`: cuerpo ya convertido a texto (lo usa la memoria corta del plano para no
// volver a convertir 200 KB en cada visita).
type Resultado = { datos?: unknown; jsonListo?: string; status?: number; cabeceras?: Record<string, string> };
// `origenLibre`: solo para avisos de otros sistemas (el banco), que no vienen de
// nuestra página. Esas rutas no deben usar la sesión de nadie.
type Opciones = {
  sesion?: "requerida" | "opcional" | "ninguna"; roles?: Rol[]; origenLibre?: boolean;
  // Solo para rutas que reciben listas de asientos (zonas de una gradería grande).
  maxCuerpo?: number;
};

const MAX_CUERPO = 20_000;

function mismoOrigen(req: Request): boolean {
  const origen = req.headers.get("origin");
  if (!origen) return true; // llamadas de servidor o herramientas; los navegadores siempre lo mandan en POST
  try {
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    return new URL(origen).host === host;
  } catch {
    return false;
  }
}

export function ruta<P = Record<string, string>>(
  opciones: Opciones,
  manejador: (ctx: Contexto<P>) => Promise<Resultado>,
) {
  return async (req: Request, extra: { params: Promise<P> }): Promise<Response> => {
    const inicio = Date.now();
    const rid = randomUUID().slice(0, 8);
    const url = new URL(req.url);
    let usuario: Usuario | null = null;
    let status = 200;
    let codigo: string | undefined;
    try {
      const muta = req.method !== "GET" && req.method !== "HEAD";
      if (muta && !opciones.origenLibre && !mismoOrigen(req)) throw new ErrorApi(403, "ORIGEN_NO_PERMITIDO", "Solicitud no permitida.");

      if (opciones.sesion !== "ninguna") usuario = await usuarioDe(req);
      if ((opciones.sesion ?? "requerida") === "requerida" && !usuario) {
        throw new ErrorApi(401, "NO_AUTENTICADO", "Inicia sesión para continuar.");
      }
      if (opciones.roles && (!usuario || !opciones.roles.includes(usuario.rol))) {
        throw new ErrorApi(403, "NO_AUTORIZADO", "No tienes permiso para hacer esto.");
      }

      let cuerpo: unknown = undefined;
      if (muta) {
        const texto = await req.text();
        if (texto.length > (opciones.maxCuerpo ?? MAX_CUERPO)) throw new ErrorApi(413, "CUERPO_MUY_GRANDE", "La solicitud es demasiado grande.");
        if (texto) {
          try {
            cuerpo = JSON.parse(texto);
          } catch {
            throw new ErrorApi(400, "JSON_INVALIDO", "La solicitud no se pudo leer.");
          }
        }
      }

      const r = await manejador({ req, params: await extra.params, usuario, cuerpo, rid });
      status = r.status ?? 200;
      const headers = { "cache-control": "no-store", "x-request-id": rid, ...r.cabeceras };
      if (r.jsonListo !== undefined) {
        return new Response(r.jsonListo, { status, headers: { "content-type": "application/json", ...headers } });
      }
      return Response.json(r.datos, { status, headers });
    } catch (e) {
      const err = aErrorApi(e);
      status = err.status;
      codigo = err.codigo;
      if (status >= 500) {
        // El detalle queda en el registro del servidor, nunca en la respuesta.
        console.error(JSON.stringify({ nivel: "error", rid, ruta: url.pathname, detalle: e instanceof Error ? e.stack : String(e) }));
      }
      return Response.json(
        { error: { codigo: err.codigo, mensaje: err.message } },
        { status, headers: { "cache-control": "no-store", "x-request-id": rid } },
      );
    } finally {
      console.log(
        JSON.stringify({
          nivel: "info", rid, metodo: req.method, ruta: url.pathname, status, codigo,
          usuario: usuario?.id, ms: Date.now() - inicio,
        }),
      );
    }
  };
}

// Valida el cuerpo con un esquema; si no cumple, responde 400 diciendo qué campo falló.
export function validar<T>(esquema: ZodType<T>, cuerpo: unknown): T {
  const r = esquema.safeParse(cuerpo);
  if (r.success) return r.data;
  const campo = r.error.issues[0]?.path.join(".") || "solicitud";
  throw new ErrorApi(400, "DATOS_INVALIDOS", `Revisa el campo "${campo}".`);
}
