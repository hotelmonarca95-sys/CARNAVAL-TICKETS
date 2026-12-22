-- =====================================================================
-- Panel del dueño de gradería, en el servidor.
--
-- Hasta ahora lo que el dueño configuraba (zonas y precios, fases de venta,
-- asientos rotos, asientos que se guarda) vivía solo en su navegador y no
-- llegaba a los compradores. Desde aquí:
--   * Todo se guarda en la base y lo cambia SOLO el dueño de esa gradería
--     (o un administrador). Cada cambio queda en la auditoría.
--   * Qué asiento se puede comprar y a qué precio lo decide plano_venta(),
--     que usan por igual el plano que ve el comprador y reservar_asientos().
--     Nadie puede comprar un asiento fuera de fase, roto o guardado por el
--     dueño, ni pagar otro precio que el de la fase vigente.
--   * Las fases se cuentan por fecha de Bolivia.
-- =====================================================================

-- Zonas definidas por el dueño (por evento). Sin filas = zonas del catálogo.
create table zonas_graderia (
  graderia_id text not null references graderias (id),
  evento      text not null check (evento in ('primerConvite', 'carnaval')),
  id          text not null check (id ~ '^[A-Za-z0-9_-]{1,40}$'),
  nombre      text not null check (length(nombre) between 1 and 60),
  color       text not null check (color ~ '^#[0-9A-Fa-f]{6}$'),
  precio_bs   numeric(10,2) not null check (precio_bs >= 0 and precio_bs <= 100000),
  orden       int not null,
  primary key (graderia_id, evento, id)
);

create table fases_venta (
  id            uuid primary key default gen_random_uuid(),
  graderia_id   text not null references graderias (id),
  evento        text not null check (evento in ('primerConvite', 'carnaval')),
  nombre        text not null check (length(nombre) between 1 and 80),
  fecha_inicio  date not null,
  fecha_fin     date not null check (fecha_fin >= fecha_inicio),
  precio_bs     numeric(10,2) check (precio_bs is null or (precio_bs > 0 and precio_bs <= 100000)),
  finalizada    boolean not null default false,
  creada_en     timestamptz not null default clock_timestamp()
);
create index fases_venta_graderia_idx on fases_venta (graderia_id, evento);

create table fase_asientos (
  fase_id uuid not null references fases_venta (id) on delete cascade,
  numero  text not null check (numero ~ '^[A-Z]-[0-9]{2,3}$'),
  primary key (fase_id, numero)
);

-- Asientos que quedaron cerrados al finalizar una fase (no se vendieron).
create table asientos_cerrados (
  graderia_id text not null references graderias (id),
  evento      text not null check (evento in ('primerConvite', 'carnaval')),
  numero      text not null,
  fase_id     uuid not null references fases_venta (id) on delete cascade,
  primary key (graderia_id, evento, numero, fase_id)
);

alter table asientos add column inhabilitado_motivo text check (inhabilitado_motivo is null or length(inhabilitado_motivo) between 1 and 200);
alter table asientos add column reservado_dueno boolean not null default false;
alter table asientos add column reserva_usada boolean not null default false;
alter table asientos add constraint asientos_reserva_usada check (not reservado_dueno or reserva_usada);

-- ¿Puede la persona de esta sesión administrar esta gradería?
create function puede_administrar(p_graderia text) returns boolean language sql stable as $$
  select mi_rol() = 'admin'
      or (mi_rol() = 'duenioGrad' and exists (select 1 from graderias where id = p_graderia and dueno_id = app.uid()));
$$;

create function exigir_administrar(p_graderia text) returns void language plpgsql as $$
begin
  if not puede_administrar(p_graderia) then
    raise exception 'NO_AUTORIZADO' using errcode = '42501';
  end if;
end $$;

create function hoy_bolivia() returns date language sql stable as $$
  select (now() at time zone 'America/La_Paz')::date;
$$;

-- ---------------------------------------------------------------------
-- EL PLANO DE VENTA: estado y precio de cada asiento, ahora mismo.
--   libre        se puede comprar a "precio"
--   retenido     otra persona lo está pagando
--   vendido      ya tiene dueño
--   reventa      publicado en el mercado de reventa
--   reservado    el dueño de la gradería se lo guardó
--   inhabilitado roto, cerrado o fuera de fase
-- ---------------------------------------------------------------------
create function plano_venta(p_graderia text, p_evento text)
returns table (asiento_id bigint, numero text, zona_id text, zona text, precio numeric, estado text, motivo text)
language sql stable as $$
  with fases as (
    select f.id, f.precio_bs, f.creada_en,
           (not f.finalizada and hoy_bolivia() between f.fecha_inicio and f.fecha_fin) as activa
      from fases_venta f
     where f.graderia_id = p_graderia and f.evento = p_evento
  ),
  activa_por_numero as (
    select distinct on (fa.numero) fa.numero, f.precio_bs
      from fase_asientos fa join fases f on f.id = fa.fase_id
     where f.activa
     order by fa.numero, f.creada_en desc
  )
  select a.id, a.numero, a.zona_id, a.zona,
         coalesce(apn.precio_bs, a.precio_bs) as precio,
         case
           when e.en_reventa then 'reventa'
           when a.estado = 'vendido' then 'vendido'
           when a.estado = 'retenido' and a.retenido_hasta >= now() then 'retenido'
           when a.inhabilitado_motivo is not null or a.estado = 'bloqueado' then 'inhabilitado'
           when a.reservado_dueno then 'reservado'
           when apn.numero is not null then 'libre'
           when exists (select 1 from asientos_cerrados c
                         where c.graderia_id = p_graderia and c.evento = p_evento and c.numero = a.numero) then 'inhabilitado'
           when exists (select 1 from fases) then 'inhabilitado'
           else 'libre'
         end as estado,
         case
           when a.inhabilitado_motivo is not null then a.inhabilitado_motivo
           when a.reservado_dueno then 'Reservado por el dueño de la gradería'
         end as motivo
    from asientos a
    left join entradas e on e.asiento_id = a.id
    left join activa_por_numero apn on apn.numero = a.numero
   where a.graderia_id = p_graderia and a.evento = p_evento
$$;

-- reservar_asientos: igual que antes, pero el asiento tiene que estar
-- "libre" en el plano de venta y se cobra el precio de la fase vigente.
create or replace function reservar_asientos(p_graderia text, p_evento text, p_numeros text[], p_clave text) returns uuid
language plpgsql as $$
declare
  v_uid    uuid := app.uid();
  v_n      int  := coalesce(cardinality(p_numeros), 0);
  v_orden  uuid;
  v_ids    bigint[];
  v_precios numeric[];
  v_total  numeric(10,2);
begin
  if v_uid is null then
    raise exception 'NO_AUTENTICADO' using errcode = '28000';
  end if;
  if v_n < 1 or v_n > 10 then
    raise exception 'CANTIDAD_INVALIDA' using errcode = '22023';
  end if;
  if (select count(distinct x) from unnest(p_numeros) x) <> v_n then
    raise exception 'ASIENTOS_REPETIDOS' using errcode = '22023';
  end if;

  select id into v_orden from ordenes
   where comprador_id = v_uid and clave_idempotencia = p_clave;
  if found then
    return v_orden;
  end if;

  with vencidas as (
    update ordenes set estado = 'vencida'
     where comprador_id = v_uid and estado = 'pendiente' and vence_en < now()
    returning id
  )
  update asientos a set estado = 'libre', retenido_por = null, retenido_hasta = null
    from orden_asientos oa join vencidas v on v.id = oa.orden_id
   where a.id = oa.asiento_id and a.estado = 'retenido' and a.retenido_por = v_uid;

  if exists (select 1 from ordenes where comprador_id = v_uid and estado = 'pendiente') then
    raise exception 'YA_TIENE_ORDEN_PENDIENTE' using errcode = 'P0001';
  end if;

  -- EL CANDADO, con las reglas del dueño: solo asientos libres en el plano de venta.
  select array_agg(t.id order by t.id), array_agg(t.precio order by t.id), sum(t.precio)
    into v_ids, v_precios, v_total
    from (
      select a.id, pv.precio
        from asientos a
        join graderias g on g.id = a.graderia_id
        join plano_venta(p_graderia, p_evento) pv on pv.asiento_id = a.id
       where a.graderia_id = p_graderia and a.evento = p_evento
         and a.numero = any (p_numeros)
         and g.estado = 'disponible'
         and pv.estado = 'libre' and pv.precio > 0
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
  select v_orden, x.id, x.precio from unnest(v_ids, v_precios) as x(id, precio);

  return v_orden;
end $$;

-- ---------------------------------------------------------------------
-- Zonas y precios
-- p_zonas: [{id, nombre, color, precio, numeros: ["A-01", ...]}, ...]
-- Tienen que cubrir TODOS los asientos de la gradería, cada uno una vez.
-- ---------------------------------------------------------------------
create function guardar_zonas(p_graderia text, p_evento text, p_zonas jsonb) returns void
language plpgsql as $$
declare
  v_total   int;
  v_cubre   int;
  v_distint int;
begin
  perform exigir_administrar(p_graderia);
  if jsonb_typeof(p_zonas) <> 'array' or jsonb_array_length(p_zonas) not between 1 and 30 then
    raise exception 'DATOS_INVALIDOS' using errcode = '22023';
  end if;

  select count(*) into v_total from asientos where graderia_id = p_graderia and evento = p_evento;
  select count(*), count(distinct n) into v_cubre, v_distint
    from jsonb_array_elements(p_zonas) z, jsonb_array_elements_text(z->'numeros') n;
  if v_cubre <> v_distint or v_cubre <> v_total
     or exists (select 1 from jsonb_array_elements(p_zonas) z, jsonb_array_elements_text(z->'numeros') n
                 where not exists (select 1 from asientos a
                                    where a.graderia_id = p_graderia and a.evento = p_evento and a.numero = n)) then
    raise exception 'ZONAS_INCOMPLETAS' using errcode = '22023';
  end if;

  delete from zonas_graderia where graderia_id = p_graderia and evento = p_evento;
  insert into zonas_graderia (graderia_id, evento, id, nombre, color, precio_bs, orden)
  select p_graderia, p_evento, z->>'id', z->>'nombre', z->>'color', (z->>'precio')::numeric, o::int
    from jsonb_array_elements(p_zonas) with ordinality as t(z, o);

  update asientos a
     set zona_id = z->>'id', zona = z->>'nombre', precio_bs = (z->>'precio')::numeric
    from jsonb_array_elements(p_zonas) z, jsonb_array_elements_text(z->'numeros') n
   where a.graderia_id = p_graderia and a.evento = p_evento and a.numero = n;

  perform anotar('zonas_guardadas', jsonb_build_object('graderia', p_graderia, 'evento', p_evento,
    'zonas', (select jsonb_agg(jsonb_build_object('id', z->>'id', 'precio', z->>'precio',
                                                   'asientos', jsonb_array_length(z->'numeros')))
                from jsonb_array_elements(p_zonas) z)));
end $$;

-- ---------------------------------------------------------------------
-- Fases de venta
-- ---------------------------------------------------------------------
create function validar_numeros(p_graderia text, p_evento text, p_numeros text[]) returns void
language plpgsql as $$
begin
  if coalesce(cardinality(p_numeros), 0) > 5000
     or (select count(distinct x) from unnest(p_numeros) x) <> coalesce(cardinality(p_numeros), 0)
     or exists (select 1 from unnest(p_numeros) x
                 where not exists (select 1 from asientos a
                                    where a.graderia_id = p_graderia and a.evento = p_evento and a.numero = x)) then
    raise exception 'DATOS_INVALIDOS' using errcode = '22023';
  end if;
end $$;

create function crear_fase(p_graderia text, p_evento text, p_nombre text, p_inicio date, p_fin date,
                           p_precio numeric, p_numeros text[]) returns uuid
language plpgsql as $$
declare v_id uuid;
begin
  perform exigir_administrar(p_graderia);
  perform validar_numeros(p_graderia, p_evento, p_numeros);
  insert into fases_venta (graderia_id, evento, nombre, fecha_inicio, fecha_fin, precio_bs)
  values (p_graderia, p_evento, p_nombre, p_inicio, p_fin, p_precio) returning id into v_id;
  insert into fase_asientos (fase_id, numero) select v_id, x from unnest(p_numeros) x;
  perform anotar('fase_creada', jsonb_build_object('fase', v_id, 'graderia', p_graderia, 'evento', p_evento,
    'precio', p_precio, 'asientos', cardinality(p_numeros), 'inicio', p_inicio, 'fin', p_fin));
  return v_id;
end $$;

create function actualizar_fase(p_fase uuid, p_nombre text, p_inicio date, p_fin date,
                                p_precio numeric, p_numeros text[]) returns void
language plpgsql as $$
declare v_f fases_venta%rowtype;
begin
  select * into v_f from fases_venta where id = p_fase for update;
  if not found then raise exception 'FASE_NO_ENCONTRADA' using errcode = 'P0002'; end if;
  perform exigir_administrar(v_f.graderia_id);
  perform validar_numeros(v_f.graderia_id, v_f.evento, p_numeros);
  update fases_venta set nombre = p_nombre, fecha_inicio = p_inicio, fecha_fin = p_fin, precio_bs = p_precio
   where id = p_fase;
  delete from fase_asientos where fase_id = p_fase;
  insert into fase_asientos (fase_id, numero) select p_fase, x from unnest(p_numeros) x;
  perform anotar('fase_actualizada', jsonb_build_object('fase', p_fase, 'precio', p_precio,
    'asientos', cardinality(p_numeros), 'inicio', p_inicio, 'fin', p_fin));
end $$;

create function finalizar_fase(p_fase uuid) returns void language plpgsql as $$
declare v_f fases_venta%rowtype;
begin
  select * into v_f from fases_venta where id = p_fase for update;
  if not found then raise exception 'FASE_NO_ENCONTRADA' using errcode = 'P0002'; end if;
  perform exigir_administrar(v_f.graderia_id);
  if v_f.finalizada then return; end if;
  update fases_venta set finalizada = true where id = p_fase;
  insert into asientos_cerrados (graderia_id, evento, numero, fase_id)
  select v_f.graderia_id, v_f.evento, numero, p_fase from fase_asientos where fase_id = p_fase
  on conflict do nothing;
  perform anotar('fase_finalizada', jsonb_build_object('fase', p_fase));
end $$;

create function eliminar_fase(p_fase uuid) returns void language plpgsql as $$
declare v_f fases_venta%rowtype;
begin
  select * into v_f from fases_venta where id = p_fase for update;
  if not found then raise exception 'FASE_NO_ENCONTRADA' using errcode = 'P0002'; end if;
  perform exigir_administrar(v_f.graderia_id);
  delete from fases_venta where id = p_fase;  -- arrastra fase_asientos y asientos_cerrados
  perform anotar('fase_eliminada', jsonb_build_object('fase', p_fase, 'graderia', v_f.graderia_id, 'nombre', v_f.nombre));
end $$;

-- ---------------------------------------------------------------------
-- Asientos rotos (vale para los dos eventos) y asientos que el dueño se guarda
-- ---------------------------------------------------------------------
create function inhabilitar_asiento(p_graderia text, p_numero text, p_motivo text) returns void
language plpgsql as $$
begin
  perform exigir_administrar(p_graderia);
  if coalesce(length(trim(p_motivo)), 0) = 0 then raise exception 'DATOS_INVALIDOS' using errcode = '22023'; end if;
  update asientos set inhabilitado_motivo = left(trim(p_motivo), 200)
   where graderia_id = p_graderia and numero = p_numero;
  if not found then raise exception 'ASIENTO_NO_ENCONTRADO' using errcode = 'P0002'; end if;
  perform anotar('asiento_inhabilitado', jsonb_build_object('graderia', p_graderia, 'numero', p_numero, 'motivo', left(p_motivo, 200)));
end $$;

create function habilitar_asiento(p_graderia text, p_numero text) returns void
language plpgsql as $$
begin
  perform exigir_administrar(p_graderia);
  update asientos set inhabilitado_motivo = null where graderia_id = p_graderia and numero = p_numero;
  if not found then raise exception 'ASIENTO_NO_ENCONTRADO' using errcode = 'P0002'; end if;
  perform anotar('asiento_habilitado', jsonb_build_object('graderia', p_graderia, 'numero', p_numero));
end $$;

-- El dueño puede guardarse un asiento UNA sola vez por evento, y solo si
-- nadie lo compró ni lo está pagando.
create function reservar_para_dueno(p_graderia text, p_evento text, p_numero text) returns void
language plpgsql as $$
declare v_a asientos%rowtype;
begin
  perform exigir_administrar(p_graderia);
  select * into v_a from asientos where graderia_id = p_graderia and evento = p_evento and numero = p_numero for update;
  if not found then raise exception 'ASIENTO_NO_ENCONTRADO' using errcode = 'P0002'; end if;
  if v_a.reservado_dueno then return; end if;
  if v_a.reserva_usada then raise exception 'RESERVA_YA_USADA' using errcode = 'P0001'; end if;
  if not (v_a.estado = 'libre' or (v_a.estado = 'retenido' and v_a.retenido_hasta < now())) then
    raise exception 'ASIENTO_NO_DISPONIBLE' using errcode = 'P0001';
  end if;
  update asientos set reservado_dueno = true, reserva_usada = true,
                      estado = 'libre', retenido_por = null, retenido_hasta = null
   where id = v_a.id;
  perform anotar('asiento_reservado_dueno', jsonb_build_object('graderia', p_graderia, 'evento', p_evento, 'numero', p_numero));
end $$;

create function liberar_de_dueno(p_graderia text, p_evento text, p_numero text) returns void
language plpgsql as $$
begin
  perform exigir_administrar(p_graderia);
  update asientos set reservado_dueno = false
   where graderia_id = p_graderia and evento = p_evento and numero = p_numero;
  if not found then raise exception 'ASIENTO_NO_ENCONTRADO' using errcode = 'P0002'; end if;
  perform anotar('asiento_liberado_dueno', jsonb_build_object('graderia', p_graderia, 'evento', p_evento, 'numero', p_numero));
end $$;
