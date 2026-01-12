# Colección Postman para ApiPedidos

Colección lista para importar y probar los cuatro microservicios (`auth-svc`, `products-svc`, `orders-svc`, `notify-svc`) sin rellenar variables manualmente. Todo se maneja con variables de **colección** generadas automáticamente.

## Cómo usarla
1. Importa `apipedidos.postman_collection.json` en Postman/Insomnia (Postman Collection v2.1).
2. No crees entornos: la colección trae variables con valores por defecto (`http://localhost:3001/3002/3003/3004` y credenciales demo).
3. Ejecuta los requests en este orden (se irán encadenando variables como tokens, ids, etc.):
   - **Auth Service**
     - `Register admin user` → crea un usuario admin con email único y guarda `access_token`, `refresh_token`, `user_id`, `user_email`.
     - `Login with registered user` → refresca tokens si necesitas volver a iniciar sesión.
    - (Opcional) `Assign MERCHANT role to current user` y luego vuelve a hacer `Login` si quieres probar restricciones de comerciante.
    - (Opcional) `List users` → lista usuarios con paginación (`users_limit`/`users_cursor`) y filtro por `list_user_id`.
      - Usa `user_expand` para expandir `merchant` y/o `courier` en la respuesta.
    - (Opcional) `Update user (admin)` → actualiza email/teléfono del usuario indicado por `update_user_id` (por defecto toma `user_id`).
      - Usa `update_user_email` y `update_user_phone` (para limpiar teléfono envía `null` en el body).
    - (Opcional) `Deactivate user (admin)` → desactiva el usuario indicado por `delete_user_id` (por defecto toma `user_id`). Úsalo al final porque invalida tokens.
    - (Opcional) `Reactivate user (admin)` → reactiva el usuario indicado por `reactivate_user_id` (por defecto toma `delete_user_id` o `user_id`).
    - (Opcional) `Create courier profile` → crea/actualiza perfil de courier y guarda `courier_id` y `courier_user_id` (usa `courier_name` si quieres definir el nombre).
    - (Opcional) `Get courier profile` y `Update courier profile` para verificar (usa `courier_name` para actualizar el nombre y `courier_expand=user` si quieres el detalle del usuario).
  - **Products Service**
    - `Create product` → crea un producto y guarda `product_id`, `product_sku`, `product_price`, `product_currency`, `merchant_id`.
    - `Get product by id` y `List products` para verificar.
    - (Opcional) `Update product`.
    - (Opcional) `Delete product`.
  - **Orders Service**
    - `Create order` → crea una orden usando `product_id` y guarda `order_id` y `order_version`.
    - `Update status to CONFIRMED` → usa `order_version` actualizado.
    - `Assign courier` → asigna repartidor y actualiza `order_version`.
    - (Opcional) duplica el request de update status y envía `PICKED_UP` y luego `DELIVERED` con el `expectedVersion` correcto.
    - `List orders (admin scope)` o `Get order by id` para verificar (usa `order_expand` para expandir `customer`, `merchant`, `courier`).
    - (Opcional) `Delete order`.
   - **Notify Service**
     - `Register device token` → usa `fcm_token` generado automáticamente.
     - `Send test notification` → envía una notificación al `user_id` actual.
     - `Delete device token`.
   - **Health endpoints**
     - Ejecuta los `*/health` para confirmar que todos los servicios están arriba.
4. Si necesitas cambiar host/puertos, edita las variables de colección (`auth_base_url`, `products_base_url`, `orders_base_url`, `notify_base_url`) desde Postman. No se requiere tocar nada más.

## Variables automáticas incluidas
- `auth_email` y `auth_password`: el prerequest script genera un email único (`admin+<timestamp>@example.com`) y usa una password fija `Password123!`.
- `access_token` y `refresh_token`: se actualizan en `Register admin user`, `Login` y `Refresh tokens`.
- `user_id`, `user_email`: se guardan desde las respuestas de autenticación.
- `list_user_id`: si quieres filtrar el listado de usuarios por id (query `userId`).
- `users_limit`, `users_cursor`: paginación para `List users`.
- `update_user_id`: id del usuario a actualizar en `Update user (admin)` (si está vacío toma `user_id`).
- `update_user_email`, `update_user_phone`: datos usados en `Update user (admin)`.
- `delete_user_id`: id del usuario a desactivar en `Deactivate user (admin)` (si está vacío toma `user_id`).
- `reactivate_user_id`: id del usuario a reactivar en `Reactivate user (admin)` (si está vacío toma `delete_user_id` o `user_id`).
- `merchant_id`: se usa para catálogo y pedidos (numérico).
- `product_id`, `product_sku`, `product_name`, `product_price`, `product_currency`: se guardan desde `Create product` y se reutilizan en `Create order`.
- `order_id`, `order_version`: se guardan desde `Create order`, `Assign courier`, `Update status` y `List orders`.
- `courier_user_id`: se usa para crear el perfil de courier (por defecto toma `user_id`).
- `courier_id`: se guarda desde `Create courier profile` o usa un valor por defecto.
- `courier_name`: nombre del courier para `Create courier profile` y `Update courier profile`.
- `user_expand`: relaciones a expandir en responses de usuarios (`merchant,courier` por defecto).
- `courier_expand`: relaciones a expandir en responses de couriers (`user` por defecto).
- `order_expand`: relaciones a expandir en responses de orders (`customer,merchant,courier` por defecto; `courier` incluye `courier.user`).
- `fcm_token`, `idempotency_key`: se generan automáticamente con GUID/UUID.

## Endpoints cubiertos
- **auth-svc** (`/api/v1`): registro, login, refresh, perfil (`/auth/me`), usuarios (`GET /users`, `PATCH /users/:userId`, `DELETE /users/:userId`, `POST /users/:userId/reactivate`), roles (`/roles` y `/roles/assign`), couriers (`/couriers`), introspección (`/introspect`), health.
- **products-svc** (`/api/v1`): crear, listar, obtener por id, actualizar, eliminar, health.
- **orders-svc** (`/api/v1`): crear pedido, asignar repartidor, actualizar estado, listar, obtener por id, eliminar, health.
- **notify-svc** (`/api/v1`): registrar/eliminar token de dispositivo, enviar notificación de prueba, ping WS, health.

## Notas
- Orders valida catálogo: necesitas crear al menos un producto antes de crear pedidos.
- El flujo de estados esperado es `CONFIRMED -> ASSIGNED -> PICKED_UP -> DELIVERED` y cada cambio requiere `expectedVersion` actualizado.
- Si quieres un `courier_id` real, ejecuta `Create courier profile` en auth-svc y usa el id devuelto.
- `Idempotency-Key` se genera en cada request de creación de producto y pedido para evitar conflictos.
- Al desactivar un usuario se revocan sus refresh tokens y no podrá iniciar sesión.
- Si los servicios no corren en los puertos por defecto, ajusta las variables de colección y vuelve a ejecutar.
- Las respuestas de usuarios, couriers y orders ahora retornan relaciones anidadas con `id`; usa `expand` para incluir `email/name/phone` cuando aplique.
