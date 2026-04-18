# Products Service (`products-svc`)

Servicio HTTP para administrar un catálogo de productos y servicios por comercio.

## Arranque rápido

1. Variables de entorno:
   ```bash
   cp apps/products-svc/.env.example apps/products-svc/.env
   # Ajusta DATABASE_URL/DIRECT_URL, puertos y AUTH_SVC_INTROSPECT_URL
   ```
2. Dependencias y Prisma:
   ```bash
   pnpm install
   pnpm --filter @apipedidos/products-svc prisma:generate
   pnpm --filter @apipedidos/products-svc migrate
   ```
3. Ejecutar en dev:
   ```bash
   pnpm --filter @apipedidos/products-svc dev
   ```

Swagger: `http://localhost:3004/docs`

## Endpoints principales (`/api/v1`)
- `POST /products` — crear ítem de catálogo (`type=PRODUCT|SERVICE`, por defecto `PRODUCT`) (requiere `products:create`)
- `GET /products` — listar con filtros `merchantId`, `type`, `available`, `q`, `limit`, `cursor` (requiere `products:read`)
- `GET /products/{id}` — detalle (requiere `products:read`)
- `PATCH /products/{id}` — actualizar (requiere `products:update`)

`Idempotency-Key` es opcional en `POST /products` (mismo middleware que otros servicios).

## Modelo de datos
- `Product`: `id (int)`, `merchantId`, `type (PRODUCT|SERVICE)`, `sku (único)`, `name`, `description?`, `price Decimal(12,2)`, `currency (3)`, `available`, `metadata?`, timestamps.
- `IdempotencyKey`: almacena respuestas idempotentes para repeticiones de POST.

## Notas de permisos
- ADMIN/MERCHANT: crear/actualizar/leer.
- CUSTOMER/COURIER: leer.

## Scripts útiles
- `pnpm --filter @apipedidos/products-svc dev` — modo watch.
- `pnpm --filter @apipedidos/products-svc build` — compila con tsup.
- `pnpm --filter @apipedidos/products-svc migrate` — aplica migraciones Prisma.
- `pnpm --filter @apipedidos/products-svc db:seed` — semillas (añade productos demo).
