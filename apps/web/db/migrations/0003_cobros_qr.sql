-- =====================================================================
-- Cobros con QR del banco (Banco Económico, "QR Connect").
--
-- Un cobro es un QR que el banco genera para una compra (orden) o para una
-- reventa. El dinero se acredita en la cuenta de la empresa. Solo el servidor
-- marca un cobro como pagado, y SOLO después de preguntarle al banco si el QR
-- está pagado y por cuánto: el aviso que manda el banco no trae firma, así que
-- nunca se le cree a ciegas.
-- =====================================================================

create table cobros (
  id                uuid primary key default gen_random_uuid(),
  tipo              text not null check (tipo in ('orden', 'reventa')),
  orden_id          uuid references ordenes (id),
  reventa_id        uuid references reventas (id),
  comprador_id      uuid not null references usuarios (id),
  monto_bs          numeric(10,2) not null check (monto_bs > 0),
  proveedor         text not null check (proveedor in ('baneco', 'simulado')),
  estado            text not null default 'creado'
                    check (estado in ('creado', 'pagado', 'vencido', 'anulado', 'reembolsar')),
  qr_id             text unique,                -- identificador del QR en el banco
  qr_imagen         text,                       -- PNG en base64 que entrega el banco
  vence_en          timestamptz not null,
  referencia_banco  text unique,                -- transactionId del pago en el banco
  pagador_nombre    text,
  pagador_banco     text,
  pagado_en         timestamptz,
  qr_anulado        boolean not null default false,   -- ya se pidió al banco anular el QR
  ultimo_chequeo    timestamptz,                -- última vez que se preguntó al banco
  creado_en         timestamptz not null default now(),
  check ((tipo = 'orden') = (orden_id is not null)),
  check ((tipo = 'reventa') = (reventa_id is not null)),
  check (qr_imagen is null or length(qr_imagen) < 200000)
);
-- un solo cobro vivo por compra o por reventa
create unique index cobros_orden_vivo_idx on cobros (orden_id) where estado = 'creado';
create unique index cobros_reventa_vivo_idx on cobros (reventa_id) where estado = 'creado';
create index cobros_vivos_idx on cobros (vence_en) where estado = 'creado';
create index cobros_por_anular_idx on cobros (vence_en) where qr_id is not null and not qr_anulado;
create index cobros_comprador_idx on cobros (comprador_id);

-- Mientras alguien paga una reventa, nadie más la puede tomar (10 minutos).
alter table reventas add column retenida_por uuid references usuarios (id);
alter table reventas add column retenida_hasta timestamptz;


-- ---------------------------------------------------------------------
-- Iniciar el cobro de una compra propia que está apartada. Si ya hay un cobro
-- vivo para esa compra se devuelve el mismo (doble clic, recarga de la página).
-- ---------------------------------------------------------------------
create function iniciar_cobro_orden(p_orden uuid, p_proveedor text)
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
    return query select v_c.id, v_c.monto_bs, v_c.vence_en, v_c.qr_imagen, v_c.qr_id, false;
    return;
  end if;

  insert into cobros (tipo, orden_id, comprador_id, monto_bs, proveedor, vence_en)
  values ('orden', p_orden, v_o.comprador_id, v_o.total_bs, p_proveedor, v_o.vence_en)
  returning * into v_c;
  perform anotar('cobro_iniciado', jsonb_build_object('cobro', v_c.id, 'orden', p_orden, 'monto', v_o.total_bs));
  return query select v_c.id, v_c.monto_bs, v_c.vence_en, v_c.qr_imagen, v_c.qr_id, true;
end $$;


-- ---------------------------------------------------------------------
-- Apartar una reventa para pagarla: 10 minutos en los que nadie más la puede
-- tomar, y su cobro. Si la misma persona vuelve a pedirla, recibe el mismo cobro.
-- ---------------------------------------------------------------------
create function apartar_reventa(p_reventa uuid, p_proveedor text)
returns table (cobro_id uuid, monto numeric, vence timestamptz, qr_imagen text, qr_id text, nuevo boolean)
language plpgsql as $$
declare
  v_r   reventas%rowtype;
  v_c   cobros%rowtype;
  v_uid uuid := app.uid();
begin
  if v_uid is null then
    raise exception 'NO_AUTENTICADO' using errcode = '42501';
  end if;
  select * into v_r from reventas where id = p_reventa for update;
  if not found or v_r.estado <> 'activa' then
    raise exception 'REVENTA_NO_DISPONIBLE' using errcode = 'P0001';
  end if;
  if v_r.vendedor_id = v_uid then
    raise exception 'ES_TU_PROPIA_REVENTA' using errcode = 'P0001';
  end if;
  if v_r.retenida_por is not null and v_r.retenida_por <> v_uid and v_r.retenida_hasta > now() then
    raise exception 'REVENTA_APARTADA' using errcode = 'P0001';
  end if;

  select * into v_c from cobros c
   where c.reventa_id = p_reventa and c.estado = 'creado' and c.comprador_id = v_uid and c.vence_en > now();
  if found then
    return query select v_c.id, v_c.monto_bs, v_c.vence_en, v_c.qr_imagen, v_c.qr_id, false;
    return;
  end if;

  -- el cobro anterior de otra persona (ya vencido) deja de estar vivo
  update cobros set estado = 'vencido' where reventa_id = p_reventa and estado = 'creado';

  update reventas set retenida_por = v_uid, retenida_hasta = now() + interval '10 minutes'
   where id = p_reventa;
  insert into cobros (tipo, reventa_id, comprador_id, monto_bs, proveedor, vence_en)
  values ('reventa', p_reventa, v_uid, v_r.precio_bs, p_proveedor, now() + interval '10 minutes')
  returning * into v_c;
  perform anotar('cobro_iniciado', jsonb_build_object('cobro', v_c.id, 'reventa', p_reventa, 'monto', v_r.precio_bs));
  return query select v_c.id, v_c.monto_bs, v_c.vence_en, v_c.qr_imagen, v_c.qr_id, true;
end $$;


-- Guarda el QR que generó el banco. Solo para cobros vivos sin QR todavía.
create function guardar_qr(p_cobro uuid, p_qr_id text, p_imagen text) returns void
language plpgsql as $$
begin
  update cobros set qr_id = p_qr_id, qr_imagen = p_imagen
   where id = p_cobro and estado = 'creado' and qr_id is null;
  if not found then
    raise exception 'COBRO_NO_ENCONTRADO' using errcode = 'P0002';
  end if;
end $$;


-- ---------------------------------------------------------------------
-- Confirmar un cobro. La llama el servidor SOLO con datos que acaba de leer
-- de la API del banco (nunca con lo que dice el aviso ni el navegador).
--   PAGADO        → se emitieron las entradas o se transfirió la reventa
--   YA_PAGADO     → ya se había confirmado (el banco avisó dos veces)
--   REEMBOLSAR    → el dinero llegó pero no se puede entregar (tarde, monto
--                   distinto, la reventa ya no estaba): queda anotado para devolver
-- ---------------------------------------------------------------------
create function confirmar_cobro(p_cobro uuid, p_referencia text, p_monto numeric, p_moneda text,
                                p_pagador text, p_banco text) returns text
language plpgsql as $$
declare
  v_c   cobros%rowtype;
  v_r   reventas%rowtype;
  v_res text;
begin
  select * into v_c from cobros where id = p_cobro for update;
  if not found then
    raise exception 'COBRO_NO_ENCONTRADO' using errcode = 'P0002';
  end if;
  if v_c.estado = 'pagado' then
    return 'YA_PAGADO';
  end if;
  if v_c.estado = 'reembolsar' then
    return 'REEMBOLSAR';
  end if;
  if coalesce(length(p_referencia), 0) = 0 then
    raise exception 'DATOS_INVALIDOS' using errcode = '22023';
  end if;

  if p_moneda is distinct from 'BOB' or p_monto is distinct from v_c.monto_bs then
    v_res := 'REEMBOLSAR';
    perform anotar('pago_monto_distinto', jsonb_build_object(
      'cobro', p_cobro, 'ref', p_referencia, 'esperado', v_c.monto_bs, 'recibido', p_monto, 'moneda', p_moneda));
  elsif v_c.tipo = 'orden' then
    v_res := confirmar_pago(v_c.orden_id, p_referencia);
    if v_res in ('PAGADA', 'YA_PAGADA') then v_res := 'PAGADO'; end if;
  else
    select * into v_r from reventas where id = v_c.reventa_id for update;
    if v_r.retenida_por is distinct from v_c.comprador_id
       and v_r.retenida_por is not null and v_r.retenida_hasta > now() then
      v_res := 'REEMBOLSAR';   -- otra persona la tiene apartada ahora
    else
      v_res := confirmar_reventa(v_c.reventa_id, v_c.comprador_id, p_referencia);
      if v_res in ('TRANSFERIDA', 'YA_TRANSFERIDA') then v_res := 'PAGADO'; end if;
    end if;
  end if;

  update cobros
     set estado = case when v_res = 'PAGADO' then 'pagado' else 'reembolsar' end,
         referencia_banco = p_referencia, pagador_nombre = left(p_pagador, 120),
         pagador_banco = left(p_banco, 20), pagado_en = now()
   where id = p_cobro;
  if v_res <> 'PAGADO' then
    perform anotar('cobro_para_reembolsar', jsonb_build_object(
      'cobro', p_cobro, 'ref', p_referencia, 'monto', p_monto, 'comprador', v_c.comprador_id));
  end if;
  return v_res;
end $$;


-- ---------------------------------------------------------------------
-- Tarea programada: cobros cuyo tiempo pasó → 'vencido'. Se deja un margen de
-- 2 minutos (como las compras) por si el pago llegó justo al final. Devuelve los
-- QR que hay que anular en el banco.
-- ---------------------------------------------------------------------
create function vencer_cobros() returns table (cobro_id uuid, qr_id text)
language plpgsql as $$
begin
  update cobros set estado = 'vencido'
   where estado = 'creado' and vence_en < now() - interval '2 minutes';
  update reventas set retenida_por = null, retenida_hasta = null
   where retenida_hasta < now() - interval '2 minutes';
  return query
    select c.id, c.qr_id from cobros c
     where c.qr_id is not null and not c.qr_anulado and c.estado in ('vencido', 'anulado')
     order by c.vence_en limit 100;
end $$;

-- Cobros vivos con QR que conviene consultar en el banco (por si el aviso no llegó).
-- Marca la consulta para que dos servidores no pregunten lo mismo a la vez.
create function cobros_para_consultar(p_max int, p_cada interval) returns table (cobro_id uuid, qr_id text)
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
    returning c.id, c.qr_id;
end $$;

-- Si el cobro que la persona está mirando se puede consultar ahora (máximo una
-- vez cada 4 segundos por cobro, aunque tenga muchas pestañas abiertas).
create function reservar_consulta(p_cobro uuid) returns boolean
language plpgsql as $$
begin
  update cobros set ultimo_chequeo = now()
   where id = p_cobro and estado = 'creado' and qr_id is not null
     and (ultimo_chequeo is null or ultimo_chequeo < now() - interval '4 seconds');
  return found;
end $$;


-- El vendedor no puede retirar su reventa mientras alguien la está pagando.
create or replace function cancelar_reventa(p_reventa uuid) returns void language plpgsql as $$
declare v_entrada uuid;
begin
  if exists (select 1 from reventas
              where id = p_reventa and vendedor_id = app.uid() and estado = 'activa'
                and retenida_por is not null and retenida_hasta > now()) then
    raise exception 'REVENTA_APARTADA' using errcode = 'P0001';
  end if;
  update reventas set estado = 'cancelada', cerrada_en = now()
   where id = p_reventa and vendedor_id = app.uid() and estado = 'activa'
  returning entrada_id into v_entrada;
  if not found then
    raise exception 'REVENTA_NO_ENCONTRADA' using errcode = 'P0002';
  end if;
  update entradas set en_reventa = false where id = v_entrada;
end $$;
