import { pool } from "../../../server/db";
import { ruta } from "../../../server/http";

// Dinero que necesita atención de una persona. Solo administradores.
//  - reembolsos: pagos que entraron pero no se pudieron entregar (pagó tarde,
//    monto distinto, pagó dos veces, la reventa ya no estaba).
//  - desconocidos: pagos que el banco recibió en un QR que no es de ningún cobro.
//  - reventasPorPagar: reventas vendidas; al vendedor se le debe su precio.
export const GET = ruta({ roles: ["admin"] }, async () => {
  const db = pool();
  const [reembolsos, desconocidos, reventas] = await Promise.all([
    db.query(
      `select c.id, c.tipo, c.monto_bs::float as monto, c.referencia_banco as referencia, c.pagado_en as fecha,
              c.pagador_nombre as pagador, c.pagador_banco as "bancoPagador",
              u.nombre as cliente, u.email, u.celular
         from cobros c join usuarios u on u.id = c.comprador_id
        where c.estado = 'reembolsar'
        order by c.pagado_en desc limit 500`,
    ),
    db.query(
      `select detalle, creado_en as fecha from auditoria
        where accion = 'pago_desconocido' order by creado_en desc limit 500`,
    ),
    db.query(
      `select r.id, r.precio_bs::float as precio, r.cerrada_en as fecha, r.referencia_pago as referencia,
              v.nombre as vendedor, v.email, v.celular, v.cuenta_banco as "cuentaBanco"
         from reventas r join usuarios v on v.id = r.vendedor_id
        where r.estado = 'vendida'
        order by r.cerrada_en desc limit 500`,
    ),
  ]);
  return {
    datos: { reembolsos: reembolsos.rows, desconocidos: desconocidos.rows, reventasPorPagar: reventas.rows },
  };
});
