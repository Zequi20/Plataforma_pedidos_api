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
- `POST /products/import` — importar una plantilla `.xlsx`; acepta `merchantId` en el form-data para administradores no vinculados (requiere `products:create`)
- `GET /products` — listar con filtros `merchantId`, `type`, `available`, `availabilityStatus`, `q`, `limit`, `cursor` (requiere `products:read`)
- `GET /products/{id}` — detalle (requiere `products:read`)
- `PATCH /products/{id}` — actualizar (requiere `products:update`)

`Idempotency-Key` es opcional en `POST /products` (mismo middleware que otros servicios).

## Modelo de datos

- `Product`: `id (int)`, `merchantId`, `type (PRODUCT|SERVICE)`, `sku (único, autogenerado como SKU-{UUID} si se omite)`, `name`, `description?`, `price Decimal(12,2)`, `currency (3)`, `available`, `availabilityStatus (AVAILABLE|PAUSED|OUT_OF_STOCK|INACTIVE)`, `metadata?`, timestamps.
- Sólo `availabilityStatus=AVAILABLE` mantiene `available=true`; los demás estados no son comprables.
- Socket.IO publica `catalog.updated` en `SOCKET_PATH` cuando cambia el catálogo.
- `IdempotencyKey`: almacena respuestas idempotentes para repeticiones de POST.

### Contrato de disponibilidad

| Estado API     | Nombre en UI | Catálogo y detalle del cliente      | Carrito y checkout                                                  |
| -------------- | ------------ | ----------------------------------- | ------------------------------------------------------------------- |
| `AVAILABLE`    | Activo       | Visible y comprable                 | Se puede confirmar                                                  |
| `PAUSED`       | Pausado      | Visible con aviso de pausa          | Bloqueado; debe eliminarse o esperar la reactivación                |
| `OUT_OF_STOCK` | Sin stock    | Visible con aviso de falta de stock | Bloqueado; debe eliminarse o esperar reposición                     |
| `INACTIVE`     | Inactivo     | Oculto                              | Si quedó en un carrito antiguo, se marca inválido y debe eliminarse |

En lecturas de catálogo, `CUSTOMER` y `COURIER` reciben únicamente los estados visibles para el
cliente (`AVAILABLE`, `PAUSED`, `OUT_OF_STOCK`). Los filtros `available` y `availabilityStatus`
siguen disponibles sin alteraciones para `MERCHANT` y `ADMIN`. El detalle por ID conserva el estado
canónico para que carrito y checkout puedan revalidar registros antiguos, incluido `INACTIVE`.

## Notas de permisos

- ADMIN/MERCHANT: crear/actualizar/leer.
- CUSTOMER/COURIER: leer.
- Sin sesión (invitado): `GET /products` y `GET /products/:productId` responden con la vista de
  cliente (sin ítems `INACTIVE`), ignoran `expand` y tienen un límite de 120 consultas por minuto por
  IP. Con `Authorization` se autentica como siempre; un token inválido no cae en modo invitado.
- `TRUST_PROXY_HOPS`: proxies delante del servicio (default 1 en producción) para que el límite use
  la IP real del cliente.

## Scripts útiles

- `pnpm --filter @apipedidos/products-svc dev` — modo watch.
- `pnpm --filter @apipedidos/products-svc build` — compila con tsup.
- `pnpm --filter @apipedidos/products-svc migrate` — aplica migraciones Prisma.
- `pnpm --filter @apipedidos/products-svc db:seed` — semillas (añade productos demo).
