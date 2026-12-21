-- =====================================================================
-- CARNAVAL TICKETS · Operaciones seguras
-- El servidor no escribe directo en las tablas de venta: llama a estas
-- funciones, y cada una revisa quién llama antes de hacer algo.
-- Los mensajes de error en MAYÚSCULAS son códigos estables que el
-- servidor traduce a una respuesta para el usuario.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Ayudantes
-- ---------------------------------------------------------------------
create function mi_rol() returns rol_usuario language sql stable as $$
  select rol from usuarios where id = app.uid()
$$;

create function anotar(p_accion text, p_detalle jsonb) returns void language sql as $$
  insert into auditoria (actor_id, accion, detalle) values (app.uid(), p_accion, p_detalle)
$$;

-- Firma de un QR: solo se puede calcular con la llave secreta guardada en la base.
create function firma_qr(p_entrada uuid, p_version int) returns text language sql stable as $$
  select substr(encode(hmac(convert_to(p_entrada::text || '.' || p_version::text, 'utf8'),
                            (select valor from secretos where nombre = 'firma_qr'),
                            'sha256'), 'hex'), 1, 32)
$$;

-- Crea los asientos de una gradería para los dos eventos, igual que la app:
-- 9 filas (A a I) por floor(metros * 2) columnas.
create function generar_asientos(p_graderia text) returns int language plpgsql as $$
declare
  v_g graderias%rowtype;
  v_n int;
begin
  select * into v_g from graderias where id = p_graderia;
  if not found then
    raise exception 'GRADERIA_NO_ENCONTRADA' using errcode = 'P0002';
  end if;
  insert into asientos (graderia_id, evento, numero, fila, columna, zona_id, precio_bs, estado)
  select v_g.id, ev, chr(64 + f) || '-' || case when c < 10 then '0' || c::text else c::text end, chr(64 + f), c,
         v_g.id || '-z1', v_g.precio_base,
         case when v_g.estado = 'disponible' and v_g.precio_base > 0 then 'libre' else 'bloqueado' end
    from unnest(array['primerConvite', 'carnaval']) ev,
         generate_series(1, 9) f,
         generate_series(1, floor(v_g.metros_lineales * 2)::int) c
  on conflict (graderia_id, evento, numero) do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- ---------------------------------------------------------------------
-- 1. RESERVAR: aparta asientos por 10 minutos mientras se paga.
--    Todo o nada: si un solo asiento ya no está, no se aparta ninguno.
-- ---------------------------------------------------------------------
create function reservar_asientos(p_graderia text, p_evento text, p_numeros text[], p_clave text) returns uuid
language plpgsql as $$
declare
  v_uid    uuid := app.uid();
  v_n      int  := coalesce(cardinality(p_numeros), 0);
  v_orden  uuid;
  v_ids    bigint[];
  v_total  numeric(10,2);
begin
  if v_uid is null then
    raise exception 'NO_AUTENTICADO' using errcode = '28000';
  end if;
  if v_n < 1 or v_n > 10 then
    raise exception 'CANTIDAD_INVALIDA' using errcode = '22023';       -- máximo 10 asientos por compra
  end if;
  if (select count(distinct x) from unnest(p_numeros) x) <> v_n then
    raise exception 'ASIENTOS_REPETIDOS' using errcode = '22023';
  end if;

  -- Si el celular repite el mismo pedido (mala señal, doble clic), se devuelve la misma orden.
  select id into v_orden from ordenes
   where comprador_id = v_uid and clave_idempotencia = p_clave;
  if found then
    return v_orden;
  end if;

  -- Si esta persona dejó vencer una orden anterior, se cierra y se sueltan sus asientos.
  with vencidas as (
    update ordenes set estado = 'vencida'
     where comprador_id = v_uid and estado = 'pendiente' and vence_en < now()
    returning id
  )
  update asientos a set estado = 'libre', retenido_por = null, retenido_hasta = null
    from orden_asientos oa join vencidas v on v.id = oa.orden_id
   where a.id = oa.asiento_id and a.estado = 'retenido' and a.retenido_por = v_uid;

  if exists (select 1 from ordenes where comprador_id = v_uid and estado = 'pendiente') then
    raise exception 'YA_TIENE_ORDEN_PENDIENTE' using errcode = 'P0001';  -- evita acaparar
  end if;

  -- EL CANDADO. Se bloquean los asientos pedidos, en orden, sin esperar a nadie:
  -- si otra persona los está tomando en este mismo instante, simplemente no cuentan.
  select array_agg(t.id), sum(t.precio_bs) into v_ids, v_total
    from (
      select a.id, a.precio_bs
        from asientos a
        join graderias g on g.id = a.graderia_id
       where a.graderia_id = p_graderia and a.evento = p_evento
         and a.numero = any (p_numeros)
         and g.estado = 'disponible'
         and a.precio_bs > 0
         and (a.estado = 'libre' or (a.estado = 'retenido' and a.retenido_hasta < now()))
       order by a.id
         for update of a skip locked
    ) t;

  if coalesce(cardinality(v_ids), 0) <> v_n then
    raise exception 'ASIENTO_NO_DISPONIBLE' using errcode = 'P0001';
  end if;

  update asientos
     set estado = 'retenido', retenido_por = v_uid, retenido_hasta = now() + interval '10 minutes'
   where id = any (v_ids);

  begin
    insert into ordenes (comprador_id, graderia_id, evento, total_bs, clave_idempotencia, vence_en)
    values (v_uid, p_graderia, p_evento, v_total, p_clave, now() + interval '10 minutes')
    returning id into v_orden;
  exception when unique_violation then
    raise exception 'YA_TIENE_ORDEN_PENDIENTE' using errcode = 'P0001';
  end;

  insert into orden_asientos (orden_id, asiento_id, precio_bs)
  select v_orden, a.id, a.precio_bs from asientos a where a.id = any (v_ids);

  return v_orden;
end $$;

-- El comprador se arrepiente antes de pagar: se sueltan sus asientos.
create function cancelar_orden(p_orden uuid) returns void language plpgsql as $$
declare v_uid uuid := app.uid();
begin
  update ordenes set estado = 'anulada'
   where id = p_orden and comprador_id = v_uid and estado = 'pendiente';
  if not found then
    raise exception 'ORDEN_NO_CANCELABLE' using errcode = 'P0001';
  end if;
  update asientos a set estado = 'libre', retenido_por = null, retenido_hasta = null
    from orden_asientos oa
   where oa.orden_id = p_orden and a.id = oa.asiento_id
     and a.estado = 'retenido' and a.retenido_por = v_uid;
end $$;

-- ---------------------------------------------------------------------
-- 2. CONFIRMAR PAGO: el servidor la llama solo cuando el banco avisa que
--    el dinero entró. Ninguna ruta del comprador llega hasta aquí.
--    Devuelve: PAGADA | YA_PAGADA | REEMBOLSAR
-- ---------------------------------------------------------------------
create function confirmar_pago(p_orden uuid, p_referencia text) returns text language plpgsql as $$
declare
  v_o         ordenes%rowtype;
  v_esperados int;
  v_ids       bigint[];
begin
  select * into v_o from ordenes where id = p_orden for update;
  if not found then
    raise exception 'ORDEN_NO_ENCONTRADA' using errcode = 'P0002';
  end if;
  if v_o.estado = 'pagada' then
    return 'YA_PAGADA';                        -- el banco avisó dos veces: no pasa nada
  end if;
  if v_o.estado <> 'pendiente' then
    perform anotar('pago_tardio', jsonb_build_object('orden', p_orden, 'ref', p_referencia));
    return 'REEMBOLSAR';
  end if;

  select count(*) into v_esperados from orden_asientos where orden_id = p_orden;

  select array_agg(t.id) into v_ids
    from (
      select a.id
        from asientos a
        join orden_asientos oa on oa.asiento_id = a.id
       where oa.orden_id = p_orden
         and a.estado = 'retenido' and a.retenido_por = v_o.comprador_id
       order by a.id
         for update of a
    ) t;

  if coalesce(cardinality(v_ids), 0) <> v_esperados then
    -- pagó demasiado tarde y alguien más ya tomó un asiento: se devuelve el dinero
    update ordenes set estado = 'anulada' where id = p_orden;
    update asientos set estado = 'libre', retenido_por = null, retenido_hasta = null
     where id = any (coalesce(v_ids, '{}'));
    perform anotar('pago_sin_asientos', jsonb_build_object('orden', p_orden, 'ref', p_referencia));
    return 'REEMBOLSAR';
  end if;

  update asientos set estado = 'vendido', retenido_por = null, retenido_hasta = null
   where id = any (v_ids);

  insert into entradas (asiento_id, titular_id, orden_id, precio_bs)
  select oa.asiento_id, v_o.comprador_id, p_orden, oa.precio_bs
    from orden_asientos oa where oa.orden_id = p_orden;

  update ordenes set estado = 'pagada', referencia_pago = p_referencia, pagada_en = now()
   where id = p_orden;

  perform anotar('pago_confirmado', jsonb_build_object('orden', p_orden, 'ref', p_referencia));
  return 'PAGADA';
end $$;

-- Limpieza automática (cada minuto): suelta lo que nadie pagó a tiempo.
create function liberar_vencidas() returns int language plpgsql as $$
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
  return v_n;
end $$;

-- ---------------------------------------------------------------------
-- 3. QR: lo ve solo el titular. Formato  CT1.<entrada>.<versión>.<firma>
--    El QR ya no lleva datos personales: solo sirve si el servidor lo reconoce.
-- ---------------------------------------------------------------------
create function qr_de_entrada(p_entrada uuid) returns text language plpgsql stable as $$
declare v_version int;
begin
  select version into v_version from entradas
   where id = p_entrada and titular_id = app.uid();
  if not found then
    raise exception 'ENTRADA_NO_ENCONTRADA' using errcode = 'P0002';   -- ajena o inexistente: misma respuesta
  end if;
  return 'CT1.' || p_entrada::text || '.' || v_version::text || '.' || firma_qr(p_entrada, v_version);
end $$;

-- ---------------------------------------------------------------------
-- 4. VERIFICAR EN PUERTA: el dueño de esa gradería o un administrador.
--    Marca la entrada como usada en el mismo instante: el segundo intento falla.
--    p_evento es el evento del día; si es null no se compara.
-- ---------------------------------------------------------------------
create function verificar_entrada(p_token text, p_evento text) returns jsonb language plpgsql as $$
declare
  v_uid     uuid := app.uid();
  v_rol     rol_usuario := mi_rol();
  v_partes  text[];
  v_id      uuid;
  v_ver     int;
  v_e       record;
  v_ok      record;
begin
  if v_rol is null or v_rol not in ('duenioGrad', 'admin') then
    raise exception 'NO_AUTORIZADO' using errcode = '42501';
  end if;

  if p_token is null or length(p_token) > 120 then
    return jsonb_build_object('valido', false, 'motivo', 'QR_INVALIDO');
  end if;
  v_partes := string_to_array(p_token, '.');
  if cardinality(v_partes) <> 4 or v_partes[1] <> 'CT1' then
    return jsonb_build_object('valido', false, 'motivo', 'QR_INVALIDO');
  end if;
  begin
    v_id  := v_partes[2]::uuid;
    v_ver := v_partes[3]::int;
  exception when others then
    return jsonb_build_object('valido', false, 'motivo', 'QR_INVALIDO');
  end;
  if v_partes[4] is distinct from firma_qr(v_id, v_ver) then
    perform anotar('qr_falso', '{}');
    return jsonb_build_object('valido', false, 'motivo', 'QR_INVALIDO');
  end if;

  update entradas e
     set usada_en = now(), usada_por = v_uid
    from asientos a, graderias g
   where e.id = v_id and e.version = v_ver
     and e.usada_en is null and e.en_reventa = false
     and a.id = e.asiento_id and g.id = a.graderia_id
     and (p_evento is null or a.evento = p_evento)
     and (v_rol = 'admin' or g.dueno_id = v_uid)
  returning a.fila, a.numero, a.zona, a.evento, g.id as graderia_id, g.nombre as graderia, e.titular_id into v_ok;

  if found then
    perform anotar('entrada_validada', jsonb_build_object('entrada', v_id));
    return jsonb_build_object(
      'valido', true, 'fila', v_ok.fila, 'numero', v_ok.numero, 'zona', v_ok.zona, 'evento', v_ok.evento,
      'graderiaId', v_ok.graderia_id, 'graderia', v_ok.graderia,
      'titular', (select nombre from usuarios where id = v_ok.titular_id));
  end if;

  select e.version, e.usada_en, e.en_reventa, a.evento, g.dueno_id, g.nombre as graderia into v_e
    from entradas e join asientos a on a.id = e.asiento_id join graderias g on g.id = a.graderia_id
   where e.id = v_id;

  if not found then
    return jsonb_build_object('valido', false, 'motivo', 'QR_INVALIDO');
  elsif v_e.version <> v_ver then
    return jsonb_build_object('valido', false, 'motivo', 'QR_ANULADO_POR_REVENTA');
  elsif v_rol <> 'admin' and v_e.dueno_id is distinct from v_uid then
    return jsonb_build_object('valido', false, 'motivo', 'ES_DE_OTRA_GRADERIA');
  elsif p_evento is not null and v_e.evento <> p_evento then
    return jsonb_build_object('valido', false, 'motivo', 'ES_PARA_OTRO_EVENTO', 'evento', v_e.evento);
  elsif v_e.usada_en is not null then
    return jsonb_build_object('valido', false, 'motivo', 'YA_USADA', 'usadaEn', v_e.usada_en);
  else
    return jsonb_build_object('valido', false, 'motivo', 'ESTA_EN_REVENTA');
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 5. REVENTA controlada: precio tope = lo que costó. Al venderse, el QR
--    del vendedor deja de servir y el comprador recibe uno nuevo.
-- ---------------------------------------------------------------------
create function publicar_reventa(p_entrada uuid, p_precio numeric) returns uuid language plpgsql as $$
declare
  v_uid uuid := app.uid();
  v_e   entradas%rowtype;
  v_id  uuid;
begin
  select * into v_e from entradas where id = p_entrada and titular_id = v_uid for update;
  if not found then
    raise exception 'ENTRADA_NO_ENCONTRADA' using errcode = 'P0002';
  end if;
  if v_e.usada_en is not null then
    raise exception 'ENTRADA_YA_USADA' using errcode = 'P0001';
  end if;
  if v_e.en_reventa then
    raise exception 'YA_ESTA_EN_REVENTA' using errcode = 'P0001';
  end if;
  if p_precio is null or p_precio <= 0 or p_precio > v_e.precio_bs then
    raise exception 'PRECIO_FUERA_DE_RANGO' using errcode = '22023';     -- no se revende más caro
  end if;
  update entradas set en_reventa = true where id = p_entrada;
  insert into reventas (entrada_id, vendedor_id, precio_bs)
  values (p_entrada, v_uid, p_precio) returning id into v_id;
  perform anotar('reventa_publicada', jsonb_build_object('reventa', v_id, 'precio', p_precio));
  return v_id;
end $$;

create function cancelar_reventa(p_reventa uuid) returns void language plpgsql as $$
declare v_entrada uuid;
begin
  update reventas set estado = 'cancelada', cerrada_en = now()
   where id = p_reventa and vendedor_id = app.uid() and estado = 'activa'
  returning entrada_id into v_entrada;
  if not found then
    raise exception 'REVENTA_NO_ENCONTRADA' using errcode = 'P0002';
  end if;
  update entradas set en_reventa = false where id = v_entrada;
end $$;

-- El servidor la llama cuando el pago del comprador ya entró.
-- Devuelve: TRANSFERIDA | YA_TRANSFERIDA | REEMBOLSAR
create function confirmar_reventa(p_reventa uuid, p_comprador uuid, p_referencia text) returns text
language plpgsql as $$
declare v_r reventas%rowtype;
begin
  select * into v_r from reventas where id = p_reventa for update;
  if not found then
    raise exception 'REVENTA_NO_ENCONTRADA' using errcode = 'P0002';
  end if;
  if v_r.estado = 'vendida' and v_r.referencia_pago = p_referencia then
    return 'YA_TRANSFERIDA';
  end if;
  if v_r.estado <> 'activa' or v_r.vendedor_id = p_comprador then
    return 'REEMBOLSAR';
  end if;

  update entradas
     set titular_id = p_comprador, version = version + 1, en_reventa = false
   where id = v_r.entrada_id and titular_id = v_r.vendedor_id and usada_en is null;
  if not found then
    return 'REEMBOLSAR';
  end if;

  update reventas
     set estado = 'vendida', comprador_id = p_comprador, referencia_pago = p_referencia, cerrada_en = now()
   where id = p_reventa;
  perform anotar('reventa_transferida', jsonb_build_object('reventa', p_reventa, 'ref', p_referencia));
  return 'TRANSFERIDA';
end $$;

-- ---------------------------------------------------------------------
-- 6. DUEÑO Y ADMINISTRACIÓN. Todo queda en la auditoría.
-- ---------------------------------------------------------------------

-- Zonas: el dueño pone nombre y precio a un conjunto de asientos (no tiene que ser
-- un rectángulo). p_evento null = los dos eventos. Solo cambia asientos que aún no
-- se vendieron ni están apartados. Precio 0 = no se venden.
create function fijar_zona(p_graderia text, p_evento text, p_zona_id text, p_nombre text,
                           p_precio numeric, p_numeros text[]) returns int language plpgsql as $$
declare v_n int;
begin
  if not exists (select 1 from graderias
                  where id = p_graderia and (dueno_id = app.uid() or mi_rol() = 'admin')) then
    raise exception 'GRADERIA_NO_ENCONTRADA' using errcode = 'P0002';
  end if;
  if (p_evento is not null and p_evento not in ('primerConvite', 'carnaval'))
     or p_precio is null or p_precio < 0 or p_precio > 100000
     or coalesce(length(trim(p_nombre)), 0) not between 1 and 40
     or coalesce(length(p_zona_id), 0) not between 1 and 60
     or coalesce(cardinality(p_numeros), 0) not between 1 and 5000 then
    raise exception 'DATOS_INVALIDOS' using errcode = '22023';
  end if;
  update asientos
     set zona_id = p_zona_id, zona = trim(p_nombre),
         precio_bs = p_precio,
         estado = case when p_precio > 0 then 'libre' else 'bloqueado' end
   where graderia_id = p_graderia
     and (p_evento is null or evento = p_evento)
     and numero = any (p_numeros)
     and estado in ('libre', 'bloqueado');
  get diagnostics v_n = row_count;
  perform anotar('zona_fijada', jsonb_build_object('graderia', p_graderia, 'evento', p_evento,
                 'zona', p_zona_id, 'precio', p_precio, 'asientos', v_n));
  return v_n;
end $$;

-- El administrador asigna una gradería a un dueño (o la deja sin dueño con null).
create function asignar_graderia(p_graderia text, p_dueno uuid) returns void language plpgsql as $$
begin
  if mi_rol() is distinct from 'admin' then
    raise exception 'NO_AUTORIZADO' using errcode = '42501';
  end if;
  if p_dueno is not null and not exists (select 1 from usuarios where id = p_dueno and rol = 'duenioGrad') then
    raise exception 'DUENO_NO_VALIDO' using errcode = '22023';
  end if;
  update graderias set dueno_id = p_dueno where id = p_graderia;
  if not found then
    raise exception 'GRADERIA_NO_ENCONTRADA' using errcode = 'P0002';
  end if;
  perform anotar('graderia_asignada', jsonb_build_object('graderia', p_graderia, 'dueno', p_dueno));
end $$;

create function asignar_rol(p_usuario uuid, p_rol rol_usuario) returns void language plpgsql as $$
begin
  if mi_rol() is distinct from 'admin' then
    raise exception 'NO_AUTORIZADO' using errcode = '42501';
  end if;
  update usuarios set rol = p_rol where id = p_usuario;
  if not found then
    raise exception 'USUARIO_NO_ENCONTRADO' using errcode = 'P0002';
  end if;
  perform anotar('rol_asignado', jsonb_build_object('usuario', p_usuario, 'rol', p_rol));
end $$;
