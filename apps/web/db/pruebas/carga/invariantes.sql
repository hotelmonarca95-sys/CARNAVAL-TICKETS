-- Después de la carga, todos estos números deben ser 0.
select 'asiento con dos entradas' as regla, count(*) from (select asiento_id from entradas group by 1 having count(*) > 1) t
union all select 'vendido sin entrada', count(*) from asientos a where estado = 'vendido' and not exists (select 1 from entradas e where e.asiento_id = a.id)
union all select 'entrada sobre asiento no vendido', count(*) from entradas e join asientos a on a.id = e.asiento_id where a.estado <> 'vendido'
union all select 'orden pagada con asientos de menos', count(*) from ordenes o where estado = 'pagada' and (select count(*) from entradas e join orden_asientos oa on oa.asiento_id = e.asiento_id where oa.orden_id = o.id) <> (select count(*) from orden_asientos where orden_id = o.id)
union all select 'retenido sin orden pendiente', count(*) from asientos a where estado = 'retenido' and not exists (select 1 from orden_asientos oa join ordenes o on o.id = oa.orden_id where oa.asiento_id = a.id and o.estado = 'pendiente' and o.comprador_id = a.retenido_por)
union all select 'comprador con dos órdenes pendientes', count(*) from (select comprador_id from ordenes where estado = 'pendiente' group by 1 having count(*) > 1) t
union all select 'total cobrado distinto de la suma de asientos', count(*) from ordenes o where o.total_bs <> (select sum(precio_bs) from orden_asientos where orden_id = o.id)
union all select 'orden con más de 10 asientos', count(*) from (select orden_id from orden_asientos group by 1 having count(*) > 10) t;
