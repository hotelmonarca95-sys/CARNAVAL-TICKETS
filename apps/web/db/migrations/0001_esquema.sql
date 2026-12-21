-- =====================================================================
-- CARNAVAL TICKETS · Esquema de base de datos (PostgreSQL)
--
-- Reglas que la base de datos hace cumplir por sí sola:
--   1. Un asiento se vende una sola vez por evento.
--   2. Cada entrada tiene un QR firmado, único y de un solo uso.
--   3. Al revender, el QR anterior deja de servir.
--   4. Los roles viven en el servidor; nadie los elige en pantalla.
-- =====================================================================

create extension if not exists pgcrypto;

-- Quién está haciendo la operación. El servidor lo fija en cada transacción
-- con  select set_config('app.user_id', '<uuid>', true).
create schema if not exists app;
create function app.uid() returns uuid language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

-- ---------------------------------------------------------------------
-- Usuarios y sesiones
-- ---------------------------------------------------------------------
create type rol_usuario as enum ('cliente', 'duenioGrad', 'admin');

create table usuarios (
  id             uuid primary key default gen_random_uuid(),
  usuario        text not null check (usuario ~ '^[a-z0-9._-]{3,30}$'),
  email          text not null check (email = lower(email) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  nombre         text not null check (length(nombre) between 2 and 80),
  celular        text check (celular ~ '^\+?[0-9 ]{7,20}$'),
  cuenta_banco   text check (length(cuenta_banco) <= 120),
  rol            rol_usuario not null default 'cliente',
  password_hash  text not null,
  creado_en      timestamptz not null default now(),
  unique (usuario),
  unique (email)
);

-- La cookie del navegador guarda un token al azar; aquí solo se guarda su huella.
create table sesiones (
  token_hash  bytea primary key,
  usuario_id  uuid not null references usuarios (id) on delete cascade,
  creado_en   timestamptz not null default now(),
  expira_en   timestamptz not null
);
create index sesiones_usuario_idx on sesiones (usuario_id);
create index sesiones_expira_idx on sesiones (expira_en);

-- Para frenar a quien prueba contraseñas una tras otra.
create table intentos_login (
  id         bigint generated always as identity primary key,
  clave      text not null,                 -- usuario o correo, en minúsculas
  exito      boolean not null,
  creado_en  timestamptz not null default now()
);
create index intentos_login_clave_idx on intentos_login (clave, creado_en);

-- ---------------------------------------------------------------------
-- Graderías y asientos
-- ---------------------------------------------------------------------
create table graderias (
  id               text primary key check (id ~ '^[a-z0-9-]{1,40}$'),   -- ej. predio-212
  codigo           text,                                                -- ej. 100-A
  nombre           text not null check (length(nombre) between 1 and 160),
  ubicacion        text not null default '',
  metros_lineales  numeric(8,2) not null check (metros_lineales > 0),
  precio_base      numeric(10,2) not null check (precio_base >= 0),
  estado           text not null default 'disponible'
                   check (estado in ('disponible', 'agotado', 'proximamente')),
  dueno_id         uuid references usuarios (id),
  creado_en        timestamptz not null default now()
);
create index graderias_dueno_idx on graderias (dueno_id);

-- Primer Convite y Carnaval son eventos distintos: cada asiento existe una vez por evento.
create table asientos (
  id              bigint generated always as identity primary key,
  graderia_id     text not null references graderias (id),
  evento          text not null check (evento in ('primerConvite', 'carnaval')),
  numero          text not null check (numero ~ '^[A-Z]-[0-9]{2,3}$'),  -- ej. A-01
  fila            text not null,
  columna         int  not null check (columna > 0),
  zona_id         text not null default 'z1',
  zona            text not null default 'Zona Unica',
  precio_bs       numeric(10,2) not null check (precio_bs >= 0),
  estado          text not null default 'libre'
                  check (estado in ('libre', 'retenido', 'vendido', 'bloqueado')),
  retenido_por    uuid references usuarios (id),
  retenido_hasta  timestamptz,
  unique (graderia_id, evento, numero),
  -- un asiento "retenido" siempre tiene quién lo retiene y hasta cuándo
  check ((estado = 'retenido') = (retenido_por is not null and retenido_hasta is not null))
);
create index asientos_estado_idx on asientos (graderia_id, evento, estado);
create index asientos_retencion_idx on asientos (retenido_hasta) where estado = 'retenido';

-- ---------------------------------------------------------------------
-- Órdenes, entradas y reventa
-- ---------------------------------------------------------------------
create table ordenes (
  id                  uuid primary key default gen_random_uuid(),
  comprador_id        uuid not null references usuarios (id),
  graderia_id         text not null references graderias (id),
  evento              text not null check (evento in ('primerConvite', 'carnaval')),
  estado              text not null default 'pendiente'
                      check (estado in ('pendiente', 'pagada', 'vencida', 'anulada')),
  total_bs            numeric(10,2) not null check (total_bs > 0),
  clave_idempotencia  text not null check (length(clave_idempotencia) between 8 and 80),
  referencia_pago     text unique,            -- id del pago en el banco o pasarela
  vence_en            timestamptz not null,
  creado_en           timestamptz not null default now(),
  pagada_en           timestamptz,
  -- si el celular reintenta el mismo clic, no se crea una segunda orden
  unique (comprador_id, clave_idempotencia)
);
create index ordenes_pendientes_idx on ordenes (vence_en) where estado = 'pendiente';
create unique index ordenes_una_pendiente_idx on ordenes (comprador_id) where estado = 'pendiente';
create index ordenes_graderia_idx on ordenes (graderia_id);

create table orden_asientos (
  orden_id    uuid   not null references ordenes (id),
  asiento_id  bigint not null references asientos (id),
  precio_bs   numeric(10,2) not null,
  primary key (orden_id, asiento_id)
);
create index orden_asientos_asiento_idx on orden_asientos (asiento_id);

create table entradas (
  id          uuid primary key default gen_random_uuid(),
  asiento_id  bigint not null unique references asientos (id),   -- 1 asiento = 1 entrada. Imposible duplicar.
  titular_id  uuid not null references usuarios (id),
  orden_id    uuid not null references ordenes (id),
  precio_bs   numeric(10,2) not null,
  version     int  not null default 1,           -- sube en cada reventa: anula el QR anterior
  en_reventa  boolean not null default false,    -- mientras está publicada no sirve para entrar
  usada_en    timestamptz,
  usada_por   uuid references usuarios (id),     -- quién la validó en puerta
  creado_en   timestamptz not null default now(),
  check ((usada_en is null) = (usada_por is null))
);
create index entradas_titular_idx on entradas (titular_id);

create table reventas (
  id               uuid primary key default gen_random_uuid(),
  entrada_id       uuid not null references entradas (id),
  vendedor_id      uuid not null references usuarios (id),
  precio_bs        numeric(10,2) not null check (precio_bs > 0),
  estado           text not null default 'activa' check (estado in ('activa', 'vendida', 'cancelada')),
  comprador_id     uuid references usuarios (id),
  referencia_pago  text unique,
  creado_en        timestamptz not null default now(),
  cerrada_en       timestamptz
);
-- una entrada solo puede estar publicada una vez a la vez
create unique index reventas_activa_idx on reventas (entrada_id) where estado = 'activa';
create index reventas_vendedor_idx on reventas (vendedor_id);

-- Registro de todo lo importante: quién hizo qué y cuándo. Solo se agrega, nunca se edita.
create table auditoria (
  id         bigint generated always as identity primary key,
  actor_id   uuid,
  accion     text not null,
  detalle    jsonb not null default '{}',
  creado_en  timestamptz not null default now()
);
create index auditoria_fecha_idx on auditoria (creado_en);

-- Llave secreta con la que se firman los QR. Nunca sale de la base de datos.
create table secretos (
  nombre text primary key,
  valor  bytea not null
);
insert into secretos (nombre, valor) values ('firma_qr', gen_random_bytes(32));
