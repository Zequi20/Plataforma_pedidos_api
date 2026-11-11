# Contexto general de funcionalidades — Y4pido API

> Relevamiento del backend `Y4pido-api` (paquete raíz `apipedidos`) al commit `8da6c34` (10/11/2026).
> Describe lo que el código implementa hoy. Sirve como contexto para desarrollo, para agentes de IA y
> para quien tenga que integrar las apps. Si algo de acá contradice al código, manda el código.

## 1. Qué es

Y4pido es una plataforma de pedidos y entregas a domicilio que opera en Paraguay. El backend
atiende a cuatro actores:

| Rol        | Qué hace en la plataforma                                                                                      |
| ---------- | -------------------------------------------------------------------------------------------------------------- |
| `CUSTOMER` | Navega comercios y catálogo, cotiza y crea pedidos (de catálogo o "pedido libre"), paga, sigue el pedido.       |
| `MERCHANT` | Administra su comercio y catálogo, confirma/cancela/amplía pedidos, elige repartidores favoritos.              |
| `COURIER`  | Se conecta, recibe ofertas de pedidos, acepta/rechaza, comparte ubicación, cambia estados, envía mensajes.      |
| `ADMIN`    | Todo lo anterior más gestión de usuarios, roles, comercios, repartidores, pedidos libres y bajas de cuenta.     |

Clientes conocidos del API: `y4pido_app` (Flutter, clientes), `y4pido_repartidor` (repartidores) y un
panel de comercios desplegado aparte. Swagger de cada servicio en `/docs` y `/openapi.json`.

**Decisiones de negocio vigentes (20/10/2026):**

- Se opera **solo en guaraníes (PYG)**. Precios, costos de envío, tarifas y totales son PYG. Los
  registros históricos en otra moneda se conservan, pero no se pueden pedir.
- La **remuneración del repartidor está fuera de alcance**: no se calcula ni se reporta como ingreso.
- Zona horaria de negocio: `America/Asuncion` (`BUSINESS_TIME_ZONE`), usada para el "día" del repartidor.

## 2. Arquitectura

Monorepo PNPM (Node ≥ 20, TypeScript ESM, Express, Prisma/PostgreSQL, Redis, Zod, Socket.IO, Vitest).

```
apps/
  auth-svc/      :3001  Identidad, sesiones, roles, comercios, repartidores, páginas legales
  orders-svc/    :3002  Pedidos, cotización, asignación y ofertas a repartidores, tracking, mensajes
  notify-svc/    :3003  Push (FCM), email, puente WebSocket de notificaciones, feedback
  products-svc/  :3004  Catálogo de productos y servicios por comercio
packages/
  shared/               RBAC, contrato de estados, eventos, errores, idempotencia, logging, métricas
```

### Comunicación entre servicios

- **Autenticación delegada:** `products`, `orders` y `notify` validan el Bearer token llamando a
  `POST auth-svc/api/v1/introspect`.
- **Consultas internas:** `orders-svc` usa `POST auth-svc/api/v1/internal/lookup` (protegido con
  `AUTH_SVC_API_KEY`) para obtener comercios (`isOpen`, `deliveryCost`, `autoConfirmOrders`),
  repartidores operativos y favoritos. Consulta `products-svc` para resolver ítems del catálogo.
- **Eventos asíncronos:** patrón *outbox transaccional*. Cada servicio guarda el evento en su tabla
  `OutboxEvent` dentro de la misma transacción y un dispatcher lo publica en un **Redis Stream**
  (`orders.events`, `auth.events`). `notify-svc` y `orders-svc` los consumen con consumer groups.
- **Tiempo real:** Socket.IO (path `/ws`, handshake con Bearer) en `orders`, `notify` y `products`.

### Eventos de dominio

| Stream          | Evento                                         | Lo consume                                   |
| --------------- | ---------------------------------------------- | -------------------------------------------- |
| `auth.events`   | `auth.user.registered`                         | —                                            |
|                 | `auth.user.role_changed`                       | —                                            |
|                 | `auth.user.password_reset_requested`           | notify (email con código)                    |
|                 | `auth.user.deleted`                            | notify y orders (borrado de datos personales) |
| `orders.events` | `orders.order.created`                         | notify                                       |
|                 | `orders.order.assigned`                        | notify                                       |
|                 | `orders.order.status_changed`                  | notify                                       |
|                 | `orders.order.offer_created`                   | notify                                       |
|                 | `orders.order.offer_closed`                    | — (el cierre se avisa por socket)            |
|                 | `orders.order.payment_updated`                 | notify                                       |
|                 | `orders.order.items_updated`                   | notify                                       |
|                 | `orders.order.price_confirmed`                 | notify                                       |
|                 | `orders.order.estimated_delivery_updated`      | notify                                       |
|                 | `orders.order.operational_message_created`     | notify                                       |
|                 | `orders.order.deleted`                         | —                                            |

Constantes en `packages/shared/src/events/outbox.ts`. Los eventos publicados se purgan del outbox y
del stream pasado `OUTBOX_RETENTION_MS` (máximo 7 días), porque llevan datos personales.

### Base de datos

En Docker/Railway se usa una sola base PostgreSQL con un schema por servicio (`auth`, `products`,
`orders`, `notify`). Cada servicio tiene su propio cliente Prisma y sus migraciones.

## 3. Capacidades transversales (`packages/shared`)

- **Errores RFC 9457** (`application/problem+json`) con `HttpError`; los errores de negocio llevan
  `type` (`urn:y4pido:problem:*`) y `extensions.code` estables para que el front los distinga.
- **Idempotencia** con header `Idempotency-Key` en mutaciones (registro, productos, pedidos,
  feedback). Respuestas guardadas en Redis 24 h y reenviadas en reintentos.
- **Rate limiting** en Redis: login/Google, registro (20/15 min), reset de contraseña, formulario de
  baja (5/15 min por IP), catálogo de invitados.
- **Observabilidad:** `pino` con request-id, métricas Prometheus en `/metrics`, `/health` y `/ready`.
- **RBAC** (`rbac/roles.ts`): permisos por rol, ver sección 9.
- **Contrato de estados de pedido** (`order-status-contract.json`): estados canónicos, alias legados
  (`PENDING`→`PLACED`, `IN_TRANSIT`→`PICKED_UP`, etc.), flujos por modalidad, estados con tracking y
  etiquetas en español por audiencia (cliente, comercio, repartidor). Se publica en
  `GET /api/v1/orders/status-contract`; tras editarlo: `pnpm contract:generate && pnpm contract:check`.
- **Modalidades de catálogo** (`catalog/fulfillment-modes.ts`): `DELIVERY`, `PICKUP`, `BOTH`
  guardadas en `product.metadata.serviceMode` (alias `local` = `PICKUP`).
- **Moneda** (`money/currency.ts`): `OPERATING_CURRENCY = 'PYG'`.
- **Presencia de repartidores** (`couriers/presence.ts`): conexiones vivas en Redis (TTL 90 s).

## 4. auth-svc — identidad, cuentas y actores

### Autenticación y sesión

| Endpoint                                  | Función                                                                                       |
| ----------------------------------------- | --------------------------------------------------------------------------------------------- |
| `POST /auth/register`                     | Registro idempotente. Público solo crea `CUSTOMER`; con token de admin crea otros roles.       |
| `POST /auth/login`                        | Email + contraseña (bcrypt). Devuelve access (15 min) y refresh (7 días).                     |
| `POST /auth/google`                       | Login con Google ID token (`GOOGLE_CLIENT_IDS`); vincula por `googleSub`.                     |
| `POST /auth/refresh`                      | Rotación de refresh token con detección de reutilización (revoca la cadena).                  |
| `POST /auth/logout`                       | Revoca el refresh token.                                                                      |
| `POST /auth/password/reset/request`       | Genera un **código** de recuperación (30 min, máx. 5 intentos) y emite evento para el email.  |
| `POST /auth/password/reset/confirm`       | Valida el código y cambia la contraseña.                                                      |
| `GET/PATCH /auth/me`                      | Perfil propio (email, nickname, teléfono, comercio/repartidor asociado).                      |
| `DELETE /auth/me`                         | Autobaja: anonimiza la cuenta al instante y emite `auth.user.deleted`.                        |
| `POST /introspect`                        | Validación de tokens para los demás servicios.                                                |
| `POST /internal/lookup`                   | Consulta interna servicio-a-servicio (API key).                                               |

### Administración

- **Usuarios** (`auth.users:*`): listar, editar, cambiar contraseña (revoca sesiones), desactivar
  (`DELETE /users/:id`) y reactivar.
- **Roles:** `GET /roles`, `POST/DELETE /roles/assign`.
- **Comercios:** alta y baja por admin; `GET /merchants` y `/merchants/:id` abiertos a invitados
  (sin datos sensibles); `PATCH` por admin o miembro del comercio. Campos de negocio: `deliveryCost`
  (costo de envío), `isOpen` (abierto/cerrado), `autoConfirmOrders` (confirmación automática).
  Un usuario pertenece como máximo a un comercio (`OWNER`/`STAFF`).
- **Repartidores:** perfil `Courier` ligado a un usuario, con `name` y `available` (disponibilidad).
  Los gestiona el admin; el repartidor puede actualizar su propio perfil/disponibilidad. Los
  repartidores son **globales** (pool universal), no pertenecen a un comercio.
- **Repartidores favoritos por comercio:** `GET/PUT/DELETE /merchants/:id/favorite-couriers/:courierId`.
  Tienen prioridad en la asignación automática.

### Páginas legales y bajas (requisito de Google Play)

Fuera de `/api/v1`, servidas como HTML:

- `GET /legal/privacidad`: política de privacidad (apps de clientes y repartidores).
- `GET/POST /legal/eliminar-cuenta`: formulario web de baja → crea `AccountDeletionRequest`.
- Responden 503 hasta configurar `LEGAL_BRAND_NAME`, `LEGAL_ENTITY_NAME`, `LEGAL_CONTACT_EMAIL`.
- Admin: `GET /account-deletion-requests` y `PATCH /account-deletion-requests/:id`
  (`COMPLETED` borra la cuenta de cualquier rol; `REJECTED` solo cierra la solicitud).

El texto legal vive en `apps/auth-svc/src/modules/legal/legal-pages.ts`.

## 5. products-svc — catálogo

- **Ítems de catálogo** de dos tipos: `PRODUCT` y `SERVICE`. Cada uno tiene `catalogNumber`
  correlativo por comercio, SKU único (se autogenera si se omite), precio decimal, moneda (solo PYG),
  `metadata` libre y estado de disponibilidad: `AVAILABLE`, `PAUSED`, `OUT_OF_STOCK`, `INACTIVE`.
- **Endpoints:** `POST /products` (idempotente), `POST /products/import` (carga masiva desde planilla
  con columnas `sku, name, description, price, currency, available, type, metadata`),
  `GET /products` (filtros por comercio, tipo, disponibilidad, búsqueda `q` por nombre/SKU,
  paginación por cursor), `GET/PATCH/DELETE /products/:id`.
- **Visibilidad:** clientes y repartidores ven productos activos, pausados y sin stock (para que la
  UI explique el estado); los `INACTIVE` solo los ven comercio y admin. Hay acceso de **invitado**
  (sin login) al catálogo, con rate limit propio y sin expandir datos de contacto del comercio.
- **Modalidad de entrega por ítem** (`metadata.serviceMode`): se normaliza al guardar y se rechazan
  valores desconocidos. Cada producto expone su `fulfillment` resuelto.
- **Tiempo real:** evento `catalog.updated` en la sala `room:catalog:all`.

## 6. orders-svc — pedidos

### Tipos de pedido

| Tipo                    | Descripción                                                                                                      |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `CATALOG` + `DELIVERY`  | Ítems del catálogo de un comercio, entregados por un repartidor. Total = subtotal + `deliveryFee` del comercio.   |
| `CATALOG` + `PICKUP`    | Retiro en el local, sin repartidor.                                                                              |
| Servicios               | Ítems `SERVICE`: siempre `PICKUP` (el comercio coordina por teléfono). No se mezclan con productos en un pedido.  |
| `CUSTOM` ("pedido libre") | Mandado sin comercio: el cliente describe qué buscar, origen y destino. Siempre `DELIVERY`.                    |

### Creación y cotización

- `POST /orders/quote`: cotización autoritativa sin persistir (líneas, subtotal, envío, total). Valida
  que el comercio esté abierto, que los ítems estén disponibles, que sean PYG y que las modalidades
  sean compatibles (errores `FULFILLMENT_TYPE_NOT_ALLOWED`, `SERVICE_ORDER_MIXED_ITEMS`, etc.).
- `POST /orders` (idempotente): crea el pedido en `PLACED` con dirección, referencia, coordenadas,
  teléfono, notas y pago. Puede exigir que el cliente envíe los importes aceptados
  (`ORDERS_REQUIRE_ACCEPTED_AMOUNTS`) para detectar cambios de precio.
- `POST /orders/custom/quote` y `POST /orders/custom`: el costo estimado del pedido libre es
  `CUSTOM_DELIVERY_BASE_COST + distancia_en_línea_recta_km × CUSTOM_DELIVERY_COST_PER_KM`
  (por defecto 5000 + 2500/km, haversine). El precio queda `PENDING` hasta que se confirma con
  `PATCH /orders/:id/price`; no se puede pasar a `PICKED_UP` sin precio confirmado.

### Estados y transiciones

Estados: `PLACED → CONFIRMED → ASSIGNED → PICKED_UP → DELIVERED`, más `CANCELED`.

| Flujo      | Secuencia                                      | Cancelable en                    | Notas                                                     |
| ---------- | ---------------------------------------------- | -------------------------------- | --------------------------------------------------------- |
| `DELIVERY` | PLACED → CONFIRMED → ASSIGNED → PICKED_UP → DELIVERED | PLACED, CONFIRMED, ASSIGNED | CONFIRMED → ASSIGNED solo por asignación/oferta.          |
| `PICKUP`   | PLACED → CONFIRMED → DELIVERED                 | PLACED, CONFIRMED                |                                                           |
| `CUSTOM`   | igual que DELIVERY                             | PLACED, CONFIRMED, ASSIGNED      | Confirmación y asignación las hace el sistema o un admin. |

- `PATCH /orders/:id/status` con `expectedVersion` (**bloqueo optimista** por columna `version`;
  conflictos → 409). Repetir el mismo estado es un no-op.
- Además usa `pg_advisory_xact_lock` por pedido para serializar operaciones concurrentes.
- **Quién puede:** admin, todo; comercio, sus pedidos; repartidor, los asignados a él; cliente,
  solo cancelar su pedido mientras esté en `PLACED` (`POST /orders/:id/cancel`).
- Cada cambio queda en `OrderStatusHistory` y emite un evento.

### Confirmación y asignación automática de repartidor

1. Pedido `DELIVERY` de un comercio con `autoConfirmOrders = true`: el sistema lo confirma solo
   (tras `AUTO_ASSIGNMENT_CONFIRMATION_DELAY_MS`, 1 s). Si el comercio no tiene auto-confirmación,
   el pedido espera en `PLACED` a que el comercio lo confirme. Los pedidos libres se confirman solos.
2. Al quedar `CONFIRMED`, se encola un `AutomaticAssignmentJob` persistente (sobrevive reinicios;
   un worker lo procesa, con reintentos exponenciales y reconciliación periódica).
3. **Ofertas secuenciales:** el job ofrece el pedido a un repartidor por vez (`CourierOffer`). Cada
   oferta expira en `COURIER_OFFER_TIMEOUT_MS` (20 s). Si la rechaza o expira, pasa al siguiente.
   Agotada la ronda, espera `COURIER_OFFER_ROUND_DELAY_MS` (5 s) y empieza otra; sin repartidores,
   reintenta cada `COURIER_OFFER_NO_COURIER_RETRY_MS` (10 s).
4. **Selección:** primero los **favoritos del comercio**; si no hay, el pool universal. Dentro del
   grupo, el de **menor carga** (pedidos activos), con desempate aleatorio.
5. **Repartidor operativo** = cuenta activa + `available = true` + conexión WebSocket viva en
   `orders-svc` (presencia en Redis con TTL de 90 s).
6. El repartidor ve su oferta con `GET /courier-offers/current` o por socket
   (`order.offer.created` / `order.offer.closed`) y responde con
   `POST /courier-offers/:id/accept|reject`. Aceptar deja el pedido en `ASSIGNED`.
7. Asignación manual: `POST /orders/:id/assign` (comercio o admin; pedidos libres solo admin), solo
   desde `CONFIRMED`. Sirve para recuperar pedidos sin repartidor.

### Modificaciones del pedido

- **Ampliar ítems** (`PATCH /orders/:id/items`): cliente, comercio o admin, solo en `PLACED` o
  `CONFIRMED` (antes de asignar repartidor). Respeta precios históricos de las líneas existentes.
- **Pago** (`PATCH /orders/:id/payment`): métodos `CASH` (con `cashAmount` para el vuelto) o
  `TRANSFER`. Modificable hasta la entrega (`PLACED`, `CONFIRMED`, `ASSIGNED`). Estado derivado:
  `NOT_SPECIFIED`, `TRANSFER_SELECTED`, `CASH_AMOUNT_NOT_DECLARED`, `CASH_AWAITING_TOTAL`,
  `CASH_COVERED`, `CASH_AMOUNT_PENDING`. Si el efectivo no cubre el total (porque el comercio
  amplió el pedido o se confirmó el precio libre), se bloquea la entrega con
  `PAYMENT_UPDATE_REQUIRED` hasta que el cliente actualice el pago. **No hay conciliación
  bancaria:** `TRANSFER` solo indica lo que eligió el cliente.
- **Hora estimada de entrega** (`PATCH /orders/:id/estimated-delivery`): inicial = creación + 30 min.
  La puede cambiar admin, comercio o repartidor asignado; queda historial
  (`OrderEstimatedDeliveryHistory`) y se notifica al cliente.
- **Eliminar** (`DELETE /orders/:id`, permiso `orders:manage`): emite `order.deleted` en tiempo real.

### Seguimiento y comunicación

- **Ubicación del repartidor:** `PUT /orders/:id/courier-location` (repartidor asignado, en
  `ASSIGNED`/`PICKED_UP`) y `GET` para leerla. Se guarda en Redis (TTL 120 s), descarta posiciones
  viejas (> 5 min), futuras (> 60 s) o fuera de orden, y se emite `courier.location.updated` a la
  sala del pedido.
- **Mensajes operativos** del repartidor al cliente (`POST/GET /orders/:id/messages`), en
  `ASSIGNED`/`PICKED_UP`. Tipos: `ARRIVING`, `ADDRESS_NOT_FOUND`, `TRAFFIC_DELAY`,
  `DELIVERY_ISSUE`, `OTHER` (texto ≤ 300 caracteres). Llegan al cliente como push.

### Consultas

- `GET /orders`: lista con cursor estable (`nextCursor`) y `scope` = `active` | `history` | `all`.
  Cada rol ve lo suyo (cliente sus pedidos, comercio los de su comercio, repartidor los asignados).
- `GET /orders/:id`: detalle con historial, estado de pago, vuelto y líneas.
- `GET /orders/courier/daily-summary`: cifras del día civil del repartidor (entregas efectivas por
  la transición a `DELIVERED`, totales y costos de envío; **no** es ingreso del repartidor).

### WebSocket de pedidos (`orders-svc`, path `/ws`)

Salas: `room:order:{id}`, `room:user:{id}`, `room:merchant:{id}`, `room:courier:{id}`, `room:admin`.
El cliente se une con `orders.join` / `users.join`. Eventos: `orders.updated` (snapshot con el mismo
formato que `GET /orders/:id`), eventos específicos por cambio, `order.deleted`,
`order.offer.created`, `order.offer.closed`, `courier.location.updated`. La conexión de un
repartidor es la que lo marca como "en línea" para recibir ofertas.

## 7. notify-svc — notificaciones y feedback

- **Consumidor de streams:** lee `orders.events` y `auth.events` con consumer group, reclama
  mensajes pendientes, reintenta hasta `STREAM_MAX_PROCESSING_ATTEMPTS` y manda los fallidos a un
  stream `*.dead-letter`. Deduplica por `(eventId, userId)`.
- **Plantillas** (`template-builder.ts`, `order-status-copy.ts`): arma textos en español por
  audiencia (cliente, comercio, repartidor) y modalidad (delivery, retiro, servicio). Ejemplos:
  "Nuevo pedido disponible", "Tu pedido cambió", "Precio confirmado", "Cambió la hora estimada",
  "Mensaje del repartidor", "Cambió el pago del pedido", aviso de efectivo insuficiente. Las
  confirmaciones automáticas no generan aviso.
- **Push:** cola en Redis → proveedor `firebase` (FCM) o `noop`. Registro de dispositivos con
  `POST /devices/register` (android, ios, web) y baja con `DELETE /devices/:token`. Cada envío
  queda en `NotificationLog`.
- **WebSocket:** puente Socket.IO que replica cada push como `notifications.push` en la sala privada
  `room:user:{id}` (cuando la app está abierta; en segundo plano entrega FCM).
- **Email:** solo para el código de recuperación de contraseña. Proveedores `smtp`, `resend`,
  `brevo` o `noop` (`EMAIL_PROVIDER`).
- **Feedback de experiencia:** `POST /feedback` con `userType` (`CUSTOMER` o `DRIVER`, según el rol),
  `rating` 1–5 y comentario opcional (≤ 500), idempotente.
- **Prueba:** `POST /notify/test` (permiso `notifications:send`).

## 8. Privacidad y eliminación de datos

1. Baja desde la app (`DELETE /auth/me`) o por formulario web resuelto por un admin.
2. `auth-svc` anonimiza la cuenta y emite `auth.user.deleted`.
3. `notify-svc` borra tokens de dispositivo, feedback e historial de notificaciones del usuario.
4. `orders-svc` registra al cliente en `DeletedCustomer` y borra de los pedidos terminados dirección,
   referencia, coordenadas, teléfono, notas, detalle del pedido libre y mensajes del repartidor
   (`piiErasedAt`). Los pedidos en curso se anonimizan al terminar (barrido cada
   `CUSTOMER_ERASURE_SWEEP_INTERVAL_MS`). Se conservan productos, montos y fechas por contabilidad.
5. Los eventos con datos personales se purgan del outbox y de los streams en ≤ 7 días.

Detalle completo para redactar políticas: [contexto-funcional-privacidad-y4pido.md](contexto-funcional-privacidad-y4pido.md).

## 9. Matriz de permisos (RBAC)

| Permiso                    | ADMIN | MERCHANT | COURIER | CUSTOMER |
| -------------------------- | :---: | :------: | :-----: | :------: |
| `auth.users:read`          |   ✓   |    ✓     |         |    ✓     |
| `auth.users:manage`        |   ✓   |          |         |          |
| `auth.couriers:read`       |   ✓   |    ✓     |         |          |
| `auth.couriers:manage`     |   ✓   |          |         |          |
| `auth.merchants:manage`    |   ✓   |    ✓     |         |          |
| `auth.sessions:revoke`     |   ✓   |          |         |          |
| `orders:create`            |   ✓   |    ✓     |         |    ✓     |
| `orders:read`              |   ✓   |    ✓     |    ✓    |    ✓     |
| `orders:manage`            |   ✓   |    ✓     |         |          |
| `orders:assign`            |   ✓   |    ✓     |         |          |
| `orders:respond-offer`     |   ✓   |          |    ✓    |          |
| `orders:update-items`      |   ✓   |    ✓     |         |    ✓     |
| `orders:update-estimate`   |   ✓   |    ✓     |    ✓    |          |
| `orders:update-status`     |   ✓   |    ✓     |    ✓    |          |
| `products:create`          |   ✓   |    ✓     |         |          |
| `products:read`            |   ✓   |    ✓     |    ✓    |    ✓     |
| `products:update`          |   ✓   |    ✓     |         |          |
| `notifications:send`       |   ✓   |    ✓     |         |          |
| `notifications:read`       |   ✓   |    ✓     |    ✓    |    ✓     |

El permiso es la primera barrera; después cada servicio verifica la **propiedad** del recurso
(comercio dueño, repartidor asignado, cliente dueño). Un usuario puede tener varios roles.

## 10. Modelo de datos resumido

| Servicio  | Entidades principales                                                                                                                                                  |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| auth      | `User`, `Role`, `UserRole`, `RefreshToken` (cadena de rotación), `PasswordResetToken`, `Merchant`, `MerchantMember`, `Courier`, `MerchantFavoriteCourier`, `AccountDeletionRequest`, `OutboxEvent` |
| products  | `Product`, `MerchantCatalogCounter`, `IdempotencyKey`                                                                                                                  |
| orders    | `Order` (ítems en JSON, pago, ubicación, `customRequest`, `version`), `OrderStatusHistory`, `OrderEstimatedDeliveryHistory`, `AutomaticAssignmentJob`, `CourierOffer`, `OrderOperationalMessage`, `DeletedCustomer`, `OutboxEvent`, `IdempotencyKey` |
| notify    | `DeviceToken`, `NotificationLog`, `NotificationDedup`, `ExperienceFeedback`, `OutboxEvent`                                                                              |

Las referencias entre servicios son IDs enteros sin FK (por ejemplo `Order.merchantId`,
`Order.courierId` = id del perfil `Courier`, no del usuario).

## 11. Operación y despliegue

- **Local:** `pnpm install`, copiar `.env.example` de cada servicio, `pnpm migrate`, `pnpm db:seed`,
  `pnpm dev`. Variables validadas con `dotenv-safe` + `zod` (el proceso no arranca si falta una).
- **Docker:** `docker compose --env-file .dev.docker up --build` (Postgres + Redis + 4 servicios;
  migraciones al arrancar). Hay devcontainer para Codespaces.
- **Railway** (principal): 4 servicios desde la raíz con un único `Dockerfile`; configuración como
  código en `.railway/railway.ts`; guía en [RAILWAY.md](../RAILWAY.md). Migraciones remotas con
  `migrate-railway.sh`, seeds con `seed-external.sh`.
- **Render:** alternativa definida en `render.yaml`.
- **CI:** `.github/workflows/smoke-test.yml` (build del workspace + validación/build de Docker Compose).
- **Tests:** Vitest, unos 70 archivos (orders 27, auth 18, notify 14, products 9, shared 4).

## 12. Documentación relacionada

| Archivo                                                                    | Contenido                                                   |
| -------------------------------------------------------------------------- | ----------------------------------------------------------- |
| [README.md](../README.md)                                                  | Puesta en marcha y ejemplos `curl`.                         |
| [agent.md](../agent.md)                                                    | Convenciones de código y estructura de un servicio.         |
| [POSTMAN.md](../POSTMAN.md)                                                | Uso de la colección Postman.                                |
| [correcciones-h03-h13-f01-f05.md](correcciones-h03-h13-f01-f05.md)         | Contrato de pedidos (cotización, pago, cursores, cifras).   |
| [correcciones-h01-h02.md](correcciones-h01-h02.md)                         | Correcciones previas del flujo de pedidos.                  |
| [front-adaptacion-auth-cuenta-pedidos.md](front-adaptacion-auth-cuenta-pedidos.md) | Cambios que debe adoptar `y4pido_app`.              |
| [contexto-funcional-privacidad-y4pido.md](contexto-funcional-privacidad-y4pido.md) | Tratamiento de datos para la política de privacidad. |
| [politica-privacidad-provisional.md](politica-privacidad-provisional.md)   | Borrador de política de privacidad.                         |

## 13. Diferencias detectadas con el README

- El README dice que los pedidos `DELIVERY` pasan a `CONFIRMED` al segundo y se asignan a los 2 s.
  Eso solo pasa si el comercio tiene `autoConfirmOrders`; si no, espera la confirmación del
  comercio. Y la "asignación" es en realidad una **oferta** que el repartidor debe aceptar.
- Describe el dispatcher de `notify-svc` como placeholder y lista como pendiente "implementar
  transportes reales". Ya existen push por FCM, email (SMTP/Resend/Brevo) y puente WebSocket.
- No menciona pedidos libres, ofertas a repartidores, tracking, mensajes operativos, estado de pago,
  hora estimada, feedback ni el resumen diario del repartidor.
