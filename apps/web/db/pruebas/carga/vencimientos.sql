-- Después de la carga: las compras sin pagar vencen, se liberan, y quien paga tarde no se queda
-- con un asiento que ya es de otro (se marca para devolverle el dinero).
\set QUIET on
create temp table antes as select id from ordenes where estado = 'pendiente';
update ordenes set vence_en = now() - interval '5 minutes' where estado = 'pendiente';
update asientos set retenido_hasta = now() - interval '5 minutes' where estado = 'retenido';
select 'asientos liberados' as que, liberar_vencidas()::text as valor;
-- (consulta aparte: dentro de la misma consulta se vería el estado de antes)
select 'pendientes que quedan', count(*)::text from ordenes where estado = 'pendiente'
union all select 'retenidos que quedan', count(*)::text from asientos where estado = 'retenido';
-- todas pagan tarde: deben recibir REEMBOLSAR y no crear entradas
select 'pagos tardíos -> ' || r as que, count(*)::text as valor
  from (select confirmar_pago(id, 'tarde-' || id) as r from antes) t group by r;
select 'entradas de órdenes vencidas', count(*)::text from entradas e
  join orden_asientos oa on oa.asiento_id = e.asiento_id where oa.orden_id in (select id from antes);
select 'avisos de reembolso en auditoría', count(*)::text from auditoria where accion = 'pago_tardio';
