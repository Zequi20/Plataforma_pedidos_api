/**
 * Public legal pages required by Google Play: the privacy policy and the web
 * page where people ask for their account to be deleted without the app.
 *
 * The texts describe what the apps and services actually do. When a data
 * practice changes (new provider, new field, different retention), update the
 * text and [POLICY_UPDATED_AT] in the same change.
 */

export interface LegalConfig {
  brandName: string;
  entityName: string;
  contactEmail: string;
}

export const POLICY_UPDATED_AT = '17 de octubre de 2026';

export const DELETION_REQUEST_PATH = '/legal/eliminar-cuenta';
export const PRIVACY_POLICY_PATH = '/legal/privacidad';

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const STYLES = `
  :root {
    color-scheme: light dark;
    --bg: #f6f8fc;
    --surface: #ffffff;
    --text: #171827;
    --muted: #5d6578;
    --border: #d6dfec;
    --accent: #2452b8;
    --error: #b3261e;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0b1220;
      --surface: #121c2d;
      --text: #f5f8ff;
      --muted: #b7c4d8;
      --border: #2c3c55;
      --accent: #9ccaff;
      --error: #ffb4ab;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font: 16px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  }
  main { max-width: 760px; margin: 0 auto; padding: 32px 16px 64px; }
  h1 { font-size: 1.75rem; line-height: 1.25; margin: 0 0 4px; }
  h2 { font-size: 1.2rem; margin: 32px 0 8px; }
  p, li { color: var(--text); }
  .muted { color: var(--muted); }
  .card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 16px;
    padding: 20px;
    margin-top: 16px;
  }
  a { color: var(--accent); }
  label { display: block; font-weight: 600; margin: 16px 0 4px; }
  input, textarea {
    width: 100%;
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--bg);
    color: var(--text);
    font: inherit;
  }
  textarea { min-height: 96px; resize: vertical; }
  button {
    margin-top: 20px;
    padding: 12px 20px;
    border: 0;
    border-radius: 10px;
    background: var(--accent);
    color: var(--bg);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }
  .error { color: var(--error); font-weight: 600; }
  .hidden { position: absolute; left: -10000px; width: 1px; height: 1px; overflow: hidden; }
`;

const layout = (title: string, body: string): string => `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>${STYLES}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>`;

export const renderUnavailablePage = (): string =>
  layout(
    'Página no disponible',
    `<h1>Página no disponible</h1>
<p class="muted">Esta página todavía no está configurada. Vuelve a intentarlo más tarde.</p>`,
  );

export const renderPrivacyPolicy = (config: LegalConfig): string => {
  const brand = escapeHtml(config.brandName);
  const entity = escapeHtml(config.entityName);
  const email = escapeHtml(config.contactEmail);

  return layout(
    `Política de privacidad · ${config.brandName}`,
    `<h1>Política de privacidad de ${brand}</h1>
<p class="muted">Última actualización: ${POLICY_UPDATED_AT}</p>

<p>Esta política explica qué datos personales recopilan la app de clientes y la app de repartidores de ${brand}, para qué los usamos, con quién los compartimos y cómo puedes eliminarlos. El responsable de los datos es <strong>${entity}</strong>. Puedes escribirnos a <a href="mailto:${email}">${email}</a>.</p>

<h2>1. Datos que recopilamos</h2>
<ul>
  <li><strong>Cuenta:</strong> correo electrónico y contraseña (guardamos solo una versión cifrada con hash). De forma opcional, tu nombre y tu teléfono.</li>
  <li><strong>Inicio de sesión con Google:</strong> si eliges esta opción, recibimos de Google tu correo, tu nombre y un identificador de tu cuenta de Google.</li>
  <li><strong>Pedidos:</strong> productos o servicios pedidos, montos, comercio, modalidad (entrega o retiro), dirección de entrega o de retiro, coordenadas del punto elegido, referencia, teléfono de contacto, notas y los mensajes del repartidor sobre el pedido.</li>
  <li><strong>Ubicación (clientes):</strong> ubicación precisa solo cuando usas la app y eliges "Usar mi ubicación" o abres el mapa de seguimiento. No la recopilamos en segundo plano.</li>
  <li><strong>Ubicación (repartidores):</strong> ubicación precisa mientras la app está abierta y tienes una entrega en curso o actualizas tu ubicación. No la recopilamos en segundo plano. La última posición se guarda de forma temporal.</li>
  <li><strong>Notificaciones:</strong> un identificador del dispositivo para enviarte avisos sobre tus pedidos o entregas, y la plataforma (Android o iOS).</li>
  <li><strong>Valoraciones:</strong> la puntuación y el comentario opcional que envíes sobre la app.</li>
  <li><strong>Datos técnicos:</strong> dirección IP y registros de uso del servicio, para seguridad y para limitar intentos abusivos.</li>
</ul>

<h2>2. Para qué usamos los datos</h2>
<ul>
  <li>Crear y proteger tu cuenta.</li>
  <li>Procesar tus pedidos y coordinar la entrega con el comercio y el repartidor.</li>
  <li>Mostrar el seguimiento del pedido y enviarte notificaciones sobre su estado.</li>
  <li>Prevenir fraudes y usos abusivos, y cumplir obligaciones legales, contables y fiscales.</li>
  <li>Atender tus consultas y mejorar la app a partir de tus valoraciones.</li>
</ul>
<p>No vendemos tus datos ni los usamos para publicidad.</p>

<h2>3. Con quién compartimos los datos</h2>
<ul>
  <li><strong>Comercio y repartidor del pedido:</strong> reciben los datos necesarios para prepararlo y entregarlo (productos, dirección, coordenadas, referencia, teléfono de contacto y notas). El cliente ve la ubicación del repartidor mientras su pedido está en camino.</li>
  <li><strong>Google (Firebase Cloud Messaging):</strong> para enviar las notificaciones push.</li>
  <li><strong>Google Sign-In:</strong> solo si inicias sesión con Google.</li>
  <li><strong>OpenStreetMap:</strong> los mapas se cargan desde sus servidores, que reciben la dirección IP y la zona del mapa que se muestra.</li>
  <li><strong>Servicio de geocodificación del sistema operativo</strong> (Google en Android, Apple en iOS): para convertir una dirección escrita en coordenadas y viceversa.</li>
  <li><strong>Proveedores de infraestructura en la nube</strong> donde funcionan nuestros servidores y bases de datos.</li>
  <li><strong>Autoridades:</strong> cuando la ley nos obligue.</li>
</ul>

<h2>4. Cuánto tiempo conservamos los datos</h2>
<p>Conservamos los datos mientras tu cuenta esté activa. Cuando eliminas tu cuenta:</p>
<ul>
  <li>Borramos tu nombre, correo, teléfono, contraseña y la vinculación con Google, cerramos todas tus sesiones y eliminamos los identificadores de notificaciones, tus valoraciones y el historial de notificaciones.</li>
  <li>En los pedidos terminados borramos la dirección, la referencia, las coordenadas, el teléfono de contacto, las notas y los mensajes del repartidor. Los pedidos que estaban en curso se anonimizan cuando terminan.</li>
  <li>Conservamos de forma anónima los productos, montos y fechas de los pedidos, porque los necesitamos para obligaciones contables y fiscales.</li>
  <li>Las copias internas que usan nuestros sistemas para procesar pedidos, notificaciones y correos se borran automáticamente en un máximo de 7 días.</li>
  <li>Si pediste la eliminación con el formulario web, guardamos la solicitud (correo, fecha y resultado) como constancia de que la atendimos.</li>
</ul>

<h2>5. Cómo eliminar tu cuenta</h2>
<ul>
  <li><strong>Clientes:</strong> en la app, entra a Cuenta &gt; Eliminar mi cuenta. La eliminación es inmediata.</li>
  <li><strong>Repartidores, o si ya no tienes la app:</strong> completa el formulario en <a href="${DELETION_REQUEST_PATH}">${DELETION_REQUEST_PATH}</a>. Revisamos cada solicitud y te escribimos al correo indicado.</li>
</ul>

<h2>6. Seguridad</h2>
<p>Las comunicaciones con nuestros servidores viajan cifradas (HTTPS). Las contraseñas se guardan cifradas con hash y las credenciales de sesión se guardan en el almacenamiento seguro del dispositivo.</p>

<h2>7. Tus derechos</h2>
<p>Puedes consultar y corregir tu nombre y teléfono desde Cuenta en la app, y pedir acceso, corrección o eliminación de tus datos escribiendo a <a href="mailto:${email}">${email}</a>.</p>

<h2>8. Menores de edad</h2>
<p>Las apps no están dirigidas a menores de 13 años y no recopilamos sus datos a sabiendas. Si crees que un menor nos dio sus datos, escríbenos y los eliminaremos.</p>

<h2>9. Cambios en esta política</h2>
<p>Si cambiamos esta política, publicaremos la nueva versión en esta página con su fecha de actualización.</p>`,
  );
};

export interface DeletionFormState {
  email?: string;
  reason?: string;
  error?: string;
}

export const renderDeletionRequestPage = (
  config: LegalConfig,
  state: DeletionFormState = {},
): string => {
  const brand = escapeHtml(config.brandName);
  const email = escapeHtml(config.contactEmail);
  const error = state.error ? `<p class="error" role="alert">${escapeHtml(state.error)}</p>` : '';

  return layout(
    `Eliminar tu cuenta · ${config.brandName}`,
    `<h1>Eliminar tu cuenta de ${brand}</h1>
<p class="muted">Válido para la app de clientes y la app de repartidores.</p>

<div class="card">
  <h2>Si eres cliente y tienes la app</h2>
  <p>Entra a <strong>Cuenta &gt; Eliminar mi cuenta</strong>. La eliminación es inmediata.</p>
</div>

<div class="card">
  <h2>Qué se elimina y qué se conserva</h2>
  <ul>
    <li>Se eliminan tu nombre, correo, teléfono, contraseña, la vinculación con Google, tus sesiones, los identificadores de notificaciones, tus valoraciones y el historial de notificaciones.</li>
    <li>En tus pedidos terminados se eliminan la dirección, la referencia, las coordenadas, el teléfono de contacto, las notas y los mensajes del repartidor; los pedidos en curso, cuando terminan.</li>
    <li>Se conservan de forma anónima los productos, montos y fechas de los pedidos, por obligaciones contables y fiscales.</li>
    <li>Las copias internas que usan nuestros sistemas para procesar pedidos, notificaciones y correos se borran automáticamente en un máximo de 7 días.</li>
    <li>Si usas este formulario, guardamos tu solicitud (correo, fecha y resultado) como constancia de que la atendimos.</li>
  </ul>
  <p>Más detalles en la <a href="${PRIVACY_POLICY_PATH}">política de privacidad</a>.</p>
</div>

<div class="card">
  <h2>Solicitar la eliminación</h2>
  <p>Si eres repartidor o ya no tienes la app, completa este formulario. Revisamos cada solicitud y te escribimos al correo indicado; para proteger tu cuenta, podemos pedirte que confirmes que el correo es tuyo.</p>
  ${error}
  <form method="post" action="${DELETION_REQUEST_PATH}">
    <label for="email">Correo de tu cuenta</label>
    <input id="email" name="email" type="email" autocomplete="email" required maxlength="254" value="${escapeHtml(state.email ?? '')}">
    <label for="reason">Motivo (opcional)</label>
    <textarea id="reason" name="reason" maxlength="500">${escapeHtml(state.reason ?? '')}</textarea>
    <div class="hidden" aria-hidden="true">
      <label for="website">No completes este campo</label>
      <input id="website" name="website" type="text" tabindex="-1" autocomplete="off">
    </div>
    <button type="submit">Solicitar eliminación</button>
  </form>
  <p class="muted">¿Dudas? Escríbenos a <a href="mailto:${email}">${email}</a>.</p>
</div>`,
  );
};

export const renderDeletionRequestReceived = (config: LegalConfig): string => {
  const brand = escapeHtml(config.brandName);
  const email = escapeHtml(config.contactEmail);

  return layout(
    `Solicitud recibida · ${config.brandName}`,
    `<h1>Recibimos tu solicitud</h1>
<p>Si el correo corresponde a una cuenta de ${brand}, te escribiremos para confirmar la eliminación. Si no recibes noticias, escríbenos a <a href="mailto:${email}">${email}</a>.</p>
<p><a href="${PRIVACY_POLICY_PATH}">Ver la política de privacidad</a></p>`,
  );
};
