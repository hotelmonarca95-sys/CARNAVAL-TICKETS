-- =====================================================================
-- Revisión de seguridad del dinero (diciembre 2026).
--
-- 1. Pago doble: si una compra ya estaba pagada con OTRA referencia del
--    banco, el segundo pago se marca para devolver (antes se daba por bueno).
-- 2. Cuentas con correo sin comprobar: al entrar con Google (correo
--    verificado por Google) se borra la contraseña que alguien pudo haber
--    puesto con ese correo y se cierran sus sesiones.
-- 3. Turnos para tareas de fondo: si no hay reloj programado, las tareas
--    (vencer cobros, anular QR, soltar asientos, conciliar) se ejecutan
--    igual con el movimiento de la página, una sola vez a la vez.
-- 4. Límite por dirección IP para registro e ingreso.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Pago doble
-- ---------------------------------------------------------------------
create or replace function confirmar_cobro(p_cobro uuid, p_referencia text, p_monto numeric, p_moneda text,
                                           p_pagador text, p_banco text) returns text
language plpgsql as $$
declare
  v_c   cobros%rowtype;
  v_r   reventas%rowtype;
  v_ref text;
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
    if v_res = 'YA_PAGADA' then
      -- La compra ya estaba pagada. Si fue con este mismo pago, está bien;
      -- si fue con otro, la persona pagó dos veces: este dinero se devuelve.
      select referencia_pago into v_ref from ordenes where id = v_c.orden_id;
      if v_ref is distinct from p_referencia then
        v_res := 'REEMBOLSAR';
        perform anotar('pago_doble', jsonb_build_object(
          'cobro', p_cobro, 'orden', v_c.orden_id, 'ref', p_referencia, 'ref_anterior', v_ref));
      end if;
    end if;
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
-- 2. Ingreso con Google sin dejar puertas abiertas
-- ---------------------------------------------------------------------
alter table usuarios add column email_verificado boolean not null default false;

-- Devuelve el id del usuario con ese correo (lo crea si no existe).
create function ingreso_google(p_email text, p_nombre text, p_usuario text) returns uuid
language plpgsql as $$
declare
  v_u usuarios%rowtype;
begin
  select * into v_u from usuarios where email = lower(p_email) for update;
  if not found then
    insert into usuarios (usuario, email, nombre, password_hash, email_verificado)
    values (p_usuario, lower(p_email), p_nombre, '!', true)
    returning * into v_u;
    perform anotar('cuenta_google_creada', jsonb_build_object('usuario', v_u.id));
    return v_u.id;
  end if;
  if not v_u.email_verificado then
    -- Nadie había comprobado que este correo fuera de quien creó la cuenta.
    -- Google ya lo comprobó: la contraseña anterior deja de servir y se
    -- cierran todas las sesiones abiertas con ella.
    update usuarios set email_verificado = true, password_hash = '!' where id = v_u.id;
    delete from sesiones where usuario_id = v_u.id;
    perform anotar('cuenta_verificada_por_google', jsonb_build_object('usuario', v_u.id));
  end if;
  return v_u.id;
end $$;

-- ---------------------------------------------------------------------
-- 3. Turnos para tareas de fondo
-- ---------------------------------------------------------------------
create table tareas (
  nombre  text primary key,
  ultima  timestamptz not null default 'epoch'
);
insert into tareas (nombre) values ('cobros'), ('conciliar');

-- true si a este servidor le toca hacer la tarea ahora (nadie la hizo en
-- `p_cada`). Dos servidores a la vez: solo uno recibe true.
create function tomar_turno(p_nombre text, p_cada interval) returns boolean
language plpgsql as $$
begin
  update tareas set ultima = now()
   where nombre = p_nombre and ultima < now() - p_cada;
  return found;
end $$;

-- ---------------------------------------------------------------------
-- 4. Límite por dirección IP
-- ---------------------------------------------------------------------
create table intentos_ip (
  id         bigint generated always as identity primary key,
  ip         text not null,
  accion     text not null check (accion in ('registro', 'login_fallido')),
  creado_en  timestamptz not null default now()
);
create index intentos_ip_idx on intentos_ip (ip, accion, creado_en);

-- Cuenta el intento y dice si todavía está permitido.
create function permitir_ip(p_ip text, p_accion text, p_max int, p_ventana interval) returns boolean
language plpgsql as $$
declare v_n int;
begin
  select count(*) into v_n from intentos_ip
   where ip = p_ip and accion = p_accion and creado_en > now() - p_ventana;
  return v_n < p_max;
end $$;

-- La limpieza diaria también borra estos intentos viejos.
create or replace function liberar_vencidas() returns int language plpgsql as $$
declare v_n int;
begin
  with vencidas as (
    update ordenes set estado = 'vencida'
     where id in (select id from ordenes
                   where estado = 'pendiente' and vence_en < now() - interval '2 minutes'
                   order by id for update skip locked)
    returning id, comprador_id
  ), sueltos as (
    update asientos a set estado = 'libre', retenido_por = null, retenido_hasta = null
      from orden_asientos oa join vencidas v on v.id = oa.orden_id
     where a.id = oa.asiento_id and a.estado = 'retenido' and a.retenido_por = v.comprador_id
    returning a.id
  )
  select count(*) into v_n from sueltos;
  delete from sesiones where expira_en < now();
  delete from intentos_login where creado_en < now() - interval '1 day';
  delete from intentos_ip where creado_en < now() - interval '1 day';
  return v_n;
end $$;
