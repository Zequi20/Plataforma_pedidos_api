# H01 y H02: autorización e idempotencia de pedidos

Implementación en `Y4pido-api`, a partir de `cb2aa5fe6c3858076b0c2b53b535d07230a4274c`.
Auditoría de referencia: `y4pido_repartidor/docs/auditoria-flujo-pedidos-2026-10-19.md`.

## H01: repetir un estado

`OrderService.updateStatus` comprueba pertenencia y autorización antes del retorno por estado idéntico. Un cliente ajeno, comercio ajeno o repartidor no asignado recibe 403; no obtiene el pedido ni genera efectos. La misma política se aplica a pedidos de catálogo y libres. Los permisos de transición no se amplían. También se comprueba el acceso de lectura a la instantánea obtenida después de la transacción, antes de devolverla.

Una repetición **autorizada** del estado actual es una operación sin cambio: devuelve el pedido actual e ignora `expectedVersion`, aunque sea obsoleta. Esto permite repetir la cancelación propia ya completada. Una transición real conserva el control de versión y los conflictos existentes. La versión obsoleta nunca omite la autorización.

La repetición no incrementa versión ni crea historial, outbox, ofertas, tareas o eventos websocket. Las rutas de estado final pueden repetir la eliminación idempotente de la ubicación en Redis; no publican notificaciones por esa limpieza.

## H02: contrato de Idempotency-Key

- El header es opcional, se recortan espacios exteriores y se aceptan de 1 a 256 caracteres. Solo se aplica a POST, PUT, PATCH y DELETE en las rutas que lo incorporan.
- En rutas privadas, autenticación, permisos y límites de frecuencia se ejecutan antes del middleware. Se usa el identificador estable del usuario; renovar el bearer token no cambia la identidad del intento.
- La clave interna es `v2:SHA256([scope, método, URL original, clave cliente])`, con namespace por servicio. La URL incluye sus parámetros de consulta. Usuarios u operaciones diferentes pueden utilizar la misma clave cliente sin compartir respuestas.
- El hash del contenido lo calcula exclusivamente el middleware a partir de método, URL y cuerpo serializado. La creación de pedidos recibe ese mismo contexto: no calcula otro hash ni persiste la clave cliente sin propietario. Reordenar las propiedades JSON puede producir un hash distinto.
- Dentro del mismo usuario y operación, otra carga con la misma clave produce 409. Un intento en curso también devuelve 409 y puede reintentarse con la misma clave y cuerpo.
- Solo se guardan respuestas 2xx. Se conserva el estado, cuerpo y los headers de representación `content-type` y `location`; no cookies ni headers de sesión. El replay incluye `x-idempotent-replay: true`.
- Antes del replay se revalida el acceso vigente: pertenencia actual al pedido, oferta o producto, ámbito del comercio y controles de autenticación. Haber tenido acceso cuando se almacenó la respuesta no basta. Un recurso eliminado devuelve 404, excepto una repetición DELETE previamente exitosa y sin cuerpo (204).
- Las respuestas conservan el contenido del intento original; para obtener el estado actualizado debe utilizarse GET.
- El middleware intercepta respuestas `send`/`json`, como las usadas por estas rutas. No debe aplicarse a endpoints de streaming ni a respuestas escritas directamente mediante `end`.

## Persistencia, concurrencia y fallos

Pedidos y catálogo reservan la clave en PostgreSQL mediante un INSERT/UPSERT condicional atómico. `statusCode = 0` identifica una reserva en curso y `requestHash = pending:<UUID>` identifica a su dueño temporal. Este UUID es una credencial interna de la reserva, **no** el token de sesión ni la identidad persistida del usuario. Una caída o vaciado de Redis no elimina esa reserva. Solo su dueño puede completar o liberar una reserva pendiente.

El pedido de catálogo o libre, su historial inicial, outbox, tarea automática cuando corresponde y respuesta 201 se confirman en la **misma transacción**. Si el proceso falla después del commit y antes de responder, otro proceso puede recuperar exactamente la respuesta desde PostgreSQL, sin crear otro pedido ni otro evento.

Para las demás operaciones se persiste la respuesta en PostgreSQL antes de enviarla al cliente, y después se llena Redis. Si el proceso falla entre la mutación y ese guardado, queda una reserva pendiente; no se vuelve a ejecutar automáticamente mientras siga vigente. Los errores 5xx y fallos de persistencia también conservan la reserva, porque el resultado puede ser incierto. Los errores 4xx liberan la reserva y no se cachean.

La ventana es de **24 horas**. Los registros vencidos no se recuperan ni se prolongan al recargar Redis. Una clave vencida puede iniciar una operación nueva. La exclusión no promete ejecución única fuera de esa ventana: ante un resultado incierto hay que consultar o conciliar la operación antes de crear un nuevo intento. Una reserva inconclusa no equivale a un éxito confirmado.

Auth conserva su almacenamiento Redis. Sus locks y escrituras comparan el UUID propietario mediante Lua; un intento cuyo lock venció no puede escribir ni liberar el lock de otro. Su recuperación depende de la retención de Redis; no se añadió persistencia SQL a autenticación.

## Consumidores revisados

| Servicio       | Integración y contrato                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orders-svc`   | Middleware por ruta después de autenticación/permisos; pertenencia vigente antes del replay; creación de catálogo y libre con respuesta transaccional.                                                                                                                                                                                                                                                                                                                                                                                |
| `products-svc` | Middleware por ruta después de autenticación/permisos. Importaciones después de multipart: hash de campos, archivo y comercio resuelto; no se omite el contenido Excel. Replay valida pertenencia actual.                                                                                                                                                                                                                                                                                                                             |
| `auth-svc`     | Rutas privadas después de sus controles. Registro público tiene opt-in explícito sin exigir sesión; antes de devolver tokens almacenados se verifican contraseña, cuenta activa, mismo usuario y permisos administrativos cuando corresponden. Login, Google, refresh, logout, reset e introspección siempre ejecutan sus validaciones y no recuperan respuestas del middleware. Un Idempotency-Key en esas rutas no evita validar credenciales ni invalida su uso público. `/internal/lookup` conserva su autenticación de servicio. |
| `notify-svc`   | No consume este middleware. Su idempotencia de feedback es independiente y no fue modificada.                                                                                                                                                                                                                                                                                                                                                                                                                                         |

`y4pido_app` y `y4pido_repartidor` no necesitan cambios: mantienen los payloads y headers existentes. El archivo de auditoría y las evidencias anteriores del repartidor se conservan.

## Registros anteriores y despliegue

No se requiere migración del esquema. Las nuevas claves incluyen la versión `v2` y el ámbito de usuario/operación; **no hay fallback** a claves antiguas. Los registros anteriores sin propietario, tanto Redis como PostgreSQL, quedan inaccesibles para el replay nuevo. Los registros sin expiración tampoco se recuperan desde PostgreSQL.

La actualización debe alcanzar a todas las instancias y consumidores del paquete compartido: una instancia antigua seguiría exponiendo su comportamiento antiguo. No traducir ni reasignar automáticamente los registros históricos a usuarios. Una operación anterior al cambio con resultado incierto debe conciliarse antes de reintentarse: su clave antigua no se puede asociar con seguridad al propietario. Los registros antiguos y vencidos pueden eliminarse conforme a la política de retención, después de revisar operaciones pendientes; esta implementación no ejecuta borrados masivos.

## Verificación reproducible

Se usó PostgreSQL 18.4 temporal en `127.0.0.1:55439`, con las bases ficticias `h01_h02_orders_test`, `h01_h02_products_test` y `h01_h02_auth_test`. Redis se probó con `ioredis-mock`, incluidos scripts Lua y pérdida de caché; no se utilizó una instancia Redis productiva. Autenticación y catálogo externos de las pruebas de pedidos usan dobles; las rutas HTTP, Prisma y PostgreSQL de pedidos son reales.

Las suites nuevas de persistencia exigen `IDEMPOTENCY_TEST_DATABASE_URL` y verifican host y nombre exactos antes de limpiar fixtures. Preparar primero las migraciones con `DATABASE_URL` y `DIRECT_URL` apuntando a cada base de pruebas. Ejecutar los archivos que limpian una misma base secuencialmente:

```bash
# Definir estas tres variables únicamente con la URL de la base ficticia correspondiente:
# DATABASE_URL, DIRECT_URL, IDEMPOTENCY_TEST_DATABASE_URL
pnpm --filter @apipedidos/orders-svc exec vitest run --no-file-parallelism
pnpm --filter @apipedidos/products-svc exec vitest run
# Auth usa DATABASE_URL y DIRECT_URL; no necesita IDEMPOTENCY_TEST_DATABASE_URL.
pnpm --filter @apipedidos/auth-svc exec vitest run --no-file-parallelism
pnpm --filter @apipedidos/shared build
```

H01 se reprodujo antes del arreglo con cuatro fallos: tres actores ajenos obtenían el pedido y una cancelación repetida volvía a emitir websocket. H02 se ejecutó contra el middleware de HEAD original en una copia temporal: cuatro de cinco escenarios fallaron por falta de aislamiento/autorización/expiración. La evidencia H01 está en [status-antes.txt](evidencias-h01-h02/status-antes.txt). El resultado original H02 está en [middleware-antes.txt](evidencias-h01-h02/middleware-antes.txt).

La regresión PostgreSQL/HTTP incluye catálogo y libre, versiones obsoletas, cancelación propia, ausencia de sesión, identidad ajena, cuerpo distinto, concurrencia, pérdida de Redis, caducidad, registros históricos, pérdida de acceso y fallo posterior al commit. Las pruebas de catálogo incluyen Excel modificado y cambio de comercio. Auth comprueba registro público, cuenta desactivada y aislamiento entre usuarios de una ruta privada.

Las suites existentes requirieron ajustes de prueba: atribuir el historial al repartidor realmente asignado, comparar importes por su valor, no exigir JWT distintos dentro del mismo segundo, usar el helper correcto de HTTP, comparar el ID del agregado con su representación textual y evitar cerrar un servidor ya cerrado. Estos ajustes no modifican contratos de producción.

## Resultado final y límites de validación

| Suite                                 | Resultado | Evidencia                                                       |
| ------------------------------------- | --------- | --------------------------------------------------------------- |
| Pedidos: unitarias, HTTP y PostgreSQL | 128/128   | [orders-despues.txt](evidencias-h01-h02/orders-despues.txt)     |
| Catálogo e importaciones              | 23/23     | [products-despues.txt](evidencias-h01-h02/products-despues.txt) |
| Autenticación                         | 98/98     | [auth-despues.txt](evidencias-h01-h02/auth-despues.txt)         |
| Paquete compartido                    | 14/14     | [shared-despues.txt](evidencias-h01-h02/shared-despues.txt)     |

Total: **263 pruebas aprobadas**. Compilaciones de shared, orders-svc, products-svc y auth-svc aprobadas. ESLint de los archivos de producción modificados y `git diff --check` aprobados.

`tsc --noEmit` conserva nueve diagnósticos previos, reproducidos también en una copia de HEAD con el paquete compartido original: dos en pedidos (unión de estados y tipado de un mock), uno en auth (RequestLogger) y seis en catálogo (seed, declaración dotenv-safe, buffers de Excel, argumento opcional y RequestLogger). Se adjuntan [pedidos antes](evidencias-h01-h02/orders-types-antes.txt), [auth antes](evidencias-h01-h02/auth-types-antes.txt) y [catálogo antes](evidencias-h01-h02/products-types-antes.txt), junto con los resultados posteriores. No se atribuye éxito a esa comprobación global ni se amplía esta corrección para resolver deuda de tipos ajena a H01/H02.

No se validó contra servicios externos desplegados ni una instancia Redis real. Sí se ejecutaron las rutas HTTP reales y persistencia PostgreSQL dedicada; el comportamiento Redis/Lua se verificó con ioredis-mock. La exclusión de intentos inconclusos tiene el límite de 24 horas descrito arriba; auth conserva su dependencia de la retención Redis.
