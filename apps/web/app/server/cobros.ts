// Cobros con QR: une la base de datos (qué se está pagando) con el banco
// (si de verdad se pagó). Regla de oro: un cobro solo se confirma con lo que
// responde la API del banco a una consulta nuestra. Ni el aviso del banco (no
// trae firma) ni el navegador pueden marcar nada como pagado.
import type { PoolClient } from "pg";
import { anularQR, banecoConfigurado, consultarQR, ErrorBanco, generarQR, pagosDelDia } from "./baneco";
import { pool, tx } from "./db";
import { ErrorApi } from "./errores";

export type Proveedor = "baneco" | "simulado";

export function proveedorPagos(): Proveedor | null {
  if (process.env.PAGOS_PROVEEDOR === "baneco") return banecoConfigurado() ? "baneco" : null;
  // Candado de venta real: con VENTA_REAL=1 el pago simulado no se puede
  // encender nunca, aunque alguien agregue PAGOS_SIMULADOS por error.
  if (process.env.VENTA_REAL === "1") return null;
  return process.env.PAGOS_SIMULADOS === "1" ? "simulado" : null;
}

export type CobroParaPagar = {
  cobroId: string;
  modo: Proveedor;
  monto: number;
  venceEn: string;
  qrImagen: string | null;
};

type FilaInicio = { cobro_id: string; monto: string; vence: Date; qr_imagen: string | null; qr_id: string | null };

const log = (o: Record<string, unknown>) => console.log(JSON.stringify({ nivel: "info", ...o }));

// Crea (o devuelve) el cobro de una compra o reventa del usuario y, con el banco,
// su QR. Si el banco falla, el cobro se anula para poder reintentar limpio.
export async function iniciarCobro(uid: string, tipo: "orden" | "reventa", id: string, descripcion: string): Promise<CobroParaPagar> {
  const proveedor = proveedorPagos();
  if (!proveedor) throw new ErrorApi(501, "PAGOS_NO_CONFIGURADOS", "Los pagos todavía no están habilitados.");

  const fila = await tx(uid, async (c) => {
    const fn = tipo === "orden" ? "iniciar_cobro_orden" : "apartar_reventa";
    const { rows } = await c.query<FilaInicio>(`select * from ${fn}($1, $2)`, [id, proveedor]);
    return rows[0]!;
  });
  const base = { cobroId: fila.cobro_id, modo: proveedor, monto: Number(fila.monto), venceEn: fila.vence.toISOString() };
  if (proveedor === "simulado" || fila.qr_imagen) return { ...base, qrImagen: fila.qr_imagen };

  let qr: { qrId: string; imagen: string };
  try {
    qr = await generarQR({
      transaccion: fila.cobro_id.replaceAll("-", ""),
      monto: Number(fila.monto),
      descripcion,
      vence: fila.vence,
    });
  } catch (e) {
    await pool().query("update cobros set estado = 'anulado' where id = $1 and estado = 'creado' and qr_id is null", [fila.cobro_id]);
    console.log(JSON.stringify({ nivel: "error", cobro: fila.cobro_id, error: (e as Error).message }));
    throw new ErrorApi(502, "BANCO_NO_DISPONIBLE", "El banco no respondió. Intenta de nuevo en un momento.");
  }

  try {
    await pool().query("select guardar_qr($1, $2, $3)", [fila.cobro_id, qr.qrId, qr.imagen]);
  } catch {
    // Dos pestañas pidieron el QR a la vez: queda el primero y este se anula en el banco.
    await anularQR(qr.qrId).catch(() => {});
    const { rows } = await pool().query("select qr_imagen from cobros where id = $1", [fila.cobro_id]);
    if (!rows[0]?.qr_imagen) throw new ErrorApi(409, "COBRO_EN_PROCESO", "Estamos preparando tu QR. Intenta de nuevo.");
    return { ...base, qrImagen: rows[0].qr_imagen };
  }
  log({ evento: "qr_generado", cobro: fila.cobro_id, tipo });
  return { ...base, qrImagen: qr.imagen };
}

export type ResultadoCobro = "PAGADO" | "YA_PAGADO" | "REEMBOLSAR" | "PENDIENTE" | "ANULADO";

// Pregunta al banco por el QR de un cobro y, si está pagado, lo confirma.
export async function revisarCobro(cobroId: string, qrId: string): Promise<ResultadoCobro> {
  const estado = await consultarQR(qrId);
  if (estado.estado === "anulado") {
    await pool().query(
      "update cobros set qr_anulado = true, estado = case when estado = 'creado' then 'anulado' else estado end where id = $1",
      [cobroId],
    );
    return "ANULADO";
  }
  const pago = estado.pagos[0];
  if (estado.estado !== "pagado" || !pago) return "PENDIENTE";
  const r = await tx(null, async (c: PoolClient) => {
    const { rows } = await c.query("select confirmar_cobro($1, $2, $3, $4, $5, $6) as r", [
      cobroId, pago.transactionId, pago.amount, pago.currency, pago.senderName, pago.senderBankCode,
    ]);
    return rows[0].r as ResultadoCobro;
  });
  log({ evento: "cobro_confirmado", cobro: cobroId, resultado: r });
  return r;
}

// Estado de un cobro para la pantalla de pago (solo el dueño del cobro lo ve).
// Si sigue pendiente, consulta al banco como máximo una vez cada 4 segundos.
export async function estadoCobro(uid: string, cobroId: string) {
  const leer = async () =>
    (
      await pool().query(
        `select c.id, c.estado, c.tipo, c.qr_id as "qrId", c.proveedor, c.monto_bs::float as monto, c.vence_en as "venceEn",
                c.orden_id as "ordenId", c.reventa_id as "reventaId"
           from cobros c where c.id = $1 and c.comprador_id = $2`,
        [cobroId, uid],
      )
    ).rows[0];
  let c = await leer();
  if (!c) throw new ErrorApi(404, "COBRO_NO_ENCONTRADO", "No encontramos ese pago.");
  if (c.estado === "creado" && c.proveedor === "baneco" && c.qrId) {
    const { rows } = await pool().query("select reservar_consulta($1) as ok", [cobroId]);
    if (rows[0].ok) {
      try {
        await revisarCobro(cobroId, c.qrId);
        c = await leer();
      } catch (e) {
        if (!(e instanceof ErrorBanco)) throw e;
        // el banco no respondió: se sigue esperando, la próxima consulta reintenta
      }
    }
  }
  return {
    estado: c.estado as string,
    tipo: c.tipo as string,
    monto: c.monto as number,
    venceEn: c.venceEn as string,
    ordenId: c.ordenId as string | null,
    reventaId: c.reventaId as string | null,
  };
}

// Aviso del banco (7.5). Solo se usa como señal para ir a consultar.
export async function avisoDePago(qrId: string): Promise<boolean> {
  const { rows } = await pool().query("select id from cobros where qr_id = $1", [qrId]);
  if (!rows[0]) return false;
  await revisarCobro(rows[0].id, qrId);
  return true;
}

// Tarea programada: consulta cobros pendientes (por si el aviso no llegó),
// vence los que pasaron su tiempo y anula sus QR en el banco.
export async function procesarCobros(ahora = new Date()) {
  if (proveedorPagos() !== "baneco") return { consultados: 0, anulados: 0, conciliados: 0 };
  let consultados = 0, anulados = 0, conciliados = 0;

  const { rows: pendientes } = await pool().query("select * from cobros_para_consultar(40, interval '20 seconds')");
  for (const p of pendientes) {
    try {
      await revisarCobro(p.cobro_id, p.qr_id);
      consultados++;
    } catch (e) {
      if (!(e instanceof ErrorBanco)) throw e;
    }
  }

  const { rows: porAnular } = await pool().query("select * from vencer_cobros()");
  for (const p of porAnular) {
    try {
      // Última consulta antes de anular: si justo se pagó, se confirma (o se
      // marca para devolver si ya era tarde).
      const r = await revisarCobro(p.cobro_id, p.qr_id);
      if (r === "PENDIENTE") await anularQR(p.qr_id);
      await pool().query("update cobros set qr_anulado = true where id = $1", [p.cobro_id]);
      anulados++;
    } catch (e) {
      if (!(e instanceof ErrorBanco)) throw e;
    }
  }

  // Cada 10 minutos (por turno en la base, no por la hora del reloj): conciliar
  // con la lista de pagos que el banco recibió hoy (y ayer, en la primera hora
  // del día en Bolivia).
  const turno = await pool().query("select tomar_turno('conciliar', interval '10 minutes') as ok");
  if (turno.rows[0].ok) {
    try {
      conciliados = await conciliar(ahora);
    } catch (e) {
      if (!(e instanceof ErrorBanco)) throw e;
    }
  }
  return { consultados, anulados, conciliados };
}

// Compara los pagos que el banco dice haber recibido con nuestros cobros.
//  - Pago de un cobro que seguimos viendo pendiente → se confirma (consultando al banco).
//  - Pago de un QR que NO conocemos → queda anotado como "pago_desconocido" para
//    revisarlo a mano (dinero que entró y no sabemos de quién es).
export async function conciliar(ahora = new Date()): Promise<number> {
  const dias = [ahora];
  if (new Date(ahora.getTime() - 4 * 3600_000).getUTCHours() === 0) dias.push(new Date(ahora.getTime() - 86_400_000));
  let conciliados = 0;
  for (const dia of dias) {
    const pagos = await pagosDelDia(dia);
    if (!pagos.length) continue;
    const ids = pagos.map((p) => p.qrId);
    const { rows } = await pool().query<{ id: string; qr_id: string; estado: string }>(
      "select id, qr_id, estado from cobros where qr_id = any($1)",
      [ids],
    );
    const conocidos = new Map(rows.map((r) => [r.qr_id, r]));
    for (const p of pagos) {
      const c = conocidos.get(p.qrId);
      if (!c) {
        // Se anota una sola vez por pago.
        await pool().query(
          `insert into auditoria (accion, detalle)
           select 'pago_desconocido', $1::jsonb
            where not exists (select 1 from auditoria where accion = 'pago_desconocido' and detalle->>'ref' = $2)`,
          [JSON.stringify({ qr: p.qrId, ref: p.transactionId, monto: p.amount, moneda: p.currency }), p.transactionId],
        );
        log({ evento: "pago_desconocido", qr: p.qrId });
        continue;
      }
      if (c.estado === "pagado" || c.estado === "reembolsar") continue;
      await revisarCobro(c.id, c.qr_id);
      conciliados++;
    }
  }
  return conciliados;
}

// Pago simulado (solo pruebas): confirma el cobro como si el banco hubiera pagado.
export async function pagarSimulado(cobroId: string): Promise<ResultadoCobro> {
  const { rows } = await pool().query("select monto_bs from cobros where id = $1 and proveedor = 'simulado'", [cobroId]);
  if (!rows[0]) throw new ErrorApi(404, "COBRO_NO_ENCONTRADO", "No encontramos ese pago.");
  return tx(null, async (c) => {
    const r = await c.query("select confirmar_cobro($1, $2, $3, 'BOB', 'Pago simulado', 'SIM') as r", [
      cobroId, "simulado-" + cobroId, rows[0].monto_bs,
    ]);
    return r.rows[0].r as ResultadoCobro;
  });
}
