-- =====================================================================
-- Liquidaciones: cuánto se le paga a cada dueño de gradería y el registro
-- de cada transferencia.
--
--   ventas confirmadas (cobro pagado al banco)
-- − costo del medio de pago (tarjeta 1,80%, etc.)
-- − comisión de Carnaval Tickets (% acordado con ese dueño)
-- − retención (% que se guarda hasta después del Carnaval, por devoluciones
--   y contracargos)
-- = neto a transferir
--
-- Reglas para que no se pierda ni se desvíe un boliviano:
--   * Cada compra se liquida UNA sola vez.
--   * La transferencia va SOLO a la cuenta del dueño que un administrador
--     verificó (por llamada). Si el dueño cambia su cuenta, la verificación
--     se pierde sola y hay que volver a verificarla.
--   * Una persona prepara y OTRA aprueba. Si la cuenta cambió entre una
--     cosa y la otra, no se puede aprobar.
--   * Al marcarla pagada se guarda la referencia de la transferencia.
--   * Todo queda en la auditoría.
-- =====================================================================

-- Cuenta para recibir pagos (dueños de gradería y vendedores de reventa).
alter table usuarios add column banco_nombre text check (banco_nombre is null or length(banco_nombre) between 2 and 60);
alter table usuarios add column banco_titular text check (banco_titular is null or length(banco_titular) between 2 and 80);
alter table usuarios add column cuenta_cambiada_en timestamptz;
alter table usuarios add column cuenta_verificada_por uuid references usuarios (id);
alter table usuarios add column cuenta_verificada_en timestamptz;
alter table usuarios add column cuenta_verificada_huella text;

-- Huella de los datos de la cuenta: si cambia cualquier dato, cambia la huella.
create function huella_cuenta(p_banco text, p_titular text, p_numero text) returns text language sql immutable as $$
  select encode(digest(coalesce(p_banco, '') || '|' || coalesce(p_titular, '') || '|' || coalesce(p_numero, ''), 'sha256'), 'hex');
$$;

create function cuenta_verificada(p_usuario uuid) returns boolean language sql stable as $$
  select cuenta_banco is not null and cuenta_verificada_huella = huella_cuenta(banco_nombre, banco_titular, cuenta_banco)
    from usuarios where id = p_usuario;
$$;

-- La persona registra o cambia su propia cuenta. Queda SIN verificar.
create function guardar_mi_cuenta(p_banco text, p_titular text, p_numero text) returns void
language plpgsql as $$
declare v_uid uuid := app.uid();
begin
  if v_uid is null then raise exception 'NO_AUTENTICADO' using errcode = '28000'; end if;
  update usuarios
     set banco_nombre = trim(p_banco), banco_titular = trim(p_titular), cuenta_banco = regexp_replace(p_numero, '\s', '', 'g'),
         cuenta_cambiada_en = now(), cuenta_verificada_por = null, cuenta_verificada_en = null, cuenta_verificada_huella = null
   where id = v_uid;
  -- Nunca se anota el número completo: solo los últimos 4 dígitos.
  perform anotar('cuenta_bancaria_cambiada', jsonb_build_object('banco', p_banco, 'termina_en', right(regexp_replace(p_numero, '\s', '', 'g'), 4)));
end $$;

-- Un administrador confirma (por llamada) que esa cuenta es del dueño.
create function verificar_cuenta(p_usuario uuid) returns void
language plpgsql as $$
declare v_u usuarios%rowtype;
begin
  if mi_rol() is distinct from 'admin' then raise exception 'NO_AUTORIZADO' using errcode = '42501'; end if;
  select * into v_u from usuarios where id = p_usuario for update;
  if not found or v_u.cuenta_banco is null then raise exception 'DUENO_SIN_CUENTA' using errcode = 'P0001'; end if;
  if p_usuario = app.uid() then raise exception 'NO_AUTORIZADO' using errcode = '42501'; end if;  -- nadie verifica su propia cuenta
  update usuarios set cuenta_verificada_por = app.uid(), cuenta_verificada_en = now(),
                      cuenta_verificada_huella = huella_cuenta(banco_nombre, banco_titular, cuenta_banco)
   where id = p_usuario;
  perform anotar('cuenta_bancaria_verificada', jsonb_build_object('usuario', p_usuario, 'termina_en', right(v_u.cuenta_banco, 4)));
end $$;

-- ---------------------------------------------------------------------
-- Condiciones con cada gradería y costo de cada medio de pago
-- ---------------------------------------------------------------------
create table condiciones_graderia (
  graderia_id     text primary key references graderias (id),
  comision_pct    numeric(5,2) not null check (comision_pct between 0 and 50),
  retencion_pct   numeric(5,2) not null check (retencion_pct between 0 and 100),
  actualizado_por uuid references usuarios (id),
  actualizado_en  timestamptz not null default now()
);

create table costos_medio (
  proveedor text primary key,
  pct       numeric(5,2) not null check (pct between 0 and 20)
);
-- Tarjeta: 1,80% según Banco Económico (dic. 2026). QR y cripto: por confirmar.
insert into costos_medio (proveedor, pct) values ('baneco', 0), ('simulado', 0), ('cripto', 0), ('tarjeta', 1.80);

create function fijar_condiciones(p_graderia text, p_comision numeric, p_retencion numeric) returns void
language plpgsql as $$
begin
  if mi_rol() is distinct from 'admin' then raise exception 'NO_AUTORIZADO' using errcode = '42501'; end if;
  insert into condiciones_graderia (graderia_id, comision_pct, retencion_pct, actualizado_por)
  values (p_graderia, p_comision, p_retencion, app.uid())
  on conflict (graderia_id) do update
     set comision_pct = excluded.comision_pct, retencion_pct = excluded.retencion_pct,
         actualizado_por = excluded.actualizado_por, actualizado_en = now();
  perform anotar('condiciones_graderia', jsonb_build_object('graderia', p_graderia, 'comision', p_comision, 'retencion', p_retencion));
end $$;

-- ---------------------------------------------------------------------
-- Liquidaciones
-- ---------------------------------------------------------------------
create table liquidaciones (
  id                  uuid primary key default gen_random_uuid(),
  graderia_id         text not null references graderias (id),
  dueno_id            uuid not null references usuarios (id),
  tipo                text not null check (tipo in ('ventas', 'retencion')),
  estado              text not null default 'preparada' check (estado in ('preparada', 'aprobada', 'pagada', 'anulada')),
  compras             int not null check (compras >= 0),
  ventas_bs           numeric(12,2) not null check (ventas_bs >= 0),
  costo_medios_bs     numeric(12,2) not null check (costo_medios_bs >= 0),
  comision_bs         numeric(12,2) not null check (comision_bs >= 0),
  retencion_bs        numeric(12,2) not null check (retencion_bs >= 0),
  neto_bs             numeric(12,2) not null check (neto_bs > 0),
  comision_pct        numeric(5,2) not null,
  retencion_pct       numeric(5,2) not null,
  banco_nombre        text not null,
  banco_titular       text not null,
  cuenta_banco        text not null,
  cuenta_huella       text not null,
  preparada_por       uuid not null references usuarios (id),
  preparada_en        timestamptz not null default now(),
  aprobada_por        uuid references usuarios (id),
  aprobada_en         timestamptz,
  pagada_por          uuid references usuarios (id),
  pagada_en           timestamptz,
  referencia_pago     text check (referencia_pago is null or length(referencia_pago) between 3 and 80),
  anulada_por         uuid references usuarios (id),
  anulada_en          timestamptz,
  motivo_anulacion    text,
  retencion_liberada_en uuid references liquidaciones (id),   -- la liquidación de retención que la devolvió
  -- dos personas distintas
  check (aprobada_por is null or aprobada_por <> preparada_por),
  check ((estado = 'pagada') = (pagada_en is not null and referencia_pago is not null)),
  check (estado not in ('aprobada', 'pagada') or aprobada_por is not null),
  check (neto_bs = ventas_bs - costo_medios_bs - comision_bs - retencion_bs or tipo = 'retencion')
);
-- Una sola liquidación abierta por gradería a la vez.
create unique index liquidaciones_abierta on liquidaciones (graderia_id) where estado in ('preparada', 'aprobada');
create index liquidaciones_dueno on liquidaciones (dueno_id);

create table liquidacion_ordenes (
  liquidacion_id uuid not null references liquidaciones (id) on delete cascade,
  orden_id       uuid not null references ordenes (id),
  monto_bs       numeric(12,2) not null,
  costo_bs       numeric(12,2) not null,
  primary key (liquidacion_id, orden_id)
);
-- Cada compra se liquida una sola vez (al anular una liquidación se borran sus filas).
create unique index liquidacion_ordenes_una_vez on liquidacion_ordenes (orden_id);

-- Compras de una gradería listas para liquidar: pagadas y confirmadas con el
-- banco, todavía no liquidadas.
create function compras_por_liquidar(p_graderia text)
returns table (orden_id uuid, monto numeric, costo numeric)
language sql stable as $$
  select o.id, o.total_bs, round(o.total_bs * coalesce(cm.pct, 0) / 100, 2)
    from ordenes o
    join cobros c on c.orden_id = o.id and c.estado = 'pagado'
    left join costos_medio cm on cm.proveedor = c.proveedor
   where o.graderia_id = p_graderia and o.estado = 'pagada'
     and not exists (select 1 from liquidacion_ordenes lo where lo.orden_id = o.id)
$$;

create function preparar_liquidacion(p_graderia text, p_tipo text) returns uuid
language plpgsql as $$
declare
  v_g     graderias%rowtype;
  v_u     usuarios%rowtype;
  v_c     condiciones_graderia%rowtype;
  v_id    uuid;
  v_n     int;
  v_vent  numeric(12,2);
  v_costo numeric(12,2);
  v_com   numeric(12,2);
  v_ret   numeric(12,2);
  v_neto  numeric(12,2);
begin
  if mi_rol() is distinct from 'admin' then raise exception 'NO_AUTORIZADO' using errcode = '42501'; end if;
  select * into v_g from graderias where id = p_graderia for update;   -- una a la vez por gradería
  if not found or v_g.dueno_id is null then raise exception 'GRADERIA_SIN_DUENO' using errcode = 'P0001'; end if;
  if exists (select 1 from liquidaciones where graderia_id = p_graderia and estado in ('preparada', 'aprobada')) then
    raise exception 'LIQUIDACION_ABIERTA' using errcode = 'P0001';
  end if;
  select * into v_u from usuarios where id = v_g.dueno_id;
  if not cuenta_verificada(v_u.id) then raise exception 'CUENTA_SIN_VERIFICAR' using errcode = 'P0001'; end if;
  select * into v_c from condiciones_graderia where graderia_id = p_graderia;
  if not found then raise exception 'SIN_CONDICIONES' using errcode = 'P0001'; end if;

  if p_tipo = 'ventas' then
    select count(*), coalesce(sum(monto), 0), coalesce(sum(costo), 0) into v_n, v_vent, v_costo
      from compras_por_liquidar(p_graderia);
    v_com  := round(v_vent * v_c.comision_pct / 100, 2);
    v_ret  := round((v_vent - v_costo - v_com) * v_c.retencion_pct / 100, 2);
    v_neto := v_vent - v_costo - v_com - v_ret;
  elsif p_tipo = 'retencion' then
    select count(*), coalesce(sum(retencion_bs), 0) into v_n, v_neto
      from liquidaciones
     where graderia_id = p_graderia and tipo = 'ventas' and estado = 'pagada'
       and retencion_bs > 0 and retencion_liberada_en is null;
    v_vent := 0; v_costo := 0; v_com := 0; v_ret := 0;
  else
    raise exception 'DATOS_INVALIDOS' using errcode = '22023';
  end if;
  if v_neto <= 0 then raise exception 'NADA_QUE_LIQUIDAR' using errcode = 'P0001'; end if;

  begin
    insert into liquidaciones (graderia_id, dueno_id, tipo, compras, ventas_bs, costo_medios_bs, comision_bs, retencion_bs,
                               neto_bs, comision_pct, retencion_pct, banco_nombre, banco_titular, cuenta_banco,
                               cuenta_huella, preparada_por)
    values (p_graderia, v_u.id, p_tipo, v_n, v_vent, v_costo, v_com, v_ret, v_neto, v_c.comision_pct, v_c.retencion_pct,
            v_u.banco_nombre, v_u.banco_titular, v_u.cuenta_banco, v_u.cuenta_verificada_huella, app.uid())
    returning id into v_id;
  exception when unique_violation then
    raise exception 'LIQUIDACION_ABIERTA' using errcode = 'P0001';
  end;

  if p_tipo = 'ventas' then
    insert into liquidacion_ordenes (liquidacion_id, orden_id, monto_bs, costo_bs)
    select v_id, orden_id, monto, costo from compras_por_liquidar(p_graderia);
  else
    update liquidaciones set retencion_liberada_en = v_id
     where graderia_id = p_graderia and tipo = 'ventas' and estado = 'pagada'
       and retencion_bs > 0 and retencion_liberada_en is null;
  end if;

  perform anotar('liquidacion_preparada', jsonb_build_object('liquidacion', v_id, 'graderia', p_graderia, 'tipo', p_tipo,
    'neto', v_neto, 'compras', v_n, 'termina_en', right(v_u.cuenta_banco, 4)));
  return v_id;
end $$;

create function aprobar_liquidacion(p_liq uuid) returns void
language plpgsql as $$
declare v_l liquidaciones%rowtype;
begin
  if mi_rol() is distinct from 'admin' then raise exception 'NO_AUTORIZADO' using errcode = '42501'; end if;
  select * into v_l from liquidaciones where id = p_liq for update;
  if not found then raise exception 'LIQUIDACION_NO_ENCONTRADA' using errcode = 'P0002'; end if;
  if v_l.estado <> 'preparada' then raise exception 'LIQUIDACION_NO_EDITABLE' using errcode = 'P0001'; end if;
  if v_l.preparada_por = app.uid() then raise exception 'DOBLE_FIRMA' using errcode = 'P0001'; end if;
  -- La cuenta del dueño tiene que seguir siendo la misma que se verificó y se preparó.
  if not cuenta_verificada(v_l.dueno_id)
     or (select huella_cuenta(banco_nombre, banco_titular, cuenta_banco) from usuarios where id = v_l.dueno_id) <> v_l.cuenta_huella then
    raise exception 'CUENTA_CAMBIO' using errcode = 'P0001';
  end if;
  update liquidaciones set estado = 'aprobada', aprobada_por = app.uid(), aprobada_en = now() where id = p_liq;
  perform anotar('liquidacion_aprobada', jsonb_build_object('liquidacion', p_liq, 'neto', v_l.neto_bs));
end $$;

create function marcar_liquidacion_pagada(p_liq uuid, p_referencia text) returns void
language plpgsql as $$
declare v_l liquidaciones%rowtype;
begin
  if mi_rol() is distinct from 'admin' then raise exception 'NO_AUTORIZADO' using errcode = '42501'; end if;
  select * into v_l from liquidaciones where id = p_liq for update;
  if not found then raise exception 'LIQUIDACION_NO_ENCONTRADA' using errcode = 'P0002'; end if;
  if v_l.estado <> 'aprobada' then raise exception 'LIQUIDACION_NO_EDITABLE' using errcode = 'P0001'; end if;
  update liquidaciones set estado = 'pagada', pagada_por = app.uid(), pagada_en = now(), referencia_pago = trim(p_referencia)
   where id = p_liq;
  perform anotar('liquidacion_pagada', jsonb_build_object('liquidacion', p_liq, 'neto', v_l.neto_bs, 'referencia', trim(p_referencia)));
end $$;

create function anular_liquidacion(p_liq uuid, p_motivo text) returns void
language plpgsql as $$
declare v_l liquidaciones%rowtype;
begin
  if mi_rol() is distinct from 'admin' then raise exception 'NO_AUTORIZADO' using errcode = '42501'; end if;
  if coalesce(length(trim(p_motivo)), 0) < 3 then raise exception 'DATOS_INVALIDOS' using errcode = '22023'; end if;
  select * into v_l from liquidaciones where id = p_liq for update;
  if not found then raise exception 'LIQUIDACION_NO_ENCONTRADA' using errcode = 'P0002'; end if;
  -- Una ya pagada no se anula: el dinero salió. Se corrige con otra operación.
  if v_l.estado not in ('preparada', 'aprobada') then raise exception 'LIQUIDACION_NO_EDITABLE' using errcode = 'P0001'; end if;
  update liquidaciones set estado = 'anulada', anulada_por = app.uid(), anulada_en = now(), motivo_anulacion = left(trim(p_motivo), 200)
   where id = p_liq;
  delete from liquidacion_ordenes where liquidacion_id = p_liq;      -- esas compras vuelven a quedar por liquidar
  update liquidaciones set retencion_liberada_en = null where retencion_liberada_en = p_liq;
  perform anotar('liquidacion_anulada', jsonb_build_object('liquidacion', p_liq, 'motivo', left(trim(p_motivo), 200)));
end $$;
