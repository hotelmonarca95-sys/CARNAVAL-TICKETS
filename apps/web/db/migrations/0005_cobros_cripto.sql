-- =====================================================================
-- Cobros con criptomonedas (USDT, USDC, Bitcoin) a través de un procesador
-- de pagos cripto (por ejemplo NOWPayments, CoinGate o BitPay).
--
-- Reglas:
--   * El precio sigue en bolivianos. Al crear el cobro se fija la tasa y el
--     monto exacto en cripto; ese monto no cambia aunque el precio del
--     Bitcoin se mueva.
--   * Un cobro cripto solo se confirma con lo que responde la API del
--     procesador a una consulta nuestra, igual que el banco.
--   * Pagó menos, en otra moneda o en otra red → se marca para devolver.
--     Pagó de más → se entrega y la diferencia queda anotada para devolver.
--   * Una compra tiene un solo cobro vivo: si la persona cambia de QR del
--     banco a cripto (o al revés), el cobro anterior se anula y su QR se
--     anula en el banco con la tarea de fondo.
-- =====================================================================

alter table cobros drop constraint cobros_proveedor_check;
alter table cobros add constraint cobros_proveedor_check check (proveedor in ('baneco', 'simulado', 'cripto'));

alter table cobros add column cripto_moneda text check (cripto_moneda ~ '^[A-Z0-9]{2,10}$');
alter table cobros add column cripto_red    text check (cripto_red ~ '^[A-Z0-9_]{2,20}$');
alter table cobros add column cripto_monto  numeric(30, 10) check (cripto_monto > 0);
alter table cobros add column cripto_direccion text check (length(cripto_direccion) <= 200);
alter table cobros add column cripto_usd    numeric(12, 2) check (cripto_usd > 0);
alter table cobros add column tasa_bs_usd   numeric(12, 4) check (tasa_bs_usd > 0);
alter table cobros add constraint cobros_cripto_completo check (
  proveedor <> 'cripto' or (cripto_moneda is not null and cripto_red is not null and cripto_usd is not null and tasa_bs_usd is not null)
);

-- ---------------------------------------------------------------------
-- Iniciar el cobro de una compra con un proveedor. Si hay un cobro vivo del
-- MISMO proveedor (y misma moneda y red, en cripto) se devuelve ese. Si el
-- vivo es de otro proveedor, se anula: la tarea de fondo anula su QR.
-- ---------------------------------------------------------------------
create or replace function iniciar_cobro_orden_con(p_orden uuid, p_proveedor text, p_moneda text, p_red text,
                                                   p_tasa numeric)
returns table (cobro_id uuid, monto numeric, vence timestamptz, qr_imagen text, qr_id text, nuevo boolean)
language plpgsql as $$
declare
  v_o ordenes%rowtype;
  v_c cobros%rowtype;
begin
  select * into v_o from ordenes where id = p_orden and comprador_id = app.uid() for update;
  if not found then
    raise exception 'ORDEN_NO_ENCONTRADA' using errcode = 'P0002';
  end if;
  if v_o.estado <> 'pendiente' or v_o.vence_en < now() then
    raise exception 'ORDEN_VENCIDA' using errcode = 'P0001';
  end if;

  select * into v_c from cobros c where c.orden_id = p_orden and c.estado = 'creado';
  if found then
    if v_c.proveedor = p_proveedor
       and (p_proveedor <> 'cripto' or (v_c.cripto_moneda = p_moneda and v_c.cripto_red = p_red)) then
      return query select v_c.id, v_c.monto_bs, v_c.vence_en, v_c.qr_imagen, v_c.qr_id, false;
      return;
    end if;
    update cobros set estado = 'anulado' where id = v_c.id;
    perform anotar('cobro_cambiado', jsonb_build_object('cobro', v_c.id, 'de', v_c.proveedor, 'a', p_proveedor));
  end if;

  if p_proveedor = 'cripto' then
    if p_tasa is null or p_tasa <= 0 or p_moneda is null or p_red is null then
      raise exception 'DATOS_INVALIDOS' using errcode = '22023';
    end if;
    insert into cobros (tipo, orden_id, comprador_id, monto_bs, proveedor, vence_en,
                        cripto_moneda, cripto_red, cripto_usd, tasa_bs_usd)
    values ('orden', p_orden, v_o.comprador_id, v_o.total_bs, 'cripto', v_o.vence_en,
            p_moneda, p_red, round(v_o.total_bs / p_tasa, 2), p_tasa)
    returning * into v_c;
  else
    insert into cobros (tipo, orden_id, comprador_id, monto_bs, proveedor, vence_en)
    values ('orden', p_orden, v_o.comprador_id, v_o.total_bs, p_proveedor, v_o.vence_en)
    returning * into v_c;
  end if;
  perform anotar('cobro_iniciado', jsonb_build_object('cobro', v_c.id, 'orden', p_orden, 'monto', v_o.total_bs,
                 'proveedor', p_proveedor, 'moneda', p_moneda, 'red', p_red));
  return query select v_c.id, v_c.monto_bs, v_c.vence_en, v_c.qr_imagen, v_c.qr_id, true;
end $$;

-- La función anterior queda como atajo (QR del banco o pago simulado).
create or replace function iniciar_cobro_orden(p_orden uuid, p_proveedor text)
returns table (cobro_id uuid, monto numeric, vence timestamptz, qr_imagen text, qr_id text, nuevo boolean)
language sql as $$
  select * from iniciar_cobro_orden_con(p_orden, p_proveedor, null, null, null)
$$;

-- Guarda la factura que creó el procesador cripto (dirección y monto exacto).
create function guardar_factura_cripto(p_cobro uuid, p_factura text, p_direccion text, p_monto numeric) returns void
language plpgsql as $$
begin
  update cobros set qr_id = p_factura, cripto_direccion = p_direccion, cripto_monto = p_monto
   where id = p_cobro and estado = 'creado' and qr_id is null and proveedor = 'cripto';
  if not found then
    raise exception 'COBRO_NO_ENCONTRADO' using errcode = 'P0002';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Confirmar un cobro cripto con lo que el procesador acaba de responder.
--   PAGADO / YA_PAGADO / REEMBOLSAR (igual que confirmar_cobro)
-- ---------------------------------------------------------------------
create function confirmar_cobro_cripto(p_cobro uuid, p_referencia text, p_pagado numeric, p_moneda text,
                                       p_red text, p_usd numeric) returns text
language plpgsql as $$
declare
  v_c cobros%rowtype;
  v_res text;
begin
  select * into v_c from cobros where id = p_cobro for update;
  if not found or v_c.proveedor <> 'cripto' then
    raise exception 'COBRO_NO_ENCONTRADO' using errcode = 'P0002';
  end if;
  if v_c.estado = 'pagado' then return 'YA_PAGADO'; end if;
  if v_c.estado = 'reembolsar' then return 'REEMBOLSAR'; end if;
  if coalesce(length(p_referencia), 0) = 0 or p_pagado is null or p_pagado < 0 then
    raise exception 'DATOS_INVALIDOS' using errcode = '22023';
  end if;

  -- Otra moneda, otra red, otro precio en dólares o menos de lo pedido: no se entrega.
  if p_moneda is distinct from v_c.cripto_moneda or p_red is distinct from v_c.cripto_red
     or p_usd is distinct from v_c.cripto_usd or v_c.cripto_monto is null or p_pagado < v_c.cripto_monto then
    update cobros set estado = 'reembolsar', referencia_banco = p_referencia, pagado_en = now(),
                      pagador_nombre = 'cripto', pagador_banco = left(p_red, 20)
     where id = p_cobro;
    perform anotar('pago_cripto_incorrecto', jsonb_build_object(
      'cobro', p_cobro, 'ref', p_referencia, 'esperado', v_c.cripto_monto, 'pagado', p_pagado,
      'moneda', p_moneda, 'moneda_esperada', v_c.cripto_moneda, 'red', p_red, 'red_esperada', v_c.cripto_red));
    perform anotar('cobro_para_reembolsar', jsonb_build_object(
      'cobro', p_cobro, 'ref', p_referencia, 'monto', p_pagado, 'moneda', p_moneda, 'comprador', v_c.comprador_id));
    return 'REEMBOLSAR';
  end if;

  if p_pagado > v_c.cripto_monto then
    perform anotar('pago_cripto_de_mas', jsonb_build_object(
      'cobro', p_cobro, 'ref', p_referencia, 'esperado', v_c.cripto_monto, 'pagado', p_pagado, 'moneda', p_moneda,
      'devolver', p_pagado - v_c.cripto_monto));
  end if;
  -- Desde aquí es igual que cualquier cobro: asientos, entradas, pago doble.
  v_res := confirmar_cobro(p_cobro, p_referencia, v_c.monto_bs, 'BOB', 'cripto', p_red);
  return v_res;
end $$;

-- Las tareas de fondo necesitan saber de qué proveedor es cada cobro.
drop function cobros_para_consultar(int, interval);
create function cobros_para_consultar(p_max int, p_cada interval)
returns table (cobro_id uuid, qr_id text, proveedor text)
language plpgsql as $$
begin
  return query
    update cobros c set ultimo_chequeo = now()
     where c.id in (select x.id from cobros x
                     where x.estado in ('creado', 'vencido') and x.qr_id is not null and not x.qr_anulado
                       and (x.ultimo_chequeo is null or x.ultimo_chequeo < now() - p_cada)
                     order by x.ultimo_chequeo nulls first
                     limit p_max
                       for update skip locked)
    returning c.id, c.qr_id, c.proveedor;
end $$;

drop function vencer_cobros();
create function vencer_cobros() returns table (cobro_id uuid, qr_id text, proveedor text)
language plpgsql as $$
begin
  update cobros set estado = 'vencido'
   where estado = 'creado' and vence_en < now() - interval '2 minutes';
  update reventas set retenida_por = null, retenida_hasta = null
   where retenida_hasta < now() - interval '2 minutes';
  return query
    select c.id, c.qr_id, c.proveedor from cobros c
     where c.qr_id is not null and not c.qr_anulado and c.estado in ('vencido', 'anulado')
     order by c.vence_en limit 100;
end $$;
