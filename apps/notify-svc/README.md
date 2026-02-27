# Notify Service

Servicio responsable de enviar notificaciones push y entregar eventos en tiempo real para ApiPedidos.

## Funcionalidades

- Registro/desregistro de dispositivos con tokens FCM.
- Consumo de eventos `orders.events` y `auth.events` desde Redis Streams.
- Cola BullMQ `push-send` con reintentos exponenciales (hasta 5) y logging en `NotificationLog`.
- Deduplicación por evento/usuario para evitar envíos duplicados.
- Envío push vía Firebase Cloud Messaging y bridge WebSocket (Socket.IO) para clientes web.

## Variables de entorno clave

- `AUTH_SVC_INTROSPECT_URL`, `AUTH_SVC_TIMEOUT_MS`, `AUTH_SVC_API_KEY`
- `PUSH_PROVIDER` (`noop` por defecto o `firebase`)
- `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY` (requeridas solo si `PUSH_PROVIDER=firebase`)
- `ORDERS_STREAM`, `AUTH_STREAM`, `PUSH_QUEUE_NAME`
- `SOCKET_PATH`, `SOCKET_CORS_ORIGIN`

Configura `.env` a partir de `.env.example` y ejecuta:

```
pnpm --filter @apipedidos/notify-svc prisma:generate
pnpm --filter @apipedidos/notify-svc migrate
pnpm --filter @apipedidos/notify-svc db:seed
```

## Endpoints

| Método | Ruta | Descripción |
| --- | --- | --- |
| `POST` | `/api/v1/devices/register` | Registrar/actualizar token FCM (usuario autenticado) |
| `DELETE` | `/api/v1/devices/{token}` | Eliminar token |
| `POST` | `/api/v1/notify/test` | Encolar notificación de prueba (requiere `notifications:send`) |

Swagger disponible en `/docs`.

## Streams procesados

- `orders.order.created`: avisa a comercio y cliente.
- `orders.order.assigned`: avisa a repartidor y cliente.
- `orders.order.status_changed`: avisa a todos los participantes.
- `auth.user.password_reset_requested`: notifica al usuario.

## WebSocket bridge

Los clientes web se suscriben con:

```
socket.emit('notifications.join', { userId: 7 });
```

Eventos emitidos: `notifications.push` con `template`, `title`, `body`, `data`.

## Tests

```
pnpm --filter @apipedidos/notify-svc test
```

Incluyen:

1. Registro y eliminación de dispositivos.
2. Consumo de evento `orders.order.assigned` con deduplicación y encolado de push.

> Requieren PostgreSQL y Redis (mock) según `tests/setup-env.ts`.
