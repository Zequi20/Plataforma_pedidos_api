# Agent.md - Yapido API

## Objetivo
Guia para mantener consistencia en los servicios y aplicar las mismas reglas de lint, formato y estructura del codigo.

## Stack y tooling
- Node >= 20, pnpm workspaces, TypeScript (ESM).
- Servicios en `apps/*-svc`, libreria compartida en `packages/shared`.
- Express, Prisma (Postgres), Redis, Zod, Swagger, Vitest.
- PNPM workspace definido en `pnpm-workspace.yaml` (pattern `apps/*-svc`).

## ESLint y formato
- Config principal: `.eslintrc.cjs` con `@typescript-eslint` y reglas type-aware.
- Reglas clave:
  - `@typescript-eslint/consistent-type-imports`: usar `import type`.
  - `@typescript-eslint/explicit-function-return-type`: declarar retornos.
  - `@typescript-eslint/no-unused-vars`: permitir `_` como ignore.
- Prettier: `printWidth` 100, `singleQuote` true, `trailingComma` all, `semi` true, `arrowParens` avoid.

## Estructura base de un servicio
```
apps/<name>-svc/
  prisma/
    schema.prisma
    migrations/
    seed.ts
  src/
    env.ts
    index.ts
    server.ts
    swagger.ts
    infra/
    middleware/
    modules/
    routes/
    types/
    workers/   (opcional)
    ws/        (opcional)
  tests/
```

### Piezas clave
- `src/env.ts`
  - Usa `dotenv-safe` + `zod` para validar env vars.
  - Exporta `env` y `isProduction`.
  - Incluye `.env.example` en la raiz del servicio.
- `src/index.ts`
  - Bootstrap del servicio: logger, prisma, redis, createApp.
  - Manejo de shutdown (SIGINT/SIGTERM).
  - Arranca workers y/o websockets si aplica.
- `src/server.ts`
  - Setup Express + middleware comunes:
    - `express-async-errors`, `helmet`, `cors`, `compression`.
    - `express.json({ limit: '1mb' })`, `express.urlencoded`.
    - `requestIdMiddleware`, `createRequestLogger`, `createHttpMetrics`.
    - `createIdempotencyMiddleware` cuando se requiere.
  - Registra rutas (health, dominio) y swagger (`/docs`, `/openapi.json`).
  - Error handler estandar (`createErrorHandler`).
- `src/routes/*`
  - `Router` con prefijo `/api/v1`.
  - Validacion con `zod` (body/query/params).
  - Middleware de auth + permisos + rate limit si aplica.
  - Wrapper para handlers async y `HttpError` para errores controlados.
- `src/modules/*`
  - Logica de dominio: services, repositories, controllers, presenters, clients.
  - Presenters convierten modelos Prisma a payloads API (decimals/dates).
  - Clients a otros servicios usan `fetch` + timeout (AbortController) + logging.
- `src/infra/*`
  - `getPrismaClient()` con `env.DATABASE_URL` y log segun `isProduction`.
  - `getRedisClient()` con config comun.
  - Idempotency store namespaced cuando se usa idempotencia.
- `src/types/*`
  - Tipos globales (ej. `Express.Request.user`).

## Uso de la libreria compartida
`@apipedidos/shared` expone piezas comunes:
- Logging (`createLogger`, request logger).
- `HttpError` + `createErrorHandler` (problem details RFC9457).
- Request id, metrics HTTP, idempotency middleware.
- RBAC (`assertPermission`, `listPermissionsForRoles`).
- Outbox/event helpers.

## Pautas generales de codigo
- Mantener `type: "module"` y imports ESM.
- Usar `import type` para tipos.
- Declarar tipos de retorno en funciones exportadas y metodos publicos.
- Validar inputs con `zod` y devolver errores con `HttpError`.
- Evitar logica compleja en rutas; delegar a servicios/repos.
- Respetar el prefijo `/api/v1` y endpoints base de salud:
  - `/health`, `/ready`, `/metrics`.
- Mantener swagger actualizado cuando se agregan endpoints.

## Pautas para crear un nuevo servicio
1) Crear `apps/<name>-svc` siguiendo el naming `*-svc`.
2) Copiar estructura base y scripts desde un servicio existente (dev/build/lint/test).
3) Configurar `prisma/` (schema, migrations, seed) y `.env.example`.
4) Configurar `tsconfig.json` con alias `#prisma/client` y `package.json` imports.
5) Implementar `env.ts`, `infra/`, `server.ts`, `index.ts`, `routes/`, `modules/`, `swagger.ts`.
6) Integrar auth/permiso/rate limit segun necesidad.
7) Agregar tests de integracion con vitest en `tests/` y helpers para bootstrap.
8) Verificar lint y tests con los scripts del workspace.
