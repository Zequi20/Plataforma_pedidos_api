# Colección Postman para ApiPedidos

Colección lista para importar y probar los cuatro microservicios (`auth-svc`, `products-svc`, `orders-svc`, `notify-svc`) usando variables de colección (sin crear environment).

## Cómo usarla

1. Importa `apipedidos.postman_collection.json` en Postman/Insomnia (Collection v2.1).
2. Ejecuta los requests en este orden para encadenar variables (`tokens`, `ids`, versiones):

### 1) Auth Service

- `Register admin user` (crea usuario admin y guarda `access_token`, `refresh_token`, `user_id`, `user_email`)
- `Login with registered user` o `Login seed admin`
- `Get profile`
- Opcionales de administración: `List users`, `Update user (admin)`, `Deactivate user (admin)`, `Reactivate user (admin)`
- Opcionales de roles/perfiles: `Assign MERCHANT role to current user`, `Remove MERCHANT role from current user`, `Create merchant`, `Create courier profile`

### 2) Products Service

- `Create product` (guarda `product_id`, `product_sku`, `product_price`, `product_currency`, `product_type`, `merchant_id`)
- `Create service` (guarda `service_id`, `service_sku`, `service_price`, `service_currency`, `merchant_id`)
- `List products` / `Get product by id`
- `List services` / `Get service by id`
- Opcionales: `Update product`, `Delete product`

### 3) Orders Service

Flujo DELIVERY:

- `Create order`
- `Create order (service item)` (opcional para probar servicios)
- `Add items to order`
- `Update status to CONFIRMED`
- `Assign courier`
- `Update status to PICKED_UP`
- `Update status to DELIVERED`

Flujo PICKUP:

- `Create pickup order`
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
- Couriers: `courier_user_id`, `courier_id`, `courier_name`, `courier_expand`
- Orders delivery: `order_id`, `order_version`, `order_expand`
- Orders pickup: `pickup_order_id`, `pickup_order_version`
- Notify: `fcm_token`, `device_platform`
- Utilitarias: `idempotency_key`, `reset_token`

## Endpoints cubiertos

- **auth-svc** (`/api/v1`):
  - Auth: `/auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/password/reset/request`, `/auth/password/reset/confirm`, `/auth/me`, `/introspect`
  - Usuarios: `/users`, `/users/:userId`, `/users/:userId/reactivate`
  - Roles: `/roles/assign` (POST/DELETE)
  - Merchants: `/merchants`, `/merchants/:merchantId`
  - Couriers: `/couriers`, `/couriers/:courierId`
  - Salud: `/health` (fuera de `/api/v1`)

- **products-svc** (`/api/v1`): `/products`, `/products/:productId` (soporta `type=PRODUCT|SERVICE`); salud `/health`
- **orders-svc** (`/api/v1`): `/orders`, `/orders/:orderId`, `/orders/:orderId/items`, `/orders/:orderId/status`, `/orders/:orderId/assign`; salud `/health`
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
