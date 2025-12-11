# ApiPedidos Monorepo

## Overview

ApiPedidos is a production-grade Node.js monorepo powered by PNPM workspaces. It contains four domain services (`auth-svc`, `products-svc`, `orders-svc`, `notify-svc`) and a shared library package.

Each service exposes an Express HTTP API with consistent Observability, security, and operational features:

- Strict TypeScript configuration targeting Node 20
- RFC7807 problem+json error responses
- Request correlation, structured logging (`pino`), and Prometheus metrics (`/metrics`)
- OpenAPI documentation served via Swagger UI (`/docs`)
- Health (`/health`) and readiness (`/ready`) probes
- Idempotency for POST/PATCH mutations backed by Redis (24h TTL)
- Prisma ORM with PostgreSQL, transactions at `SERIALIZABLE`/`REPEATABLE READ` isolation as required
- Transactional outbox pattern with background dispatchers providing exactly-once semantics

Role-based access control (RBAC) and shared utilities live in `packages/shared` and are reused across services.

## Workspace Layout

```
apps/
  auth-svc/      # Authentication, JWT issuance/rotation, password flows
  products-svc/  # Product catalog per merchant
  orders-svc/    # Order lifecycle, assignments, optimistic locking
  notify-svc/    # Notification orchestration and delivery pipeline
packages/
  shared/        # Cross-cutting helpers (logging, HTTP middlewares, RBAC, idempotency)
```

## Prerequisites

- Node.js 20.x
- PNPM 9 (`corepack enable` recommended)
- Local PostgreSQL instances for each service database
- Redis instance for idempotency key storage

## Getting Started

1. Install dependencies
   ```bash
   pnpm install
   ```

2. Prepare environment files for each service
   ```bash
   cp apps/auth-svc/.env.example apps/auth-svc/.env
   cp apps/products-svc/.env.example apps/products-svc/.env
   cp apps/orders-svc/.env.example apps/orders-svc/.env
   cp apps/notify-svc/.env.example apps/notify-svc/.env
   ```
   Update connection strings, JWT secrets, and SMTP details as required. All environments are validated through `zod` using `dotenv-safe`.

3. Run database migrations
   ```bash
   pnpm run -r --filter ./apps/... migrate
   ```

4. Optionally seed development data
   ```bash
   pnpm run -r --filter ./apps/... db:seed
   ```

5. Start services in watch mode
   ```bash
   pnpm dev
   ```
   Each service listens on its configured port and serves Swagger docs at `/docs`.

## Key Scripts

| Command | Description |
| --- | --- |
| `pnpm dev` | Run all services in watch mode |
| `pnpm build` | Build all services with `tsup` |
| `pnpm lint` | Lint all packages via ESLint |
| `pnpm test` | Execute service test scripts (placeholders by default) |
| `pnpm migrate` | Run Prisma migrations (`migrate deploy`) across services |
| `pnpm db:seed` | Execute Prisma seed scripts |
| `pnpm format` | Apply Prettier formatting |

## Guía de uso de los servicios

La siguiente guía resume cómo poner en marcha y consumir cada servicio en desarrollo. Se asume que ya corriste `pnpm install`, configuraste las variables con `.env.example` y tienes PostgreSQL + Redis accesibles localmente.

### Flujo integrado recomendado

1. **Autenticación primero:** levanta `auth-svc` para emitir tokens JWT que el resto de servicios utilizarán.
2. **Catálogo luego:** arranca `products-svc` si vas a gestionar productos/menús por comercio.
3. **Pedidos después:** inicia `orders-svc`, configurando `AUTH_SVC_INTROSPECT_URL=http://localhost:3001/api/v1/introspect` y reutiliza el `JWT` obtenido del Auth.
4. **Notificaciones al final:** parte `notify-svc` para que consuma los streams de Redis y reciba eventos del servicio de pedidos.
5. **Semillas opcionales:** ejecuta `pnpm run -r --filter ./apps/... db:seed` para contar con usuarios, pedidos demo y tokens de prueba.

### Auth Service (`apps/auth-svc`, puerto 3001)

1. **Migrar y sembrar**
   ```bash
   pnpm --filter @apipedidos/auth-svc prisma:generate
   pnpm --filter @apipedidos/auth-svc migrate
   pnpm --filter @apipedidos/auth-svc db:seed
   ```
2. **Levantar en dev**
   ```bash
   pnpm --filter @apipedidos/auth-svc dev
   ```
3. **Flujos básicos**
   - Registro con idempotencia:
     ```bash
     curl -X POST http://localhost:3001/api/v1/auth/register \
       -H 'Content-Type: application/json' \
       -H 'Idempotency-Key: REG-001' \
       -d '{ "email": "alice@example.com", "password": "Sup3rS3cret!", "phone": "+34999999999" }'
     ```
   - Login y obtención de tokens:
     ```bash
     curl -X POST http://localhost:3001/api/v1/auth/login \
       -H 'Content-Type: application/json' \
       -d '{ "email": "alice@example.com", "password": "Sup3rS3cret!" }'
     ```
   - Refrescar/invalidar tokens (`/auth/refresh`, `/auth/logout`), consultar perfil (`/auth/me`) y administrar roles (`/roles/assign`) utilizando el `accessToken` devuelto.
4. **Integración:** otros servicios validan tokens mediante `POST /api/v1/introspect` enviando `{ "token": "<access-token>" }`.

### Products Service (`apps/products-svc`, puerto 3004)

1. **Configurar `.env`** con la URL del Auth (`AUTH_SVC_INTROSPECT_URL=http://localhost:3001/api/v1/introspect`), DB y Redis.
2. **Migrar/sembrar y ejecutar**
   ```bash
   pnpm --filter @apipedidos/products-svc prisma:generate
   pnpm --filter @apipedidos/products-svc migrate
   pnpm --filter @apipedidos/products-svc db:seed   # opcional
   pnpm --filter @apipedidos/products-svc dev
   ```
3. **Operaciones clave**
   - Crear producto (permiso `products:create`):
     ```bash
     curl -X POST http://localhost:3004/api/v1/products \
       -H "Authorization: Bearer <merchant-or-admin-token>" \
       -H "Content-Type: application/json" \
       -H "Idempotency-Key: PROD-001" \
       -d '{ "merchantId": "11111111-1111-1111-1111-111111111111", "sku": "SKU-01", "name": "Burger", "price": 7.50, "currency": "USD", "available": true }'
     ```
   - Listar productos:
     ```bash
     curl -X GET "http://localhost:3004/api/v1/products?merchantId=11111111-1111-1111-1111-111111111111&limit=20" \
       -H "Authorization: Bearer <token>"
     ```
   - Obtener/actualizar por id: `GET /products/{id}`, `PATCH /products/{id}` (permiso `products:update`).

### Orders Service (`apps/orders-svc`, puerto 3002)

1. **Configurar `.env`** con la URL del Auth (`AUTH_SVC_INTROSPECT_URL=http://localhost:3001/api/v1/introspect`) y Redis compartido.
2. **Migrar/sembrar y ejecutar**
   ```bash
   pnpm --filter @apipedidos/orders-svc prisma:generate
   pnpm --filter @apipedidos/orders-svc migrate
   pnpm --filter @apipedidos/orders-svc db:seed   # opcional
   pnpm --filter @apipedidos/orders-svc dev
   ```
3. **Operaciones clave**
   - Crear pedido (token de cliente):
     ```bash
     curl -X POST http://localhost:3002/api/v1/orders \
       -H 'Authorization: Bearer <customer-token>' \
       -H 'Content-Type: application/json' \
       -H 'Idempotency-Key: ORD-001' \
       -d '{ "merchantId": "merchant-demo", "address": "742 Evergreen Terrace", "currency": "USD", "items": [{ "sku": "SKU-01", "name": "Burger", "quantity": 2, "unitPrice": 7.50 }] }'
     ```
   - Cambiar estado con control de versión:
     ```bash
     curl -X PATCH http://localhost:3002/api/v1/orders/<orderId>/status \
       -H 'Authorization: Bearer <merchant-token>' \
       -H 'Content-Type: application/json' \
       -d '{ "toStatus": "CONFIRMED", "expectedVersion": 0 }'
     ```
   - Asignar repartidor (`POST /orders/{id}/assign`) y listar pedidos filtrando por `status`, `merchantId`, etc.
4. **Tiempo real:** conecta un cliente Socket.IO (`path` por defecto `/ws`) y únete a `room:order:{orderId}` para recibir `orders.updated`.

### Notify Service (`apps/notify-svc`, puerto 3003)

1. **Variables necesarias:** credenciales de FCM (`FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY`), endpoints del Auth y nombres de streams (`ORDERS_STREAM=orders.events` por defecto).
2. **Preparar base y ejecutar**
   ```bash
   pnpm --filter @apipedidos/notify-svc prisma:generate
   pnpm --filter @apipedidos/notify-svc migrate
   pnpm --filter @apipedidos/notify-svc db:seed   # crea templates y tokens demo
   pnpm --filter @apipedidos/notify-svc dev
   ```
3. **Endpoints disponibles**
   - Registrar dispositivo:
     ```bash
     curl -X POST http://localhost:3003/api/v1/devices/register \
       -H 'Authorization: Bearer <user-token>' \
       -H 'Content-Type: application/json' \
       -d '{ "token": "<fcm-token>", "platform": "ios", "metadata": { "deviceName": "iPhone 15" } }'
     ```
   - Eliminar token: `DELETE /api/v1/devices/{token}`
   - Notificación de prueba (requiere permiso `notifications:send`):
     ```bash
     curl -X POST http://localhost:3003/api/v1/notify/test \
       -H 'Authorization: Bearer <admin-token>' \
       -H 'Content-Type: application/json' \
       -d '{ "userId": "<uuid>", "title": "Hola", "body": "Notificación de prueba" }'
     ```
4. **Consumo de eventos:** el worker escucha `orders.events` y `auth.events` en Redis. Puedes inspeccionar lo enviado con `XREAD STREAMS orders.events 0`. El bridge Socket.IO expone `notifications.push` para clientes web (`path /ws`).

## Service Highlights

### Auth Service (`apps/auth-svc`)
- Secure user management with bcrypt password hashing
- JWT access (15m) and refresh (7d) tokens with rotation & reuse detection
- Refresh token storage with hashed persistence and revocation chains
- Password reset flow emitting `PasswordResetRequested` outbox events
- RBAC scaffolding aligned with roles: `ADMIN`, `MERCHANT`, `COURIER`, `CUSTOMER`

### Products Service (`apps/products-svc`)
- Catálogo por comercio con SKU único y filtros por disponibilidad/merchant.
- Creación idempotente y validaciones de moneda (3 chars) y precio decimal.
- Paginación con cursor y búsqueda por nombre/SKU (`q`).
- RBAC: admins/merchants crean/actualizan; customers/couriers leen.

### Orders Service (`apps/orders-svc`)
- Order creation with rich item payloads and consistent totals
- Courier assignment safeguarded with PostgreSQL advisory locks (`pg_advisory_xact_lock`)
- Optimistic locking via `version` column and Prisma composite unique indexes
- Order status transitions emit domain events (`OrderCreated`, `OrderAssigned`, `OrderStatusChanged`)

### Notify Service (`apps/notify-svc`)
- Notification queue with transactional outbox for reliable delivery
- Placeholder dispatcher logs deliveries and updates notification status
- Enforced RBAC for send/read operations

## Shared Utilities (`packages/shared`)
- Logging factories (`pino`), request logger, and request-id middleware
- Prometheus metrics helper with default collectors
- RFC7807 compliant error handling + problem detail helpers
- Redis-backed idempotency middleware (response replay within 24h)
- RBAC helpers (`listPermissionsForRole`, `assertPermission`)
- Outbox event types and helpers used across services

## Development Notes

- ESLint uses project references (`tsconfig.eslint.json`) for type-aware linting
- `tsup` outputs ESM builds targeting Node 20; deployment artifacts land in each service's `dist/`
- Background outbox dispatchers run within each service process and mark events as processed/failed
- Idempotency middleware captures successful responses (<500 status codes) and replays on retries via Redis storage

## Next Steps

- Implement real notification transports (SMTP, SMS, push)
- Add integration/event bridges between services (e.g., stream outbox events to a message broker)
- Expand automated test coverage with `vitest` or `jest`
- Containerize services and provision infrastructure as code
