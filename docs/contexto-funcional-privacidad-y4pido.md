# Contexto funcional y de tratamiento de datos de Y4pido

> Documento técnico de referencia para redactar la política de privacidad, los términos y condiciones, la ficha de Google Play/App Store, los contratos con proveedores y los procedimientos internos de atención de derechos.

## 1. Identificación del relevamiento

- **Producto:** Y4pido / ApiPedidos.
- **Repositorio analizado:** backend `Y4pido-api`.
- **Fecha del relevamiento:** 19 de octubre de 2026.
- **Commit de referencia:** `3097f85`.
- **Servicios incluidos:** autenticación, comercios y repartidores, catálogo, pedidos, tracking, notificaciones y feedback.
- **Aplicaciones mencionadas por el repositorio:** app de clientes y app de repartidores; también existen funciones para comercios y administradores.

Este documento describe lo que implementa el código. No es en sí mismo una política de privacidad ni asesoramiento jurídico. Debe complementarse con la jurisdicción aplicable, la identidad legal del responsable, los proveedores realmente activos en producción y una revisión separada de las apps móviles y de cualquier panel web.

## 2. Límites y supuestos

### Confirmado directamente en este backend

- Datos almacenados en PostgreSQL y Redis.
- Endpoints, permisos, validaciones y roles.
- Flujos de autenticación, pedidos, ubicación del repartidor, notificaciones y borrado.
- Proveedores que el backend puede utilizar: Google Sign-In, Firebase Cloud Messaging, SMTP, Resend o Brevo.
- Retenciones implementadas en código cuando existe un vencimiento o una purga.
- Información transmitida entre los microservicios y por WebSocket.

### Mencionado, pero no verificable sin revisar las apps cliente

El texto legal incluido en el backend y la guía para Flutter afirman que las apps:

- usan ubicación precisa del cliente solo cuando este elige su ubicación o abre el mapa;
- usan ubicación precisa del repartidor mientras la app está abierta y tiene una entrega activa;
- no recopilan ubicación en segundo plano;
- muestran mapas de OpenStreetMap;
- utilizan los servicios de geocodificación del sistema operativo, Google en Android y Apple en iOS;
- guardan credenciales de sesión en almacenamiento seguro del dispositivo;
- conservan localmente carrito, caché y token FCM hasta el cierre de sesión o borrado.

Estas afirmaciones deben verificarse en los repositorios móviles antes de incorporarlas como garantías definitivas en una política pública.

### Dependiente de la configuración de producción

- El repositorio admite despliegue en Railway y en Render, pero el código local no confirma cuál contiene los datos reales.
- El blueprint de Render ubica PostgreSQL y Redis en Ohio y configura Firebase para push. La infraestructura Railway declara servicios en `ams`, pero las bases, regiones y variables se administran por fuera de ese archivo.
- El proveedor de correo activo puede ser SMTP, Resend, Brevo o ninguno.
- Google Sign-In puede estar habilitado o deshabilitado según `GOOGLE_CLIENT_IDS`.
- No se puede determinar desde el repositorio la retención de backups, logs de la plataforma cloud, monitoreo externo o soporte.

## 3. Descripción general del producto

Y4pido es una plataforma de pedidos y entregas que conecta cuatro tipos de actores:

| Actor | Funciones principales |
|---|---|
| Cliente | Explorar comercios y catálogos, crear pedidos de catálogo o mandados libres, elegir entrega o retiro, informar dirección, ubicación y forma de pago, seguir el pedido, recibir mensajes y notificaciones, valorar la app y eliminar su cuenta. |
| Comercio | Administrar su perfil y catálogo, consultar sus pedidos, confirmar o modificar pedidos, actualizar estimaciones, administrar repartidores favoritos y, en determinados casos, asignar repartidores. |
| Repartidor | Administrar disponibilidad, mantener presencia online, recibir ofertas, aceptar o rechazar entregas, consultar pedidos asignados, actualizar estados y estimaciones, compartir ubicación temporal y enviar mensajes operativos al cliente. |
| Administrador | Gestionar usuarios, roles, comercios y repartidores; consultar y administrar pedidos; enviar notificaciones de prueba; y resolver solicitudes web de eliminación de cuenta. |

La lectura pública de comercios y productos funciona sin una cuenta. El resto de las funciones requiere autenticación.

## 4. Arquitectura y componentes

| Componente | Responsabilidad | Almacenamiento principal |
|---|---|---|
| `auth-svc` | Registro, login, Google Sign-In, sesiones, recuperación de contraseña, usuarios, roles, comercios, repartidores, favoritos y solicitudes de eliminación. | PostgreSQL `auth`, Redis para rate limiting, idempotencia, eventos y presencia. |
| `products-svc` | Catálogo de productos/servicios, disponibilidad, búsqueda, importación Excel y actualizaciones en tiempo real. | PostgreSQL `products`, Redis para idempotencia y rate limiting. |
| `orders-svc` | Pedidos, mandados libres, importes, asignación, ofertas, estados, mensajes, ubicación y eventos en tiempo real. | PostgreSQL `orders`, Redis para tracking temporal, presencia, idempotencia, jobs y eventos. |
| `notify-svc` | Tokens de dispositivos, notificaciones push/WebSocket, email de recuperación, logs de entrega y valoraciones. | PostgreSQL `notify`, Redis/BullMQ para colas y streams. |
| `packages/shared` | RBAC, logs, métricas, errores, idempotencia, presencia y contratos compartidos. | No aplica por sí solo. |

Los servicios validan los access tokens consultando `auth-svc`. También realizan consultas internas a `auth-svc` para resolver nombres, emails, teléfonos, perfiles de comercio, perfiles de repartidor y disponibilidad online.

## 5. Inventario funcional detallado

### 5.1 Registro, cuenta e inicio de sesión

- Registro con email y contraseña.
- Registro público limitado al rol `CUSTOMER`.
- Creación de cuentas de comercio, repartidor o administrador por un administrador.
- Login con email y contraseña.
- Login/alta con Google mediante un ID token.
- Si Google entrega un email verificado ya registrado, la identidad se vincula a la cuenta existente.
- Si Google crea una cuenta nueva, se guarda el identificador `googleSub`, el email y, cuando existe, el nombre como apodo.
- Access token JWT con duración predeterminada de 15 minutos.
- Refresh token JWT con duración predeterminada de 7 días, rotación y detección de reutilización.
- Cierre de sesión mediante revocación del refresh token.
- Consulta del perfil propio.
- Edición del apodo/nombre y teléfono.
- Recuperación de contraseña con código de seis dígitos por email.
- El código vence a los 30 minutos, admite cinco intentos y un pedido nuevo invalida el anterior.
- El cambio de contraseña revoca todas las sesiones existentes.

### 5.2 Administración de usuarios y roles

- Roles disponibles: `ADMIN`, `MERCHANT`, `COURIER` y `CUSTOMER`.
- Un usuario puede tener más de un rol.
- Administradores pueden listar usuarios, cambiar email/nombre/teléfono/asociación con comercio, cambiar contraseñas, asignar o quitar roles, desactivar y reactivar cuentas.
- El permiso `auth.users:read` también está asignado actualmente a `CUSTOMER` y `MERCHANT`. Como `GET /users` no limita el resultado por actor, cualquier cliente autenticado puede listar o consultar por id perfiles con email, apodo y teléfono. Esto parece una exposición excesiva y debe corregirse.
- La ruta administrativa `DELETE /users/:userId` **desactiva** la cuenta, pero no la anonimiza ni inicia el borrado distribuido.
- Las asignaciones y remociones de roles generan eventos de auditoría con usuario afectado, roles, actor y fecha.

### 5.3 Comercios

- Alta, lectura, actualización y eliminación de comercios.
- Datos: nombre, email de contacto, costo de entrega, estado abierto/cerrado, confirmación automática de pedidos y metadatos JSON libres.
- Asociación de un usuario como propietario o personal del comercio.
- La lectura pública muestra id, nombre, costo de entrega, estado y metadatos; oculta email de contacto y configuración de confirmación automática.
- Cada comercio puede mantener una lista de repartidores favoritos.

### 5.4 Repartidores

- Alta de perfil vinculada a un usuario.
- Datos: nombre, disponibilidad y metadatos JSON libres.
- Presencia online inferida a partir de una conexión WebSocket vigente.
- La presencia usa un identificador de conexión y expira en Redis, por defecto, a los 90 segundos si no se renueva.
- Los repartidores son universales y no quedan vinculados en exclusiva a un comercio.

### 5.5 Catálogo

- Catálogo separado por comercio.
- Ítems de tipo producto o servicio.
- Datos: número de catálogo, SKU, nombre, descripción, precio, moneda, disponibilidad y metadatos JSON.
- Estados de disponibilidad: disponible, pausado, sin stock o inactivo.
- Búsqueda por nombre o SKU y filtros por comercio, tipo y disponibilidad.
- Navegación pública sin cuenta; los invitados no reciben referencias expandidas con datos de contacto del comercio.
- Creación, actualización y eliminación por comercio o administrador según permisos.
- Importación de un archivo `.xlsx` de hasta 5 MB, procesado en memoria, con creación parcial de filas válidas.
- El contenido válido de la planilla se transforma en registros de catálogo; el archivo original no se guarda como archivo.
- Emisión de eventos WebSocket de creación, actualización, eliminación o importación de catálogo.

### 5.6 Pedidos de catálogo

- Creación de pedidos con productos o servicios validados contra el catálogo.
- Modalidades `DELIVERY` y `PICKUP`.
- Datos posibles: comercio, productos/servicios, cantidades, precios, moneda, dirección, referencia, coordenadas, teléfono, notas, método de pago y efectivo disponible.
- El backend calcula subtotal, costo de entrega y total.
- Si la app informa un costo de entrega distinto al vigente, el pedido se rechaza para evitar cambios sorpresivos.
- Métodos declarados: efectivo o transferencia.
- En efectivo puede guardarse “pago con” y calcularse el vuelto.
- No existe integración con tarjetas, bancos ni procesadores de pago en este repositorio.
- No se guardan números de tarjeta, CVC, cuenta bancaria ni comprobantes.
- En `PICKUP`, no se asigna repartidor.
- En `DELIVERY`, el comercio puede confirmar manualmente o activar confirmación automática.

### 5.7 Mandados o pedidos libres

- Cotización según distancia en línea recta entre origen y destino.
- Creación sin comercio ni catálogo integrado.
- Datos: etiqueta y dirección de origen, coordenadas de origen, descripción libre de lo solicitado, dirección y coordenadas de destino, teléfono, notas, moneda y forma de pago.
- El costo de entrega es estimado al inicio.
- El precio final puede ser confirmado posteriormente por el repartidor asignado o un administrador.
- Los textos libres pueden contener datos personales o sensibles no previstos por el formulario.

### 5.8 Estados, historial y cancelación

- Estados: colocado, confirmado, asignado, retirado, entregado y cancelado.
- Cada cambio guarda estado anterior, estado nuevo, usuario que lo realizó y fecha.
- Se mantiene un historial de estimaciones de entrega, incluyendo actor y rol que hizo el cambio.
- El cliente puede cancelar su pedido mientras el flujo lo permite.
- Comercios o administradores pueden borrar completamente un pedido mediante el endpoint correspondiente.
- El borrado del pedido elimina en cascada mensajes, historial, ofertas y jobs vinculados en la base de pedidos, pero deja un evento mínimo de borrado durante la retención del outbox.

### 5.9 Asignación automática y ofertas

- Solo participan repartidores con cuenta activa, rol de repartidor, disponibilidad habilitada y presencia WebSocket vigente.
- Para pedidos de comercio se prioriza el grupo de repartidores favoritos cuando existe.
- Dentro del grupo elegible se prioriza a quien tenga menos pedidos activos; los empates se resuelven aleatoriamente.
- Las ofertas se realizan de forma secuencial, tienen vencimiento y pueden aceptarse o rechazarse.
- Si nadie acepta, el sistema inicia rondas nuevas.
- Se conserva información sobre oferta, repartidor, comercio favorito/no favorito, ronda, secuencia, respuesta y fechas.
- El endpoint y el WebSocket de oferta entregan al repartidor candidato una representación completa del pedido antes de que acepte. Esta representación puede incluir dirección, coordenadas, teléfono, notas, pago y descripción del mandado.

Este último punto amplía el grupo de destinatarios: no solo ve los datos el repartidor finalmente asignado, sino también cada repartidor al que se le ofrece el pedido mientras la oferta está vigente.

### 5.10 Ubicación y tracking

#### Ubicación elegida por el cliente

- En pedidos de catálogo se puede guardar una coordenada de entrega junto con dirección y referencia.
- En mandados se guardan coordenadas de origen y destino dentro del pedido.
- Estas coordenadas quedan persistidas en PostgreSQL hasta el borrado del pedido o la anonimización posterior a la eliminación de la cuenta.

#### Ubicación del repartidor

- El repartidor asignado puede actualizar su ubicación durante una entrega activa.
- Campos posibles: latitud, longitud, precisión, rumbo, velocidad, fecha de captura y fecha de recepción.
- Solo se conserva la última muestra en Redis; no hay una tabla de historial de recorridos.
- La muestra vence por defecto a los 120 segundos.
- También se elimina cuando el pedido se entrega, cancela o borra.
- Puede verla el cliente del pedido, el comercio, el repartidor asignado y un administrador.
- Se transmite en tiempo real a los participantes autorizados de la sala WebSocket del pedido.

### 5.11 Mensajes operativos

- Comunicación unidireccional del repartidor asignado al cliente.
- Mensajes predefinidos: llegando, dirección no encontrada, demora por tráfico e inconveniente de entrega.
- Mensaje libre de hasta 300 caracteres.
- Solo puede enviarse durante una entrega activa.
- Se guarda el texto, tipo, pedido, remitente, repartidor y fecha.
- Solo el cliente propietario consulta el historial mediante la API.
- El texto también viaja por outbox/Redis y se usa como cuerpo de una notificación push.
- El texto libre puede incluir accidentalmente nombres, direcciones u otros datos personales.

### 5.12 Tiempo real

- Socket.IO autentica las conexiones mediante token.
- Salas privadas por usuario, comercio, repartidor, administrador y pedido.
- Los eventos de pedido contienen un snapshot completo del pedido y su historial.
- Los snapshots llegan al cliente, comercio, repartidor asignado y administradores relacionados.
- Los candidatos a una oferta reciben un snapshot completo del pedido ofrecido.
- El catálogo emite eventos generales de disponibilidad sin datos personales directos.
- El servicio de notificaciones mantiene una sala privada por usuario.

### 5.13 Notificaciones

- Registro y eliminación de tokens FCM para Android, iOS o web.
- Envío push mediante Firebase Cloud Messaging cuando está configurado.
- Entrega alternativa en tiempo real mediante WebSocket.
- Notificaciones por creación, oferta, asignación, cambios de estado, estimación, precio y mensajes del repartidor.
- Aviso push de recuperación de contraseña sin incluir el código.
- El código de recuperación se envía por email mediante SMTP, Resend o Brevo, según configuración.
- Cola BullMQ con hasta cinco intentos y backoff exponencial.
- Eliminación automática de tokens que Firebase identifica como inválidos o no registrados.
- Registro de cada entrega con usuario, canal, plantilla, título, cuerpo, datos adicionales, estado, error y cantidad de reintentos.
- Endpoint de notificación de prueba para roles con permiso; recibe un usuario destinatario, título, cuerpo y datos arbitrarios.
- El rol `MERCHANT` también tiene `notifications:send`, por lo que actualmente un comercio puede dirigir una notificación de prueba arbitraria a cualquier `userId` conocido.

### 5.14 Valoraciones

- Clientes y repartidores pueden enviar una puntuación de 1 a 5.
- Comentario opcional de hasta 500 caracteres.
- Se guarda el tipo de usuario, la fecha informada por el cliente y una clave de idempotencia opcional.
- No existe en este backend un endpoint público para listar, editar o eliminar una valoración individual.

### 5.14 bis Distribución logística (módulo en desarrollo, apagado por defecto)

> Se agrega con `LOGISTICS_ENABLED=true` en `orders-svc`. Mientras está apagado no se registran sus
> rutas ni corre su borrado periódico.

- Un administrador carga planillas de recorrido de una empresa de logística (primer caso: Fixy). Cada
  fila es una guía de un paquete vendido por terceros (por ejemplo, Dropi), con destinatario,
  dirección, localidad, bultos, peso e importe a cobrar contra entrega.
- **Los destinatarios no tienen cuenta en Y4pido** ni aceptaron sus términos: sus datos llegan de la
  empresa de logística para que un repartidor entregue el paquete.
- El repartidor asignado ve el recorrido completo con nombre, dirección, coordenadas y teléfono (si la
  planilla lo trae), registra intentos (resultado, motivo, nota libre, hora y ubicación opcional) y
  cobros en efectivo (importe y nota).
- Al cerrar el recorrido se congela una rendición con números de guía, remitentes, bultos e importes,
  **sin datos de destinatarios**.
- Todo cambio queda en un historial permanente (`LogisticsAuditLog`) con responsable, rol y fecha; ese
  historial guarda ids, estados e importes, no datos de destinatarios.
- Los eventos `orders.logistics.*` llevan ids y cantidades, nunca datos de destinatarios.

### 5.15 Páginas legales y solicitud web de eliminación

- Página pública de política de privacidad en `/legal/privacidad`.
- Página y formulario público en `/legal/eliminar-cuenta`.
- El formulario recoge email y motivo opcional.
- Guarda si el email coincidía con una cuenta al momento del envío, pero muestra la misma respuesta exista o no la cuenta.
- Límite de cinco envíos por IP cada 15 minutos y campo trampa para bots.
- Un administrador puede listar y resolver solicitudes.
- Resolver como `COMPLETED` anonimiza la cuenta y emite el evento de borrado; `REJECTED` solo cierra la solicitud.
- El código no envía automáticamente un email de confirmación al solicitante ni verifica que controle el email. La página dice que el equipo podrá contactarlo, por lo que actualmente depende de un proceso manual externo.

## 6. Inventario de datos personales

| Categoría | Datos concretos | Origen | Uso principal | Dónde se guarda |
|---|---|---|---|---|
| Identidad y contacto | Email, apodo/nombre, teléfono, nombre de repartidor, email de contacto del comercio. | Usuario, Google o administrador. | Cuenta, contacto, entrega, referencias internas y soporte. | PostgreSQL `auth`; algunos datos se replican transitoriamente en tokens, respuestas y eventos. |
| Credenciales | Hash de contraseña, `googleSub`, JWT, hash de refresh token, hash de código/token de recuperación. | Usuario, Google y backend. | Autenticación y seguridad. | PostgreSQL `auth`; JWT en cliente y en tránsito. |
| Sesión y seguridad | IP, user-agent, identificadores de token, fechas de creación/revocación/expiración, intentos de recuperación. | Solicitud HTTP/dispositivo. | Sesiones, detección de abuso y auditoría. | PostgreSQL `auth`, Redis y logs. |
| Rol y organización | Roles, comercio asociado, perfil de repartidor, disponibilidad, favoritos, actor que asignó un rol. | Administrador, comercio y usuario. | Control de acceso y operación. | PostgreSQL `auth`, Redis para presencia. |
| Pedidos e historial de compra | Ítems, cantidades, comercio, importes, moneda, tipo de entrega, estado, fechas, estimaciones e historial. | Cliente, comercio, repartidor y backend. | Procesar y documentar pedidos. | PostgreSQL `orders`; copias temporales en outbox, Redis, colas e idempotencia. |
| Pago declarado | Efectivo o transferencia, monto con el que pagará y vuelto calculado. | Cliente. | Coordinar el cobro fuera de la plataforma. | PostgreSQL `orders`; eventos y respuestas temporales. |
| Dirección y ubicación del cliente | Dirección, referencia, coordenadas de entrega, origen y destino del mandado. | Cliente/app. | Preparación, retiro, entrega y cálculo de distancia. | PostgreSQL `orders`; snapshots, eventos e idempotencia. |
| Ubicación del repartidor | Latitud, longitud, precisión, rumbo, velocidad y timestamps. | App de repartidor. | Tracking de una entrega activa. | Redis hasta 120 segundos y transmisión WebSocket; no hay historial persistente dedicado. |
| Presencia online | Id de repartidor e id de conexión Socket.IO. | Conexión WebSocket. | Determinar disponibilidad operativa para ofertas. | Redis hasta 90 segundos sin renovación. |
| Comunicaciones | Tipo y texto de mensajes operativos; motivo de baja; comentarios de feedback; notas y descripciones libres. | Usuario/repartidor. | Coordinar entrega, soporte y mejora. | PostgreSQL en `orders`, `auth` y `notify`; copias temporales en eventos/colas. |
| Dispositivo | Token FCM, plataforma y última actividad. | App/dispositivo. | Notificaciones push. | PostgreSQL `notify`; token enviado a Firebase al notificar. |
| Notificaciones | Destinatario, plantilla, título, cuerpo, datos de pedido, estado, error y reintentos. | Eventos internos y operadores. | Informar cambios y auditar entregas. | PostgreSQL `notify` y Redis/BullMQ. |
| Feedback | Tipo de usuario, puntuación, comentario y fecha. | Cliente o repartidor. | Medir experiencia y mejorar el producto. | PostgreSQL `notify`. |
| Datos técnicos | IP, método, ruta, headers, user-agent, request id, estado, tiempo de respuesta, errores y métricas agregadas. | HTTP, WebSocket e infraestructura. | Seguridad, diagnóstico, rate limiting y observabilidad. | Logs de aplicación/plataforma, Redis y métricas en memoria. |
| Catálogo y metadatos | Contenido comercial y objetos JSON libres de comercios, repartidores y productos. | Comercio/administrador. | Mostrar y operar el catálogo. | PostgreSQL `auth` y `products`. |
| Solicitud de derechos | Email, motivo, cuenta coincidente, estado, fechas y administrador que resolvió. | Formulario público y administrador. | Gestionar y demostrar una solicitud de eliminación. | PostgreSQL `auth`. |
| Destinatarios de envíos de terceros (logística) | Nombre, teléfono si viene en la planilla, dirección, localidad, plus code, coordenadas, notas de entrega; fila original de la planilla. | Planilla de la empresa de logística cargada por un administrador. | Entregar el paquete y cobrar contra entrega. | PostgreSQL `orders` (`Shipment`, `RouteStop`, `ShipmentImportRow`, notas de `DeliveryAttempt` y `Collection`). |

### Campos libres que requieren especial cuidado

Los siguientes campos permiten texto u objetos arbitrarios y podrían contener información personal no esperada:

- `Merchant.metadata`.
- `Courier.metadata`.
- `Product.metadata`.
- `Order.notes`.
- `Order.customRequest.productDescription`.
- Etiquetas y direcciones de origen/destino.
- Mensaje operativo `OTHER`.
- Comentario de feedback.
- Motivo de solicitud de eliminación.
- `data` de una notificación manual de prueba.

La política debería advertir que no se envíen datos sensibles innecesarios. Internamente conviene definir esquemas cerrados para los metadatos y reglas de moderación/minimización.

## 7. Finalidades observadas en el código

- Crear, autenticar y proteger cuentas.
- Mantener sesiones y prevenir reutilización de credenciales.
- Administrar permisos y relaciones entre usuarios, comercios y repartidores.
- Mostrar comercios, productos y servicios.
- Crear, calcular, preparar, asignar, seguir, entregar, cancelar y auditar pedidos.
- Calcular costo aproximado de un mandado según sus coordenadas.
- Determinar qué repartidores están operativos y distribuirles ofertas.
- Mostrar al cliente la última ubicación del repartidor durante la entrega.
- Enviar comunicaciones operativas y notificaciones transaccionales.
- Recuperar contraseñas.
- Evitar operaciones duplicadas mediante claves de idempotencia.
- Prevenir abuso mediante límites por IP.
- Diagnosticar errores, medir disponibilidad y observar rendimiento.
- Recibir valoraciones para mejorar la experiencia.
- Gestionar solicitudes de eliminación de cuenta.
- Conservar información de pedidos que el propio texto legal atribuye a obligaciones contables y fiscales.

No se observan en este backend funciones de publicidad, perfiles de marketing, venta de datos, tracking publicitario, analítica de terceros, contactos, cámara, micrófono ni acceso a archivos personales. Esto debe confirmarse en las apps cliente.

## 8. Destinatarios y acceso a los datos

### Dentro de Y4pido

- **Cliente:** sus propios pedidos, mensajes y ubicación actual del repartidor.
- **Cliente autenticado:** por la configuración RBAC actual también puede consultar el listado general de usuarios con email, apodo y teléfono. Se considera un hallazgo a corregir, no un acceso recomendado.
- **Comercio:** pedidos asociados a su comercio y sus datos de entrega.
- **Repartidor asignado:** pedido asignado, datos necesarios para retiro/entrega y tracking.
- **Repartidor candidato:** snapshot completo del pedido mientras tiene una oferta pendiente, incluso antes de aceptar.
- **Administrador:** capacidad amplia para consultar usuarios, perfiles, pedidos y solicitudes de baja.
- **Microservicios:** `auth-svc` entrega referencias de usuarios, comercios y repartidores a los demás servicios mediante un endpoint interno.

### Proveedores o terceros potenciales

| Destinatario | Datos enviados | Motivo | Estado en el repositorio |
|---|---|---|---|
| Google Sign-In | ID token; desde Google se recibe identificador, email verificado y nombre opcional. | Login/registro. | Opcional según configuración. |
| Firebase Cloud Messaging | Token FCM, título, cuerpo y datos de navegación del pedido/notificación. | Push. | El blueprint de Render lo configura; en otros entornos puede estar en modo `noop`. |
| SMTP / Resend / Brevo | Email del destinatario, remitente, asunto, código de recuperación y contenido del mensaje. | Recuperación de contraseña. | Solo uno puede estar activo; debe confirmarse en producción. |
| Railway o Render | Datos alojados, tráfico, logs y backups según el despliegue real. | Infraestructura cloud. | Ambos están soportados; confirmar cuál es responsable del entorno real y sus regiones. |
| PostgreSQL/Redis administrados | Todos los datos persistidos o temporales correspondientes. | Base de datos, cache, streams y colas. | Proveedor concreto dependiente del despliegue. |
| OpenStreetMap | IP y zona/tiles solicitados desde la app. | Mapas. | Afirmado por el texto legal, no verificado en este backend. |
| Google/Apple geocoding | Dirección o coordenadas consultadas e información técnica. | Geocodificación. | Afirmado por el texto legal, no verificado en este backend. |
| Autoridades | Datos legalmente requeridos. | Obligación legal. | Declarado en el texto legal, sin flujo técnico específico. |

Para la política final deben incorporarse nombre legal del proveedor, finalidad, país/región, enlace a su política, mecanismo de transferencia internacional y contrato de tratamiento cuando corresponda.

## 9. Decisiones y lógica automatizada

El sistema toma decisiones operativas automáticas para asignar entregas:

1. filtra cuentas activas con rol de repartidor;
2. exige disponibilidad habilitada;
3. exige presencia WebSocket vigente;
4. prioriza favoritos del comercio cuando existen;
5. elige a quien tenga menos pedidos activos;
6. resuelve empates al azar;
7. ofrece el pedido secuencialmente y repite rondas.

No se observa scoring personal, evaluación crediticia, fijación individual de precios ni una decisión con efectos jurídicos. Aun así, conviene explicar esta lógica a los repartidores y definir un canal de revisión humana si afecta de forma relevante el acceso al trabajo.

## 10. Retención implementada o inferida

| Datos | Retención observada | Observación |
|---|---|---|
| Access token | 15 minutos por defecto. | Token firmado; no se persiste como texto en la base. Incluye id, email, roles, permisos y asociaciones. |
| Refresh token | Vence a los 7 días por defecto. | La base guarda su hash, IP y user-agent. No se encontró una limpieza periódica de registros vencidos o revocados. |
| Código de recuperación | Válido 30 minutos y máximo cinco intentos. | Los registros usados/vencidos no tienen limpieza periódica; se eliminan al borrar la cuenta. |
| Rate limiting | Ventana de 1 a 15 minutos según operación, más 1 segundo. | Redis guarda IP y timestamps hasta que vence la clave. |
| Idempotencia en Redis | 24 horas. | Puede incluir una respuesta completa con datos del pedido. |
| Idempotencia en PostgreSQL de productos/pedidos | Campo `expiresAt` a 24 horas. | **No se encontró purga ni validación efectiva de expiración al leer. Las filas y sus respuestas pueden permanecer indefinidamente.** |
| Pedido y sus historiales | Sin vencimiento general. | Permanecen hasta borrado manual. Tras baja de un cliente se elimina PII al finalizar, pero se conservan ids, productos, importes y fechas. |
| Dirección/coordenadas de pedido | Sin vencimiento general mientras la cuenta existe. | Se eliminan de pedidos terminados después de la baja del cliente. |
| Última ubicación del repartidor | 120 segundos por defecto. | También se borra al finalizar, cancelar o borrar el pedido. |
| Presencia del repartidor | 90 segundos por defecto. | Se renueva con el socket y se borra al desconectar o vencer. |
| Eventos de auth y pedidos | Entre 1 hora y 7 días; 7 días por defecto. | Solo se purgan eventos procesados o fallidos terminales de los streams principales. Los pendientes no se eliminan. |
| Dead-letter de eventos | Sin vencimiento encontrado. | Después de cinco fallos, `notify-svc` copia el evento completo, incluido su payload, a un stream `*.dead-letter` que no tiene purga implementada. |
| Jobs push completados | Hasta 7 días o 100.000 jobs. | Redis/BullMQ. |
| Jobs push fallidos | Hasta 30 días o 100.000 jobs. | Contradice una promesa genérica de “todas las copias internas en 7 días”. |
| Logs de notificación | Sin vencimiento general. | Se borran por usuario al procesar `auth.user.deleted`. |
| Deduplicación de notificaciones | Sin vencimiento ni borrado por baja. | Conserva `eventId` y `userId`. |
| Token FCM | Hasta desregistro, invalidez informada por Firebase o baja de cuenta. | Se actualiza `lastSeenAt` cuando se registra nuevamente. |
| Feedback | Sin vencimiento general. | Se borra al procesar la baja de cuenta. |
| Solicitud web de eliminación | Sin vencimiento. | Se conserva email, motivo, estado, fechas y administrador como constancia. |
| Catálogo, comercio y perfiles | Sin vencimiento general. | Hasta edición o borrado manual. |
| Logs HTTP/infraestructura | No definido en el repositorio. | Depende de Pino, Railway/Render y cualquier plataforma de observabilidad. |
| Backups | No definido en el repositorio. | Debe acordarse y documentarse con el proveedor cloud. |
| Datos de destinatarios de logística | `LOGISTICS_PII_RETENTION_DAYS` días después del cierre del recorrido (90 por defecto, **valor pendiente de definir con el negocio**). | Un barrido cada hora borra nombre, teléfono, dirección, plus code, coordenadas, notas de intentos y cobros, y la fila original de la planilla. Se conservan guía, remitente, bultos, importes, estados y fechas para la rendición. Los borradores nunca confirmados se borran y descartan con el mismo plazo desde su carga. |
| Rendición y historial de logística | Sin vencimiento. | No contienen datos de destinatarios. |

## 11. Eliminación de cuenta y datos

### Cliente desde la app

`DELETE /auth/me`:

- solo permite autoborrado si la cuenta no tiene roles de staff ni membresía de comercio;
- reemplaza el email por `deleted-{id}@deleted.invalid`;
- borra apodo, teléfono, hash de contraseña y vínculo con Google;
- desactiva la cuenta y marca `deletedAt`;
- revoca todos los refresh tokens;
- elimina tokens de recuperación;
- emite `auth.user.deleted`.

### Comercio, repartidor, administrador o persona sin la app

- Usa el formulario web.
- Un administrador debe resolver manualmente la solicitud.
- Al completar, se aplica la misma anonimización.
- Para un repartidor también se borra nombre, metadatos y disponibilidad del perfil.
- No se elimina automáticamente el perfil del comercio ni su email de contacto. Si ese email identifica a la persona eliminada, puede permanecer y requerir limpieza manual.

### Propagación a otros servicios

Al consumirse `auth.user.deleted`:

- `notify-svc` elimina tokens FCM, feedback y logs de notificación del usuario;
- `orders-svc` registra al cliente como eliminado;
- los pedidos ya entregados o cancelados pierden dirección, referencia, coordenadas, teléfono, notas, descripción libre/origen/destino y mensajes operativos;
- los pedidos en curso conservan esos datos hasta terminar y luego un barrido periódico los anonimiza;
- se conservan `customerId` pseudónimo, productos, importes, moneda, estados, actores, fechas e historiales;
- outbox y los Redis Streams principales eliminan eventos procesados en un máximo configurado de 7 días.

### Límites actuales del borrado

- La propagación a pedidos y notificaciones es asíncrona, no estrictamente simultánea al 204 del servicio de auth.
- Las filas de idempotencia persistente no se eliminan y pueden contener snapshots completos del pedido.
- `NotificationDedup` no se borra al eliminar la cuenta.
- Los jobs de notificación fallidos pueden mantenerse hasta 30 días.
- Los eventos que `notify-svc` no puede procesar después de cinco intentos se copian completos a dead-letter sin retención definida. Si el evento era de borrado, la limpieza distribuida puede quedar sin completar hasta una intervención manual.
- Los registros técnicos y backups dependen del proveedor y no tienen plazo en código.
- La solicitud web de eliminación se conserva sin plazo.
- Los identificadores históricos `customerId`, `changedBy`, `courierId` y similares permanecen, aunque la identidad principal quede anonimizada.
- La desactivación administrativa de `/users/:id` no equivale a borrado y conserva los datos personales.
- No existe endpoint de exportación/portabilidad integral de datos.

La política pública debe diferenciar claramente “desactivar”, “anonimizar”, “borrar” y “conservar por obligación legal”.

## 12. Seguridad y controles implementados

- Contraseñas con bcrypt y factor 12.
- Refresh tokens almacenados como hash.
- Códigos de recuperación almacenados como hash.
- Rotación de refresh tokens y detección de reutilización.
- Revocación de sesiones al cambiar contraseña o borrar cuenta.
- JWT con emisor, audiencia y vencimiento.
- RBAC por roles y permisos.
- Validación de payloads con Zod.
- Rate limiting por IP en operaciones sensibles.
- Idempotencia para reducir duplicados.
- Transacciones y control optimista de versiones en pedidos.
- Bloqueos transaccionales para evitar asignaciones simultáneas.
- `helmet`, compresión y desactivación de `x-powered-by`.
- Redacción de headers de autorización, cookies, claves API, contraseñas y tokens en logs estructurados.
- Request id para trazabilidad.
- Tokens de WebSocket validados antes de entrar a salas privadas.
- Ubicación del repartidor disponible solo para participantes del pedido y administrador.
- Métricas sin ids de usuario: método, ruta, estado y duración.
- Respuestas uniformes en recuperación y solicitud de eliminación para no revelar si un email existe.

El uso de HTTPS se menciona en la política actual, pero depende de la configuración del proxy/hosting y no del servidor Express por sí solo.

## 13. Hallazgos que deben resolverse antes de publicar o actualizar la política

### Prioridad alta

1. **Lectura general de usuarios.** El rol cliente posee `auth.users:read` y puede consultar `/users`, que devuelve emails, apodos y teléfonos de otras cuentas. Debe restringirse antes de producción.
2. **Retención incompatible con el texto actual.** La política afirma que las copias internas se borran en un máximo de 7 días, pero los jobs push fallidos duran hasta 30 días, los dead-letter no expiran y hay registros sin purga.
3. **Idempotencia persistente.** Las tablas de productos y pedidos guardan respuestas con `expiresAt`, pero no las eliminan ni rechazan por vencimiento. Una respuesta de pedido puede contener dirección, teléfono y coordenadas.
4. **Repartidores candidatos.** Cada repartidor que recibe una oferta obtiene un snapshot completo del pedido antes de aceptar. La política actual habla únicamente del “repartidor del pedido”.
5. **Endpoint interno opcionalmente abierto.** Si `AUTH_SVC_API_KEY` no está configurado, `/api/v1/internal/lookup` no exige autenticación y puede devolver emails, teléfonos y perfiles. En producción la clave debe ser obligatoria.
6. **Borrado distribuido y dead-letter.** Un evento de baja que falle cinco veces puede quedar en dead-letter sin reproceso automático ni retención, dejando datos en otros servicios.
7. **Borrado de cuentas staff incompleto.** El email de contacto y metadatos del comercio no se limpian al borrar al usuario propietario.
8. **Notificación manual demasiado amplia.** El rol comercio puede enviar título, cuerpo y datos arbitrarios a cualquier id de usuario conocido mediante el endpoint de prueba.
9. **Verificar clientes móviles.** No debe prometerse “sin ubicación en segundo plano”, OpenStreetMap, geocodificación concreta ni almacenamiento seguro hasta auditar las apps publicadas.

### Prioridad media

10. Definir y ejecutar retenciones para refresh tokens, códigos de recuperación, logs de notificación, deduplicación, solicitudes de baja, dead-letter, logs y backups.
11. Configurar CORS con orígenes permitidos; actualmente las APIs REST usan configuración abierta por defecto.
12. Revisar la exposición pública de `/metrics`, `/docs`, `/openapi.json` y probes en producción.
13. Limitar los campos libres y metadatos o prohibir expresamente datos sensibles.
14. Crear un flujo verificable para confirmar solicitudes web de eliminación y notificar su resolución.
15. Añadir exportación/acceso integral si la legislación o el modelo de negocio lo requiere.
16. Definir responsables humanos y plazos internos para solicitudes de acceso, corrección y eliminación.

### Coherencia documental

- `docs/front-adaptacion-auth-cuenta-pedidos.md` todavía dice que la URL web de baja no existe, pero el backend ya la implementa.
- Algunos ejemplos antiguos de registro de dispositivo incluyen `metadata`, pero el endpoint actual solo acepta `fcmToken` y `platform`.
- El README principal usa en un ejemplo el campo `token`, pero la ruta actual exige `fcmToken`.
- La documentación de email menciona en algunos puntos solo SMTP, aunque el código ya admite Resend y Brevo.

## 14. Información faltante para una política legal completa

Antes de redactar la versión final hay que decidir o confirmar:

- nombre legal, identificación tributaria, domicilio y email del responsable;
- país y jurisdicción principal de clientes, comercios y repartidores;
- edad mínima y procedimiento ante cuentas de menores;
- bases legales de cada tratamiento: ejecución contractual, consentimiento, interés legítimo u obligación legal;
- proveedor cloud real, región real, backups y subencargados;
- proveedor de email activo;
- configuración real de Firebase y Google Sign-In;
- SDKs y permisos efectivos de Android/iOS;
- mapas, geocodificación y política de ubicación en foreground/background;
- existencia de analítica, crash reporting, publicidad o antifraude en las apps;
- tratamiento de datos en soporte, WhatsApp, email y redes sociales;
- plazo contable/fiscal concreto para pedidos anonimizados;
- retención de solicitudes de baja y evidencias de cumplimiento;
- retención de logs y backups;
- mecanismo para ejercer acceso, corrección, oposición, portabilidad y reclamo;
- transferencias internacionales y garantías contractuales;
- si los comercios actúan como destinatarios independientes o encargados respecto de los datos de entrega;
- condiciones laborales/comerciales y transparencia del algoritmo de asignación para repartidores;
- tratamiento de comprobantes o datos bancarios si se añade pago por transferencia dentro de la app;
- proceso de incidentes y notificación de brechas.

## 15. Mapa preliminar para Google Play Data Safety / App Store Privacy

Esta clasificación es orientativa y requiere contrastarse con los binarios móviles y SDKs reales.

| Categoría de tienda | Probablemente aplica | Ejemplos |
|---|---|---|
| Información personal | Sí | Nombre/apodo, email, teléfono, identificadores de usuario. |
| Ubicación precisa | Sí | Pin de entrega, origen/destino y ubicación temporal del repartidor. |
| Información financiera | Parcial | Método efectivo/transferencia y monto “pago con”; no hay datos de tarjeta ni transacción electrónica. |
| Compras | Sí | Historial de productos/servicios, importes, comercios y pedidos. |
| Mensajes | Sí | Mensajes operativos del repartidor y textos libres asociados al pedido. |
| Fotos/videos/audio | No observado | Confirmar en las apps. |
| Archivos/documentos | Solo operación de comercio | Importación `.xlsx`; no parece función de la app de clientes. |
| Actividad de la app | Sí, técnicamente | Rutas, acciones, estados, feedback e interacción operativa. |
| Identificadores de dispositivo | Sí | Token FCM y plataforma. |
| Diagnóstico | Sí | Logs, errores, request id, métricas y user-agent. |
| Contactos/calendario/salud | No observado | Confirmar permisos y SDKs móviles. |

Posibles finalidades a declarar: funcionalidad de la app, gestión de cuenta, comunicaciones, prevención de fraude/seguridad, analítica interna limitada y cumplimiento legal. El backend no evidencia publicidad ni personalización publicitaria.

## 16. Contenido mínimo sugerido para futuros documentos

### Política de privacidad

- Responsable y contacto.
- Alcance por app y tipo de usuario.
- Datos recopilados, diferenciando obligatorios y opcionales.
- Ubicación de cliente y repartidor con detalle de momento, precisión y retención.
- Lógica de asignación y entrega de datos a repartidores candidatos.
- Finalidades y bases legales.
- Destinatarios y proveedores.
- Transferencias internacionales.
- Plazos de conservación concretos.
- Borrado, anonimización y excepciones contables/fiscales.
- Derechos y canales de ejercicio.
- Menores.
- Seguridad.
- Cambios de política.

### Términos y condiciones

- Naturaleza de la plataforma y relación entre cliente, comercio y repartidor.
- Reglas de cuenta y autenticación.
- Creación, confirmación, modificación y cancelación de pedidos.
- Diferencia entre delivery, pickup y mandado libre.
- Precios, costo de entrega, pago en efectivo/transferencia y vuelto.
- Estimaciones no garantizadas.
- Asignación y rechazo de ofertas.
- Uso aceptable de mensajes, notas y metadatos.
- Responsabilidad por contenido de comercios y disponibilidad de catálogo.
- Suspensión, baja y eliminación de cuentas.
- Limitaciones de responsabilidad y resolución de conflictos.

### Procedimientos internos

- Verificación y resolución de solicitudes de derechos.
- Limpieza manual de datos de comercios/repartidores.
- Retención y purga de bases, Redis, colas, logs y backups.
- Respuesta a incidentes.
- Alta y revisión de proveedores.
- Revisión periódica de permisos y cuentas administrativas.

## 17. Fuentes técnicas principales

- Modelos: `apps/*/prisma/schema.prisma`.
- Rutas: `apps/*/src/routes/`.
- Autenticación: `apps/auth-svc/src/modules/auth/`.
- Usuarios y borrado: `apps/auth-svc/src/modules/users/`.
- Páginas legales: `apps/auth-svc/src/modules/legal/`.
- Pedidos y eventos: `apps/orders-svc/src/modules/orders/`.
- Tracking: `apps/orders-svc/src/modules/tracking/courier-location-service.ts`.
- Borrado de datos de pedidos: `apps/orders-svc/src/modules/privacy/customer-data-eraser.ts`.
- Notificaciones: `apps/notify-svc/src/modules/notifications/`.
- Borrado de datos de notificaciones: `apps/notify-svc/src/modules/privacy/user-data-eraser.ts`.
- Presencia: `packages/shared/src/couriers/presence.ts`.
- Logs, métricas e idempotencia: `packages/shared/src/`.
- Configuración de despliegue: `render.yaml`, `.railway/railway.ts` y `RAILWAY.md`.
- Contexto declarado de la app Flutter: `docs/front-adaptacion-auth-cuenta-pedidos.md`.

## 18. Mantenimiento de este documento

Actualizar este contexto cuando se produzca cualquiera de estos cambios:

- nuevo campo en Prisma o en una API;
- nuevo SDK o proveedor externo;
- cambio de hosting o región;
- nuevo permiso móvil;
- nueva finalidad o categoría de datos;
- nueva integración de pagos;
- cambio en tracking o ubicación en segundo plano;
- modificación de retenciones, logs o backups;
- cambio en el flujo de baja;
- nueva lógica automática que afecte a usuarios o repartidores.

La actualización del contexto, de la política pública y de su fecha debería formar parte del mismo cambio de producto.
