# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

**Tickest** ("Carnaval Tickets — Oruro") is a ticketing platform for grandstand seating (*graderías*) along the Carnaval de Oruro parade route in Bolivia. Users browse grandstands (*graderías* / *predios*) mapped along the parade streets, buy seats (*asientos*) in a given zone (*zona*), and can resell purchased tickets on a peer-to-peer marketplace (*reventa*).

Turborepo monorepo, package manager is **Bun** (`bun@1.2.11`, see `packageManager` in `package.json`). Workspaces: `apps/*` and `packages/*`.

## Commands

Run from the repo root unless noted. Turbo fans these out to the relevant workspace(s).

```sh
bun install              # install all workspace deps
turbo dev                # run all dev servers (web on :3000)
turbo dev --filter=web   # run just the Next.js app
turbo build              # build all apps/packages
turbo build --filter=web
turbo lint                # eslint across workspaces (max-warnings 0)
turbo check-types         # tsc --noEmit / next typegen across workspaces
bun format                # prettier --write over ts/tsx/md
```

`apps/api` (NestJS) has its own scripts, run from `apps/api/`:

```sh
bun run dev               # nest start --watch (port 8000 by default)
bun run build              # nest build
bun run lint                # eslint --fix
bun run test                 # jest unit tests (spec files under src/)
bun run test -- app.controller.spec.ts   # run a single unit test file
bun run test:watch
bun run test:e2e             # jest e2e (test/*.e2e-spec.ts)
```

Postgres for local dev is provided via `docker-compose.yml` (`docker compose up -d`, exposes `5432`, db `tickets`, user/pass `postgres`/`postgres`). `apps/api/prisma/schema.prisma` currently only declares the datasource/generator — no models yet.

There is no root-level test runner. Backend tests live in `apps/web/db/pruebas/` (see `apps/web/db/README.md`).

## Architecture

### Monorepo layout

- `apps/web` — Next.js 16 (App Router, React 19 RC) customer-facing site **and** the backend (`app/api`, `app/server`, `db/`).
- `apps/api` — NestJS service. Still the unmodified Nest starter (single `AppController`/`AppService`) plus a Prisma schema with no models yet — **not wired into the frontend**. Treat it as scaffolding, not a live source of truth.
- `packages/types` — shared domain types with **no barrel file**; import directly from each file (e.g. `packages/types/graderia.ts`), not from `packages/types/index`. Core entities: `Graderia`, `Zona`, `Asiento`, `Compra`, `Reventa`, `FaseVenta`.
- `packages/auth` — client side of the real auth (`@repo/auth`): calls `/api/auth/*`, no hardcoded users.
- `packages/ui` — shared React components (`@repo/ui/header`, `@repo/ui/button`, etc.), exported per-file via `"./*": "./src/*.tsx"` — import as `@repo/ui/<filename>`, no default export from the package root.
- `packages/eslint-config`, `packages/typescript-config` — shared lint/tsconfig bases (`base`, `nextjs`, `react-library` variants).

### Backend: Next.js route handlers + PostgreSQL (branch `backend-seguro`)

The real backend lives **inside `apps/web`**, not in `apps/api` (still unused scaffolding). Read `apps/web/db/README.md` first.

- **Database** (`apps/web/db/migrations/*.sql`): business rules are PL/pgSQL functions (`reservar_asientos`, `confirmar_pago`, `verificar_entrada`, `publicar_reventa`, …). A seat is sold once per event; holds last 10 minutes; QR codes are HMAC-signed and single-use. Don't re-implement these rules in TypeScript.
- **Routes** (`apps/web/app/api/**/route.ts`): every handler goes through `ruta()` in `app/server/http.ts` (session, roles, same-origin check, body limit, error mapping, JSON log line). Input is validated with zod schemas in `app/server/esquemas.ts`. `tx(uid, fn)` in `app/server/db.ts` sets `app.user_id` for the DB functions.
- **Auth** (`packages/auth`): no hardcoded users. `api()` is the only client→server call helper; `cargarSesion()` asks `/api/auth/yo`; `requerirSesion(roles)` guards a page. Session is an HttpOnly cookie (`ct_sesion`); `localStorage["tickest_user"]` is only a display cache and grants nothing.
- **Server-backed screens** (payments: checkout shows the bank QR and polls `/api/cobros/:id`; resale dialog likewise): login/registro, `/graderias/[id]` seat map (`useGraderiaEnVenta`), `/graderias/[id]/comprar`, `/misAsientos`, `/reventa`, `/panel-graderia/verificar`, `/dashboard` assignments. Client adapters: `app/lib/compra/compra.tsx`, `app/lib/reventa/reventa.ts`, `app/lib/admin/asignaciones.ts`.
- **Owner panel** (`app/lib/panel-graderia/`): zones/prices, sale phases, broken and owner-reserved seats live in the DB (migration `0006_panel_dueno.sql`, routes under `/api/panel/`). `servidor.ts` keeps an in-memory copy so the panel components stay synchronous; writes go to the server and an error fires `tickest:panel-error`. `plano_venta(graderia, evento)` is the single rule for what is for sale and at what price — the seat map and `reservar_asientos` both use it.
- **Owner payouts** (migration `0007_liquidaciones.sql`): `preparar_liquidacion` → `aprobar_liquidacion` (a different admin) → `marcar_liquidacion_pagada` (bank transfer reference). Only to a bank account an admin verified (`verificar_cuenta`); changing the account (`guardar_mi_cuenta`, needs the password) drops the verification. Each paid order is liquidated once (`liquidacion_ordenes`). API only for now — no screens yet.
- **Still browser-only**: `/reportes`.
- **Payments**: Banco Económico "QR Connect" (`app/server/baneco.ts`, `app/server/cobros.ts`, migration `0003_cobros_qr.sql`), enabled with `PAGOS_PROVEEDOR=baneco` + `BANECO_*` env vars. A charge (`cobros` row) is confirmed **only** via `confirmar_cobro` with data just read from the bank's `statusQR` API — never from the unsigned bank webhook or the browser. Without the bank, `PAGOS_SIMULADOS=1` enables the simulated pay routes (tests only). `db/pruebas/banco-simulado.mjs` imitates the bank API for tests. Refunds and resale seller payouts are still manual.
- **Tests**: `bun run pruebas` (or `pruebas:todo` for browser + load) from `apps/web` runs everything via `db/pruebas/todo.mjs` on throwaway DBs + the simulated bank; GitHub Actions runs it on every push. Table in `apps/web/db/README.md`.
- **Background tasks** (`app/server/tareas.ts`): expire charges, cancel QR at the bank, free seats, reconcile — run by `/api/cron/liberar` and also by a throttled heartbeat (`latido()`) from busy routes. `VENTA_REAL=1` makes simulated payments impossible. The seat-map route keeps a 1-second in-process cache, so tests that buy and then read the map must wait 1.1 s.
- **Security headers** are set in `apps/web/next.config.js` (frame-ancestors, nosniff, referrer, permissions, HSTS).
- Grandstand/seat *shape* still comes from `apps/web/app/data/graderia.ts` (~12k lines, auto-generated — regenerate, don't hand-edit); `db/generar-seed.ts` turns it into `db/seed/graderias.sql`.
- `apps/web/app/services/gradia.service.ts` is dead/commented-out code.

### Domain vocabulary (Spanish)

- **Graderías / predios** — grandstands/lots along the route, each with `zonas` (pricing zones) containing `asientos` (seats).
- **Fases de venta** (`FaseVenta`) — timed pricing phases per grandstand (e.g. `preventa1`, `fase1`) with a price `multiplicador`.
- **Reventa** — peer resale of a purchased seat; `estado` moves `activa → vendida | cancelada`.
- **Recorrido** — the parade route itself (see `apps/web/app/recorrido/`, `redDeCalles.ts` street network data).
- **Danzas** — the folkloric dance groups/troupes participating (see `apps/web/app/danzas/`).
- **Duenio de gradería** (`duenioGrad` role) — grandstand owner, manages their own inventory via `apps/web/app/panel-graderia/`.

### Maps & geo

Two mapping stacks are both in use: **Leaflet** (`react-leaflet`, `apps/web/app/graderias/components/LeafletMap.tsx`) for the grandstand list/selection map, and **Google Maps** (`@googlemaps/js-api-loader`, `apps/web/app/lib/street-view-graderias/`) for Street View panels showing a grandstand's physical location. Grandstand geometry (`center`, `coords` polygon) lives directly on the `Graderia` type.

### Styling & animation

Tailwind CSS v4 (via `@tailwindcss/postcss`), no `tailwind.config.*` — config is CSS-first in `globals.css`. `animejs` v4 is used for hero/landing animations (`apps/web/app/components/anime/`).
