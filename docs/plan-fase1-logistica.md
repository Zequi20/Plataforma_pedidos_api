# Plan de implementación — Módulo de logística, fase 1

> Planificación del primer circuito de distribución logística en Y4pido: el distribuidor recibe una
> planilla de Fixy Logística, entrega, cobra contra entrega y rinde. Redactado el 11/11/2026 a partir
> de la lectura del código. Es una propuesta: nada de esto está implementado todavía.

| Repositorio | Commit analizado | Rama |
| --- | --- | --- |
| `Y4pido-api` | `8da6c34` | main |
| `y4pido_repartidor` | `ec4ea08` | main |
| `y4pido_comercio` (portal web) | `6430281` | feat/alineacion-api-octubre |
| `y4pido_app` (clientes) | `52934fb` | master — sin cambios en fase 1 |

## 0. Contexto y decisión

Se recomendó la **alternativa B**: una sección "Logística" con entidades propias dentro del backend y
las apps actuales, que reutiliza autenticación, permisos, idempotencia, notificaciones, día de
negocio, mapa y componentes visuales. Se descartó adaptar catálogo/pedidos (A) y ampliar el modelo
`Order` (C) porque el pedido actual:

- exige un comprador con cuenta (`customerId` obligatorio);
- calcula el total desde catálogo más envío, o deja el precio pendiente en pedidos libres;
- dispara confirmación y ofertas automáticas a repartidores;
- no tiene estado "no entregado" ni intentos;
- registra el pago declarado por el cliente, no el cobro real ni la rendición;
- se muestra en la app de repartidores en una sola página de 40 pedidos.

### Hallazgos de la planilla de ejemplo (16523)

- 115 guías distintas; la suma de "COBRAR" (22.641.760) coincide con el total declarado y con los
  subtotales por remitente (Dropi 110, TAVIM 4, EASYPY 1). Sirve como control de importación.
- El número de orden no es único: 97 valores para 115 filas (el 44 se repite 14 veces).
- "T. Paradas: 114" corresponde a agrupar direcciones idénticas, no al número de orden.
- Moneda con símbolo `$` pero valores en guaraníes; 16 importes no son múltiplos de 1.000.
- Direcciones: 20 con plus code, 16 con "Coordenadas" sin punto decimal, el resto texto libre.
- Ningún teléfono de destinatario. Peso sin unidad. ZONA, G.AGENTE y OBS vacías.
- PDF generado con texto (no escaneado), pero con celdas partidas entre líneas.

## 1. Supuestos

Respuestas provisorias a preguntas de negocio todavía abiertas. Cada una indica qué cambia si la
respuesta es otra.

| # | Supuesto | Si resulta distinto |
| --- | --- | --- |
| S1 | El cliente es dueño de Y4pido y administra la logística con su usuario `ADMIN`. Los repartidores usan su cuenta `COURIER`. | Si importa otra persona sin ser admin, hace falta un rol nuevo en auth y en el portal. |
| S2 | La importación usa una plantilla Excel/CSV de Y4pido con las columnas de Fixy. | Si Fixy solo entrega PDF, se suma el adaptador PDF (P-7), sin cambiar el resto. |
| S3 | En fase 1 se cobra solo en efectivo. | Si hay transferencias, se agrega un medio "declarado" (fase 2). |
| S4 | Funciona con conexión, con reintentos seguros. No hay modo sin conexión. | Si se necesita offline, crece la app (A-8). |
| S5 | Un recorrido por planilla, con un repartidor asignado. | Varias personas por planilla requiere dividir recorridos. |
| S6 | El recorrido no cambia las ofertas de pedidos de Y4pido; el repartidor se pausa a mano, como hoy. | Si debe bloquear ofertas, hay que tocar el filtro de candidatos. |
| S7 | Lo no entregado queda "a devolver" al cerrar. La constancia de devolución y el reintento en otro día son fase 2. | Si las devoluciones son muchas, conviene adelantarlas. |

## 2. Decisiones de diseño

1. **Va dentro de `orders-svc`, en un módulo nuevo.** No se toca el modelo `Order`, ni el contrato de
   estados, ni el flujo de ofertas. La migración solo agrega tablas.
2. **Interruptor de configuración** (`LOGISTICS_ENABLED`) que controla si se registran las rutas
   nuevas. Si está apagado, la app oculta la sección y el portal oculta el menú. Volver atrás es
   apagarlo.
3. **El archivo se lee en el portal y la API recibe filas en JSON.** Mismo patrón que
   `y4pido_comercio/app/lib/products/normalize-product-import.ts`. No hace falta subir archivos a
   `orders-svc` y cambiar Excel por PDF no requiere desplegar la API. La API valida todo igual: es la
   fuente de verdad. Del archivo se guarda solo el hash, para detectar subidas repetidas.
4. **Duplicados bloqueados de forma permanente, no por 24 h:**
   - índice único por empresa + número de guía;
   - índice único parcial por empresa + número de planilla, excluyendo las descartadas;
   - identificador de operación generado en el celular para cada intento y cobro, con índice único:
     un reintento con el mismo identificador devuelve el registro existente, aunque pasen días;
   - además, `Idempotency-Key` con el middleware existente para devolver la misma respuesta.
5. **Una guía pertenece a un solo recorrido**, porque el recorrido es una sola columna de la guía.
   Reasignar a otro recorrido es fase 2, con tabla de historial.
6. **Validaciones por estado, no por versión.** Un intento se acepta si la guía está "recibida" o
   "no entregada" y el recorrido está en curso; un reintento con datos viejos no falla en falso. El
   cierre toma un bloqueo por recorrido (`pg_advisory_xact_lock`, ya usado en pedidos); una vez
   cerrado, todo intento o cobro devuelve 409.
7. **Cobro separado de entrega en los datos, un solo envío desde la app.** "Entregado y cobré X" crea
   intento y cobro en la misma transacción. Una entrega sin cobro queda con cobro pendiente y
   aparece como diferencia en el cierre.
8. **Los cobros no se editan.** Se anulan con motivo y se registra uno nuevo. Antes del cierre puede
   anular el repartidor o el admin; después del cierre, nadie (correcciones en fase 2).
9. **El historial vive en tablas.** Los eventos del outbox se purgan a los 7 días, así que solo se
   usan para notificar.
10. **Navegación sin geocodificar:** con coordenadas se abre la ruta en Maps; con plus code o texto
    se abre una búsqueda en Google Maps (por ejemplo "GFFQ+VMF Coronel Oviedo"), que Maps resuelve.
11. **Una parada agrupa guías con la misma dirección normalizada.** El orden es el de la primera
    aparición en la planilla. El número de orden de Fixy se guarda tal cual, pero no es clave.

## 3. API (`Y4pido-api`)

### 3.1 Modelo de datos (migración `add_logistics`)

| Tabla | Campos clave | Restricciones |
| --- | --- | --- |
| `LogisticsCarrier` | name, code, currency (PYG) | `code` único; Fixy va en el seed |
| `ShipmentImport` | carrierId, sheetNumber, sheetDate, fileSha256, declaredTotals, parsedTotals, status (`DRAFT`/`CONFIRMED`/`DISCARDED`), createdBy, confirmedBy, version | Único parcial (carrierId, sheetNumber) si no está descartada; con SQL en la migración porque Prisma no lo soporta |
| `ShipmentImportRow` | importId, rowNumber, sourceOrder, raw, normalized, errors, warnings, excluded | |
| `DeliveryRoute` | importId, courierId, businessDate, status (`ASSIGNED`/`IN_PROGRESS`/`CLOSED`/`CANCELED`), receivedAt, closedAt, closedBy, version | `importId` único |
| `RouteStop` | routeId, sequence, addressKey, addressText, lat/lng | Único (routeId, sequence) |
| `Shipment` | carrierId, trackingNumber, senderName, remito, recipientName, recipientPhone?, addressText, locality, plusCode?, lat/lng?, locationSource, packages, weightRaw, amountToCollect Decimal(12,2), currency, status, collectionStatus, routeId, stopId, piiErasedAt | Único (carrierId, trackingNumber) |
| `DeliveryAttempt` | shipmentId, routeId, result (`DELIVERED`/`FAILED`), reason, note ≤300, courierId, actorUserId, occurredAt, recordedAt, clientOperationId | `clientOperationId` único |
| `Collection` | shipmentId, routeId, method (`CASH`), amount, status (`RECORDED`/`VOIDED`), recordedBy, occurredAt, clientOperationId, voidedBy, voidReason | `clientOperationId` único |
| `RouteSettlement` | routeId, expected, collected, difference, counts, snapshot (JSON inmutable), generatedBy | `routeId` único |
| `LogisticsAuditLog` | entityType, entityId, action, from/to, actorUserId, actorRole, data | Solo se agregan registros |

**Estados de guía:** `PENDING_RECEIPT` → `RECEIVED` / `MISSING` → `DELIVERED` / `FAILED` → (al
cerrar) `RETURN_PENDING`. Una guía en `FAILED` puede pasar a `DELIVERED` en otro intento del mismo día.

**Estado de cobro:** `NOT_REQUIRED` / `PENDING` / `COLLECTED` / `PARTIAL`.

**Motivos de no entrega** (lista configurable expuesta por el contrato, a confirmar con el cliente):
ausente, rechazó, dirección no encontrada, sin dinero, reprogramar, otro.

### 3.2 Endpoints (`/api/v1/logistics`)

| Método y ruta | Quién | Qué hace |
| --- | --- | --- |
| `GET /contract` | todos | Estados, motivos y etiquetas, como hoy `orders/status-contract` |
| `GET /carriers` | admin | Empresas de origen |
| `POST /imports` | admin | Crea un borrador con filas validadas y comparación de totales |
| `GET /imports/:id` | admin | Revisión |
| `PATCH /imports/:id/rows/:row` | admin | Excluir o incluir una fila (corregir campos es fase 2) |
| `POST /imports/:id/discard` | admin | Descarta el borrador |
| `POST /imports/:id/confirm` | admin | Revalida dentro de la transacción y crea guías, recorrido y paradas; si los totales no coinciden exige `acceptTotalsMismatch` |
| `GET /routes` | admin: todos; repartidor: los suyos | Filtros por fecha, repartidor y estado |
| `GET /routes/current` | repartidor | Recorrido abierto, con paradas y guías completas en un solo pedido |
| `GET /routes/:id` | admin o dueño | Detalle |
| `PATCH /routes/:id` | admin | Cambiar repartidor, solo en `ASSIGNED` |
| `POST /routes/:id/receipt` | dueño o admin | Marca recibidas y faltantes; pasa a `IN_PROGRESS` |
| `POST /shipments/:id/attempts` | dueño o admin | Intento, con cobro opcional, en una transacción |
| `POST /shipments/:id/collections` | dueño o admin | Cobro posterior a la entrega |
| `POST /collections/:id/void` | dueño o admin, antes del cierre | Anulación con motivo |
| `POST /routes/:id/close` | dueño o admin | Calcula la rendición y la guarda congelada |
| `GET /routes/:id/settlement` | dueño o admin | JSON; el portal arma el Excel |
| `GET /shipments/:id/history` | admin o dueño | Historial de la guía |

### 3.3 Validación de filas

**Bloquean:**

- sin guía;
- guía repetida en el archivo;
- guía ya importada (se informa en qué planilla);
- importe inválido o negativo;
- bultos < 1;
- sin dirección ni coordenadas.

**Advierten, sin bloquear:**

- sin coordenadas ni plus code;
- coordenadas fuera de Paraguay;
- importe no redondo;
- número de orden repetido;
- moneda asumida PYG por el `$`;
- peso sin unidad.

**Normalización:**

- `Coordenadas: (-25468357 -56468470)` → `-25.468357, -56.468470`. Supone 6 decimales; se valida
  con el rango geográfico de Paraguay.
- Detección de plus codes.
- Unificación de variantes de localidad (`CORONEL OVIEDO`, `Coronel Oviedo`, `Coronel oviedo`).

**Totales:** guías, bultos e importe leídos contra los declarados; una diferencia exige aceptación
explícita al confirmar.

### 3.4 Archivos

| Archivo | Cambio |
| --- | --- |
| [packages/shared/src/rbac/roles.ts](../packages/shared/src/rbac/roles.ts) | Permisos `logistics:manage` (ADMIN), `logistics:read` (ADMIN, COURIER) y `logistics:execute` (ADMIN, COURIER). `hasPermission` deriva los permisos del rol, así que los tokens ya emitidos siguen funcionando. |
| `packages/shared/src/logistics/contract.ts` (nuevo) | Estados, motivos y etiquetas |
| [packages/shared/src/events/outbox.ts](../packages/shared/src/events/outbox.ts) | Eventos `orders.logistics.route_assigned` y `orders.logistics.route_closed`, sin datos personales |
| `apps/orders-svc/prisma/schema.prisma` + migración | Tablas y enums de la sección 3.1, más el índice único parcial en SQL |
| `apps/orders-svc/src/modules/logistics/` (nuevo) | `shipment-normalizer.ts` (funciones puras), `import-service.ts`, `route-service.ts`, `execution-service.ts`, `settlement.ts` (cálculo puro), `logistics-access.ts` (propiedad), `logistics-presenter.ts` |
| `apps/orders-svc/src/routes/logistics.ts` (nuevo) | Se registra en [server.ts](../apps/orders-svc/src/server.ts) junto a `registerOrderRoutes`, detrás del interruptor; reutiliza `createIdempotencyMiddleware` y el rate limiter |
| `apps/orders-svc/src/env.ts` | `LOGISTICS_ENABLED`, `LOGISTICS_PII_RETENTION_DAYS` |
| `apps/orders-svc/src/workers/logistics-pii-eraser.ts` (nuevo) | Borra nombre, teléfono, dirección y coordenadas N días después del cierre. Mismo patrón que [customer-data-eraser.ts](../apps/orders-svc/src/modules/privacy/customer-data-eraser.ts) |
| [apps/orders-svc/src/swagger.ts](../apps/orders-svc/src/swagger.ts) | Endpoints nuevos; lo cubre el test de contrato OpenAPI existente |
| `apps/notify-svc` (plantillas) | Push "Te asignaron un recorrido de N entregas" |
| [docs/contexto-funcional-privacidad-y4pido.md](contexto-funcional-privacidad-y4pido.md) | Agregar los datos de destinatarios externos y su retención |

**Tiempo real en fase 1:** solo el aviso de recorrido asignado, por push. El portal actualiza el
seguimiento cada 30 s. Los sockets para logística quedan como mejora.

## 4. App de repartidores (`y4pido_repartidor`)

Todo va en un módulo nuevo, `lib/features/logistics/`, con la misma separación en capas que
`deliveries/` (domain, data, presentation). En el código existente solo se toca:

- `lib/features/deliveries/presentation/pages/courier_shell_page.dart`: se agrega
  `route('Recorrido')` a `_CourierSection` y su caso en `_pageFor`.
- `lib/core/location/external_map_launcher.dart`: se agrega `openSearch(query)` con la URL de
  búsqueda de Google Maps.

| Tarea | Contenido |
| --- | --- |
| A-1 Dominio y datos | Entidades (recorrido, parada, guía, intento, cobro, rendición); `LogisticsRepository` con versión real (Dio) y versión de prueba. Se reutilizan el cliente HTTP, el renovador de sesión y `lib/core/network/problem_details.dart`. |
| A-2 Envíos seguros | Cada acción genera el identificador de operación y la `Idempotency-Key` antes de enviar. Si falla la red, queda "pendiente de envío" y se reintenta con los mismos datos. Las pendientes se guardan en almacenamiento seguro, copiando el patrón de `y4pido_app/lib/features/orders/data/storage/order_attempt_store.dart`. |
| A-3 Pantalla Recorrido | Resumen: pendientes, entregadas, no entregadas, cobrado contra esperado. Aviso para recibir si falta. Paradas en orden con filtros (pendientes, hechas, todas) y búsqueda por guía o nombre. Estado vacío si no hay recorrido. |
| A-4 Recepción | Guías agrupadas por remitente con bultos; "marcar todo recibido", marcar faltantes y confirmar. |
| A-5 Detalle de parada | Dirección y referencias; "Abrir en Maps" (ruta o búsqueda); por guía, "Entregado" (importe precargado, nota obligatoria si difiere) o "No entregado" (motivo y nota). Anular cobro con motivo. |
| A-6 Cierre | Resumen, lista "a devolver", faltantes, diferencias; confirmación; después, rendición en solo lectura. |
| A-7 Viewmodel | Estado del recorrido con Riverpod y aplicación optimista de acciones, conciliada con la respuesta del servidor. |
| A-8 Offline (solo si se pide) | Base local, cola persistente y sincronización. Fuera del supuesto S4. |

Se reutilizan `DeliveryStatusChip`, `AppBottomActionBar`, `AppToast`, el formateador de moneda y los
tokens de UI. La pantalla de entregas actual no se modifica.

## 5. Portal web (`y4pido_comercio`)

| Tarea | Contenido |
| --- | --- |
| P-1 Menú y acceso | Ítem "Logística" solo para admin en `app/components/dashboard-shell.tsx`, detrás de una variable de entorno. Rutas proxy `app/api/logistics/...` con el mismo patrón de sesión que `app/api/products/import/route.ts`. |
| P-2 Plantilla y lector | Descarga de la plantilla `.xlsx` (como la de productos) y lector Excel/CSV con ExcelJS, ya instalado, que produce filas en JSON. Lee el encabezado: número de planilla, fecha y totales declarados. |
| P-3 Revisión | Resumen declarado contra leído (guías, bultos, importe, paradas). Tabla con errores y advertencias por fila, filtro "solo con problemas", excluir/incluir, selector de repartidor y fecha. Confirmar o descartar. |
| P-4 Lista | Recorridos por fecha y estado, con avance. |
| P-5 Seguimiento | Avance por parada y guía, intentos, cobros e historial; refresco cada 30 s; cambiar repartidor antes de iniciar. |
| P-6 Rendición | Vista y exportación a `.xlsx` y CSV, con tres hojas: resumen; entregadas con cobro; a devolver y faltantes. El formato final depende de qué pida Fixy. |
| P-7 Adaptador PDF (opcional) | Lee el PDF de Fixy y lo convierte al mismo JSON. El control de totales lo hace confiable; los datos de plantilla del encabezado se muestran como advertencia. Solo si Fixy no exporta Excel. |

### Columnas propuestas de la plantilla

Encabezado: planilla, fecha, total importe, total guías, total bultos, total paradas.

Filas: guia, orden, remito, remitente, destinatario, direccion, localidad, bultos, peso, cobrar,
telefono (opcional), latitud (opcional), longitud (opcional), observaciones.

## 6. Orden de trabajo

```
H0 Fijar supuestos + armar fixture anonimizado de la planilla 16523
 │
H1 API base: migración, permisos, contrato, importación y confirmación, lectura de recorridos
 ├──────────────────────────┐
H2 API ejecución:              H3 Portal: P-1 a P-4 (contra H1)
recepción, intentos, cobros,      │
cierre, rendición, historial,  A-1 y A-3 con la versión de prueba (en paralelo)
eventos, borrado
 │
H4 App completa (A-2 a A-7) + Portal P-5 y P-6
 │
H5 Piloto: una planilla real de punta a punta, ajustes, docs, despliegue con interruptor
```

Tamaño relativo, sin fechas: H1 y H2 son lo más pesado; H4, mediano; H3, chico a mediano; H0 y H5,
chicos, pero el piloto no se saltea.

**Fixture:** el PDF real tiene nombres y direcciones de personas. No se sube al repositorio; se arma
una copia con datos ficticios que conserve los problemas: órdenes repetidas, importes no redondos,
los tres formatos de dirección y los totales.

### Despliegue

1. Migración aditiva en `orders-svc` (solo tablas nuevas).
2. Desplegar `packages/shared` y los cuatro servicios para que los permisos queden alineados.
3. Encender `LOGISTICS_ENABLED` en un ambiente de prueba y correr el piloto.
4. Publicar la app de repartidores y el portal con la sección oculta hasta habilitar el interruptor.
5. Encender en producción.

Rollback: apagar el interruptor. Las tablas quedan sin uso y no afectan pedidos.

## 7. Pruebas

### API — unitarias

- Normalizador: coordenadas sin punto, plus codes, variantes de localidad, importes.
- Agrupación en paradas.
- Cálculo de rendición: anulaciones, cobro parcial, entregada sin cobro.
- Matriz de permisos y propiedad.

### API — contra PostgreSQL real

Mismo esquema que `apps/orders-svc/tests/integration/order-flow-corrections.pg.test.ts`.

- Importar el fixture: 115 guías y totales cuadrados.
- Reimportar la misma planilla o una guía suelta después de 24 h: rechazo.
- Dos confirmaciones simultáneas: una sola gana.
- Intento y cobro repetidos con el mismo identificador: un solo registro.
- Intento contra recorrido cerrado: 409.
- Cierre concurrente con un cobro: el cobro entra o se rechaza, nunca queda fuera del cálculo.
- Un repartidor no puede leer el recorrido de otro.
- Borrado de datos personales pasada la retención.
- Corte de jornada a medianoche de America/Asuncion.

### Regresión de lo actual

- Suites existentes en verde y `pnpm contract:check`.
- Con guías cargadas no cambian: la carga de repartidores
  (`countActiveAssignmentsByCourierIds` en `order-repository.ts`), el resumen diario, la lista de
  pedidos del repartidor ni el barrido de ofertas.
- Con el interruptor apagado, las rutas nuevas devuelven 404.

### App de repartidores

- Lectura de respuestas del API.
- URL de búsqueda en Maps.
- Envío pendiente que se reintenta con el mismo identificador.
- Widgets de recorrido, recepción, parada y cierre.
- Pruebas actuales de entregas en verde.

### Portal

El portal no tiene pruebas hoy. Como mínimo: lector de planillas y generación del Excel de rendición.

## 8. Criterios de terminado

- El fixture se importa, se revisa y se confirma, con totales cuadrados.
- Un repartidor recibe, entrega, marca no entregadas, cobra y cierra.
- La rendición exportada coincide con la suma de cobros y con la lista "a devolver".
- Reintentar cualquier acción no duplica nada.
- Los pedidos de Y4pido funcionan igual con el módulo encendido y apagado.
- El piloto con una planilla real se completa sin intervención manual en la base.

## 9. Pendientes con el cliente

Bloquean una tarea concreta:

| Pregunta | Afecta |
| --- | --- |
| ¿Fixy puede exportar Excel o CSV, o solo PDF? | Si entra P-7 |
| ¿Qué pide Fixy al rendir (por planilla o por día, formato, quién acepta diferencias)? | P-6 |
| ¿Qué motivos de no entrega se usan? | Datos del contrato, no código |

Se pueden resolver durante la fase:

- Retención de datos de destinatarios (`LOGISTICS_PII_RETENTION_DAYS`).
- Si el repartidor sigue recibiendo pedidos de Y4pido durante el recorrido (S6).
- Cómo se contacta al destinatario si la planilla no trae teléfono.
- Porcentaje habitual de guías no entregadas (decide si adelantar devoluciones de fase 2).

## 10. Fuera de fase 1

- **Fase 2:** devoluciones con constancia, reintentos en otro día y reasignación de guías,
  correcciones con aprobación después del cierre, transferencias declaradas, evidencia de entrega,
  modo sin conexión, vínculo con pedidos internos de Y4pido, edición de filas en la revisión.
- **Después, solo si hace falta:** optimización de rutas, geocodificación, integración con API de
  Fixy, remuneración del repartidor, conciliación bancaria, stock.
