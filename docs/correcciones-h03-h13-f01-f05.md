# H03–H13 y F01–F05: contratos de pedidos

Implementación en `Y4pido-api` sobre `cb2aa5fe6c3858076b0c2b53b535d07230a4274c`, con H01/H02 del mismo checkout (sin confirmar en Git) conservados. Fuentes: auditoría `y4pido_repartidor/docs/auditoria-flujo-pedidos-2026-10-19.md`, sus reproducciones, `tareas-pedidos-por-repositorio.md` y [correcciones-h01-h02.md](correcciones-h01-h02.md).

**Decisiones de negocio del 20/10/2026:** Y4pido opera **solo en PYG**, y la remuneración del repartidor **no se tiene en cuenta por ahora**. Las secciones 7, 8 y 12 reflejan ambas.

Este documento es el contrato que deben consumir `y4pido_app` y `y4pido_repartidor`. Los cambios son **aditivos** salvo donde se indica; una app sin adaptar sigue funcionando, con las excepciones de la sección 13.

## Resumen por servicio

| Servicio          | Cambios                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Decisión de negocio que falta |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `packages/shared` | Contrato canónico de modalidades (`DELIVERY`, `PICKUP`, `BOTH`) con alias y detección de valores inválidos. Política de moneda `OPERATING_CURRENCY = PYG`. Evento `orders.order.payment_updated`.                                                                                                                                                                                                                                                        | —                             |
| `products-svc`    | Normaliza `metadata.serviceMode` al crear, actualizar e importar; rechaza valores desconocidos. Solo admite PYG al crear, actualizar e importar. Expone `fulfillment` resuelto en cada producto, también para datos históricos.                                                                                                                                                                                                                          | —                             |
| `orders-svc`      | Cotización autoritativa e importes aceptados (H04), comercio abierto en delivery y pickup (H06), precios históricos al ampliar (H07), modalidades para todo ítem (H05), estado de pago y bloqueo por efectivo insuficiente (H08–H10), listas con cursor estable y `scope=active` (H11), solo PYG en cotización, creación y ampliación (H12), cifras diarias del repartidor (H13). Carreras de versión responden 409 en vez de 500. Migración de índices. | D3–D10 (sección 12).          |
| `notify-svc`      | Avisos: precio libre que supera el efectivo, ampliación hecha por el comercio y cambio de pago para el repartidor asignado.                                                                                                                                                                                                                                                                                                                              | —                             |
| `auth-svc`        | Sin cambios. Se usa su `/internal/lookup` (`isOpen`, `deliveryCost`, `autoConfirmOrders`).                                                                                                                                                                                                                                                                                                                                                               | —                             |

No existe una aplicación de comercio entre los tres repositorios. Las acciones comerciales (confirmar, cancelar, ampliar, marcar retirado) siguen disponibles por API; su UI queda como dependencia externa.

---

## 1. Compromiso de compra (H04, H06, H12)

### Cotizar

`POST /api/v1/orders/quote` (permiso `orders:create`, sin idempotencia, no persiste nada):

```json
{
  "merchantId": 104,
  "fulfillmentType": "DELIVERY",
  "items": [{ "productId": 1009, "quantity": 1 }]
}
```

```json
{
  "merchantId": 104,
  "fulfillmentType": "DELIVERY",
  "currency": "PYG",
  "lines": [
    {
      "productId": 1009,
      "sku": "…",
      "name": "…",
      "type": "PRODUCT",
      "fulfillmentMode": "BOTH",
      "quantity": 1,
      "unitPrice": 20000,
      "lineTotal": "20000"
    }
  ],
  "subtotal": "20000",
  "deliveryFee": "10000",
  "total": "30000",
  "stockReservation": "NONE",
  "quotedAt": "2026-10-19T23:00:00.000Z"
}
```

La cotización y la creación aplican las mismas reglas, en este orden:

1. **Comercio** (`auth-svc /internal/lookup`), en delivery **y** pickup. Ausente → 409 `MERCHANT_NOT_FOUND`; `isOpen !== true` → 409 `MERCHANT_CLOSED`. Un lookup fallido devuelve 502/503: nunca se interpreta como abierto.
2. **Ítems**: existen, están `AVAILABLE`, pertenecen al comercio, una sola moneda. Los precios salen del catálogo.
3. **Modalidad** común a todos los ítems (sección 3).
4. **Tarifa**: delivery usa `merchant.deliveryCost`; pickup, 0. Si `deliveryCost` no llega, 503 `DELIVERY_FEE_UNAVAILABLE` (antes se asumía 0).
5. **Moneda**: solo PYG, en delivery y pickup. Un ítem o una moneda pedida distinta → 409 `CURRENCY_NOT_SUPPORTED` (sección 7).

### Crear con importes aceptados

`POST /api/v1/orders` acepta `acceptedAmounts` y el `unitPrice` visto por ítem:

```json
{
  "merchantId": 104,
  "fulfillmentType": "DELIVERY",
  "address": "…",
  "items": [{ "productId": 1009, "quantity": 1, "unitPrice": 20000 }],
  "acceptedAmounts": { "subtotal": 20000, "deliveryFee": 10000, "total": 30000, "currency": "PYG" }
}
```

- Cada importe presente se compara con la cotización vigente en el momento de crear. Si cualquiera difiere, **no se crea nada** y responde 409 `ORDER_AMOUNTS_CHANGED` con `changes` y `quote`. El servidor nunca toma precios del cliente.
- El pedido se guarda con exactamente los importes comparados: lo persistido coincide con lo aceptado.
- `deliveryFee` de primer nivel sigue aceptado como alias de `acceptedAmounts.deliveryFee`. El 409 conserva `deliveryFee` (número) para versiones anteriores de la app.
- Un 409 libera la reserva idempotente: se puede reenviar con la misma `Idempotency-Key` y el cuerpo actualizado.

```json
{
  "type": "urn:y4pido:problem:order-amounts-changed",
  "title": "Order amounts changed",
  "status": 409,
  "code": "ORDER_AMOUNTS_CHANGED",
  "changes": [
    { "field": "deliveryFee", "accepted": "7000", "current": "10000" },
    { "field": "total", "accepted": "27000", "current": "30000" }
  ],
  "quote": {
    "subtotal": "20000",
    "deliveryFee": "10000",
    "total": "30000",
    "currency": "PYG",
    "…": "…"
  },
  "deliveryFee": 10000
}
```

**Activación obligatoria.** Con `ORDERS_REQUIRE_ACCEPTED_AMOUNTS=true`, crear o ampliar sin `acceptedAmounts.total` responde 428 `ACCEPTED_AMOUNTS_REQUIRED` con la cotización (`quote`) o la vista previa (`preview`). Por defecto está en `false` para no romper la app publicada, que hoy no envía importes. Mientras siga en `false`, un cliente que omite `acceptedAmounts` recibe el importe vigente sin comparación (decisión D8).

**Qué hace la app (H04/H06):** cotizar al abrir el resumen y al confirmar; mostrar los importes de `quote`; ante 409 `ORDER_AMOUNTS_CHANGED`, `MERCHANT_CLOSED` o `CART_PRODUCTS_UNAVAILABLE`, conservar el carrito y pedir una nueva aceptación.

## 2. Recuperación de una creación (H03)

No hizo falta cambiar la API: el contrato H02 cubre la recuperación.

- Mismo usuario, operación (`POST /orders` o `/orders/custom`), clave y cuerpo durante **24 horas** → la respuesta 201 original, con `x-idempotent-replay: true`. El pedido, su outbox y la respuesta se confirman en la misma transacción; el replay funciona aunque se pierda Redis.
- Mismo usuario y clave con otro cuerpo → 409.
- Un intento todavía en curso → 409 (reserva pendiente). Reintentar con la misma clave y cuerpo tras una espera.
- Un 5xx deja la reserva pendiente (resultado incierto). Un 4xx la libera.

**Conciliar un resultado incierto:** reintentar con la **misma** clave y cuerpo. Si sigue en 409 pendiente o pasaron las 24 horas, consultar `GET /orders?scope=active` (sección 6) y buscar el pedido antes de generar una clave nueva. La conservación de clave, cuerpo y cuenta del intento corresponde a `y4pido_app`.

Pruebas: `H03 · lost response on creation` (PostgreSQL + Redis reales) y la suite H02.

## 3. Modalidades del catálogo (H05)

Contrato en `packages/shared/src/catalog/fulfillment-modes.ts`, aplicado igual a `PRODUCT` y `SERVICE`, al crear y al ampliar.

| Valor guardado en `metadata.serviceMode` (o `service_mode`)  | Modalidades                                         |
| ------------------------------------------------------------ | --------------------------------------------------- |
| ausente o `null`                                             | `DELIVERY` y `PICKUP` (sin restricción, como antes) |
| `DELIVERY`, `delivery`                                       | solo `DELIVERY`                                     |
| `PICKUP`, `pickup`, `local`, `LOCAL`                         | solo `PICKUP`                                       |
| `BOTH`, `both`                                               | ambas                                               |
| cualquier otro valor explícito (`""`, `domicilio`, números…) | **ninguna**                                         |

Se ignoran mayúsculas, espacios exteriores y `-`/espacio frente a `_`.

- **products-svc** guarda la forma canónica en `POST/PATCH /products` y en la importación Excel. Un valor desconocido responde 400 (fila con error en la importación).
- Cada producto devuelve `fulfillment: { mode, source, fulfillmentTypes }`. `source` es `DEFAULT`, `EXPLICIT` o `INVALID`. `metadata` conserva el valor guardado: los registros históricos con `local` no se reescriben, se interpretan.
- **orders-svc**: un ítem `INVALID` → 409 `PRODUCT_FULFILLMENT_MODE_INVALID`; sin modalidad común → 409 `FULFILLMENT_TYPES_INCOMPATIBLE`; la elegida no está permitida → 409 `FULFILLMENT_TYPE_NOT_ALLOWED` con `allowedFulfillmentTypes`. El título sigue siendo `Incompatible fulfillment`.
- Al ampliar se valida que los ítems nuevos admitan la modalidad ya fijada del pedido. Las líneas existentes conservan su snapshot.

**Transición:** la app actual interpreta `PICKUP` como "ambas" y entiende `local`. Hasta que adopte `fulfillment.fulfillmentTypes`, puede ofrecer delivery para un producto `PICKUP`; la API lo rechaza al cotizar o crear, sin crear pedido.

## 4. Líneas al ampliar (H07)

`PATCH /orders/{id}/items` (PLACED o CONFIRMED):

- Las unidades nuevas se cotizan con el catálogo actual. Las existentes **conservan su precio**. Si el snapshot es idéntico (producto, precio, nombre, SKU, tipo, modalidad y atributos), se suman a esa línea; si no, se crea una línea nueva.
- `total = total anterior + líneas añadidas`. El envío pactado no cambia.
- Opcional: `acceptedAmounts: { total, currency }` → 409 `ORDER_AMOUNTS_CHANGED` con `preview` si difiere (428 con la activación obligatoria).
- `expectedVersion` sigue siendo obligatorio. Dos ampliaciones concurrentes con la misma versión: una 200 y otra 409.

Forma de línea (`OrderLine`) en respuestas, listas, snapshot de tiempo real y eventos:

```json
{
  "lineId": 2,
  "productId": 1011,
  "sku": "…",
  "name": "…",
  "quantity": 1,
  "unitPrice": 8000,
  "lineTotal": "8000",
  "type": "PRODUCT",
  "fulfillmentMode": "BOTH",
  "serviceAttributes": null
}
```

Líneas anteriores a este contrato: `lineId` = posición (1, 2, …), `type`, `fulfillmentMode` y `serviceAttributes` en `null`. **El repartidor no debe agrupar por `productId`**: dos líneas pueden compartir producto con precios distintos.

Ejemplo verificado: 2 × G. 5.000 + envío G. 7.000; se agrega 1 a G. 8.000 → líneas `[2 × 5.000, 1 × 8.000]`, total **G. 25.000** (antes G. 31.000).

## 5. Pago (H08, H09, H10)

`paymentStatus` se deriva de `paymentMethod`, `cashAmount` y `total`. Sirve también para pedidos antiguos y **nunca** indica dinero recibido.

| `paymentStatus`            | Significado                                      | Acción                                                 |
| -------------------------- | ------------------------------------------------ | ------------------------------------------------------ |
| `NOT_SPECIFIED`            | Sin método (pedidos antiguos o creados sin pago) | —                                                      |
| `TRANSFER_SELECTED`        | Método elegido; no hay confirmación bancaria     | No mostrar "pagado"                                    |
| `CASH_AMOUNT_NOT_DECLARED` | Efectivo sin monto; vuelto desconocido           | —                                                      |
| `CASH_AWAITING_TOTAL`      | Libre con efectivo, precio aún no confirmado     | —                                                      |
| `CASH_COVERED`             | El efectivo cubre el total; `changeDue` = vuelto | Mostrar vuelto                                         |
| `CASH_AMOUNT_PENDING`      | El total superó el efectivo declarado            | Cliente: actualizar pago. Repartidor/comercio: esperar |

Reglas:

- **Ampliación por el cliente** que deja el efectivo corto → 400 `CASH_AMOUNT_TOO_LOW` (con `total`), salvo que incluya `paymentMethod`/`cashAmount` nuevos que lo cubran.
- **Ampliación por comercio o admin** → se aplica; el efectivo **no** se aumenta y queda `CASH_AMOUNT_PENDING`. El cliente recibe un aviso.
- **Precio libre confirmado** por encima del efectivo → `priceStatus: CONFIRMED` y `CASH_AMOUNT_PENDING`; el cliente recibe el aviso de precio con el pedido de actualizar el efectivo.
- Con `CASH_AMOUNT_PENDING` se bloquea `PICKED_UP` (delivery y libres) y `DELIVERED` en pickup: 409 `PAYMENT_UPDATE_REQUIRED`.
- `PATCH /orders/{id}/payment` (cliente dueño o admin; PLACED, CONFIRMED o ASSIGNED) con `{ expectedVersion, paymentMethod, cashAmount? }`. El efectivo debe cubrir el total si se conoce. Repetir el mismo pago no cambia la versión. Publica `orders.order.payment_updated` y avisa al repartidor asignado.

Campos disponibles en creación, detalle, listas, ofertas y snapshot de tiempo real: `paymentMethod`, `cashAmount`, `changeDue`, `paymentStatus`, `contactPhone`, `addressReference`, `deliveryLocation`. En pedidos libres el teléfono también está en `customRequest.contactPhone`. **H10 (repartidor):** usar `contactPhone` de primer nivel y mostrar `addressReference`; `customer.phone` (con `expand=customer`) es solo un respaldo de perfil.

Los eventos outbox llevan los campos de pago, pero **no** teléfono ni referencia de dirección (minimización de datos en colas y streams de 7 días).

## 6. Listas (H11)

`GET /api/v1/orders`:

- Orden `createdAt DESC, id DESC`. Cursor opaco `nextCursor` y `hasMore`. Ambos valores son inmutables: un pedido nuevo o un cambio de estado no desplaza las páginas pendientes.
- `scope=active` (no `DELIVERED`/`CANCELED`), `history` (terminados) o `all` (por defecto). Se combina con `status` (intersección).
- El ámbito por rol (`customerId`, `merchantId` o `courierId`) se aplica en cada página. El cursor solo codifica posición, no amplía el alcance.
- Compatibilidad: `cursor` (número) sigue en la respuesta y ahora es `null` en la última página. Como parámetro se acepta un id numérico **si pertenece al mismo ámbito**; si no, 400 `INVALID_CURSOR`.

**Qué hacen las apps:** cargar `scope=active` recorriendo `nextCursor` hasta `hasMore: false`, y paginar el historial por separado. Prueba: un activo con 45 pedidos posteriores aparece tras 3 páginas de 20, sin duplicados ni huecos, con inserción y cambio de estado entre páginas.

## 7. Moneda (H12)

Decisión del 20/10/2026: **Y4pido opera solo en guaraníes (PYG)**. La regla vive en `packages/shared/src/money/currency.ts` (`OPERATING_CURRENCY`) y la aplican catálogo y pedidos por igual. No es configurable por entorno.

- **products-svc:** `POST /products`, `PATCH /products/{id}` e importación Excel aceptan solo `PYG` (minúsculas se normalizan). Otra moneda → 400, o error de fila en la importación.
- **orders-svc:** la cotización, la creación de catálogo (delivery **y** pickup), la ampliación y los pedidos libres rechazan cualquier otra moneda con 409 `CURRENCY_NOT_SUPPORTED` (`supportedCurrencies: ["PYG"]`). También se rechaza `currency` pedida distinta de PYG. La cotización libre devuelve `PYG`.
- **Datos históricos:** un producto o pedido guardado antes en otra moneda **no se convierte ni se reetiqueta**. Se sigue listando y leyendo con su moneda, pero no se puede pedir ni ampliar. Las cifras del repartidor los mantienen en su propia fila de `byCurrency`.
- **Apps:** formatear en guaraníes, sin decimales en la UI, y tratar `CURRENCY_NOT_SUPPORTED` como ítem no disponible.

## 8. Cifras del repartidor (H13)

`GET /api/v1/orders/courier/daily-summary?date=YYYY-MM-DD` (el repartidor lee las suyas; admin con `courierId`):

```json
{
  "courierId": 501,
  "date": "2026-10-19",
  "timeZone": "America/Asuncion",
  "from": "2026-10-19T03:00:00.000Z",
  "to": "2026-10-20T03:00:00.000Z",
  "deliveredCount": 49,
  "byCurrency": [
    {
      "currency": "PYG",
      "deliveredCount": 48,
      "orderTotal": "1460000",
      "ordersWithoutTotal": 0,
      "deliveryFeeTotal": "470000",
      "deliveryFeeUnknownCount": 1
    },
    {
      "currency": "USD",
      "deliveredCount": 1,
      "orderTotal": "25",
      "ordersWithoutTotal": 0,
      "deliveryFeeTotal": "5",
      "deliveryFeeUnknownCount": 0
    }
  ],
  "courierEarnings": { "status": "NOT_TRACKED", "amount": null }
}
```

- Se cuentan **todas** las entregas con transición `DELIVERED` dentro del día civil, sin depender de la página. La fecha efectiva es la del historial (`OrderStatusHistory.changedAt`). Los pedidos antiguos sin esa entrada no se cuentan.
- El día se calcula con `BUSINESS_TIME_ZONE` (por defecto `America/Asuncion`) usando la base de zonas horarias, sin offset fijo. Verificado con el cambio de horario de 2023 y con 23:59/00:00 local.
- `orderTotal` (compra + envío) y `deliveryFeeTotal` (envío cobrado al cliente) se separan por moneda y no son ingresos del repartidor. Los libres no tienen flete separado (`deliveryFeeUnknownCount`).
- La remuneración del repartidor **no se tiene en cuenta por ahora** (decisión del 20/10/2026): `courierEarnings.status` es `NOT_TRACKED` y `amount` es `null`, nunca 0 ni el total del pedido.

`GET /orders` con ámbito de repartidor agrega a `summary`: `todayDeliveries`, `todayEarnings: null`, `todayEarningsStatus: "NOT_TRACKED"`, `currency` (solo si hubo una sola moneda) y `today` (el objeto anterior). **Repartidor:** ocultar las ganancias (no mostrarlas como 0) y usar `todayDeliveries` del servidor en vez de calcular desde la página visible.

## 9. Eventos y tiempo real

| Evento / canal                                             | Cambio                                                                                                                                                    |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WS `order.*` y `orders.updated`                            | `snapshot.response` con la misma forma que `GET /orders/{id}` (`paymentStatus`, `changeDue`, `OrderLine`). `snapshot.order` (registro crudo) se mantiene. |
| `orders.order.created`                                     | `orderType`, `paymentStatus`, `changeDue`.                                                                                                                |
| `orders.order.assigned`, `offer_created`, `status_changed` | `orderType`, `paymentMethod`, `cashAmount`, `changeDue`, `paymentStatus`.                                                                                 |
| `orders.order.items_updated`                               | `addedItems` con `lineId`; `previousTotal`, `deliveryFee`, `fulfillmentType`, campos de pago, `updatedByRole` (`CUSTOMER`, `MERCHANT` o `ADMIN`).         |
| `orders.order.price_confirmed`                             | Campos de pago.                                                                                                                                           |
| `orders.order.payment_updated` (nuevo)                     | Pago nuevo, `previousPaymentStatus`, ids de cliente, comercio y repartidor.                                                                               |

Avisos de notify-svc: precio libre que supera el efectivo (texto adicional), ampliación por comercio o admin al cliente (`order.items_updated[.payment_pending].customer`), cambio de pago al repartidor asignado (`order.payment_updated.courier`). Las ampliaciones del propio cliente no generan aviso.

## 10. Errores nuevos

| HTTP | `code`                                                            | Cuándo                                             | Qué hacer                                                      |
| ---- | ----------------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------- |
| 409  | `ORDER_AMOUNTS_CHANGED`                                           | Importe aceptado distinto del vigente              | Conservar carrito, mostrar `quote`/`preview`, pedir aceptación |
| 428  | `ACCEPTED_AMOUNTS_REQUIRED`                                       | Activación obligatoria sin `acceptedAmounts.total` | Mostrar importes y reenviar                                    |
| 409  | `MERCHANT_CLOSED` / `MERCHANT_NOT_FOUND`                          | Comercio cerrado o inexistente (delivery y pickup) | Conservar carrito, informar                                    |
| 503  | `DELIVERY_FEE_UNAVAILABLE`                                        | El comercio no devolvió tarifa                     | Reintentar más tarde                                           |
| 409  | `CURRENCY_NOT_SUPPORTED`                                          | Ítem, pedido o moneda distinta de PYG              | Tratar como no disponible                                      |
| 409  | `PRODUCT_FULFILLMENT_MODE_INVALID`                                | Modalidad guardada desconocida                     | Quitar el ítem; el comercio debe corregirlo                    |
| 409  | `FULFILLMENT_TYPES_INCOMPATIBLE` / `FULFILLMENT_TYPE_NOT_ALLOWED` | Mezcla o modalidad no admitida                     | Separar pedidos o cambiar modalidad                            |
| 400  | `CASH_AMOUNT_TOO_LOW`                                             | El efectivo no cubre el total                      | Pedir monto mayor                                              |
| 409  | `PAYMENT_UPDATE_REQUIRED`                                         | Retiro/entrega con efectivo pendiente              | Esperar actualización del cliente                              |
| 409  | `PAYMENT_NOT_UPDATABLE`                                           | Pago tras el retiro                                | —                                                              |
| 400  | `INVALID_CURSOR`                                                  | Cursor inválido o de otro ámbito                   | Reiniciar sin cursor                                           |

Además, los conflictos de concurrencia en estado, asignación, estimación, precio libre, ampliación y pago responden **409 "Version conflict"**. Antes, con `RepeatableRead`, podían responder 500 (fallo de serialización). Un 500 dejaba además la clave idempotente pendiente durante 24 horas.

---

## 11. F01–F05: inventario y matriz

Estados: **Vigente** (regla ya definida en código, verificada), **Implementado** (agregado aquí, sin decidir negocio), **Pendiente** (requiere definición; no se implementa por inferencia).

| Regla                                                                                   | Dueño del dato                                       | Contrato                                                                                                                                                              | Escenario (Given / When / Then)                                                                                                                         | Prueba                                                                                   | Estado                                                                                                   |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| F01.1 La línea conserva tipo, modalidad, duración y cita                                | Catálogo (`products-svc`) → snapshot en `orders-svc` | `OrderLine.type`, `fulfillmentMode`, `serviceAttributes`                                                                                                              | Dado un servicio `local` de 45 min con cita / cuando se pide en pickup / entonces la línea guarda `SERVICE`, `PICKUP`, `{45, true}` y no hay repartidor | `H05 · … snapshots it for pickup` (PG)                                                   | Implementado                                                                                             |
| F01.2 Modalidad local/domicilio de servicios = mismo contrato que productos             | `products-svc`                                       | Sección 3                                                                                                                                                             | Dado un servicio `local` / cuando se pide delivery / entonces 409 con `allowedFulfillmentTypes: [PICKUP]`                                               | PG H05, unit H05                                                                         | Implementado                                                                                             |
| F01.3 Servicio a domicilio: ¿transporte de bienes o visita de un profesional?           | Negocio / comercio                                   | —                                                                                                                                                                     | —                                                                                                                                                       | —                                                                                        | **Pendiente (D6)**. Hoy todo delivery, incluido `SERVICE`, entra en ofertas a repartidores (sin cambio). |
| F01.4 Cita, duración, capacidad, responsable                                            | Negocio                                              | `serviceAttributes` es solo informativo                                                                                                                               | —                                                                                                                                                       | —                                                                                        | **Pendiente (D6)**. No se reserva horario ni recurso.                                                    |
| F02.1 Flujos y actores                                                                  | `orders-svc`                                         | Delivery: PLACED→CONFIRMED→ASSIGNED→PICKED_UP→DELIVERED. Pickup: PLACED→CONFIRMED→DELIVERED. El comercio confirma y entrega el pickup; el repartidor retira y entrega | Dado pickup confirmado / cuando el comercio marca DELIVERED / entonces sin asignación                                                                   | e2e `allows pickup orders to go from confirmed to delivered…`, `waits for preparation…`  | Vigente                                                                                                  |
| F02.2 Autoconfirmación                                                                  | Comercio (`autoConfirmOrders`)                       | Delivery de catálogo: según comercio. Pickup: siempre manual. Libres: automática                                                                                      | Dado comercio manual / cuando se crea delivery / entonces espera confirmación                                                                           | e2e `waits for preparation…`, unit `order-preparation-assignment`                        | Vigente                                                                                                  |
| F02.3 "En preparación" y "listo para retirar" separados del transporte                  | Negocio                                              | La etiqueta existe en `order-status-contract.json`, pero el estado no es alcanzable                                                                                   | —                                                                                                                                                       | —                                                                                        | **Pendiente (D4)**                                                                                       |
| F02.4 No se entrega un pickup con efectivo pendiente                                    | `orders-svc`                                         | `PAYMENT_UPDATE_REQUIRED`                                                                                                                                             | Dado pickup `CASH_AMOUNT_PENDING` / cuando DELIVERED / entonces 409                                                                                     | unit H08 (transición)                                                                    | Implementado                                                                                             |
| F03.1 El cliente cancela solo en PLACED                                                 | `orders-svc`                                         | `POST /orders/{id}/cancel`                                                                                                                                            | Dado CONFIRMED / cuando el cliente cancela / entonces 409                                                                                               | unit `order-customer-cancellation`                                                       | Vigente                                                                                                  |
| F03.2 Comercio/admin cancelan hasta ASSIGNED (delivery) o CONFIRMED (pickup)            | `orders-svc`                                         | Transiciones                                                                                                                                                          | —                                                                                                                                                       | e2e y unit existentes                                                                    | Vigente                                                                                                  |
| F03.3 Carrera aceptación de oferta / cancelación: un único efecto                       | `orders-svc`                                         | Lo tardío → 409 (`OFFER_NOT_PENDING` o `Version conflict`)                                                                                                            | Dada una oferta pendiente / cuando se acepta y se cancela a la vez / entonces un solo desenlace, una entrada de historial, un evento y 409 para la otra | PG `F03 · offer acceptance against cancellation` (8 rondas, ambos desenlaces observados) | Implementado (antes la cancelación tardía respondía 500)                                                 |
| F03.4 Vencimiento sin repartidor                                                        | Negocio                                              | El worker reintenta sin plazo                                                                                                                                         | —                                                                                                                                                       | —                                                                                        | **Pendiente (D5)**                                                                                       |
| F03.5 Incidencia o devolución después del retiro                                        | Negocio                                              | No hay transición desde PICKED_UP salvo DELIVERED                                                                                                                     | —                                                                                                                                                       | —                                                                                        | **Pendiente (D5)**                                                                                       |
| F04.1 Estimación del libre antes de crear                                               | `orders-svc`                                         | `POST /orders/custom/quote` (existente)                                                                                                                               | —                                                                                                                                                       | unit `custom-delivery-pricing`                                                           | Vigente; uso en la app pendiente en `y4pido_app`                                                         |
| F04.2 No se retira un libre sin precio confirmado                                       | `orders-svc`                                         | `Price confirmation required`                                                                                                                                         | Dado libre asignado sin precio / cuando PICKED_UP / entonces 409                                                                                        | e2e `accepts, confirms the price and picks up a custom delivery`                         | Vigente                                                                                                  |
| F04.3 Precio superior al efectivo: pendiente y bloqueo                                  | `orders-svc`                                         | `CASH_AMOUNT_PENDING`                                                                                                                                                 | Dado libre con efectivo G. 20.000 / cuando se confirma G. 50.000 / entonces pendiente, sin aumentar efectivo, retiro bloqueado, aviso                   | unit H08, notify                                                                         | Implementado                                                                                             |
| F04.4 El pedido libre solo se acepta en PYG                                             | `orders-svc`                                         | `CURRENCY_NOT_SUPPORTED`                                                                                                                                              | Dado USD / cuando se crea / entonces 409                                                                                                                | unit H12                                                                                 | Implementado                                                                                             |
| F04.5 Desglose (compra, flete, otros cargos), consentimiento del cliente e invalidación | Negocio                                              | —                                                                                                                                                                     | —                                                                                                                                                       | —                                                                                        | **Pendiente (D3)**                                                                                       |
| F05.1 La disponibilidad no reserva                                                      | `products-svc` / `orders-svc`                        | `stockReservation: "NONE"` en la cotización y en el OpenAPI                                                                                                           | Dado un producto AVAILABLE / cuando se cotiza / entonces no se reserva                                                                                  | unit `quotes the authoritative amounts without reserving stock`                          | Implementado (no se publica una garantía inexistente)                                                    |
| F05.2 Stock numérico, cupos, última unidad, parcialidad                                 | Negocio                                              | —                                                                                                                                                                     | —                                                                                                                                                       | —                                                                                        | **Pendiente (D7)**                                                                                       |

## 12. Decisiones

D1 y D2 quedaron resueltas. Las demás indican opciones concretas y su efecto en los tres repositorios; ninguna se dio por acordada.

**D1 · Moneda (H12) — resuelta el 20/10/2026:** solo PYG. Implementada (sección 7).

**D2 · Remuneración del repartidor (H13) — resuelta el 20/10/2026:** no se tiene en cuenta por ahora. La API la expone como `NOT_TRACKED` con importe `null`. Si más adelante se adopta una regla (igual al envío, porcentaje o monto fijo), habrá que calcular `courierEarnings` en la API y mostrarlo en el repartidor. En los pedidos libres eso depende además de D3.

**D3 · Precio del pedido libre (F04).**
A) El repartidor propone un desglose `{ compra, flete, otros }` → `priceStatus: PROPOSED` → el cliente acepta o rechaza (`POST /orders/{id}/price/accept|reject` con la versión de la propuesta). Cualquier cambio invalida la aceptación; el retiro se bloquea hasta `ACCEPTED`; el rechazo cancela sin cargo o vuelve a proponer. B) El cliente fija un tope al crear; dentro del tope se acepta solo, por encima requiere A. C) Mantener la confirmación actual del repartidor, que **no** es consentimiento. Apps: pantalla de aceptación (cliente) y formulario de desglose (repartidor). También define quién financia la compra.

**D4 · Preparación y "listo para retirar" (F02).**
A) Estado `READY_FOR_PICKUP` entre CONFIRMED y DELIVERED en pickup (y opcional antes de ofertar delivery), marcado por el comercio, con aviso al cliente. Los pedidos CONFIRMED antiguos siguen siendo válidos y el contrato de estados sube de versión. B) Atributo `preparedAt` sin estado nuevo. Requiere UI de comercio, que no está en estos repositorios.

**D5 · Espera sin repartidor e incidencias (F03).**
Vencimiento: A) cancelar automáticamente tras N minutos con aviso; B) permitir cancelar al cliente en CONFIRMED sin repartidor; C) escalar a admin. Después del retiro: estados `INCIDENT`/`RETURNED` resueltos por admin, con historial.

**D6 · Servicios (F01).**
Tipo de prestación por ítem (`TRANSPORT`, `PROFESSIONAL_VISIT`, `ON_SITE`), quién se desplaza y si interviene un repartidor. Citas: horario, duración, capacidad y responsable. Con `PROFESSIONAL_VISIT` el pedido no debería entrar en ofertas a repartidores.

**D7 · Stock y capacidad (F05).**
Stock numérico con reserva al confirmar, liberación al cancelar, última unidad bajo concurrencia y cumplimiento parcial por línea. Mientras no se adopte, la API declara `stockReservation: "NONE"`.

**D8 · Activar `ORDERS_REQUIRE_ACCEPTED_AMOUNTS`.** Cuándo: al publicar la versión de `y4pido_app` que envía `acceptedAmounts`. Antes de eso, la app actual no tiene comparación de importes.

**D9 · Ampliación por el comercio sin aceptación del cliente.** Hoy está permitida: queda pendiente de pago si corresponde y se avisa al cliente. ¿Debe requerir aceptación?

**D10 · Comercio cerrado al ampliar.** Hoy solo se verifica `isOpen` al cotizar y crear, no al ampliar un pedido existente.

## 13. Migraciones, compatibilidad y despliegue

- Migración `20261019230000_add_order_list_and_delivery_indexes`: solo índices (`Order` por cliente/comercio/repartidor + `createdAt DESC, id DESC`; `OrderStatusHistory(toStatus, changedAt)`). No modifica datos. En tablas grandes conviene crearlos `CONCURRENTLY` fuera de Prisma.
- No hay migración de datos: líneas, pagos y modalidades antiguos se interpretan al leer.
- Variables nuevas (opcionales): `ORDERS_REQUIRE_ACCEPTED_AMOUNTS=false`, `BUSINESS_TIME_ZONE=America/Asuncion`. La moneda no es configurable: es la constante compartida `OPERATING_CURRENCY`.
- `packages/shared` debe recompilarse y desplegarse con orders-svc, products-svc y notify-svc.
- **Cambios que alteran el comportamiento de clientes sin adaptar:**
  - Comercio cerrado o sin tarifa: antes creaba el pedido, ahora 409/503.
  - Productos con modalidad desconocida: antes se podían pedir en ambas modalidades, ahora no.
  - Cualquier moneda distinta de PYG: antes se aceptaba en pickup y en pedidos libres, ahora 409; en el catálogo, antes se podía crear un producto en otra moneda, ahora 400.
  - `todayEarningsStatus` y `courierEarnings.status` valen `NOT_TRACKED`.
  - Ampliación por el cliente con efectivo insuficiente: antes se aceptaba, ahora 400.
  - `cursor` es `null` en la última página.
  - Precio por ítem distinto: antes 409 `Invalid items`, ahora 409 `ORDER_AMOUNTS_CHANGED`.
- **Deriva previa observada (no corregida):** en una base creada solo con migraciones, `Order.merchantId` queda como `text` y `OrderOperationalMessage.createdAt` sin zona horaria, mientras `schema.prisma` declara `Int` y `Timestamptz`. `prisma migrate diff` propone `DROP COLUMN "merchantId"`, que borraría datos. Conviene revisar producción antes de generar otra migración automática.

## 14. Verificación

Servicios de prueba dedicados, solo en loopback y con datos ficticios: PostgreSQL 18.4 en `127.0.0.1:55441` (bases `h03_h13_orders_test`, `h03_h13_auth_test`, `h03_h13_notify_test`, `h01_h02_orders_test`, `h01_h02_products_test`, `h03_h13_baseline_orders_test`) y Redis 7.2.5 compilado desde el tarball oficial (sha256 verificado) en `127.0.0.1:56391`. La suite nueva rechaza cualquier base que no sea loopback ni termine en `_test`, y cualquier Redis sin índice 1–15 explícito, antes de limpiar datos.

```bash
# orders-svc (en serie: e2e y H03–H13 limpian la misma base)
DATABASE_URL=<pg>/h03_h13_orders_test DIRECT_URL=<pg>/h03_h13_orders_test \
IDEMPOTENCY_TEST_DATABASE_URL=<pg>/h01_h02_orders_test \
ORDER_FLOW_TEST_DATABASE_URL=<pg>/h03_h13_orders_test ORDER_FLOW_TEST_REDIS_URL=redis://127.0.0.1:<port>/15 \
pnpm --filter @apipedidos/orders-svc exec vitest run --no-file-parallelism
```

| Suite                                       | Antes (código previo + pruebas nuevas) | Después     | Evidencia                                                                                                                                                    |
| ------------------------------------------- | -------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Pedidos (unit + HTTP + PostgreSQL + Redis)  | 39 de 44 escenarios nuevos fallan      | **179/179** | [antes](evidencias-h03-h13/orders-antes.txt), [carrera F03 antes](evidencias-h03-h13/orders-f03-antes.txt), [después](evidencias-h03-h13/orders-despues.txt) |
| Catálogo                                    | 7/7 nuevos fallan                      | **32/32**   | [antes](evidencias-h03-h13/products-antes.txt), [después](evidencias-h03-h13/products-despues.txt)                                                           |
| Shared                                      | módulo inexistente                     | **35/35**   | [antes](evidencias-h03-h13/shared-antes.txt), [después](evidencias-h03-h13/shared-despues.txt)                                                               |
| Autenticación (sin cambios; consume shared) | —                                      | **98/98**   | [después](evidencias-h03-h13/auth-despues.txt)                                                                                                               |
| Notificaciones                              | 3 nuevos fallan                        | 59/60       | [antes completo](evidencias-h03-h13/notify-completo-antes.txt), [después](evidencias-h03-h13/notify-despues.txt)                                             |

Las pruebas de la decisión del 20/10 (PYG en pickup, catálogo y ampliación; `NOT_TRACKED`) fallaban contra el estado del 19/10 y pasan ahora: [evidencia](evidencias-h03-h13/pyg-remuneracion-antes.txt). Delivery y pedidos libres en otra moneda ya se rechazaban desde el 19/10.

De la primera entrega, los 5 escenarios que ya pasaban antes son esperables: los dos de H03 (resueltos por H02), crear con G. 30.000 cuando el cliente acepta el importe correcto, la versión secuencial de la carrera F03 (regla vigente) y que las `$ref` del OpenAPI resuelvan. Los fallos "antes" corresponden a los defectos auditados: G. 31.000 en vez de 25.000, `local` habilitando ambas modalidades, 201 con comercio cerrado, una sola página, 500 en la carrera, entre otros.

**notify-svc:** el fallo (`stream-consumer` integración, orden de llamadas esperado) y los errores de cierre `Server is not running` en `devices`/`feedback` también ocurren sin estos cambios ([antes completo](evidencias-h03-h13/notify-completo-antes.txt)). No se modificaron.

Mínimos pedidos, todos cubiertos con pruebas que fallan antes y pasan después: G. 20.000 + envío G. 10.000 aceptado como G. 30.000; cambio de tarifa/precio sin pedido silencioso; comercio cerrado en delivery y pickup; 2 × 5.000 + 7.000 + 1 × 8.000 = 25.000; mixtos incompatibles; efectivo insuficiente tras ampliación y tras precio libre; activo antiguo tras varias páginas; moneda distinta de PYG rechazada en catálogo y pedidos, con históricos intactos; entrega de ayer (23:59 local) excluida y 00:00 incluida; carreras de ampliación y de oferta/cancelación; replay tras respuesta perdida.

Compilan shared, orders-svc, products-svc, auth-svc y notify-svc. ESLint limpio en los archivos de producción modificados; Prettier y `git diff --check` limpios. `tsc --noEmit` mantiene solo los diagnósticos previos documentados en H01/H02 (2 en pedidos, 6 en catálogo).

**Límites de esta validación:**

- `auth-svc` y `products-svc` se simularon en las pruebas de pedidos mediante dobles de `fetch` (comercio abierto/cerrado/fallido, tarifas, precios cambiantes). products-svc se probó por separado con su base real.
- No se ejecutó el circuito cliente → servicios desplegados → repartidor, ni se usaron las apps.
- El snapshot de tiempo real se verificó en el emisor, no con un socket conectado. Los avisos se verificaron en las plantillas; la resolución de destinatario de `payment_updated` en el consumidor de streams no tiene prueba de integración propia (la existente ya fallaba).
- La suite H02 sigue usando `ioredis-mock`; Redis real se usó en la suite H03–H13 (límites de frecuencia y caché idempotente).
- No se validó contra servicios ni datos de producción.
