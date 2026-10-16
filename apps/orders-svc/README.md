# Orders Service

Servicio responsable de la gestión completa del ciclo de vida de pedidos en ApiPedidos.

## Capacidades principales

- Creación idempotente de pedidos (`POST /orders`) por clientes.
- Validación de catálogo al crear pedidos (existencia, disponibilidad, moneda y merchant).
- Transiciones de estado con bloqueo optimista y validaciones de máquina de estados.
- Ofertas secuenciales para pedidos `DELIVERY` —de catálogo o libres— desde el pool universal de
  repartidores operativos: cuenta activa con rol `COURIER`, disponibilidad habilitada y presencia
  WebSocket vigente. Para pedidos de comercio se priorizan sus favoritos y se balancea por
  menor carga dentro de ese grupo, con `pg_advisory_xact_lock` para evitar carreras.
- Transición `PLACED → CONFIRMED`, oferta por tiempo limitado y paso a `ASSIGNED` únicamente cuando
  el repartidor acepta. Los jobs persistentes continúan con el siguiente repartidor y reinician la
  ronda si nadie acepta, incluso después de reinicios del servicio.
- Pedidos `PICKUP` sin asignación de repartidor y con flujo de retiro en el local.
- Historial de cambios y publicación de eventos en Outbox + Redis Stream `orders.events`.
- Mensajería operativa unidireccional Driver → Cliente, persistida por pedido y publicada en Outbox.
- Consultas filtradas por rol (cliente, comercio, repartidor, administrador).
- Última ubicación del repartidor en Redis con expiración automática, sin historial persistente.
- WebSockets (Socket.IO) para rooms por `orderId` o `userId`.

## Variables de entorno

Copiar `.env.example` a `.env` y ajustar:

```
cp .env.example .env
```

| Variable                                 | Descripción                                                            |
| ---------------------------------------- | ---------------------------------------------------------------------- |
| `DATABASE_URL`                           | Cadena de conexión PostgreSQL (requerido).                             |
| `REDIS_URL`                              | Instancia Redis para rate limiting, idempotencia y tracking efímero.   |
| `AUTH_SVC_INTROSPECT_URL`                | Endpoint del auth-svc `/api/v1/introspect`.                            |
| `AUTH_SVC_API_KEY`                       | (Opcional) API key para introspección entre servicios.                 |
| `PRODUCTS_SVC_BASE_URL`                  | Base URL del products-svc (ej: `http://localhost:3004/api/v1`).        |
| `PRODUCTS_SVC_TIMEOUT_MS`                | Timeout para consultas al catálogo.                                    |
| `OUTBOX_DISPATCH_INTERVAL_MS`            | Intervalo del dispatcher de outbox.                                    |
| `OUTBOX_RETENTION_MS`                    | Retención de eventos publicados en outbox y stream (1 h a 7 días; default 7 días). |
| `AUTO_ASSIGNMENT_CONFIRMATION_DELAY_MS`  | Espera entre `PLACED` y `CONFIRMED` (default: 1000 ms).                |
| `AUTO_ASSIGNMENT_DELAY_MS`               | Espera entre `CONFIRMED` y la primera oferta (default: 2000 ms).       |
| `COURIER_OFFER_TIMEOUT_MS`               | Ventana para aceptar o rechazar cada oferta (default: 20000 ms).       |
| `COURIER_OFFER_ROUND_DELAY_MS`           | Pausa antes de repetir una ronda agotada (default: 5000 ms).           |
| `COURIER_OFFER_NO_COURIER_RETRY_MS`      | Reintento cuando no hay repartidores operativos (default: 10000 ms).   |
| `AUTO_ASSIGNMENT_WORKER_INTERVAL_MS`     | Intervalo del worker persistente de asignación (default: 1000 ms).     |
| `AUTO_ASSIGNMENT_RETRY_INITIAL_DELAY_MS` | Backoff inicial ante fallas transitorias (default: 5000 ms).           |
| `AUTO_ASSIGNMENT_RETRY_MAX_DELAY_MS`     | Tope del backoff de asignación (default: 60000 ms).                    |
| `AUTO_ASSIGNMENT_LOCK_TIMEOUT_MS`        | Tiempo para recuperar un job abandonado (default: 30000 ms).           |
| `AUTO_ASSIGNMENT_RECONCILE_INTERVAL_MS`  | Frecuencia para recuperar pedidos sin job (default: 30000 ms).         |
| `COURIER_LOCATION_TTL_SECONDS`           | Vigencia de la última ubicación en Redis (default: 120 segundos).      |
| `COURIER_PRESENCE_TTL_SECONDS`           | Vigencia de la presencia online del repartidor (default: 90 segundos). |
| `CUSTOM_DELIVERY_BASE_COST`              | Tarifa base para pedidos libres (default: 5000).                       |
| `CUSTOM_DELIVERY_COST_PER_KM`            | Tarifa por km en línea recta para pedidos libres (default: 2500).      |
| `SOCKET_PATH` / `SOCKET_CORS_ORIGIN`     | Configuración de Socket.IO.                                            |
| `TRUST_PROXY_HOPS`                       | Proxies delante del servicio (default: 1 en producción, 0 en dev).     |

## Migraciones y seed

```
pnpm --filter @apipedidos/orders-svc prisma:generate
pnpm --filter @apipedidos/orders-svc migrate
pnpm --filter @apipedidos/orders-svc db:seed
```

La semilla genera un pedido demo (`customer-demo` -> `merchantId=1`).

## Ejecución

```
pnpm --filter @apipedidos/orders-svc dev
```

- Base REST: `http://localhost:<PORT>/api/v1`
- OpenAPI: `http://localhost:<PORT>/docs`
- Socket.IO: `ws://localhost:<PORT><SOCKET_PATH>`

## Ejemplos de uso

### Crear pedido (cliente)

```
curl -X POST http://localhost:3002/api/v1/orders \
  -H 'Authorization: Bearer <customer-token>' \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: ORD-001' \
  -d '{
    "merchantId": 101,
    "fulfillmentType": "DELIVERY",
    "address": "742 Evergreen Terrace",
    "addressReference": "Portón negro, piso 2",
    "deliveryLocation": { "latitude": -25.2867, "longitude": -57.647 },
    "contactPhone": "0981123456",
    "deliveryFee": 7000,
    "paymentMethod": "CASH",
    "cashAmount": 100000,
    "currency": "PYG",
    "items": [
      { "productId": 1001, "quantity": 2 }
    ],
    "notes": "Entregar en portería"
  }'
```

`productId` y `quantity` son obligatorios; `productId` referencia un ítem de catálogo (`PRODUCT` o `SERVICE`). `sku`, `name` y `unitPrice` se validan contra el catálogo y se sobrescriben con los datos oficiales.

- **Envío:** el backend toma `deliveryCost` del comercio (0 en `PICKUP`) y lo suma a `total`. La
  respuesta separa `subtotal`, `deliveryFee` y `total`. Si la app envía `deliveryFee` y no coincide,
  responde 409 `Delivery fee changed` con el valor vigente en `deliveryFee`.
- **Pago:** `paymentMethod` es `CASH` o `TRANSFER`. `cashAmount` ("pago con") solo con `CASH` y debe
  cubrir el total con envío (400 `Cash amount too low`); la respuesta incluye `changeDue` (vuelto).
- **Entrega:** `address` sigue siendo el texto legible; `addressReference`, `deliveryLocation` y
  `contactPhone` son opcionales y llegan al comercio y al repartidor en el pedido.

### Crear pedido pickup (cliente)

```
curl -X POST http://localhost:3002/api/v1/orders \
  -H 'Authorization: Bearer <customer-token>' \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: ORD-002' \
  -d '{
    "merchantId": 101,
    "fulfillmentType": "PICKUP",
    "currency": "PYG",
    "items": [
      { "productId": 1001, "quantity": 1 }
    ]
  }'
```

`address` es obligatorio para `DELIVERY` y opcional para `PICKUP`.

### Mensajería operativa Driver → Cliente

El Driver asignado puede enviar un mensaje durante los estados `ASSIGNED` o `PICKED_UP`:

```
curl -X POST http://localhost:3002/api/v1/orders/123/messages \
  -H 'Authorization: Bearer <courier-token>' \
  -H 'Content-Type: application/json' \
  -d '{"type":"TRAFFIC_DELAY"}'
```

Para texto libre se utiliza `OTHER` con un máximo de 300 caracteres:

```
{"type":"OTHER","text":"Estoy en la entrada lateral."}
```

El cliente propietario puede consultar el historial de forma cronológica. La respuesta admite
paginación con `limit` (1–100) y `cursor`:

```
curl 'http://localhost:3002/api/v1/orders/123/messages?limit=20&cursor=45' \
  -H 'Authorization: Bearer <customer-token>'
```

El campo `cursor` de la respuesta es `null` en la última página. Otros clientes, Drivers,
comercios y administradores no pueden leer este historial, y el cliente no puede responder.

### Cotizar un pedido libre

Devuelve el mismo costo de envío que se guardará al crear el pedido libre:

```
curl -X POST http://localhost:3002/api/v1/orders/custom/quote \
  -H 'Authorization: Bearer <customer-token>' \
  -H 'Content-Type: application/json' \
  -d '{
    "origin": { "latitude": -25.2867, "longitude": -57.647 },
    "destination": { "latitude": -25.31, "longitude": -57.58 }
  }'
# { "distanceKm": 7.2, "estimatedDeliveryCost": 23042, "currency": "PYG" }
```

### Crear pedido libre

Los pedidos libres no requieren un comercio integrado ni productos de catálogo. El backend calcula
una estimación de delivery usando las coordenadas y deja el precio final pendiente:

```
curl -X POST http://localhost:3002/api/v1/orders/custom \
  -H 'Authorization: Bearer <customer-token>' \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: CUSTOM-001' \
  -d '{
    "origin": {
      "label": "Negocio X",
      "address": "Av. España 123",
      "latitude": -25.2822,
      "longitude": -57.6351
    },
    "productDescription": "Una estufa; consultar antes si cambia la marca",
    "destination": {
      "address": "Tte. Fariña 456",
      "latitude": -25.29,
      "longitude": -57.62
    },
    "notes": "Si no hay en color negro, consultar",
    "contactPhone": "+595981123456",
    "currency": "PYG"
  }'
```

Al crear un pedido libre, el backend responde primero con el pedido en `PLACED`, lo mueve a
`CONFIRMED` después de 1 segundo y, 2 segundos más tarde, ofrece el pedido al repartidor operativo
con menos pedidos en curso (`ASSIGNED` o `PICKED_UP`). El pedido queda en `CONFIRMED` y sin
`courierId` hasta que alguien acepte. Si no hay repartidores operativos, la creación igualmente se
completa y el worker vuelve a consultar periódicamente.
El repartidor asignado o un administrador confirma además el precio final antes de retirar el
producto:

```
curl -X PATCH http://localhost:3002/api/v1/orders/<orderId>/price \
  -H 'Authorization: Bearer <courier-token>' \
  -H 'Content-Type: application/json' \
  -d '{ "total": 350000, "expectedVersion": 2 }'
```

Los pedidos de catálogo a domicilio (`DELIVERY`) siguen la misma secuencia. La selección usa primero
los repartidores favoritos del comercio; si no tiene favoritos, usa todos los repartidores
operativos. Cada oferta vence según `COURIER_OFFER_TIMEOUT_MS`; un rechazo avanza inmediatamente y
un vencimiento avanza desde el worker. Al agotar el pool comienza una nueva ronda.
Para evitar crecimiento indefinido en pedidos nunca aceptados, se conservan en la tabla de ofertas
la ronda actual y la anterior; los eventos de cierre permanecen en el outbox para auditoría.

### Ofertas del repartidor

```
curl http://localhost:3002/api/v1/courier-offers/current \
  -H 'Authorization: Bearer <courier-token>'

curl -X POST http://localhost:3002/api/v1/courier-offers/<offerId>/accept \
  -H 'Authorization: Bearer <courier-token>'

curl -X POST http://localhost:3002/api/v1/courier-offers/<offerId>/reject \
  -H 'Authorization: Bearer <courier-token>'
```

`GET /courier-offers/current` devuelve `serverNow` y la oferta no vencida, o `data: null`. La
aceptación bloquea el pedido y valida en una sola transacción que la oferta siga pendiente, no haya
vencido y el pedido continúe sin asignación. Las respuestas tardías devuelven `409` con códigos como
`OFFER_EXPIRED`, `OFFER_NOT_PENDING` u `ORDER_ALREADY_ASSIGNED`.

Los pedidos para retirar en el local (`PICKUP`) se crean en `PLACED`, sin repartidor, y deben ser
confirmados por el comercio:

```
curl -X PATCH http://localhost:3002/api/v1/orders/<orderId>/status \
  -H 'Authorization: Bearer <merchant-token>' \
  -H 'Content-Type: application/json' \
  -d '{ "toStatus": "CONFIRMED", "expectedVersion": 0 }'
```

Los pedidos `PICKUP` no admiten asignación automática ni manual. El comercio los completa con la
transición `CONFIRMED` → `DELIVERED`.

### Asignar repartidor manualmente (recuperación)

El endpoint se mantiene para recuperar pedidos `DELIVERY` que estén en `CONFIRMED` y sin
repartidor. La asignación manual cancela atómicamente cualquier oferta pendiente y puede elegir
cualquier repartidor universal, sea o no favorito del comercio:

```
curl -X POST http://localhost:3002/api/v1/orders/<orderId>/assign \
  -H 'Authorization: Bearer <merchant-token>' \
  -H 'Content-Type: application/json' \
  -d '{ "courierId": 42, "expectedVersion": 1 }'
```

### Listado filtrado por rol

```
curl 'http://localhost:3002/api/v1/orders?status=PLACED,CONFIRMED' \
  -H 'Authorization: Bearer <merchant-token>'
```

### Ubicación actual del repartidor

El repartidor asignado puede actualizar la ubicación mientras el pedido está en `ASSIGNED` o
`PICKED_UP`:

```
curl -X PUT http://localhost:3002/api/v1/orders/<orderId>/courier-location \
  -H 'Authorization: Bearer <courier-token>' \
  -H 'Content-Type: application/json' \
  -d '{
    "latitude": -25.28646,
    "longitude": -57.647,
    "accuracyMeters": 8.4,
    "heading": 145.2,
    "speedMetersPerSecond": 6.1,
    "capturedAt": "2026-07-11T15:30:00.000Z"
  }'
```

El cliente, comercio o repartidor asociado puede recuperar la última muestra:

```
curl http://localhost:3002/api/v1/orders/<orderId>/courier-location \
  -H 'Authorization: Bearer <token>'
```

La ubicación se guarda únicamente en Redis bajo `orders-svc:tracking:order:<orderId>`, expira
automáticamente y se elimina al entregar, cancelar o borrar el pedido. Una muestra fuera de orden
no reemplaza una más reciente. Cuando no existe una ubicación vigente, `GET` responde
`{ "data": null }`.

### WebSockets

- Salas por pedido: `room:order:{orderId}`
- Salas por usuario: `room:user:{userId}`
- Eventos emitidos: `orders.updated`, `order.created`, `order.offer.created`, `order.offer.closed`,
  `order.assigned`, `order.updated`, `courier.location.updated`
- Requiere token Bearer válido en el handshake (`auth.token`, header `Authorization` o `?token=`).
- El usuario se une automáticamente a su `room:user:{userId}`.
- `orders.join` valida permisos y ownership del pedido antes de unir a la sala.

```
const socket = io('http://localhost:3002', {
  path: '/ws',
  auth: { token: 'Bearer <jwt>' }
});

socket.emit('orders.join', { orderId: '<orderId>' }, result => {
  if (!result.ok) console.error(result.error);
});

socket.on('orders.updated', payload => console.log(payload));
socket.on('courier.location.updated', location => console.log(location));
```

## Tests

Las pruebas requieren una base PostgreSQL dedicada (`DATABASE_URL`).

```
pnpm --filter @apipedidos/orders-svc migrate
pnpm --filter @apipedidos/orders-svc test
```

Incluyen:

1. Creación idempotente con `Idempotency-Key`.
2. Detección de conflictos de versión en transiciones.
3. Ofertas balanceadas, aceptación, rechazo, expiración, repetición de rondas y exclusión de `PICKUP`.
4. Tracking efímero en Redis, autorización, orden de muestras y limpieza al finalizar.

## Outbox & Notificaciones

El worker de outbox lee eventos pendientes y publica en el stream `orders.events` de Redis:

```
XREAD STREAMS orders.events 0
```

Los consumidores (notify-svc) procesan también `orders.order.offer_created` para avisar únicamente
al usuario asociado al perfil del repartidor seleccionado.

Los mensajes operativos generan `orders.order.operational_message_created`. `notify-svc` los
convierte en una notificación push y en el evento WebSocket `notifications.push` dirigido al
cliente del pedido.
