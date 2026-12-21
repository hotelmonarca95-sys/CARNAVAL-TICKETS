# Backend de Carnaval Tickets

Las rutas del servidor viven en `app/api/` y hablan con PostgreSQL. Las reglas de venta
(un asiento se vende una sola vez, QR firmado, reventa con tope) están dentro de la base
de datos, en `db/migrations/`, así que se cumplen aunque el código de la web tenga un error.

## Puesta en marcha en local

```sh
docker compose up -d                                   # desde la raíz: levanta PostgreSQL
cd apps/web
cp .env.example .env.local                             # y completa los valores
psql "$DATABASE_URL" -f db/migrations/0001_esquema.sql
psql "$DATABASE_URL" -f db/migrations/0002_funciones.sql
psql "$DATABASE_URL" -f db/seed/graderias.sql          # 364 graderías, 202.266 asientos (2 eventos)
CT_PASSWORD='una-clave-larga' node db/crear-usuario.mjs admin admin@midominio.com "Administrador" admin
bun run dev
```

`db/seed/graderias.sql` se genera con `bun run db/generar-seed.ts` a partir de `app/data/graderia.ts`.

## Rutas

| Ruta | Quién | Qué hace |
|---|---|---|
| `GET /api/salud` | cualquiera | Comprueba que la base responde |
| `POST /api/auth/registro` | cualquiera | Crea una cuenta de cliente y abre sesión |
| `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/yo` | cualquiera | Sesión por cookie HttpOnly |
| `GET /api/graderias/:id/asientos?evento=` | cualquiera | Estado y precio de cada asiento (cacheable) |
| `POST /api/ordenes` | con sesión | Aparta 1 a 10 asientos por 10 minutos |
| `DELETE /api/ordenes/:id` | dueño de la orden | Cancela y suelta los asientos |
| `POST /api/ordenes/:id/pagar` | dueño de la orden | Pago simulado, solo con `PAGOS_SIMULADOS=1` |
| `GET /api/entradas` | con sesión | Mis entradas con su QR firmado |
| `POST /api/verificar` | dueño de la gradería o admin | Valida un QR y lo marca usado |
| `GET /api/reventas` | cualquiera | Mercado, sin datos del vendedor |
| `POST /api/reventas`, `DELETE /api/reventas/:id` | titular | Publica o retira una entrada |
| `POST /api/reventas/:id/comprar` | con sesión | Compra simulada, solo con `PAGOS_SIMULADOS=1` |
| `GET/POST /api/admin/asignaciones` | admin | Asigna graderías a dueños |
| `GET /api/cron/liberar` | tarea programada | Suelta asientos de compras no pagadas |

Los errores responden `{ "error": { "codigo": "...", "mensaje": "..." } }`. El `codigo` es estable.

## Pruebas

Con el servidor corriendo con `PAGOS_SIMULADOS=1` sobre una base recién sembrada:

```sh
BASE=http://localhost:3000 DATABASE_URL=... node db/pruebas/api.test.mjs
```

Son 53 comprobaciones de punta a punta: sesión, compra, QR, puerta, reventa, permisos entre
usuarios y 60 personas pidiendo el mismo asiento a la vez.

## Qué pantallas ya usan el servidor

| Pantalla | Estado |
|---|---|
| Ingreso, crear cuenta, salir | Servidor. Ingreso con Google listo, falta `NEXT_PUBLIC_GOOGLE_CLIENT_ID` |
| Plano de asientos y compra | Servidor (disponibilidad y precio se refrescan cada 10 s) |
| Mis entradas y QR | Servidor. El QR se dibuja en el navegador, no en un servicio externo |
| Reventa (publicar, comprar) | Servidor |
| Verificar entrada (puerta) | Servidor |
| Administración: asignar graderías a dueños | Servidor |
| Panel del dueño: zonas, precios, fases de venta, asientos reservados o eliminados | **Todavía en el navegador.** Lo que el dueño cambie ahí no llega al servidor ni a los compradores |
| Reportes del dueño | **Sin datos.** Falta una ruta de ventas por gradería |

El paquete `@repo/auth` ya no tiene usuarios fijos: `api()` es la única puerta hacia `/api`,
`cargarSesion()` pregunta al servidor quién es el usuario y `requerirSesion(roles)` protege una página.
La copia del usuario en `localStorage` solo sirve para pintar el encabezado; no da permisos.

Otras pruebas: `bun run db/pruebas/google.test.ts` (10 casos del comprobador de tokens de Google).

## Lo que falta

- **Panel del dueño y reportes** contra el servidor (zonas y precios ya tienen función en la base:
  `fijar_zona`; fases de venta y bloqueo de asientos todavía no).
- **Pago real.** El aviso del banco o la pasarela debe llamar a `confirmar_pago` desde el servidor.
  Hasta entonces el botón "Simular pago confirmado" solo funciona con `PAGOS_SIMULADOS=1`.
- **Tarea programada.** Llamar a `/api/cron/liberar` cada minuto con `CRON_SECRET`.
- **Recuperación de contraseña y verificación de celular.**
- **Freno de registros masivos.** El login ya limita intentos; el registro aún no.
- **Crear dueños desde la pantalla de administración.** Hoy se crean con `db/crear-usuario.mjs`.
