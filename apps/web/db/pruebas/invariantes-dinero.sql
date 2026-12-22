-- Reglas del dinero: todos estos números deben ser 0, siempre.
select 'compra pagada sin un cobro pagado que la respalde' as regla, count(*) as n
  from ordenes o where o.estado = 'pagada'
   and not exists (select 1 from cobros c where c.orden_id = o.id and c.estado = 'pagado')
union all select 'compra con dos cobros pagados', count(*)
  from (select orden_id from cobros where estado = 'pagado' and orden_id is not null group by 1 having count(*) > 1) t
union all select 'cobro pagado de una compra que no quedó pagada', count(*)
  from cobros c join ordenes o on o.id = c.orden_id where c.estado = 'pagado' and o.estado <> 'pagada'
union all select 'cobro pagado por un monto distinto al de la compra', count(*)
  from cobros c join ordenes o on o.id = c.orden_id where c.estado = 'pagado' and c.monto_bs <> o.total_bs
union all select 'cobro pagado sin referencia del banco', count(*)
  from cobros where estado in ('pagado', 'reembolsar') and referencia_banco is null
union all select 'compra pagada con referencia distinta a la de su cobro', count(*)
  from ordenes o where o.estado = 'pagada'
   and not exists (select 1 from cobros c where c.orden_id = o.id and c.estado = 'pagado' and c.referencia_banco = o.referencia_pago)
union all select 'reventa vendida sin cobro pagado', count(*)
  from reventas r where r.estado = 'vendida'
   and not exists (select 1 from cobros c where c.reventa_id = r.id and c.estado = 'pagado')
union all select 'reventa vendida cuya entrada no es del comprador', count(*)
  from reventas r join entradas e on e.id = r.entrada_id where r.estado = 'vendida'
   and e.titular_id <> r.comprador_id
   and not exists (select 1 from reventas r2 where r2.entrada_id = r.entrada_id and r2.creado_en > r.creado_en and r2.estado = 'vendida')
union all select 'reventa más cara que lo que costó la entrada', count(*)
  from reventas r join entradas e on e.id = r.entrada_id where r.precio_bs > e.precio_bs
union all select 'entrada en reventa sin publicación activa', count(*)
  from entradas e where e.en_reventa and not exists (select 1 from reventas r where r.entrada_id = e.id and r.estado = 'activa')
union all select 'asiento con dos entradas', count(*)
  from (select asiento_id from entradas group by 1 having count(*) > 1) t
union all select 'entrada sobre asiento no vendido', count(*)
  from entradas e join asientos a on a.id = e.asiento_id where a.estado <> 'vendido'
union all select 'vendido sin entrada', count(*)
  from asientos a where a.estado = 'vendido' and not exists (select 1 from entradas e where e.asiento_id = a.id)
union all select 'total de compra distinto de la suma de sus asientos', count(*)
  from ordenes o where o.total_bs <> (select sum(precio_bs) from orden_asientos where orden_id = o.id)
union all select 'dos cobros vivos para la misma compra', count(*)
  from (select orden_id from cobros where estado = 'creado' and orden_id is not null group by 1 having count(*) > 1) t
union all select 'compra liquidada al dueño que no está pagada', count(*)
  from liquidacion_ordenes lo join ordenes o on o.id = lo.orden_id where o.estado <> 'pagada'
union all select 'liquidación de ventas que no suma sus compras', count(*)
  from liquidaciones l
 where l.tipo = 'ventas' and l.estado <> 'anulada'
   and l.ventas_bs <> (select coalesce(sum(monto_bs), 0) from liquidacion_ordenes where liquidacion_id = l.id)
union all select 'liquidación aprobada o pagada por quien la preparó', count(*)
  from liquidaciones where aprobada_por = preparada_por
union all select 'liquidación pagada sin referencia de la transferencia', count(*)
  from liquidaciones where estado = 'pagada' and coalesce(referencia_pago, '') = '';
