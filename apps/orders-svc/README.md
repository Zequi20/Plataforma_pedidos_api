# Orders Service

Servicio responsable de la gestión completa del ciclo de vida de pedidos en ApiPedidos.

## Capacidades principales

- Creación idempotente de pedidos (`POST /orders`) por clientes.
- Transiciones de estado con bloqueo optimista y validaciones de máquina de estados.
- Asignación de pedidos a repartidores con `pg_advisory_xact_lock` para evitar carreras.
- Historial de cambios y publicación de eventos en Outbox + Redis Stream `orders.events`.
- Consultas filtradas por rol (cliente, comercio, repartidor, administrador).
- WebSockets (Socket.IO) para rooms por `orderId` o `userId`.

## Variables de entorno

Copiar `.env.example` a `.env` y ajustar:

```
cp .env.example .env
```

| Variable | Descripción |
| --- | --- |
| `DATABASE_URL` | Cadena de conexión PostgreSQL (requerido). |
| `REDIS_URL` | Instancia Redis para rate limiting e idempotencia. |
| `AUTH_SVC_INTROSPECT_URL` | Endpoint del auth-svc `/api/v1/introspect`. |
| `AUTH_SVC_API_KEY` | (Opcional) API key para introspección entre servicios. |
| `OUTBOX_DISPATCH_INTERVAL_MS` | Intervalo del dispatcher de outbox. |
| `SOCKET_PATH` / `SOCKET_CORS_ORIGIN` | Configuración de Socket.IO. |

## Migraciones y seed

```
pnpm --filter @apipedidos/orders-svc prisma:generate
pnpm --filter @apipedidos/orders-svc migrate
pnpm --filter @apipedidos/orders-svc db:seed
```

La semilla genera un pedido demo (`customer-demo` -> `merchant-demo`).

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
    "merchantId": "merchant-demo",
    "address": "742 Evergreen Terrace",
    "currency": "USD",
    "items": [
      { "sku": "SKU-01", "name": "Burger", "quantity": 2, "unitPrice": 7.50 }
    ],
    "notes": "Entregar en portería"
  }'
```

### Confirmar pedido (comercio)

```
curl -X PATCH http://localhost:3002/api/v1/orders/<orderId>/status \
  -H 'Authorization: Bearer <merchant-token>' \
  -H 'Content-Type: application/json' \
  -d '{ "toStatus": "CONFIRMED", "expectedVersion": 0 }'
```

### Asignar repartidor (comercio/admin)

```
curl -X POST http://localhost:3002/api/v1/orders/<orderId>/assign \
  -H 'Authorization: Bearer <merchant-token>' \
  -H 'Content-Type: application/json' \
  -d '{ "courierId": "courier-uuid", "expectedVersion": 1 }'
```

### Listado filtrado por rol

```
curl 'http://localhost:3002/api/v1/orders?status=PLACED,CONFIRMED' \
  -H 'Authorization: Bearer <merchant-token>'
```

### WebSockets

- Salas por pedido: `room:order:{orderId}`
- Salas por usuario: `room:user:{userId}`
- Eventos emitidos: `orders.updated`, `order.created`, `order.assigned`, `order.updated`

```
const socket = io('http://localhost:3002', { path: '/ws' });
socket.emit('orders.join', { orderId: '<orderId>' });
socket.on('orders.updated', payload => console.log(payload));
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
3. Competencia en asignaciones concurrentes (solo una tiene éxito).

## Outbox & Notificaciones

El worker de outbox lee eventos pendientes y publica en el stream `orders.events` de Redis:

```
XREAD STREAMS orders.events 0
```

Los consumidores (notify-svc) pueden procesar `order.created`, `order.assigned` y `order.status_changed` para notificaciones en tiempo real.
