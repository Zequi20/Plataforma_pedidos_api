# Colección Postman para ApiPedidos

La colección se mantiene en el repositorio independiente `pedidos_api_test`, junto con sus plantillas de entorno, controles de seguridad y ejecutor para Postman CLI.

## Cómo usarla

1. Abre el repositorio `pedidos_api_test` y sigue su `README.md` para preparar el entorno local.
2. Importa `collection/pedidos_api_test.postman_collection.json` y `environments/pedidos_api_test.postman_environment.json` en Postman (Collection v2.1).
3. Ejecuta los requests en este orden para encadenar variables (`tokens`, `ids`, versiones):

### 1) Auth Service

- `Login seed admin` (el registro público ya no permite autoasignarse `ADMIN`; `Register admin user` solo funciona enviando el token de un admin)
- `Register admin user` / `Login with registered user` (guardan `access_token`, `refresh_token`, `user_id`, `user_email`)
- `Google sign-in` (`POST /auth/google` con `{ "idToken": "..." }`), `Update own profile` (`PATCH /auth/me`) y `Delete own account` (`DELETE /auth/me`)
- `Get profile`
- Opcionales de administración: `List users`, `Update user (admin)`, `Deactivate user (admin)`, `Reactivate user (admin)`
- Opcionales de roles/perfiles: `Assign MERCHANT role to current user`, `Remove MERCHANT role from current user`, `Create merchant`, `Create courier profile` (este último requiere administrador)
- Favoritos de comercio: agregar, listar y retirar asociaciones mediante `/merchants/:merchantId/favorite-couriers`

### 2) Products Service

- `Create product` (guarda `product_id`, `product_sku`, `product_price`, `product_currency`, `product_type`, `merchant_id`)
- `Create service` (guarda `service_id`, `service_sku`, `service_price`, `service_currency`, `merchant_id`)
- `Import products from Excel` (sube una plantilla `.xlsx`; guarda `products_import_processed`, `products_import_created`, `products_import_failed`)
- `List products` / `Get product by id`
- `List services` / `Get service by id`
- Opcionales: `Update product`, `Delete product`

### 3) Orders Service

Flujo DELIVERY:

- `Create order`
- `Create order (service item)` (opcional para probar servicios)
- `Add items to order`
- El pedido se crea en `PLACED`, pasa a `CONFIRMED` y luego genera una oferta temporal
- La colección externa debe incorporar `Get current courier offer` y `Accept courier offer` o `Reject courier offer` con token de repartidor
- El pedido pasa a `ASSIGNED` únicamente cuando el repartidor acepta
- `Update status to PICKED_UP`
- `Update status to DELIVERED`

Flujo PICKUP:

- `Create pickup order`
- El pedido pickup queda en `PLACED` y no recibe repartidor
- `Pickup status to CONFIRMED`
- `Pickup status to DELIVERED`

Verificación:

- `Get order by id`
- `List orders (admin scope)`
- Opcional: `Delete order`

### 4) Notify Service

- `Register device token`
- `Send test notification`
- `Delete device token`
- `WS ping` (verifica endpoint de ping para websocket)

### 5) Health endpoints

- Ejecuta los cuatro `Health` para confirmar disponibilidad de servicios.

## Variables clave de la colección

- Base API (`/api/v1`): `auth_base_url`, `products_base_url`, `orders_base_url`, `notify_base_url`
- Base de servicio (sin `/api/v1`, usadas para health): `auth_service_url`, `products_service_url`, `orders_service_url`, `notify_service_url`
- Auth: `auth_email`, `auth_password`, `auth_nickname`, `access_token`, `refresh_token`, `user_id`, `user_email`
- Usuarios: `users_limit`, `update_user_id`, `update_user_email`, `update_user_nickname`, `update_user_phone`, `delete_user_id`, `reactivate_user_id`
- Catálogo: `merchant_id`, `merchant_name`, `merchant_contact_email`, `merchant_delivery_cost`, `merchant_is_open`, `product_id`, `product_sku`, `product_name`, `product_price`, `product_currency`, `product_type`, `service_id`, `service_sku`, `service_name`, `service_price`, `service_currency`
- Importación de catálogo: `products_import_processed`, `products_import_created`, `products_import_failed`
- Couriers: `courier_user_id`, `courier_id`, `courier_name`, `courier_expand` (los perfiles son universales)
- Orders delivery: `order_id`, `order_version`, `order_expand`, `courier_offer_id`
- Orders pickup: `pickup_order_id`, `pickup_order_version`
- Notify: `fcm_token`, `device_platform`
- Utilitarias: `idempotency_key`, `reset_token`

## Endpoints cubiertos

- **auth-svc** (`/api/v1`):
  - Auth: `/auth/register`, `/auth/login`, `/auth/google`, `/auth/refresh`, `/auth/logout`, `/auth/password/reset/request`, `/auth/password/reset/confirm`, `/auth/me` (GET/PATCH/DELETE), `/introspect`
  - Usuarios: `/users`, `/users/:userId`, `/users/:userId/reactivate`
  - Roles: `/roles/assign` (POST/DELETE)
  - Merchants: `/merchants`, `/merchants/:merchantId`, `/merchants/:merchantId/favorite-couriers`, `/merchants/:merchantId/favorite-couriers/:courierId`
  - Couriers: `/couriers`, `/couriers/:courierId`
  - Salud: `/health` (fuera de `/api/v1`)

- **products-svc** (`/api/v1`): `/products`, `/products/import`, `/products/:productId` (soporta `type=PRODUCT|SERVICE`); salud `/health`
- **orders-svc** (`/api/v1`): `/orders`, `/orders/:orderId`, `/orders/:orderId/items`, `/orders/:orderId/status`, `/orders/:orderId/cancel` (cliente, solo en `PLACED`), `/orders/:orderId/assign`, `/courier-offers/current`, `/courier-offers/:offerId/accept`, `/courier-offers/:offerId/reject`; salud `/health`
- **notify-svc** (`/api/v1`): `/devices/register`, `/devices/:token`, `/notify/test`, `/ws/ping`; salud `/health`

## Notas

- `Assign courier` usa `courier_id` existente: ejecuta antes `Create courier profile` si no tienes uno.
- `Add items to order` usa `order_version` y la incrementa automáticamente para encadenar los siguientes requests del flujo.
- Para evitar conflictos, la colección genera `Idempotency-Key` automáticamente en creaciones sensibles.
- Orders valida catálogo: crea al menos un producto o servicio antes de crear pedidos.
- En Orders se mantiene el campo `productId` por compatibilidad; ese id referencia un ítem de catálogo (`PRODUCT` o `SERVICE`).
- En respuestas con referencias (`user`, `merchant`, `courier`) se devuelve al menos `id`; usa `expand` para enriquecer datos.
- Usuarios incluyen `nickname`; comercios incluyen `deliveryCost` e `isOpen` en las respuestas de auth y en referencias expandidas.
- `list_user_id` y `users_cursor` siguen como variables disponibles por si quieres personalizar manualmente el request de listado.

## Importar productos desde Excel

El request `Products Service > Import products from Excel` usa:

- Método: `POST`
- URL: `{{products_base_url}}/products/import`
- Auth: `Authorization: Bearer {{access_token}}`
- Body: `form-data`
- Campo: `file`
- Campo opcional: `merchantId` (para que un administrador importe al comercio seleccionado)
- Tipo de archivo: `.xlsx`

La primera fila del Excel debe contener estas columnas:

```text
sku | name | description | price | currency | available | type | metadata
```

Ejemplo de filas:

| sku | name | description | price | currency | available | type | metadata |
| --- | --- | --- | ---: | --- | --- | --- | --- |
| PROD-001 | Hamburguesa | Simple con queso | 15000 | PYG | true | PRODUCT | {"category":"food"} |
| SRV-001 | Delivery express | Envio rapido | 8000 | PYG | si | SERVICE | {"zone":"central"} |

Reglas principales:

- Para comercios, `merchantId` no va en el Excel ni es necesario en el body: se toma desde la
  sesión actual.
- Un administrador puede enviar `merchantId` en el `form-data`; es obligatorio si su sesión no
  está vinculada a un comercio y opcional si ya lo está.
- `sku`, `name`, `price` y `currency` son obligatorios.
- `currency` debe tener 3 letras y se normaliza a mayúsculas.
- `type` acepta `PRODUCT` o `SERVICE`; si se omite, el backend crea `PRODUCT`.
- `available` acepta valores como `true`, `false`, `1`, `0`, `si`, `sí`, `no`, `yes`.
- `metadata` debe ser un objeto JSON válido si se informa, por ejemplo `{"category":"food"}`.
- El tamaño máximo del archivo es 5 MB.

La importación es parcial: las filas válidas se crean y las filas inválidas se reportan en `errors`.

Respuesta esperada:

```json
{
  "processed": 3,
  "created": 2,
  "failed": 1,
  "errors": [
    {
      "row": 4,
      "sku": "PROD-001",
      "field": "sku",
      "message": "SKU already exists"
    }
  ]
}
```

El request guarda automáticamente en variables:

- `products_import_processed`
- `products_import_created`
- `products_import_failed`

Esta funcionalidad no requiere migraciones de base de datos: usa el modelo actual de productos. Actualmente `sku` es único globalmente; por eso una fila con SKU ya existente se rechaza.
