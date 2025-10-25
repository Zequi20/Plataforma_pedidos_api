# ApiPedidos Monorepo

## Overview

ApiPedidos is a production-grade Node.js monorepo powered by PNPM workspaces. It contains three domain services (`auth-svc`, `orders-svc`, `notify-svc`) and a shared library package.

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

## Service Highlights

### Auth Service (`apps/auth-svc`)
- Secure user management with bcrypt password hashing
- JWT access (15m) and refresh (7d) tokens with rotation & reuse detection
- Refresh token storage with hashed persistence and revocation chains
- Password reset flow emitting `PasswordResetRequested` outbox events
- RBAC scaffolding aligned with roles: `ADMIN`, `MERCHANT`, `COURIER`, `CUSTOMER`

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
