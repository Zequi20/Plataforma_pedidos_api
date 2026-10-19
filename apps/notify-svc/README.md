# Notify Service

Servicio responsable de enviar notificaciones push y entregar eventos en tiempo real para ApiPedidos.

## Funcionalidades

- Registro/desregistro de dispositivos con tokens FCM.
- Consumo de eventos `orders.events` y `auth.events` desde Redis Streams.
- Cola BullMQ `push-send` con reintentos exponenciales (hasta 5) y logging en `NotificationLog`.
- Deduplicación por evento/usuario para evitar envíos duplicados.
- Envío push vía Firebase Cloud Messaging y bridge WebSocket (Socket.IO) para clientes web.
- Registro de valoraciones generales de la app para clientes y repartidores.

## Variables de entorno clave

- `AUTH_SVC_INTROSPECT_URL`, `AUTH_SVC_TIMEOUT_MS`, `AUTH_SVC_API_KEY`
- `PUSH_PROVIDER` (`noop` por defecto o `firebase`)
- `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY` (requeridas solo si `PUSH_PROVIDER=firebase`)
- `ORDERS_STREAM`, `AUTH_STREAM`, `PUSH_QUEUE_NAME`
- `SOCKET_PATH`, `SOCKET_CORS_ORIGIN`
- `EMAIL_PROVIDER` (`noop` por defecto, `smtp`, `resend` o `brevo`) y `EMAIL_FROM`
  (`"El Ponce <no-reply@dominio>"`). Con `smtp`, `resend` o `brevo` se envía por email el código de
  recuperación de contraseña.
  - `smtp` requiere `SMTP_URL` (`smtps://usuario:clave@host:465`). Sirve cualquier proveedor SMTP
    (Resend, Brevo, SendGrid, Gmail), pero Railway bloquea SMTP saliente en los planes Free, Trial y
    Hobby.
  - `resend` requiere `RESEND_API_KEY` y envía por la API HTTPS de Resend, por lo que funciona en
    cualquier plan. `EMAIL_FROM` debe usar un dominio verificado en Resend.
  - `brevo` requiere `BREVO_API_KEY` y también envía por HTTPS. No exige dominio: alcanza con
    verificar en Brevo la dirección de `EMAIL_FROM` (por ejemplo un Gmail), aunque mientras el
    dominio no esté autenticado Brevo reemplaza el remitente por una dirección `@brevosend.com`.

## Configuración de Firebase

1. Crea o selecciona el proyecto en Firebase y habilita Firebase Cloud Messaging API (HTTP v1).
2. Genera una cuenta de servicio desde **Configuración del proyecto > Cuentas de servicio**.
3. Configura las propiedades del JSON de la cuenta de servicio como secretos:

```env
PUSH_PROVIDER=firebase
FCM_PROJECT_ID=<project_id>
FCM_CLIENT_EMAIL=<client_email>
FCM_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
```

`FCM_PRIVATE_KEY` admite tanto saltos de línea reales como `\n` escapados. No guardes el JSON
ni la clave privada en el repositorio.

En Render, `render.yaml` configura el identificador público del proyecto y deja
`FCM_CLIENT_EMAIL` y `FCM_PRIVATE_KEY` con `sync: false`. Render solicitará estos dos secretos al
crear el Blueprint; para un servicio existente deben cargarse en **Environment** y luego
desplegarse nuevamente.

Los clientes deben registrar el token al iniciar sesión y cada vez que FCM lo renueve mediante
`POST /api/v1/devices/register`. Al cerrar sesión deben llamar a
`DELETE /api/v1/devices/{token}`.

El proveedor divide automáticamente envíos de más de 500 dispositivos. Solo elimina tokens que
FCM identifica como inválidos o no registrados; los fallos transitorios se reintentan mediante
BullMQ.

Aplicaciones Android registradas en `app-pedidos-16d48`:

- Pedidos: `com.app.pepdidos`
- Repartidor: `com.y4pido.repartidor`

Configura `.env` a partir de `.env.example` y ejecuta:

```
pnpm --filter @apipedidos/notify-svc prisma:generate
pnpm --filter @apipedidos/notify-svc migrate
pnpm --filter @apipedidos/notify-svc db:seed
```

## Endpoints

| Método   | Ruta                       | Descripción                                                    |
| -------- | -------------------------- | -------------------------------------------------------------- |
| `POST`   | `/api/v1/devices/register` | Registrar/actualizar token FCM (usuario autenticado)           |
| `DELETE` | `/api/v1/devices/{token}`  | Eliminar token                                                 |
| `POST`   | `/api/v1/notify/test`      | Encolar notificación de prueba (requiere `notifications:send`) |
| `POST`   | `/api/v1/feedback`         | Registrar valoración general de Cliente o Driver               |

Swagger disponible en `/docs`.

## Streams procesados

- `orders.order.created`: avisa a comercio y cliente.
- `orders.order.offer_created`: avisa al repartidor elegido e incluye `offerId` y `expiresAt`.
- `orders.order.assigned`: avisa a repartidor y cliente.
- `orders.order.status_changed`: avisa a todos los participantes.
- `orders.order.estimated_delivery_updated`: avisa al cliente e incluye el pedido y ambas estimaciones.
- `orders.order.operational_message_created`: envía al cliente el texto operativo del repartidor y el identificador del pedido.
- `auth.user.password_reset_requested`: envía por email el código de 6 dígitos (si `EMAIL_PROVIDER` es `smtp`, `resend` o `brevo`) y avisa por push.
- `auth.user.deleted`: borra los tokens FCM del usuario eliminado.

## WebSocket bridge

El bridge Socket.IO usa `SOCKET_PATH` (por defecto `/ws`). Cada conexión debe
enviar un Bearer token válido en `auth.token`, `Authorization` o `query.token`.
El servicio consulta Auth durante el handshake y crea únicamente la sala privada
del usuario autenticado; no es posible unirse a la sala de otro usuario.

El cliente puede confirmar su sala (el servidor ya la crea automáticamente) con:

```
socket.emit('notifications.join', { userId: 7 }, console.log);
```

El evento `notifications.push` contiene `template`, `source`, `title`, `body` y
`data`. Para `orders.order.operational_message_created`, `data` incluye
`orderId`, `messageId`, `messageType` y `createdAt`. El worker emite el evento
después de persistir y encolar FCM, manteniendo el flujo:
`Driver → orders-svc → outbox → notify-svc → Socket/FCM → Cliente`.

## Tests

```
pnpm --filter @apipedidos/notify-svc test
```

Incluyen:

1. Registro, eliminación y aislamiento de dispositivos por usuario.
2. Clasificación de errores FCM y envíos multicast en lotes.
3. Consumo de eventos de asignación y cambio de estimación con deduplicación y encolado de push.

> Requieren PostgreSQL y Redis (mock) según `tests/setup-env.ts`.
