# Colección Postman para ApiPedidos

Colección lista para importar y probar los tres microservicios (`auth-svc`, `orders-svc`, `notify-svc`) sin rellenar variables manualmente. Todo se maneja con variables de **colección** generadas automáticamente.

## Cómo usarla
1. Importa `apipedidos.postman_collection.json` en Postman/Insomnia (Postman Collection v2.1).
2. No crees entornos: la colección trae variables con valores por defecto (`http://localhost:3001/3002/3003` y credenciales demo).
3. Ejecuta los requests en este orden (se irán encadenando variables como tokens, ids, etc.):
   - `Auth Service / Register admin user` → crea un usuario admin con email único y guarda `access_token`, `refresh_token`, `user_id`, `user_email`.
   - `Auth Service / Me` → confirma el perfil y refresca `user_id`.
   - `Orders Service / Create order` → crea una orden demo y guarda `order_id` y `order_version`.
   - `Orders Service / Assign courier` y `Update status to CONFIRMED` → usan `order_id` y `order_version` ya guardados.
   - `Orders Service / List orders (admin scope)` o `Get order by id` para verificar.
   - `Notify Service / Register device token` → usa `fcm_token` generado automáticamente.
   - `Notify Service / Send test notification` → envía una notificación al `user_id` actual.
4. Si necesitas cambiar host/puertos, edita las variables de colección (`auth_base_url`, `orders_base_url`, `notify_base_url`) desde Postman. No se requiere tocar nada más.

## Variables automáticas incluidas
- `auth_email` y `auth_password`: el prerequest script genera un email único (`admin+<timestamp>@example.com`) y usa una password fija `Password123!`.
- `access_token` y `refresh_token`: se actualizan en `Register admin user`, `Login` y `Refresh tokens`.
- `user_id`, `user_email`: se guardan desde las respuestas de autenticación.
- `order_id`, `order_version`: se guardan desde `Create order`, `Assign courier`, `Update status` y `List orders`.
- `merchant_id`, `courier_id`, `fcm_token`, `idempotency_key`: se generan automáticamente con GUID/UUID.

## Endpoints cubiertos
- **auth-svc** (`/api/v1`): registro, login, refresh, perfil (`/auth/me`), roles (`/roles` y `/roles/assign`), introspección (`/introspect`), health.
- **orders-svc** (`/api/v1`): crear orden, asignar repartidor, actualizar estado, listar y obtener por id, health.
- **notify-svc** (`/api/v1`): registrar/eliminar token de dispositivo, enviar notificación de prueba, ping WS, health.

## Notas
- Las rutas de órdenes requieren permisos: al registrar el usuario con rol `ADMIN` ya tiene todos los permisos para probar.
- `Idempotency-Key` se genera en cada request de creación de orden para evitar conflictos.
- Si los servicios no corren en los puertos por defecto, ajusta las variables de colección y vuelve a ejecutar.
- El nuevo `products-svc` aún no está en la colección: crea requests manuales a `http://localhost:3004/api/v1/products` (POST/GET/PATCH) usando el mismo `access_token` y `Idempotency-Key` que en órdenes.
