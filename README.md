# ApiPedidos Monorepo

## Visión general

ApiPedidos es un monorepo de Node.js de nivel producción basado en workspaces de PNPM. Contiene cuatro servicios de dominio (`auth-svc`, `products-svc`, `orders-svc`, `notify-svc`) y un paquete de librería compartida.

Cada servicio expone una API HTTP en Express con observabilidad, seguridad y características operativas consistentes:

- Configuración estricta de TypeScript apuntando a Node 20
- Respuestas de error RFC9457 (`application/problem+json`)
- Correlación de solicitudes, logging estructurado (`pino`) y métricas Prometheus (`/metrics`)
- Documentación OpenAPI servida vía Swagger UI (`/docs`)
- Probes de salud (`/health`) y readiness (`/ready`)
- Idempotencia para mutaciones POST/PATCH respaldada por Redis (TTL 24h)
- Prisma ORM con PostgreSQL, transacciones en aislamiento `SERIALIZABLE`/`REPEATABLE READ` según se requiera
- Patrón de outbox transaccional con dispatchers en background con semántica de exactamente una vez

El control de acceso basado en roles (RBAC) y las utilidades compartidas viven en `packages/shared` y se reutilizan en los servicios.

## Estructura del workspace

```
apps/
  auth-svc/      # Autenticación, emisión/rotación de JWT, flujos de contraseña
  products-svc/  # Catálogo de productos por comercio
  orders-svc/    # Ciclo de vida de pedidos, asignaciones, bloqueo optimista
  notify-svc/    # Orquestación de notificaciones y flujo de entrega
packages/
  shared/        # Helpers transversales (logging, middlewares HTTP, RBAC, idempotencia)
```

## Requisitos previos

- Node.js 20.x
- PNPM 9 (se recomienda `corepack enable`)
- Instancias locales de PostgreSQL para la base de datos de cada servicio
- Instancia Redis para almacenamiento de claves de idempotencia

## GitHub Codespaces

El repositorio incluye `.devcontainer/devcontainer.json` para iniciar en Codespaces con Node 20, soporte Docker y puertos de servicios preconfigurados.

Al crear el Codespace se ejecuta automáticamente:

- `pnpm install --frozen-lockfile` (instalación reproducible usando `pnpm-lock.yaml`)
- Copia de `.env.example` a `.env` por servicio (si el archivo no existe)
- Copia de `.dev.docker.example` a `.dev.docker` (si el archivo no existe)

Para levantar todo dentro del Codespace:

```bash
docker compose --env-file .dev.docker up --build
```

## Primeros pasos

1. Instalar dependencias
   ```bash
   pnpm install
   ```

2. Preparar archivos de entorno para cada servicio
   ```bash
   cp apps/auth-svc/.env.example apps/auth-svc/.env
   cp apps/products-svc/.env.example apps/products-svc/.env
   cp apps/orders-svc/.env.example apps/orders-svc/.env
   cp apps/notify-svc/.env.example apps/notify-svc/.env
   ```
   Actualiza cadenas de conexión, secretos JWT y detalles SMTP según corresponda. Todos los entornos se validan con `zod` usando `dotenv-safe`.

3. Ejecutar migraciones de base de datos
   ```bash
   pnpm run -r --filter "./apps/*" migrate
   ```

4. (Opcional) Sembrar datos de desarrollo
   ```bash
   pnpm run -r --filter "./apps/*" db:seed
   ```

5. Iniciar servicios en modo watch
   ```bash
   pnpm dev
   ```
   Cada servicio escucha en su puerto configurado y sirve la documentación Swagger en `/docs`.

## Scripts clave

| Comando | Descripción |
| --- | --- |
| `pnpm dev` | Ejecuta todos los servicios en modo watch |
| `pnpm build` | Compila todos los servicios con `tsup` |
| `pnpm lint` | Ejecuta ESLint en todos los paquetes |
| `pnpm test` | Ejecuta los scripts de pruebas (placeholders por defecto) |
| `pnpm migrate` | Ejecuta migraciones Prisma (`migrate deploy`) en todos los servicios |
| `pnpm migrate:railway -- <host:puerto>` | Ejecuta migraciones mediante el proxy publico de Railway |
| `pnpm db:seed` | Ejecuta scripts de seeds |
| `pnpm db:seed:external` | Ejecuta seeds en una URL PostgreSQL externa |
| `pnpm format` | Aplica formato Prettier |

### Seeds en una base externa

Primero aplica las migraciones remotas con `./migrate-render.sh` o, para Railway, con
`./migrate-railway.sh <host-publico:puerto>`. Después ejecuta:

```bash
pnpm db:seed:external
```

El script solicita de forma oculta la External Database URL y el password del administrador. Para
automatización se pueden proporcionar las variables sin pasar secretos como argumentos:

```bash
EXTERNAL_DATABASE_URL='postgresql://...' \
SEED_ADMIN_EMAILS='admin@example.com' \
SEED_ADMIN_PASSWORD='password-seguro' \
pnpm db:seed:external -- --yes
```

Los seeds se ejecutan en orden sobre los schemas `auth`, `products` y `orders`. `notify` se omite
porque no contiene datos iniciales. Los seeds se pueden volver a ejecutar sin duplicar los datos
demo.

## Docker (infra + servicios)

La configuración de Docker levanta Redis, PostgreSQL y los cuatro servicios en contenedores. Se usa una sola base de datos `apipedidos` con esquemas separados por servicio (`auth`, `products`, `orders`, `notify`).

1. Crear archivo de configuración Docker para desarrollo
   ```bash
   cp .dev.docker.example .dev.docker
   ```
2. Ajustar puertos/variables en `.dev.docker` según tu entorno.
3. Construir y levantar todo
   ```bash
   docker compose --env-file .dev.docker up --build
   ```
4. Para detener y limpiar volúmenes
   ```bash
   docker compose --env-file .dev.docker down -v
   ```

Notas:
- Las migraciones se ejecutan al iniciar cada servicio.
- `notify-svc` usa `PUSH_PROVIDER=noop` por defecto (útil para local/Codespaces sin Firebase).
- Para envíos push reales, usa `PUSH_PROVIDER=firebase` y configura `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL` y `FCM_PRIVATE_KEY`.

## Railway

La configuracion y las variables requeridas para desplegar los cuatro servicios en Railway estan
documentadas en [RAILWAY.md](./RAILWAY.md). El despliegue de Render definido en `render.yaml`
continua siendo independiente.

## Guía de uso de los servicios

La siguiente guía resume cómo poner en marcha y consumir cada servicio en desarrollo. Se asume que ya corriste `pnpm install`, configuraste las variables con `.env.example` y tienes PostgreSQL + Redis accesibles localmente.

### Flujo integrado recomendado

1. **Autenticación primero:** levanta `auth-svc` para emitir tokens JWT que el resto de servicios utilizarán.
2. **Catálogo luego:** arranca `products-svc` si vas a gestionar productos/menús por comercio.
3. **Pedidos después:** inicia `orders-svc`, configurando `AUTH_SVC_INTROSPECT_URL=http://localhost:3001/api/v1/introspect` y reutiliza el `JWT` obtenido del Auth.
4. **Notificaciones al final:** parte `notify-svc` para que consuma los streams de Redis y reciba eventos del servicio de pedidos.
5. **Semillas opcionales:** ejecuta `pnpm run -r --filter "./apps/*" db:seed` para contar con usuarios, pedidos demo y tokens de prueba.

### Servicio de Autenticación (`apps/auth-svc`, puerto 3001)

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
   - Login con Google: `POST /auth/google` con `{ "idToken": "<google-id-token>" }` (requiere `GOOGLE_CLIENT_IDS`).
   - Refrescar/invalidar tokens (`/auth/refresh`, `/auth/logout`), consultar o editar el perfil (`GET`/`PATCH /auth/me`), eliminar la cuenta (`DELETE /auth/me`) y administrar roles (`/roles/assign`) utilizando el `accessToken` devuelto.
   - El registro público solo crea clientes; para registrar comercios, repartidores o admins hace falta un token de admin.
4. **Integración:** otros servicios validan tokens mediante `POST /api/v1/introspect` enviando `{ "token": "<access-token>" }`.

### Servicio de Productos (`apps/products-svc`, puerto 3004)

1. **Configurar `.env`** con la URL del Auth (`AUTH_SVC_INTROSPECT_URL=http://localhost:3001/api/v1/introspect`), DB y Redis.
2. **Migrar/sembrar y ejecutar**
   ```bash
   pnpm --filter @apipedidos/products-svc prisma:generate
   pnpm --filter @apipedidos/products-svc migrate
   pnpm --filter @apipedidos/products-svc db:seed   # opcional
   pnpm --filter @apipedidos/products-svc dev
   ```
3. **Operaciones clave**
   - Crear ítem de catálogo (producto o servicio, permiso `products:create`):
     ```bash
     curl -X POST http://localhost:3004/api/v1/products \
       -H "Authorization: Bearer <merchant-or-admin-token>" \
       -H "Content-Type: application/json" \
       -H "Idempotency-Key: PROD-001" \
       -d '{ "merchantId": 101, "type": "PRODUCT", "sku": "SKU-01", "name": "Burger", "price": 7.50, "currency": "PYG", "available": true }'
     ```
   - Listar catálogo por tipo:
     ```bash
     curl -X GET "http://localhost:3004/api/v1/products?merchantId=101&type=SERVICE&limit=20" \
       -H "Authorization: Bearer <token>"
     ```
   - Obtener/actualizar por id: `GET /products/{id}`, `PATCH /products/{id}` (permiso `products:update`).

### Servicio de Pedidos (`apps/orders-svc`, puerto 3002)

1. **Configurar `.env`** con la URL del Auth (`AUTH_SVC_INTROSPECT_URL=http://localhost:3001/api/v1/introspect`), catálogo (`PRODUCTS_SVC_BASE_URL=http://localhost:3004/api/v1`) y Redis compartido.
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
       -d '{ "merchantId": 101, "fulfillmentType": "DELIVERY", "address": "742 Evergreen Terrace", "currency": "PYG", "items": [{ "productId": 1001, "quantity": 2 }] }'
     ```
   - Crear pedido para retiro en tienda (sin asignación de repartidor):
     ```bash
     curl -X POST http://localhost:3002/api/v1/orders \
       -H 'Authorization: Bearer <customer-token>' \
       -H 'Content-Type: application/json' \
       -H 'Idempotency-Key: ORD-002' \
       -d '{ "merchantId": 101, "fulfillmentType": "PICKUP", "currency": "PYG", "items": [{ "productId": 1001, "quantity": 1 }] }'
     ```
   - Los pedidos `DELIVERY` se crean en `PLACED` (versión `0`), pasan a `CONFIRMED` después de
     1 segundo y se asignan 2 segundos después (versión `2`). Para pedidos de comercio se prioriza
     su grupo de repartidores favoritos y se balancea por carga dentro de él; sin favoritos se usa
     el pool universal de repartidores operativos (cuenta activa, disponibilidad habilitada y
     conexión WebSocket vigente).
     Los pedidos `PICKUP` permanecen en `PLACED` hasta que el comercio los confirme.
   - Cambiar estado con control de versión:
     ```bash
     curl -X PATCH http://localhost:3002/api/v1/orders/<orderId>/status \
       -H 'Authorization: Bearer <courier-token>' \
       -H 'Content-Type: application/json' \
       -d '{ "toStatus": "PICKED_UP", "expectedVersion": 2 }'
     ```
   - El cliente puede cancelar su propio pedido mientras siga en `PLACED` (antes de que el comercio
     lo confirme) con `POST /orders/{id}/cancel` y `{ "expectedVersion": <n> }`.
   - La asignación manual (`POST /orders/{id}/assign`) queda disponible para recuperar pedidos
     anteriores que todavía no tengan repartidor.
   - `productId` se mantiene por compatibilidad y referencia un ítem de catálogo (`PRODUCT` o `SERVICE`).
4. **Tiempo real:** conecta un cliente Socket.IO (`path` por defecto `/ws`) autenticado con Bearer token, y únete a `room:order:{orderId}` (vía `orders.join`) para recibir `orders.updated`.

### Servicio de Notificaciones (`apps/notify-svc`, puerto 3003)

1. **Variables necesarias:** define `PUSH_PROVIDER` (`noop` o `firebase`), endpoints del Auth y nombres de streams (`ORDERS_STREAM=orders.events` por defecto). Si eliges `firebase`, también configura `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL` y `FCM_PRIVATE_KEY`.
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
      -d '{ "userId": 7, "title": "Hola", "body": "Notificación de prueba" }'
     ```
4. **Consumo de eventos:** el worker escucha `orders.events` y `auth.events` en Redis. Puedes inspeccionar lo enviado con `XREAD STREAMS orders.events 0`. El bridge Socket.IO exige Bearer durante el handshake, crea la sala privada del usuario y expone `notifications.push` para clientes (`path /ws`). Para mensajes operativos, el cliente usa `orderId`/`messageId` de `data`; en background o app cerrada FCM entrega la notificación equivalente.

## Aspectos destacados de los servicios

### Servicio de Autenticación (`apps/auth-svc`)
- Gestión segura de usuarios con hash de contraseñas con bcrypt
- Tokens JWT de acceso (15m) y refresh (7d) con rotación y detección de reutilización
- Almacenamiento de refresh tokens con hash y cadenas de revocación
- Flujo de restablecimiento de contraseña que emite eventos outbox `PasswordResetRequested`
- Base de RBAC alineada con roles: `ADMIN`, `MERCHANT`, `COURIER`, `CUSTOMER`
- Repartidores globales administrados por `ADMIN` y registros de favoritos independientes por comercio

### Servicio de Productos (`apps/products-svc`)
- Catálogo por comercio con SKU único y filtros por disponibilidad/merchant.
- Creación idempotente y validaciones de moneda (3 chars) y precio decimal.
- Paginación con cursor y búsqueda por nombre/SKU (`q`).
- RBAC: admins/merchants crean/actualizan; customers/couriers leen.

### Servicio de Pedidos (`apps/orders-svc`)
- Creación de pedidos con payloads de ítems ricos y totales consistentes
- Asignación preferente de favoritos con fallback universal, protegida con bloqueos advisory de
  PostgreSQL (`pg_advisory_xact_lock`)
- Bloqueo optimista vía la columna `version` e índices únicos compuestos de Prisma
- Transiciones de estado del pedido emiten eventos de dominio (`OrderCreated`, `OrderAssigned`, `OrderStatusChanged`)

### Servicio de Notificaciones (`apps/notify-svc`)
- Cola de notificaciones con outbox transaccional para entrega confiable
- Dispatcher placeholder que registra entregas y actualiza el estado de la notificación
- RBAC aplicado para operaciones de envío/lectura

## Privacidad y eliminación de cuentas (Google Play)

Google Play exige una política de privacidad pública y una página web para pedir
la baja de la cuenta sin tener la app. Las sirve `auth-svc` fuera del prefijo
`/api/v1`:

| URL | Uso |
|---|---|
| `GET /legal/privacidad` | Política de privacidad de la app de clientes y la de repartidores. |
| `GET /legal/eliminar-cuenta` | Explica qué se borra y qué se conserva, con formulario de solicitud. |
| `POST /legal/eliminar-cuenta` | Guarda la solicitud (`AccountDeletionRequest`). Limitado a 5 envíos cada 15 minutos por IP. |

Las páginas responden 503 hasta que se configuran `LEGAL_BRAND_NAME`,
`LEGAL_ENTITY_NAME` y `LEGAL_CONTACT_EMAIL` en `auth-svc`. Esas dos URLs son las
que se cargan en Play Console (política de privacidad y eliminación de cuentas)
y en las apps (`PRIVACY_POLICY_URL`, `ACCOUNT_DELETION_URL`). Si cambia una
práctica de datos, hay que actualizar el texto de
`apps/auth-svc/src/modules/legal/legal-pages.ts` y su fecha.

Flujo de eliminación:

1. **Cliente desde la app:** `DELETE /auth/me` anonimiza la cuenta al instante.
2. **Repartidor, comercio o sin la app:** formulario web. Un admin lista las
   solicitudes con `GET /api/v1/account-deletion-requests` y las resuelve con
   `PATCH /api/v1/account-deletion-requests/{id}` (`COMPLETED` borra la cuenta de
   cualquier rol; `REJECTED` solo cierra la solicitud).
3. En ambos casos `auth-svc` emite `auth.user.deleted`:
   - `notify-svc` borra los tokens de dispositivo, las valoraciones y el
     historial de notificaciones del usuario.
   - `orders-svc` borra dirección, referencia, coordenadas, teléfono, notas,
     detalle del pedido libre y mensajes del repartidor de los pedidos
     terminados. Los pedidos en curso se anonimizan cuando terminan (barrido
     cada `CUSTOMER_ERASURE_SWEEP_INTERVAL_MS`). Se conservan productos, montos
     y fechas para contabilidad.
4. Los eventos ya publicados llevan datos personales (correo, dirección, código
   de recuperación), así que `auth-svc` y `orders-svc` los borran del outbox y de
   sus streams de Redis pasado `OUTBOX_RETENTION_MS` (7 días como máximo, que es
   lo que promete la política). Las solicitudes del formulario web se conservan
   como constancia.

## Utilidades compartidas (`packages/shared`)
- Fábricas de logging (`pino`), request logger y middleware de request-id
- Helper de métricas Prometheus con collectors por defecto
- Manejo de errores conforme a RFC9457 + helpers de problem detail
- Middleware de idempotencia respaldado por Redis (replay de respuesta dentro de 24h)
- Helpers de RBAC (`listPermissionsForRole`, `assertPermission`)
- Tipos y helpers de eventos outbox usados en los servicios

### Contrato compartido de estados de pedidos

La fuente canónica está en
`packages/shared/src/order-status-contract.json`. Define los valores persistidos,
alias compatibles, flujos por modalidad, estados de tracking y etiquetas por
audiencia. El endpoint autenticado `GET /api/v1/orders/status-contract` permite
consultarlo desde integraciones externas.

Las apps cliente, comercio y repartidor consumen artefactos generados desde esa
fuente. Después de modificar el JSON ejecuta:

```bash
pnpm contract:generate
pnpm contract:check
```

Los archivos generados no deben editarse manualmente.

## Notas de desarrollo

- ESLint usa referencias de proyecto (`tsconfig.eslint.json`) para linting con tipos
- `tsup` genera builds ESM apuntando a Node 20; los artefactos de despliegue quedan en `dist/` de cada servicio
- Los dispatchers de outbox en background se ejecutan dentro de cada proceso de servicio y marcan eventos como procesados/fallidos
- El middleware de idempotencia captura respuestas exitosas (<500) y las reusa en reintentos vía Redis

## Próximos pasos

- Implementar transportes reales de notificaciones (SMTP, SMS, push)
- Agregar puentes de integración/eventos entre servicios (p. ej., publicar eventos outbox a un broker)
- Ampliar la cobertura de pruebas automatizadas con `vitest` o `jest`
- Containerizar servicios y aprovisionar infraestructura como código
