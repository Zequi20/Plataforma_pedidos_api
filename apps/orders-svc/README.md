# Orders Service

Servicio responsable de la gestión completa del ciclo de vida de pedidos en ApiPedidos.

## Capacidades principales

- Creación idempotente de pedidos (`POST /orders`) por clientes.
- Validación de catálogo al crear pedidos (existencia, disponibilidad, moneda y merchant).
- Transiciones de estado con bloqueo optimista y validaciones de máquina de estados.
- Asignación automática de pedidos `DELIVERY` —de catálogo o libres— desde el pool universal de
  repartidores operativos: cuenta activa con rol `COURIER`, disponibilidad habilitada y presencia
  WebSocket vigente. Para pedidos de comercio se priorizan sus favoritos y se balancea por
  menor carga dentro de ese grupo, con `pg_advisory_xact_lock` para evitar carreras.
- Transición automática `PLACED → CONFIRMED → ASSIGNED` mediante jobs persistentes en PostgreSQL,
  con reintentos exponenciales, recuperación de locks abandonados y reconciliación periódica.
- Pedidos `PICKUP` sin asignación de repartidor y con flujo de retiro en el local.
- Historial de cambios y publicación de eventos en Outbox + Redis Stream `orders.events`.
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
| `AUTO_ASSIGNMENT_CONFIRMATION_DELAY_MS`  | Espera entre `PLACED` y `CONFIRMED` (default: 1000 ms).                |
| `AUTO_ASSIGNMENT_DELAY_MS`               | Espera entre `CONFIRMED` y `ASSIGNED` (default: 2000 ms).              |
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
    "currency": "PYG",
    "items": [
      { "productId": 1001, "quantity": 2 }
    ],
    "notes": "Entregar en portería"
  }'
```

`productId` y `quantity` son obligatorios; `productId` referencia un ítem de catálogo (`PRODUCT` o `SERVICE`). `sku`, `name` y `unitPrice` se validan contra el catálogo y se sobrescriben con los datos oficiales.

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
`CONFIRMED` después de 1 segundo y, 2 segundos más tarde, lo asigna automáticamente al repartidor
operativo con menos pedidos en curso (`ASSIGNED` o `PICKED_UP`). Si hay empate entre los repartidores
con menor carga, elige uno aleatoriamente. La creación es rechazada con `409` si no existe ningún
repartidor operativo.
El repartidor asignado o un administrador confirma además el precio final antes de retirar el
producto:

```
curl -X PATCH http://localhost:3002/api/v1/orders/<orderId>/price \
  -H 'Authorization: Bearer <courier-token>' \
  -H 'Content-Type: application/json' \
  -d '{ "total": 350000, "expectedVersion": 2 }'
```

Los pedidos de catálogo a domicilio (`DELIVERY`) siguen la misma secuencia `PLACED` → `CONFIRMED`
→ `ASSIGNED`, con esperas de 1 y 2 segundos respectivamente. Al quedar `ASSIGNED` alcanzan la
versión `2`. La selección usa primero los repartidores favoritos del comercio; si no tiene
favoritos, usa todos los repartidores operativos. Dentro del grupo elegido se conserva el balanceo
por menor cantidad de pedidos activos. Si no existe ningún repartidor operativo, la creación es
rechazada con `409`. Mientras
sigan en `PLACED`, `CONFIRMED` o `ASSIGNED`, se pueden agregar ítems; después de `PICKED_UP` ya no
se pueden modificar.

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

El endpoint se mantiene para recuperar pedidos `DELIVERY` existentes que estén en `CONFIRMED` y
sin repartidor. En pedidos nuevos a domicilio, este estado solo dura los 2 segundos previos a la
asignación automática. La asignación manual puede elegir cualquier repartidor universal, sea o no
favorito del comercio:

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
- Eventos emitidos: `orders.updated`, `order.created`, `order.assigned`, `order.updated`,
  `courier.location.updated`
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
3. Autoasignación balanceada de pedidos `DELIVERY` y rechazo de asignación para `PICKUP`.
4. Tracking efímero en Redis, autorización, orden de muestras y limpieza al finalizar.

## Outbox & Notificaciones

El worker de outbox lee eventos pendientes y publica en el stream `orders.events` de Redis:

```
XREAD STREAMS orders.events 0
```

Los consumidores (notify-svc) pueden procesar `order.created`, `order.assigned` y `order.status_changed` para notificaciones en tiempo real.
