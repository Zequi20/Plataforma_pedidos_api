# Adaptación del front a los cambios del backend

**Backend:** `Y4pido-api` · **Fecha:** 15/10/2026 · **App:** `y4pido_app` (Flutter)

Este documento describe los cambios del backend que la app tiene que adoptar y cómo hacerlo. Todo lo que figura acá ya está implementado en el backend. Lo que todavía no existe está en la sección 12, para no construir pantallas contra endpoints que no hay.

---

## 1. Resumen

| Cambio en el backend | Qué hace la app | Prioridad | Informe UX |
|---|---|---|---|
| `POST /auth/google`: login y alta con Google | Botón "Continuar con Google" | Alta | 2.1 |
| Recuperar la contraseña con un código por email | "¿Olvidaste tu contraseña?" | Alta | 2.1 |
| `POST /auth/login` ya no exige 8 caracteres | Quitar la validación de largo mínimo en el login | Alta | 2.1 |
| `POST /auth/register` solo crea clientes | No enviar `role` ni `merchantId` | Alta | 2.1 |
| Catálogo y comercios se pueden leer **sin sesión** | Explorar sin cuenta; pedir el login recién al confirmar | Alta | 2.1 / 5.2 |
| `PATCH /auth/me`: editar nombre y teléfono | Completar el perfil y pestaña "Cuenta" | Alta | 2.2 / 2.5 |
| `DELETE /auth/me`: eliminar la cuenta | "Eliminar mi cuenta" | **Bloqueante para Play** | 4.2 |
| Envío calculado por el backend y sumado al total | Quitar `7000` fijo y mostrar el envío del comercio | Alta | 2.4 |
| Método de pago y "pago con…" | Selector de pago en el checkout | Alta | 2.4 |
| Dirección legible + pin + referencia + teléfono | Checkout con mapa; dejar de mandar `"GPS lat, lng"` | Alta | 2.4 |
| `POST /orders/custom/quote`: cotizar el mandado | Mostrar el costo antes de confirmar | Media | 2.5 |
| `POST /orders/{id}/cancel`: el cliente cancela | "Cancelar pedido" en el seguimiento | Media | 2.6 |

No cambiaron: refresh, logout, el formato de los tokens, el realtime de pedidos ni el resto de los endpoints.

---

## 2. Contrato común

### Base y autenticación

- Auth: `{AUTH_BASE}/api/v1` · Productos: `{PRODUCTS_BASE}/api/v1` · Pedidos: `{ORDERS_BASE}/api/v1`.
- Los endpoints autenticados usan `Authorization: Bearer <accessToken>`.
- `accessToken` dura 15 minutos y `refreshToken` 7 días. Todos los métodos de login devuelven el mismo par de tokens.
- **Sin sesión, no hay que mandar el header `Authorization`.** Un token vencido o inválido devuelve 401: el backend **no** cae en modo invitado si recibe un token. Si el token venció, se renueva; si no se puede renovar, se borra y se sigue como invitado.

### Formato de error

Los errores llegan como `application/problem+json`:

```json
{
  "type": "about:blank",
  "title": "Invalid Google token",
  "status": 401,
  "message": "The provided Google ID token is invalid or expired",
  "detail": "The provided Google ID token is invalid or expired"
}
```

- `title`, `message` y `detail` vienen **en inglés** y no hay que mostrarlos tal cual. La app debe decidir el texto según **`status` + `title`**. Las tablas de cada sección traen los pares exactos y un texto sugerido.
- Algunos errores traen datos extra en el cuerpo, por ejemplo `deliveryFee` o `total` (secciones 8 y 9).
- Los errores de validación (400) traen `code` (`VALIDATION_ERROR`, `REQUIRED_FIELD`, `INVALID_FORMAT`), `field` y `invalid-params`. Su `message` ya viene en español y se puede mostrar debajo del campo.

### Límites de intentos (429)

| Endpoint | Límite por IP |
|---|---|
| `POST /auth/login` y `POST /auth/google` (**comparten el contador**) | 10 cada 5 min |
| `POST /auth/register` | 20 cada 15 min |
| `POST /auth/password/reset/request` | 5 cada 15 min |
| `POST /auth/password/reset/confirm` | 10 cada 15 min |
| Lectura del catálogo **sin sesión** (`/merchants`, `/products`) | 120 por minuto, por servicio |
| Mutaciones de pedidos (`cancel`, `custom/quote`, etc.) | 60 por minuto |

El 429 trae el header `retry-after` en segundos. Texto sugerido: "Demasiados intentos. Espera un momento y vuelve a intentar."

> Los textos sugeridos usan tuteo porque es lo que más usa la app hoy. Hay que adaptarlos al tono que se defina (informe, sección 5.3).

---

## 3. Login con Google

### 3.1 Configuración previa (Google Cloud / Firebase)

Se hace una sola vez y es lo que más suele fallar:

1. **Definir el `applicationId` definitivo antes de crear las credenciales.** El cliente OAuth de Android queda atado al nombre de paquete. Si después se corrige `com.app.pepdidos` (informe 4.1), hay que crear otro cliente.
2. En el proyecto de Google Cloud (el mismo de Firebase), crear o identificar:
   - **Cliente OAuth tipo Web.** Su ID es el `serverClientId` de la app y la audiencia que valida el backend en Android. Si el proyecto es de Firebase, ya existe uno llamado "Web client (auto created by Google Service)".
   - **Cliente OAuth tipo Android**, con el `applicationId` y **un SHA-1 por cada clave de firma**: debug, upload y **Play App Signing** (este se copia de Play Console → Integridad de la app). Si falta el de Play, el login funciona en desarrollo y **falla solo en la versión descargada de Play**.
   - **Cliente OAuth tipo iOS**, solo si se publica en iOS. En iOS el token se emite para este ID, así que también tiene que estar configurado en el backend.
3. Pasarle a backend los IDs para `GOOGLE_CLIENT_IDS`: el Web client ID y, si hay iOS, el iOS client ID. Mientras falte esa variable, `POST /auth/google` responde **503**.
4. Configurar la pantalla de consentimiento OAuth con el nombre de la app, el logo y el enlace a la política de privacidad.

### 3.2 Integración en Flutter

Paquete: [`google_sign_in`](https://pub.dev/packages/google_sign_in). El Web client ID no es secreto, pero conviene pasarlo por `--dart-define` como el resto de la configuración (por ejemplo `GOOGLE_SERVER_CLIENT_ID`).

**`google_sign_in` 7.x** (la API cambió respecto de la 6.x; revisar la versión del `pubspec.yaml`):

```dart
const serverClientId = String.fromEnvironment('GOOGLE_SERVER_CLIENT_ID');

// Una sola vez, al iniciar la app.
await GoogleSignIn.instance.initialize(serverClientId: serverClientId);

Future<String?> obtainGoogleIdToken() async {
  try {
    final account = await GoogleSignIn.instance.authenticate();
    return account.authentication.idToken;
  } on GoogleSignInException catch (e) {
    if (e.code == GoogleSignInExceptionCode.canceled) return null; // el usuario cerró el selector
    rethrow;
  }
}
```

**`google_sign_in` 6.x:**

```dart
final googleSignIn = GoogleSignIn(serverClientId: serverClientId, scopes: ['email']);

Future<String?> obtainGoogleIdToken() async {
  final account = await googleSignIn.signIn(); // null si el usuario cancela
  if (account == null) return null;
  return (await account.authentication).idToken;
}
```

Si `idToken` llega `null`, casi siempre falta el `serverClientId` o el SHA-1 no coincide (ver 3.1).

### 3.3 Endpoint

`POST /auth/google` (sin autenticación)

```json
{ "idToken": "<google-id-token>" }
```

Qué hace el backend:

- Si la identidad de Google ya está vinculada, inicia sesión.
- Si existe una cuenta con el mismo email verificado (por ejemplo, alguien que se registró con contraseña), le **vincula** Google. Desde ahí puede entrar de las dos formas.
- Si no hay cuenta, crea una nueva con rol `CUSTOMER`, **sin contraseña**, y usa el nombre de Google como `nickname`.

Respuesta: **201** si creó la cuenta, **200** si ya existía.

```json
{
  "user": {
    "id": 31,
    "email": "ana@gmail.com",
    "nickname": "Ana Benítez",
    "phone": null,
    "isActive": true,
    "roles": ["CUSTOMER"],
    "permissions": ["auth.users:read", "orders:create", "..."],
    "createdAt": "2026-10-15T15:00:00.000Z",
    "updatedAt": "2026-10-15T15:00:00.000Z"
  },
  "tokens": { "accessToken": "...", "refreshToken": "..." },
  "isNewUser": true
}
```

| `status` | `title` | Cuándo | Texto sugerido |
|---|---|---|---|
| 400 | (validación) | Falta `idToken` o es demasiado corto | "No pudimos iniciar sesión con Google." |
| 401 | `Invalid Google token` | Token vencido, falsificado o de otro cliente OAuth | "No pudimos verificar tu cuenta de Google. Intenta de nuevo." |
| 403 | `Email not verified` | La cuenta de Google no tiene el email verificado | "Tu cuenta de Google no tiene el email verificado." |
| 403 | `Account disabled` | La cuenta fue desactivada | "Tu cuenta está desactivada. Escríbenos para ayudarte." |
| 409 | `Account already linked` | El email ya está vinculado a **otra** cuenta de Google | "Este email ya está asociado a otra cuenta de Google." |
| 409 | `Account already exists` | Dos intentos simultáneos (doble toque) | **Reintentar una vez en silencio**; el segundo intento entra. |
| 503 | `Google sign-in unavailable` | Falta `GOOGLE_CLIENT_IDS` en el servidor | "El acceso con Google no está disponible por ahora." Conviene ocultar el botón |

### 3.4 Flujo en la app

```
"Continuar con Google" ──► selector de Google
                              │ cancela → se queda donde estaba, sin mensaje
                              ▼
                     POST /auth/google
                              │
        ┌─────────────────────┴─────────────────────┐
  isNewUser = true                           isNewUser = false
        │                                           │
  "Completa tu perfil" (opcional)        vuelve a donde estaba
  nombre precargado + teléfono           (Inicio o checkout)
  PATCH /auth/me ──► vuelve a donde estaba
```

- "Completa tu perfil" tiene que poder omitirse ("Ahora no"). El teléfono también se puede pedir en el checkout (sección 9).
- **Cerrar sesión:** además de `POST /auth/logout` con el `refreshToken`, llamar a `GoogleSignIn.instance.signOut()` (o `googleSignIn.signOut()` en la 6.x). Si no, la próxima vez entra directo con la misma cuenta y no se puede cambiar de cuenta.
- En la pantalla de login, el botón principal es **"Continuar con Google"**, siguiendo las [pautas de marca de Google](https://developers.google.com/identity/branding-guidelines). Debajo, como secundarios: "Entrar con email" y "Crear cuenta". Los errores se muestran en línea, no en un diálogo "Error".

---

## 4. Login con email y contraseña

`POST /auth/login`, con el mismo body y la misma respuesta de siempre.

- **Quitar la validación de 8 caracteres mínimos.** Alcanza con que el campo no esté vacío.
- Las cuentas creadas con Google **no tienen contraseña** y reciben `401 Invalid credentials`, el mismo error que una contraseña incorrecta. Texto sugerido: "Email o contraseña incorrectos. Si te registraste con Google, usa 'Continuar con Google'."

| `status` | `title` | Texto sugerido |
|---|---|---|
| 401 | `Invalid credentials` | Ver arriba |
| 403 | `Account disabled` | "Tu cuenta está desactivada. Escríbenos para ayudarte." |

---

## 5. Recuperar la contraseña (código por email)

El backend envía un **código de 6 dígitos por email**:

- Vence a los **30 minutos** y admite **5 intentos**.
- Pedir un código nuevo invalida el anterior.
- Sirve también para que una cuenta creada con Google se ponga contraseña.

> Para que el email salga, backend tiene que configurar el envío (`EMAIL_PROVIDER=smtp` en notify-svc). Hasta entonces la pantalla funciona, pero el código no llega. Coordinar antes de publicar la función.

### 5.1 Pedir el código

`POST /auth/password/reset/request`

```json
{ "email": "ana@example.com" }
```

Responde **siempre 202**, exista o no la cuenta, para no revelar qué emails están registrados. La app muestra siempre lo mismo: "Si el email está registrado, te enviamos un código."

### 5.2 Confirmar

`POST /auth/password/reset/confirm`

```json
{ "email": "ana@example.com", "code": "042817", "newPassword": "N3wSup3rS3cret!" }
```

Responde **204**. Además cierra **todas las sesiones** del usuario. Después del 204, hacer `POST /auth/login` con el email y la nueva contraseña, así el usuario no tiene que escribirlas de nuevo.

| `status` | `title` | Cuándo | Texto sugerido |
|---|---|---|---|
| 400 | `Invalid code` | Código incorrecto (consume un intento) | "El código no es correcto." |
| 400 | `Code expired` | Vencido, reemplazado por uno nuevo, sin intentos o email desconocido | "El código venció o ya no es válido. Pide uno nuevo." |
| 400 | validación, `field: "newPassword"` | Menos de 8 caracteres | "La contraseña debe tener al menos 8 caracteres." |
| 400 | validación, `field: "code"` | No son 6 dígitos | Validar en la app antes de enviar |
| 429 | `Too Many Requests` | Límite de intentos | Ver sección 2 |

### 5.3 Flujo sugerido

```
Login ─► "¿Olvidaste tu contraseña?"
          ─► email ─► POST reset/request ─► "Si el email está registrado, te enviamos un código"
                                                  │
                                    código (6 dígitos, teclado numérico) + nueva contraseña
                                                  │
                                         POST reset/confirm ─► POST /auth/login ─► Inicio
```

- Agregar el botón "Reenviar código" con una espera de 60 segundos entre envíos.
- Dejar el email precargado del paso anterior y no pedirlo de nuevo.

---

## 6. Registro

`POST /auth/register`, sin cambios en el formato:

```json
{ "email": "ana@example.com", "password": "Sup3rS3cret!", "nickname": "Ana", "phone": "0981123456" }
```

- **No enviar `role` ni `merchantId`.** Si el registro anónimo los recibe, responde `403`.
- Responde 201 con `{ user, tokens }` y la sesión queda iniciada.

| `status` | `title` / `field` | Texto sugerido |
|---|---|---|
| 400 | validación, `field: "password"` | "La contraseña debe tener al menos 8 caracteres." |
| 400 | validación, `field: "email"` | "Ingresa un email válido." |
| 409 | `Email already registered` | "Ya existe una cuenta con este email. Inicia sesión o continúa con Google." |

---

## 7. Explorar sin cuenta

Estos endpoints ahora responden **sin token**:

| Endpoint | Sin sesión devuelve |
|---|---|
| `GET {AUTH_BASE}/api/v1/merchants` | `id`, `name`, `deliveryCost`, `isOpen`, `metadata` (sin `contactEmail` ni `autoConfirmOrders`) |
| `GET {AUTH_BASE}/api/v1/merchants/{id}` | Lo mismo |
| `GET {PRODUCTS_BASE}/api/v1/products` | El catálogo que ve un cliente (sin ítems `INACTIVE`). `expand` se ignora |
| `GET {PRODUCTS_BASE}/api/v1/products/{id}` | El producto |

Todo lo demás sigue pidiendo sesión: pedidos, checkout, notificaciones, sockets y perfil. El **socket del catálogo** también exige token, así que un invitado no recibe actualizaciones en vivo. Si hace falta, se puede refrescar al volver a la pantalla.

### Flujo sugerido (informe 2.1 y 5.2)

1. Al abrir la app sin sesión, ir directo a Inicio en modo invitado, sin pasar por el login.
2. El invitado navega comercios y productos y arma el carrito.
3. Al tocar "Continuar" en el carrito, si no hay sesión, mostrar un bottom sheet: "Para confirmar tu pedido, ingresa" con Google como opción principal y email como secundaria.
4. Después del login, **volver al checkout con el carrito intacto**.
5. Las pestañas Pedidos, Notificaciones y Cuenta muestran un estado vacío con un botón "Ingresar".

### Cuidado con la búsqueda global

La búsqueda actual descarga los productos de **cada** comercio (2 × N pedidos, informe 4.3). Un invitado tiene un límite de 120 pedidos por minuto en products-svc. Con muchos comercios, una sola búsqueda puede agotarlo. Conviene cachear los catálogos ya descargados (por ejemplo, 5 minutos) y no recargarlos en cada pulsación de tecla.

---

## 8. Checkout: costo de envío

El backend calcula el envío con el `deliveryCost` del comercio para delivery, y lo pone en 0 para retiro. Ese envío **queda sumado al `total` del pedido**.

### Antes de confirmar

> Actualizado el 19/10/2026 (H04/H06). El contrato completo está en [correcciones-h03-h13-f01-f05.md](correcciones-h03-h13-f01-f05.md#1-compromiso-de-compra-h04-h06-h12).

- Pedir `POST /api/v1/orders/quote` con el carrito y la modalidad. Mostrar `subtotal`, `deliveryFee`, `total` y `currency` de esa respuesta. **Eliminar el `7000` fijo** y no recalcular totales en la app.
- Si `deliveryFee` es `"0"` en delivery, mostrar "Envío gratis".
- La cotización también rechaza comercio cerrado (`MERCHANT_CLOSED`), productos no disponibles y modalidades incompatibles, para avisar antes del botón final.

### Al crear el pedido

Enviar los importes que el cliente aceptó, y el `unitPrice` visto por ítem:

```json
{
  "merchantId": 101,
  "fulfillmentType": "DELIVERY",
  "items": [{ "productId": 1, "quantity": 2, "unitPrice": 10000 }],
  "acceptedAmounts": { "subtotal": 20000, "deliveryFee": 10000, "total": 30000, "currency": "PYG" },
  "...": "..."
}
```

Si algún importe cambió, no se crea el pedido y la respuesta es `409` con `code: "ORDER_AMOUNTS_CHANGED"`, la lista `changes` y la cotización vigente en `quote`. Conservar el carrito, mostrar el nuevo total y pedir que lo confirme otra vez; reenviar con los importes nuevos. Un 409 no deja nada reservado: se puede reutilizar la misma `Idempotency-Key` con el cuerpo actualizado. El campo `deliveryFee` de primer nivel sigue aceptado como alias, y el 409 conserva `deliveryFee` para versiones anteriores de la app.

### En la respuesta del pedido

Los pedidos de catálogo traen ahora `subtotal`, `deliveryFee` y `total`, todos como strings decimales. **Usar esos valores** en la confirmación, el seguimiento y el historial en lugar de recalcularlos. En los pedidos libres, `subtotal` y `deliveryFee` vienen en `null`.

---

## 9. Checkout: dirección, teléfono y pago

Todos los campos de esta sección son opcionales para el backend, pero la app nueva debería mandarlos siempre.

### Dirección

```json
{
  "address": "Av. España 123, Asunción",
  "addressReference": "Portón negro, piso 2",
  "deliveryLocation": { "latitude": -25.2867, "longitude": -57.647 },
  "contactPhone": "0981123456"
}
```

| Campo | Regla | De dónde sale en la app |
|---|---|---|
| `address` | Obligatorio en delivery, hasta 1024 caracteres. **Texto legible** | Geocoding inverso del pin, editable. Ya no mandar `"GPS lat, lng"` |
| `addressReference` | Hasta 255 caracteres | Campo "Piso / depto / referencia" |
| `deliveryLocation` | Latitud de -90 a 90, longitud de -180 a 180. Se ignora en retiro | El pin de `LocationSelectionPage` (informe 2.4) |
| `contactPhone` | 6 a 30 caracteres | Precargado desde `user.phone`; si se cambia, ofrecer guardarlo con `PATCH /auth/me` |

Si el geocoding falla, mandar como `address` algo legible como "Ubicación marcada en el mapa" y apoyarse en la referencia y el pin. El pedido devuelve `addressReference`, `deliveryLocation` (o `null`) y `contactPhone`. Con eso el repartidor puede abrir el mapa y llamar.

### Pago

```json
{ "paymentMethod": "CASH", "cashAmount": 100000 }
```

| Campo | Regla |
|---|---|
| `paymentMethod` | `CASH` o `TRANSFER` |
| `cashAmount` | Solo con `CASH`. Debe cubrir el **total con envío**. Es el "¿Con cuánto pagás?" y puede omitirse si paga justo |

UI sugerida: un selector "Efectivo / Transferencia". Con efectivo, botones rápidos "Justo", "Gs. 50.000" y "Gs. 100.000", más "Otro monto".

| `status` | `title` | Qué hacer |
|---|---|---|
| 400 | `Cash amount too low` | El cuerpo trae `total`. Mostrar "El monto tiene que cubrir el total de Gs. 57.000" |
| 400 | validación, `field: "cashAmount"` | Se mandó `cashAmount` con `TRANSFER`. Es un error de la app |

El pedido devuelve `paymentMethod`, `cashAmount` y `changeDue` (el vuelto: `cashAmount - total`). `changeDue` viene en `null` si no corresponde, por ejemplo si se agregaron ítems y el efectivo ya no alcanza.

Los pedidos libres (`POST /orders/custom`) también aceptan `paymentMethod` y `cashAmount`. Ahí el monto no se valida, porque el precio final lo confirma el repartidor.

---

## 10. Mandados: cotizar antes de confirmar

`POST {ORDERS_BASE}/api/v1/orders/custom/quote` (autenticado)

```json
{
  "origin": { "latitude": -25.2867, "longitude": -57.647 },
  "destination": { "latitude": -25.31, "longitude": -57.58 }
}
```

Respuesta 200:

```json
{ "distanceKm": 7.2, "estimatedDeliveryCost": 23042, "currency": "PYG" }
```

- Es el **mismo cálculo** que se guarda como `estimatedDeliveryCost` al crear el mandado.
- Llamarlo cuando estén cargados el origen y el destino, y cada vez que cambie alguno, con un *debounce* de unos 500 ms.
- Mostrarlo en el paso de Revisión y en el botón: "Envío estimado: Gs. 23.042".
- Aclarar que **no incluye el costo de lo que se compra** y que el precio final lo confirma el repartidor (el pedido queda con `priceStatus: "PENDING"`).
- El endpoint pide sesión. Como invitado se puede armar el mandado, pero la cotización aparece después del login.

---

## 11. Cuenta: perfil, eliminación y cancelación

### Perfil

- `GET /auth/me` devuelve el `user` (sección 3.3).
- **Saludo de Inicio:** usar el primer nombre de `nickname`. Si no hay, mostrar "¡Hola!". No armarlo a partir del email.
- `PATCH /auth/me` recibe al menos uno de estos campos; `null` borra el valor:

```json
{ "nickname": "Ana", "phone": "0981123456" }
```

| Campo | Regla (el backend recorta espacios) |
|---|---|
| `nickname` | 1 a 255 caracteres, o `null` |
| `phone` | 5 a 20 caracteres, o `null`. No se normaliza el formato: elegir uno y usarlo siempre |

Responde 200 con el `user` actualizado. El email no se puede editar.

### Eliminar la cuenta (requisito de Google Play)

`DELETE /auth/me` → **204**.

- Borra email, nombre y teléfono, y desvincula Google.
- Desactiva la cuenta: el access token deja de valer **en el momento**.
- Revoca todos los refresh tokens y borra los tokens de push.
- Los pedidos se conservan, asociados a un usuario anónimo.
- No se puede deshacer.

Flujo:

1. Cuenta → "Eliminar mi cuenta", en rojo y al final.
2. Pantalla de confirmación que explique que es permanente.
3. Botón "Eliminar definitivamente".
4. `DELETE /auth/me`.
5. Si responde 204: borrar los tokens y el estado local (carrito, caché, token FCM) y llamar a `GoogleSignIn.instance.disconnect()` (si falla, ignorarlo). Volver a Inicio como invitado con el mensaje "Tu cuenta fue eliminada".

| `status` | `title` | Texto sugerido |
|---|---|---|
| 409 | `Account deletion requires support` | "Las cuentas de comercio o repartidor se dan de baja desde soporte." |
| 401 | — | Seguir como invitado |

### Cancelar un pedido

`POST {ORDERS_BASE}/api/v1/orders/{orderId}/cancel` con `{ "expectedVersion": <order.version> }` → 200 con el pedido en `CANCELED`. Si ya estaba cancelado, responde 200 sin cambios.

- Mostrar el botón **solo si `status == "PLACED"`**.
- Con comercios que confirman solos, el pedido pasa a `CONFIRMED` en alrededor de un segundo, así que el botón casi nunca está disponible para ellos. Con los que confirman a mano, está disponible hasta que el comercio acepta.
- Pedir confirmación antes de cancelar: "¿Cancelar el pedido? El comercio todavía no lo aceptó."

| `status` | `title` | Qué hacer |
|---|---|---|
| 409 | `Order cannot be canceled` / `Invalid transition` | Recargar el pedido, ocultar el botón y mostrar "El comercio ya aceptó tu pedido, ya no se puede cancelar." |
| 409 | `Version conflict` | Recargar el pedido; si sigue en `PLACED`, reintentar con la nueva `version` |
| 403 / 404 | — | No deberían ocurrir desde la app; volver al historial |

---

## 12. Qué **no** existe todavía en el backend

| Tema | Estado | Qué hacer en la app por ahora |
|---|---|---|
| URL web para pedir la baja (Play) | No existe | Se resuelve fuera de la app, con una página o un formulario web |
| Datos bancarios para transferencias | No hay un campo para eso | Definir con backend si van en `metadata` del comercio o en un dato fijo. Mientras tanto, no mostrar datos de cuenta |
| Endpoint de búsqueda | No existe. La búsqueda sigue siendo del lado del cliente | Cachear catálogos (sección 7) |
| Respuestas del cliente al repartidor | Los mensajes operativos son solo del repartidor al cliente | Sin cambios |
| Agenda para servicios con cita, notas por producto | No existe | Sin cambios |
| Saber si la cuenta tiene contraseña | `user` no lo expone | Ofrecer "Crear o cambiar contraseña" a través del flujo de la sección 5 |

---

## 13. Checklist

**Configuración**
- [ ] `applicationId` definitivo antes de crear el cliente OAuth de Android.
- [ ] Cliente OAuth de Android con los SHA-1 de debug, upload y Play App Signing.
- [ ] Web client ID en `--dart-define` y enviado a backend para `GOOGLE_CLIENT_IDS` (más el iOS client ID si aplica).
- [ ] Confirmar con backend que el envío de emails (SMTP) está activo antes de publicar la recuperación de contraseña.

**Acceso**
- [ ] Inicio sin sesión (modo invitado), sin header `Authorization`.
- [ ] Login al confirmar el pedido, volviendo al checkout con el carrito intacto.
- [ ] "Continuar con Google", con manejo de cancelación y errores, y "Completa tu perfil" si `isNewUser`.
- [ ] Login con email sin mínimo de 8 caracteres y con el mensaje que menciona Google.
- [ ] "¿Olvidaste tu contraseña?" con código de 6 dígitos y login automático después.
- [ ] Cerrar sesión: `/auth/logout` + `GoogleSignIn.signOut()`.
- [ ] Registro sin `role` ni `merchantId`.

**Checkout**
- [ ] Importes desde `POST /orders/quote`, sin el `7000` fijo, y `acceptedAmounts` enviado con manejo del 409 `ORDER_AMOUNTS_CHANGED`.
- [ ] `subtotal`, `deliveryFee` y `total` tomados del pedido en confirmación, seguimiento e historial.
- [ ] Dirección con pin, texto legible, referencia y teléfono precargado.
- [ ] Método de pago y "¿con cuánto pagás?", con manejo de `Cash amount too low`.
- [ ] Mandados: cotización con *debounce* antes de confirmar.

**Cuenta y pedidos**
- [ ] Saludo con `nickname`.
- [ ] Pestaña Cuenta: editar nombre y teléfono, cerrar sesión con confirmación, política de privacidad y eliminar cuenta.
- [ ] "Cancelar pedido" solo en `PLACED`, con manejo de los 409.
