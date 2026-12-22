# Backend de Carnaval Tickets

Las rutas del servidor viven en `app/api/` y hablan con PostgreSQL. Las reglas de venta
(un asiento se vende una sola vez, QR firmado, reventa con tope) están dentro de la base
de datos, en `db/migrations/`, así que se cumplen aunque el código de la web tenga un error.

## Instalación automática

`bun run build` corre primero `db/migrar.mjs`, que aplica una sola vez cada archivo de
`db/migrations/` y la carga de graderías (lleva la cuenta en la tabla `migraciones`). En Vercel
basta con conectar la base de datos al proyecto: cada publicación deja la base al día.

## Publicación en Vercel (prueba, 21/12/2026)

- Proyecto `carnaval-tickets` en la cuenta "Grupo Monarca" (plan Hobby), carpeta raíz `apps/web`.
- Rama de producción: `backend-seguro`. Base de datos: Neon (plan gratuito), conectada desde Storage.
- `PAGOS_SIMULADOS=1` mientras se prueba. **Quitarlo antes de vender de verdad.**
- El plan Hobby es para uso no comercial: para vender entradas hay que pasar a Pro.

## Puesta en marcha en local

```sh
docker compose up -d                                   # desde la raíz: levanta PostgreSQL
cd apps/web
cp .env.example .env.local                             # y completa los valores
psql "$DATABASE_URL" -f db/migrations/0001_esquema.sql
psql "$DATABASE_URL" -f db/migrations/0002_funciones.sql
psql "$DATABASE_URL" -f db/migrations/0003_cobros_qr.sql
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
| `POST /api/ordenes/:id/cobro` | dueño de la orden | Genera (o devuelve) el QR del banco por el total |
| `GET /api/cobros/:id` | dueño del cobro | ¿Ya se pagó? Consulta al banco como mucho cada 4 s |
| `POST /api/reventas/:id/cobro` | con sesión | Aparta la reventa 10 min y genera su QR |
| `POST /api/pagos/baneco/notificacion?clave=…` | el banco | Aviso de pago: solo dispara una consulta al banco |
| `POST /api/ordenes/:id/pagar` | dueño de la orden | Pago simulado, solo con `PAGOS_SIMULADOS=1` y sin banco |
| `GET /api/entradas` | con sesión | Mis entradas con su QR firmado |
| `POST /api/verificar` | dueño de la gradería o admin | Valida un QR y lo marca usado |
| `GET /api/reventas` | cualquiera | Mercado, sin datos del vendedor |
| `POST /api/reventas`, `DELETE /api/reventas/:id` | titular | Publica o retira una entrada |
| `POST /api/reventas/:id/comprar` | con sesión | Compra simulada, solo con `PAGOS_SIMULADOS=1` y sin banco |
| `GET/POST /api/admin/asignaciones` | admin | Asigna graderías a dueños |
| `GET /api/cron/liberar` | tarea programada | Consulta cobros pendientes, vence y anula QR en el banco, suelta asientos |

Los errores responden `{ "error": { "codigo": "...", "mensaje": "..." } }`. El `codigo` es estable.

## Pagos con QR (Banco Económico, QR Connect v1.4.0)

- **Cómo cobra:** al pagar, el servidor pide al banco un QR de **un solo uso y monto fijo** por el
  total exacto, a la cuenta de `BANECO_CUENTA`. El QR vence con la compra (10 minutos).
- **Quién confirma:** solo el servidor, y solo con lo que responde la API del banco a una consulta
  nuestra (`statusQR`). El aviso del banco (`notifyPaymentQR`) no trae firma: se usa únicamente como
  señal para ir a consultar. Ni el aviso ni el navegador pueden marcar algo como pagado.
- **Cuándo se consulta:** la pantalla de pago pregunta cada 3 s (el servidor consulta al banco como
  mucho cada 4 s por cobro); el aviso del banco dispara una consulta inmediata; la tarea programada
  revisa los pendientes cada minuto y concilia con los pagos del día cada 10 minutos.
- **Si algo sale mal:** pago tardío, monto distinto o reventa que ya no estaba → el cobro queda en
  `reembolsar` y en la auditoría (`cobro_para_reembolsar`, `pago_monto_distinto`). **La devolución
  todavía es manual.**
- **Cifrado:** AES-256-CBC con la llave de 32 caracteres, vector aleatorio de 16 bytes delante, en
  base64 (verificado con el ejemplo del documento). Se cifra en nuestro servidor; no se usa la API de
  cifrado del banco porque recibe la llave en la dirección.
- **Reventa:** el dinero entra a la cuenta de la empresa. **Pagarle al vendedor todavía es manual.**
- **Falta confirmar con el banco** en la certificación: largo máximo de `transactionId` (usamos 32
  caracteres), si `dueDate` debe ser hoy, y registrar la dirección de aviso.
- **Tarea programada:** `/api/cron/liberar` debe correr **cada minuto** con `CRON_SECRET`.

## Pagos con criptomonedas (prueba, 21/12/2026)

Prueba de punta a punta con un procesador cripto **simulado** (`db/pruebas/cripto-simulado.mjs`, imita la
API de NOWPayments). Medios: USDT (TRON, Ethereum, Polygon), USDC (Ethereum), Bitcoin y Bitcoin Lightning.

- El precio sigue en bolivianos. Al crear el cobro se fijan la tasa (`CRIPTO_TASA_BS_USD`), el precio en
  dólares y el monto exacto en cripto (`iniciar_cobro_orden_con`, migración `0005_cobros_cripto.sql`).
- Se confirma solo con la respuesta del procesador a nuestra consulta (`confirmar_cobro_cripto`). El aviso
  del procesador debe venir firmado (HMAC-SHA512, cabecera `x-nowpayments-sig`) y aun así solo dispara la consulta.
- Pagó de menos, en otra moneda o por otra red → para devolver. Pagó de más → se entrega y la diferencia
  queda anotada. Un pago cripto no se puede anular: se sigue vigilando hasta que el procesador lo cierre.
- Cambiar de QR del banco a cripto (o al revés) anula el cobro anterior; su QR se anula en el banco.
- Rutas: `POST /api/ordenes/:id/cobro` con `{"medio":"USDT/TRON"}`, `GET /api/pagos/cripto/medios`,
  `POST /api/pagos/cripto/notificacion`. Código: `app/server/cripto.ts` (cambiar de procesador = cambiar ese archivo).
- Variables: `CRIPTO_URL`, `CRIPTO_API_KEY`, `CRIPTO_IPN_SECRETO`, `CRIPTO_TASA_BS_USD`. Con `VENTA_REAL=1`
  cripto queda apagado salvo `CRIPTO_EN_VENTA_REAL=1`. La reventa por ahora se paga solo con QR.
- Falta: la pantalla (requiere aprobar cómo se ve), conciliación diaria contra el procesador, procesador real.

## Pruebas

Ninguna de estas pruebas debe correr contra la base de producción: crean usuarios y compras.

**Todo con un solo comando** (desde `apps/web`):

```sh
bun run pruebas          # API, seguridad, pagos, dinero y reglas (≈ 3 min con compilación)
bun run pruebas:todo     # además navegador (computadora, celular, pago) y 300 compras a la vez
```

`db/pruebas/todo.mjs` crea dos bases desechables (`ct_prueba_sim` y `ct_prueba_banco`), arranca el
banco simulado y dos servidores (pago simulado y banco), corre todas las pruebas, revisa las reglas
del dinero (`db/pruebas/invariantes-dinero.sql`) y de los asientos en ambas bases y muestra un
resumen. Sale con código 1 si algo falla. GitHub corre lo mismo en cada cambio
(`.github/workflows/pruebas.yml`). Variable `PG_ADMIN`: un PostgreSQL donde se puedan crear bases.

Resultado del 22/12/2026: **490 de 490 comprobaciones** (incluye el panel del dueño, las liquidaciones y criptomonedas).

| Prueba | Cómo se corre | Qué revisa |
|---|---|---|
| `db/pruebas/api.test.mjs` | `BASE=… DATABASE_URL=… node db/pruebas/api.test.mjs` | 54 casos: sesión, compra, QR, puerta, reventa, permisos, 60 personas por el mismo asiento |
| `db/pruebas/api-seguridad.test.mjs` | igual, más `CRON_SECRET=…` | 66 casos: sesiones falsas o vencidas, inyección, otro sitio web, límites, datos de otra persona, carreras en reventa, vencimientos y pago tardío, cabeceras |
| `db/pruebas/pagos-qr.test.mjs` | con `db/pruebas/banco-simulado.mjs` corriendo y el servidor apuntando a él (ver encabezados) | 42 casos: QR por el monto exacto, pago detectado sin aviso y con aviso, avisos falsos, monto distinto, vencimientos y anulación, pago tardío, reventa apartada, banco caído, token vencido, pestañas simultáneas |
| `db/pruebas/dinero.test.mjs` | igual que pagos-qr | 39 casos: pago doble de la misma compra (se marca para devolver), pago a un QR desconocido (se anota), tareas sin reloj (una visita al plano vence y anula QR), límites por IP de registro e ingreso, cuenta creada con correo ajeno (Google la recupera), panel de dinero solo para administradores, reglas del dinero |
| `db/pruebas/panel.test.mjs` | igual que api.test | 49 casos: solo el dueño de cada gradería (o un administrador) cambia su configuración; fase con precio propio que el comprador paga; asientos fuera de fase, futuros o cerrados al finalizar no se venden; asiento roto en los dos eventos; asiento guardado por el dueño una sola vez por evento; zonas que cubren toda la gradería y cambian el precio; auditoría |
| `db/pruebas/liquidaciones.test.mjs` | igual que api.test | 53 casos: cálculo (ventas − costo del medio − comisión − retención), cuenta bancaria con contraseña y verificada por un administrador (nunca se muestra entera salvo para transferir una liquidación aprobada), doble firma, cuenta cambiada a mitad de camino, cada compra se liquida una sola vez, devolución de la retención, lo que ve cada dueño |
| `db/pruebas/cripto.test.mjs` | con `db/pruebas/cripto-simulado.mjs` y el banco simulado | 48 casos: USDT/USDC/Bitcoin/Lightning, monto fijo aunque cambie el precio, confirmaciones de red, avisos con firma falsa, pagó de menos/de más, red equivocada, pago tardío, cambio de QR a cripto, reglas del dinero |
| `db/pruebas/google.test.ts` | `bun run db/pruebas/google.test.ts` | 10 tokens de Google falsificados o vencidos |
| `db/pruebas/carga/*.sql` + `*.pgbench` | ver el encabezado de `preparar.sql` | 200 compradores simultáneos sobre la base, reglas después, vencimientos |
| `db/pruebas/carga/web.mjs` | `BASE=… DATABASE_URL=… PERSONAS=1500 node …` | plano bajo carga, 1.500 compras a la vez, 150 ingresos a la vez |
| `db/pruebas/navegador/*.py` | Playwright (`B=… DBN=… python3 …`) | recorrido completo en computadora (29, incluye crear una fase y guardar un asiento desde el panel), en celular (17) y pago con QR del banco simulado (12) |

Los servidores de prueba deben correr con `PAGOS_SIMULADOS=1`. El plano de asientos se comparte
1 segundo entre visitas simultáneas, así que una prueba que compra y enseguida mira el plano debe
esperar ese segundo.

### Resultados (21/12/2026, máquina de 2 núcleos con base, servidor y simulador juntos)

- Base de datos: 200 compradores durante 20 s → 53.021 operaciones (2.670/s), 0 fallas, 0 bloqueos
  mutuos; la gradería de 2.403 asientos se agotó y las 8 reglas quedaron en 0.
- Web en modo producción: plano 487 visitas/s (mediana 0,6 s); 1.500 personas comprando a la vez
  → 1.012 compras, 0 errores del servidor (mediana 2,7 s para apartar); 150 ingresos simultáneos
  → mediana 1,5 s. Ningún asiento con dos entradas.

## Qué pantallas ya usan el servidor

| Pantalla | Estado |
|---|---|
| Ingreso, crear cuenta, salir | Servidor. Ingreso con Google listo, falta `NEXT_PUBLIC_GOOGLE_CLIENT_ID` |
| Plano de asientos y compra | Servidor (disponibilidad y precio se refrescan cada 10 s) |
| Mis entradas y QR | Servidor. El QR se dibuja en el navegador, no en un servicio externo |
| Reventa (publicar, comprar) | Servidor |
| Verificar entrada (puerta) | Servidor |
| Administración: asignar graderías a dueños | Servidor |
| Panel del dueño: zonas, precios, fases de venta, asientos reservados o eliminados | Servidor (`plano_venta()` decide qué se vende y a qué precio; lo usan el plano y `reservar_asientos`) |
| Reportes del dueño | **Sin datos.** Falta una ruta de ventas por gradería |
| Lista de graderías (catálogo) | Sale del catálogo fijo: no muestra "agotado" según el servidor |
| Recorrido "tiempo real" | Animación simulada, no conectada a una posición real |
| Dinero por revisar (devoluciones, pagos desconocidos, reventas por pagar al vendedor) | Ruta `/api/admin/dinero` lista; falta su pantalla |

El paquete `@repo/auth` ya no tiene usuarios fijos: `api()` es la única puerta hacia `/api`,
`cargarSesion()` pregunta al servidor quién es el usuario y `requerirSesion(roles)` protege una página.
La copia del usuario en `localStorage` solo sirve para pintar el encabezado; no da permisos.

Otras pruebas: `bun run db/pruebas/google.test.ts` (10 casos del comprobador de tokens de Google).

## Lo que falta

- **Pantallas de liquidaciones** (administrador) y de cuenta bancaria y reportes (dueño). Las rutas
  ya existen: `/api/admin/liquidaciones`, `/api/admin/condiciones/:graderia`,
  `/api/admin/cuentas/:usuario/verificar`, `/api/mi-cuenta`, `/api/mis-liquidaciones`.
- **Pago real.** Integración con Banco Económico lista y probada contra el simulador; el banco
  bloquea la conexión desde Vercel (403 de Incapsula) hasta que registre una IP fija.
- **Tarea programada.** Llamar a `/api/cron/liberar` cada minuto con `CRON_SECRET` (Vercel Pro o
  un servicio de reloj externo). Mientras tanto las mismas tareas corren con el movimiento de la
  página (`app/server/tareas.ts`), como mucho una vez cada 30 s.
- **Recuperación de contraseña y verificación de celular.**
- **Antes de vender de verdad:** `VENTA_REAL=1` en Vercel (el pago simulado queda imposible),
  borrar `PAGOS_SIMULADOS`, base de datos nueva (sin compras de prueba).
- **Crear dueños desde la pantalla de administración.** Hoy se crean con `db/crear-usuario.mjs`.
