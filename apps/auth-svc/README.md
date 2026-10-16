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
  rate limiting e idempotencia. El outbox publica ahí los eventos `auth.user.*`.
- `AUTH_STREAM` (opcional, `auth.events` por defecto): stream donde el outbox publica los eventos
  que consumen `orders-svc` (borrado de datos de cuentas eliminadas) y `notify-svc` (códigos de
  recuperación, tokens de dispositivo). Debe coincidir con el `AUTH_STREAM` de ambos servicios.
- `OUTBOX_RETENTION_MS` (opcional, 7 días por defecto, entre 1 hora y 7 días): los eventos ya
  publicados se borran del outbox y del stream pasado ese tiempo, porque llevan correos y códigos
  de recuperación. La política de privacidad promete un máximo de 7 días.
- `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET`: secretos de firma (32 caracteres mínimo).
- `GOOGLE_CLIENT_IDS` (opcional): IDs de cliente OAuth aceptados como audiencia del ID token de
  Google, separados por coma. Debe incluir el **Web client ID** que la app Android usa como
  `serverClientId` y, si se publica en iOS, también el **iOS client ID**. Sin esta variable,
  `POST /auth/google` responde 503.
- `TRUST_PROXY_HOPS` (opcional): cantidad de proxies delante del servicio. Por defecto 1 en
  producción (Render/Railway) y 0 en desarrollo. Sin esto los límites de intentos por IP agrupan a
  todos los usuarios detrás de la IP del proxy.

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

El registro público solo crea cuentas `CUSTOMER`. Para enviar `role` (distinto de `CUSTOMER`) o
`merchantId` hace falta un `Authorization: Bearer <token-admin>`; sin él la respuesta es 403.

### Login con Google

La app obtiene un ID token con Google Sign-In (configurando el Web client ID como
`serverClientId`) y lo envía al backend. Si el email verificado ya existe, se vincula la cuenta;
si no, se crea un `CUSTOMER` sin contraseña. Responde 201 con `isNewUser: true` cuando crea la
cuenta (útil para pedir nombre y teléfono después) y 200 en los demás casos.

```
curl -X POST http://localhost:3001/api/v1/auth/google \
  -H 'Content-Type: application/json' \
  -d '{ "idToken": "<google-id-token>" }'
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

La app usa el código de 6 dígitos que llega por email (vence en 30 minutos, admite 5 intentos y
cada nueva solicitud invalida la anterior). El campo `token` sigue aceptándose por compatibilidad,
pero ya no se envía por ningún canal (ni en el evento ni en el push), así que solo el código sirve.

```
curl -X POST http://localhost:3001/api/v1/auth/password/reset/confirm \
  -H 'Content-Type: application/json' \
  -d '{ "email": "alice@example.com", "code": "042817", "newPassword": "N3wSup3rS3cret!" }'
```

Con token:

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

curl -X PATCH http://localhost:3001/api/v1/auth/me \
  -H 'Authorization: Bearer <access-token>' \
  -H 'Content-Type: application/json' \
  -d '{ "nickname": "Ana", "phone": "0981123456" }'
```

### Eliminar la cuenta

Requisito de Google Play. Anonimiza email, nombre y teléfono, desactiva la cuenta, revoca todas
las sesiones y emite `auth.user.deleted` (notify-svc borra los tokens FCM del usuario). Los
pedidos conservan el id de usuario. Las cuentas de comercio, repartidor o admin reciben 409 y las
debe dar de baja un administrador.

```
curl -X DELETE http://localhost:3001/api/v1/auth/me \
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

Los eventos generados (`auth.user.registered`, `auth.user.role_changed`, `auth.user.password_reset_requested`, `auth.user.deleted`) se almacenan en la tabla `OutboxEvent`. El worker `outbox-dispatcher` procesa periódicamente los eventos pendientes.
