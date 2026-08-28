# Auth Service

Servicio de autenticación y autorización para la plataforma ApiPedidos. Gestiona registro de usuarios, emisión de JWT, rotación de refresh tokens, restablecimiento de contraseñas y asignación de roles RBAC.

## Requisitos

- Node.js >= 20
- PNPM >= 9
- Base de datos PostgreSQL
- Redis

## Variables de entorno

Duplicar `.env.example` como `.env` y ajustar los valores necesarios:

```
cp .env.example .env
```

Claves relevantes:

- `DATABASE_URL`: cadena de conexión PostgreSQL.
- `REDIS_URL`: instancia Redis compartida con `orders-svc`, usada para presencia de repartidores,
  rate limiting e idempotencia.
- `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET`: secretos de firma (32 caracteres mínimo).

## Migraciones y seed

Generar el cliente Prisma y ejecutar migraciones:

```
pnpm --filter @apipedidos/auth-svc prisma:generate
pnpm --filter @apipedidos/auth-svc migrate
pnpm --filter @apipedidos/auth-svc db:seed
```

El seed crea los roles por defecto (ADMIN, MERCHANT, COURIER, CUSTOMER) y un usuario administrador `admin@apipedidos.local` con contraseña `ChangeMe123!`.

## Ejecutar en desarrollo

```
pnpm --filter @apipedidos/auth-svc dev
```

El servicio expone los endpoints bajo `http://localhost:<PORT>/api/v1` y la documentación OpenAPI en `http://localhost:<PORT>/docs`.

## Endpoints principales

### Registro

```
curl -X POST http://localhost:3001/api/v1/auth/register \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: REG-001' \
  -d '{
    "email": "alice@example.com",
    "password": "Sup3rS3cret!",
    "phone": "+34999999999"
  }'
```

### Login

```
curl -X POST http://localhost:3001/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{
    "email": "alice@example.com",
    "password": "Sup3rS3cret!"
  }'
```

### Refresh token

```
curl -X POST http://localhost:3001/api/v1/auth/refresh \
  -H 'Content-Type: application/json' \
  -d '{ "refreshToken": "<refresh-token>" }'
```

### Logout

```
curl -X POST http://localhost:3001/api/v1/auth/logout \
  -H 'Content-Type: application/json' \
  -d '{ "refreshToken": "<refresh-token>" }'
```

### Password reset (request)

```
curl -X POST http://localhost:3001/api/v1/auth/password/reset/request \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: RESET-001' \
  -d '{ "email": "alice@example.com" }'
```

### Password reset (confirm)

```
curl -X POST http://localhost:3001/api/v1/auth/password/reset/confirm \
  -H 'Content-Type: application/json' \
  -d '{
    "token": "<reset-token>",
    "newPassword": "N3wSup3rS3cret!"
  }'
```

### Perfil del usuario

```
curl http://localhost:3001/api/v1/auth/me \
  -H 'Authorization: Bearer <access-token>'
```

### Gestión de roles (ADMIN)

Asignar rol:

```
curl -X POST http://localhost:3001/api/v1/roles/assign \
  -H 'Authorization: Bearer <admin-access-token>' \
  -H 'Content-Type: application/json' \
  -d '{
    "userId": 7,
    "role": "MERCHANT"
  }'
```

Eliminar rol:

```
curl -X DELETE http://localhost:3001/api/v1/roles/assign \
  -H 'Authorization: Bearer <admin-access-token>' \
  -H 'Content-Type: application/json' \
  -d '{
    "userId": 7,
    "role": "MERCHANT"
  }'
```

### Repartidores universales y favoritos

Los perfiles de repartidor son globales y no pueden tener una membresía en `MerchantMember`. Para
convertir un usuario existente en repartidor, primero hay que retirar cualquier asociación de ese
usuario con un comercio. Los administradores gestionan el alta, edición y baja del perfil global;
los comercios tienen acceso de lectura al pool universal.

Un repartidor puede pausar o habilitar únicamente su propia disponibilidad. `isOnline` se acepta
como alias de compatibilidad de `available`; la asignación exige además una presencia WebSocket
vigente, registrada por `orders-svc` en el Redis compartido:

```
curl -X PATCH http://localhost:3001/api/v1/couriers/<courierId> \
  -H 'Authorization: Bearer <courier-token>' \
  -H 'Content-Type: application/json' \
  -d '{ "available": false, "isOnline": false }'
```

Los comercios pueden mantener su propio registro de favoritos. Las operaciones son idempotentes y
un comercio sólo puede administrar su propio registro (un administrador puede operar cualquiera):

```
curl -X PUT http://localhost:3001/api/v1/merchants/<merchantId>/favorite-couriers/<courierId> \
  -H 'Authorization: Bearer <merchant-token>'

curl http://localhost:3001/api/v1/merchants/<merchantId>/favorite-couriers \
  -H 'Authorization: Bearer <merchant-token>'

curl -X DELETE http://localhost:3001/api/v1/merchants/<merchantId>/favorite-couriers/<courierId> \
  -H 'Authorization: Bearer <merchant-token>'
```

### Introspección de tokens

```
curl -X POST http://localhost:3001/api/v1/introspect \
  -H 'Content-Type: application/json' \
  -d '{ "token": "<access-token>" }'
```

## Tests

Las pruebas utilizan PostgreSQL. Configurar `DATABASE_URL` apuntando a una base dedicada (por defecto `postgresql://postgres:postgres@localhost:5432/auth_svc_test`) y aplicar migraciones antes de ejecutarlas.

```
pnpm --filter @apipedidos/auth-svc migrate
pnpm --filter @apipedidos/auth-svc test
```

Incluyen:

- Registro y login en flujo feliz.
- Rotación de refresh tokens y detección de reuse.
- Flujo completo de restablecimiento de contraseña.

## Outbox

Los eventos generados (`auth.user.registered`, `auth.user.role_changed`, `auth.user.password_reset_requested`) se almacenan en la tabla `OutboxEvent`. El worker `outbox-dispatcher` procesa periódicamente los eventos pendientes.
