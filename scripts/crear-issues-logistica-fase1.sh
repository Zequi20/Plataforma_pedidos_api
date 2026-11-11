#!/usr/bin/env bash
# Crea en GitHub las etiquetas, hitos, issues y el tablero de proyecto de la fase 1 del módulo de
# logística (ver docs/plan-fase1-logistica.md).
#
# Requisitos:
#   - GitHub CLI instalado:            sudo apt install gh   (o: sudo snap install gh)
#   - Sesión con permiso de proyectos: gh auth login --scopes project
#     (si ya tenés sesión:             gh auth refresh -s project)
#
# Uso:
#   DRY_RUN=1 bash scripts/crear-issues-logistica-fase1.sh   # muestra lo que haría, sin crear nada
#   bash scripts/crear-issues-logistica-fase1.sh             # crea todo
#
# Se puede volver a ejecutar: no duplica etiquetas, hitos, issues (por título exacto) ni el tablero.

set -euo pipefail

OWNER="Zequi20"
REPO_API="Y4pido-api"
REPO_APP="y4pido_repartidor"
REPO_PORTAL="y4pido_comercio_panel"
PROJECT_TITLE="Y4pido · Logística fase 1"
PLAN="https://github.com/${OWNER}/${REPO_API}/blob/main/docs/plan-fase1-logistica.md"
DRY_RUN="${DRY_RUN:-0}"

declare -A REF=()        # ID de tarea -> owner/repo#número
declare -A MILESTONES=() # repo|título -> 1
declare -a URLS=()
CACHE_DIR="$(mktemp -d)"
trap 'rm -rf "$CACHE_DIR"' EXIT

run() {
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "  [dry-run] $*"
  else
    "$@"
  fi
}

# --- Comprobaciones -------------------------------------------------------------------------------

if ! command -v gh >/dev/null 2>&1; then
  echo "Falta GitHub CLI (gh). Instalalo con: sudo apt install gh" >&2
  exit 1
fi
if ! gh auth status >/dev/null 2>&1; then
  echo "No hay sesión de GitHub. Ejecutá: gh auth login --scopes project" >&2
  exit 1
fi
for repo in "$REPO_API" "$REPO_APP" "$REPO_PORTAL"; do
  gh repo view "${OWNER}/${repo}" --json name >/dev/null
done

# --- Etiquetas ------------------------------------------------------------------------------------

LABELS=(
  "logistica-fase-1|1f6feb|Módulo de logística, fase 1"
  "area:api|0e8a16|Backend Y4pido-api"
  "area:app|5319e7|App de repartidores"
  "area:portal|d93f0b|Portal web de comercios"
  "tipo:pruebas|c5def5|Pruebas automatizadas"
  "tipo:decision|fbca04|Decisión o definición de negocio"
  "bloqueado:cliente|b60205|Espera una respuesta del cliente"
  "opcional|cccccc|Solo si se confirma que hace falta"
)

echo "Etiquetas…"
for repo in "$REPO_API" "$REPO_APP" "$REPO_PORTAL"; do
  for entry in "${LABELS[@]}"; do
    IFS='|' read -r name color description <<<"$entry"
    run gh label create "$name" -R "${OWNER}/${repo}" --color "$color" \
      --description "$description" --force >/dev/null
  done
done

# --- Hitos ----------------------------------------------------------------------------------------

milestone_description() {
  case "$1" in
    "H0 · Definiciones") echo "Supuestos confirmados con el cliente y fixture de prueba" ;;
    "H1 · API base") echo "Modelo, permisos, contrato, importación, confirmación y lectura de recorridos" ;;
    "H2 · API ejecución") echo "Recepción, intentos, cobros, cierre, rendición, historial, eventos y borrado" ;;
    "H3 · Portal importación y app inicial") echo "Portal P-1 a P-4; app A-1 y A-3 con repositorio de prueba" ;;
    "H4 · App y seguimiento") echo "App A-2 a A-7; portal seguimiento y rendición" ;;
    "H5 · Piloto y despliegue") echo "Planilla real de punta a punta y despliegue con interruptor" ;;
    *) echo "" ;;
  esac
}

ensure_milestone() {
  local repo="$1" title="$2"
  [[ -z "$title" || -n "${MILESTONES[$repo|$title]:-}" ]] && return 0
  if ! gh api "repos/${OWNER}/${repo}/milestones?state=all&per_page=100" --jq '.[].title' \
    | grep -Fxq "$title"; then
    run gh api -X POST "repos/${OWNER}/${repo}/milestones" -f title="$title" \
      -f description="$(milestone_description "$title")" >/dev/null
  fi
  MILESTONES[$repo|$title]=1
}

# --- Issues ---------------------------------------------------------------------------------------

existing_issue_url() {
  local repo="$1" title="$2" cache="${CACHE_DIR}/${1}.tsv"
  if [[ ! -f "$cache" ]]; then
    gh issue list -R "${OWNER}/${repo}" --state all --limit 500 --json title,url \
      --jq '.[] | "\(.title)\t\(.url)"' >"$cache"
  fi
  awk -F'\t' -v t="$title" '$1 == t { print $2; exit }' "$cache"
}

render_body() {
  local body
  body="$(cat)"
  body="${body//\{\{PLAN\}\}/$PLAN}"
  local key
  for key in "${!REF[@]}"; do
    body="${body//\{\{$key\}\}/${REF[$key]}}"
  done
  printf '%s\n' "$body"
}

# issue ID REPO HITO ETIQUETAS TÍTULO  (cuerpo por stdin)
issue() {
  local id="$1" repo="$2" milestone="$3" labels="$4" title="$5"
  local body url
  body="$(render_body)"
  url="$(existing_issue_url "$repo" "$title")"

  if [[ -n "$url" ]]; then
    echo "  = ya existe: ${title}"
  elif [[ "$DRY_RUN" == "1" ]]; then
    echo "  + ${repo} · ${milestone:-sin hito} · ${title}"
    url="https://github.com/${OWNER}/${repo}/issues/0"
  else
    ensure_milestone "$repo" "$milestone"
    local args=(-R "${OWNER}/${repo}" --title "$title" --body-file - --label "$labels")
    [[ -n "$milestone" ]] && args+=(--milestone "$milestone")
    url="$(gh issue create "${args[@]}" <<<"$body")"
    echo "  + ${title} → ${url}"
  fi

  REF[$id]="${OWNER}/${repo}#${url##*/}"
  URLS+=("$url")
}

H0="H0 · Definiciones"
H1="H1 · API base"
H2="H2 · API ejecución"
H3="H3 · Portal importación y app inicial"
H4="H4 · App y seguimiento"
H5="H5 · Piloto y despliegue"
L_API="logistica-fase-1,area:api"
L_APP="logistica-fase-1,area:app"
L_POR="logistica-fase-1,area:portal"

echo "Issues de ${REPO_API}…"

issue API-00 "$REPO_API" "$H0" "$L_API,tipo:decision,bloqueado:cliente" \
  "API-00 · Definir con el cliente formato de planilla, rendición y motivos" <<'EOF'
Respuestas del cliente que destraban tareas concretas de la fase 1.

## Preguntas que bloquean
- [ ] ¿Fixy puede exportar la planilla en Excel o CSV, o solo PDF? → decide si entra P-7 (adaptador PDF).
- [ ] ¿Qué pide Fixy al rendir: por planilla o por día, en qué formato, quién acepta diferencias? → P-6.
- [ ] ¿Qué motivos de no entrega se usan? → contrato de logística (datos, no código).

## Se pueden resolver durante la fase
- [ ] Retención de datos de destinatarios (`LOGISTICS_PII_RETENTION_DAYS`).
- [ ] ¿El repartidor sigue recibiendo pedidos de Y4pido durante el recorrido? (supuesto S6)
- [ ] ¿Cómo se contacta al destinatario si la planilla no trae teléfono?
- [ ] Porcentaje habitual de guías no entregadas (decide si se adelantan devoluciones de fase 2).
- [ ] Confirmar supuestos S1 a S7 del plan.

Plan: {{PLAN}} (secciones 1 y 9)
EOF

issue API-01 "$REPO_API" "$H0" "$L_API,tipo:pruebas" \
  "API-01 · Fixture anonimizado de la planilla 16523" <<'EOF'
Datos de prueba a partir de la planilla real, sin datos personales. El PDF original **no** se sube al repositorio.

## Alcance
- [ ] 115 guías con nombres, direcciones y remitos ficticios.
- [ ] Conserva los problemas reales: números de orden repetidos (el 44 catorce veces), importes no redondos, coordenadas sin punto decimal, plus codes, texto libre, variantes de localidad.
- [ ] Totales declarados que cuadran (importe, guías, bultos, paradas) y una variante con totales que no cuadran.
- [ ] Versión en el formato de la plantilla Excel y versión JSON de filas para la API.

Plan: {{PLAN}} (sección 6)
EOF

issue API-02 "$REPO_API" "$H1" "$L_API" \
  "API-02 · Permisos logistics:* en el RBAC compartido" <<'EOF'
## Alcance
- [ ] Agregar `logistics:manage` (ADMIN), `logistics:read` (ADMIN, COURIER) y `logistics:execute` (ADMIN, COURIER) en `packages/shared/src/rbac/roles.ts`.
- [ ] Ningún permiso nuevo para `CUSTOMER` ni `MERCHANT`.
- [ ] Prueba de la matriz de permisos.

## Notas
`hasPermission` deriva los permisos del rol, así que los tokens ya emitidos siguen funcionando.

Plan: {{PLAN}} (sección 3.4)
EOF

issue API-03 "$REPO_API" "$H1" "$L_API" \
  "API-03 · Contrato de logística compartido y GET /logistics/contract" <<'EOF'
## Alcance
- [ ] `packages/shared/src/logistics/contract.ts`: estados de guía, de cobro y de recorrido; motivos de no entrega; etiquetas en español.
- [ ] `GET /api/v1/logistics/contract`, con cache como `orders/status-contract`.
- [ ] Prueba del contrato.

Depende de: {{API-02}}
Relacionado: {{API-00}} (lista de motivos)

Plan: {{PLAN}} (sección 3.1)
EOF

issue API-04 "$REPO_API" "$H1" "$L_API" \
  "API-04 · Modelo de datos y migración add_logistics" <<'EOF'
Solo agrega tablas; no modifica `Order` ni tablas existentes.

## Alcance
- [ ] Modelos: `LogisticsCarrier`, `ShipmentImport`, `ShipmentImportRow`, `DeliveryRoute`, `RouteStop`, `Shipment`, `DeliveryAttempt`, `Collection`, `RouteSettlement`, `LogisticsAuditLog`.
- [ ] Únicos: (carrierId, trackingNumber) en guías; `clientOperationId` en intentos y cobros; `importId` en recorridos; (routeId, sequence) en paradas; `routeId` en rendición.
- [ ] Índice único parcial en SQL: (carrierId, sheetNumber) de importaciones no descartadas.
- [ ] Importes `Decimal(12,2)` en PYG.
- [ ] Fixy en el seed como empresa de origen.
- [ ] Helper para escribir en `LogisticsAuditLog` dentro de la misma transacción.

Plan: {{PLAN}} (sección 3.1)
EOF

issue API-05 "$REPO_API" "$H1" "$L_API" \
  "API-05 · Interruptor LOGISTICS_ENABLED y registro del router" <<'EOF'
## Alcance
- [ ] Variables `LOGISTICS_ENABLED` y `LOGISTICS_PII_RETENTION_DAYS` en `apps/orders-svc/src/env.ts`.
- [ ] `apps/orders-svc/src/routes/logistics.ts` registrado en `server.ts` solo si el interruptor está encendido.
- [ ] Reutiliza `createIdempotencyMiddleware` y el rate limiter.
- [ ] Prueba: con el interruptor apagado, las rutas devuelven 404.

Depende de: {{API-02}}

Plan: {{PLAN}} (secciones 2 y 3.4)
EOF

issue API-06 "$REPO_API" "$H1" "$L_API" \
  "API-06 · Normalizador de filas de planilla" <<'EOF'
Funciones puras en `apps/orders-svc/src/modules/logistics/shipment-normalizer.ts`.

## Alcance
- [ ] `Coordenadas: (-25468357 -56468470)` → `-25.468357, -56.468470`; validar rango geográfico de Paraguay.
- [ ] Detección de plus codes.
- [ ] Unificación de variantes de localidad.
- [ ] Parseo de importes y bultos; peso guardado tal cual.
- [ ] Clave de dirección para agrupar paradas.
- [ ] Errores que bloquean y advertencias según la sección 3.3 del plan.
- [ ] Pruebas unitarias con el fixture.

Depende de: {{API-01}}

Plan: {{PLAN}} (sección 3.3)
EOF

issue API-07 "$REPO_API" "$H1" "$L_API" \
  "API-07 · Importación en borrador: crear, revisar, excluir y descartar" <<'EOF'
## Alcance
- [ ] `POST /logistics/imports`: recibe encabezado, hash del archivo y filas en JSON; guarda un borrador validado.
- [ ] `GET /logistics/imports/:id`: filas con errores y advertencias, totales declarados contra leídos.
- [ ] `PATCH /logistics/imports/:id/rows/:row`: excluir o incluir fila.
- [ ] `POST /logistics/imports/:id/discard`.
- [ ] Guía ya importada en otra planilla: error que indica cuál.
- [ ] Misma planilla ya confirmada: rechazo.
- [ ] Permiso `logistics:manage`; idempotencia en mutaciones.

Depende de: {{API-04}}, {{API-05}}, {{API-06}}

Plan: {{PLAN}} (secciones 3.2 y 3.3)
EOF

issue API-08 "$REPO_API" "$H1" "$L_API" \
  "API-08 · Confirmar importación: guías, recorrido y paradas" <<'EOF'
## Alcance
- [ ] `POST /logistics/imports/:id/confirm` con repartidor, fecha de negocio y versión.
- [ ] Revalida dentro de la transacción (bloqueo por importación).
- [ ] Totales que no cuadran exigen `acceptTotalsMismatch`.
- [ ] Crea guías, un recorrido `ASSIGNED` y paradas agrupadas por dirección, en el orden de la planilla.
- [ ] Violación de único por guía → 409 con la lista de guías.
- [ ] Registro en auditoría.

Depende de: {{API-07}}

Plan: {{PLAN}} (secciones 2 y 3.2)
EOF

issue API-09 "$REPO_API" "$H1" "$L_API" \
  "API-09 · Consulta de recorridos y cambio de repartidor" <<'EOF'
## Alcance
- [ ] `GET /logistics/routes` con filtros por fecha, repartidor y estado (admin: todos; repartidor: los suyos).
- [ ] `GET /logistics/routes/current`: recorrido abierto del repartidor, con paradas y guías completas en una respuesta.
- [ ] `GET /logistics/routes/:id`: admin o dueño.
- [ ] `PATCH /logistics/routes/:id`: cambiar repartidor, solo en `ASSIGNED`.
- [ ] Control de propiedad en `logistics-access.ts`; prueba de que un repartidor no ve el recorrido de otro.

Depende de: {{API-08}}

Plan: {{PLAN}} (sección 3.2)
EOF

issue API-10 "$REPO_API" "$H2" "$L_API" \
  "API-10 · Recepción de bultos" <<'EOF'
## Alcance
- [ ] `POST /logistics/routes/:id/receipt`: guías recibidas y faltantes.
- [ ] Guías a `RECEIVED` o `MISSING`; recorrido a `IN_PROGRESS`.
- [ ] Solo una vez por recorrido; repetir con el mismo contenido no duplica.
- [ ] Dueño o admin; auditoría.

Depende de: {{API-09}}

Plan: {{PLAN}} (sección 3.2)
EOF

issue API-11 "$REPO_API" "$H2" "$L_API" \
  "API-11 · Intentos de entrega con cobro opcional" <<'EOF'
## Alcance
- [ ] `POST /logistics/shipments/:id/attempts`: resultado `DELIVERED` o `FAILED`, motivo, nota (≤300), hora del dispositivo, `clientOperationId`.
- [ ] Cobro opcional en el mismo envío, creado en la misma transacción.
- [ ] Validación por estado: guía `RECEIVED` o `FAILED`, recorrido `IN_PROGRESS`; recorrido cerrado → 409.
- [ ] Mismo `clientOperationId` → devuelve el registro existente; distinto contenido → 409.
- [ ] Entrega sin cobro deja el cobro en `PENDING`.
- [ ] Auditoría.

Depende de: {{API-10}}

Plan: {{PLAN}} (secciones 2 y 3.2)
EOF

issue API-12 "$REPO_API" "$H2" "$L_API" \
  "API-12 · Cobros posteriores y anulación" <<'EOF'
## Alcance
- [ ] `POST /logistics/shipments/:id/collections`: cobro en efectivo con `clientOperationId`.
- [ ] `POST /logistics/collections/:id/void`: anulación con motivo, solo antes del cierre.
- [ ] Los cobros no se editan; corrección = anular y registrar otro.
- [ ] Estado de cobro de la guía recalculado (`PENDING`, `COLLECTED`, `PARTIAL`).
- [ ] Auditoría.

Depende de: {{API-11}}

Plan: {{PLAN}} (secciones 2 y 3.2)
EOF

issue API-13 "$REPO_API" "$H2" "$L_API" \
  "API-13 · Cierre de recorrido y rendición" <<'EOF'
## Alcance
- [ ] `settlement.ts`: cálculo puro de esperado, cobrado, diferencia, entregadas sin cobro, a devolver y faltantes.
- [ ] `POST /logistics/routes/:id/close` con bloqueo por recorrido; guías `RECEIVED`/`FAILED` → `RETURN_PENDING`.
- [ ] `RouteSettlement` guardado como snapshot inmutable.
- [ ] `GET /logistics/routes/:id/settlement` en JSON.
- [ ] Después del cierre, intentos y cobros → 409.
- [ ] Pruebas unitarias del cálculo (anulaciones, cobro parcial, entregada sin cobro).

Depende de: {{API-11}}, {{API-12}}

Plan: {{PLAN}} (secciones 2 y 3.2)
EOF

issue API-14 "$REPO_API" "$H2" "$L_API" \
  "API-14 · Historial de auditoría y consulta por guía" <<'EOF'
## Alcance
- [ ] Verificar que importación, confirmación, recepción, intentos, cobros, anulaciones y cierre escriben en `LogisticsAuditLog` con responsable, rol y hora.
- [ ] `GET /logistics/shipments/:id/history` para admin o dueño.

Depende de: {{API-04}}

Plan: {{PLAN}} (sección 3.2)
EOF

issue API-15 "$REPO_API" "$H2" "$L_API" \
  "API-15 · Evento y push «recorrido asignado»" <<'EOF'
## Alcance
- [ ] Eventos `orders.logistics.route_assigned` y `orders.logistics.route_closed` en `packages/shared/src/events/outbox.ts`, sin datos personales.
- [ ] Publicación por outbox al confirmar y al cambiar de repartidor.
- [ ] Plantilla en notify-svc: "Te asignaron un recorrido de N entregas".
- [ ] Prueba del consumidor y de la plantilla.

Depende de: {{API-08}}

Plan: {{PLAN}} (sección 3.4)
EOF

issue API-16 "$REPO_API" "$H2" "$L_API" \
  "API-16 · Borrado de datos de destinatarios y actualización de privacidad" <<'EOF'
## Alcance
- [ ] Worker `logistics-pii-eraser.ts`: borra nombre, teléfono, dirección y coordenadas N días después del cierre; marca `piiErasedAt`. Mismo patrón que `customer-data-eraser.ts`.
- [ ] Se conservan importes, fechas y números de guía.
- [ ] Prueba con retención vencida y no vencida.
- [ ] Actualizar `docs/contexto-funcional-privacidad-y4pido.md` con los datos de destinatarios externos.

Depende de: {{API-13}}
Relacionado: {{API-00}} (días de retención)

Plan: {{PLAN}} (sección 3.4)
EOF

issue API-17 "$REPO_API" "$H2" "$L_API" \
  "API-17 · Documentación OpenAPI de logística" <<'EOF'
## Alcance
- [ ] Endpoints de `/logistics` en `apps/orders-svc/src/swagger.ts`.
- [ ] Test de contrato OpenAPI existente en verde.
- [ ] Ejemplos con el fixture.

Depende de: {{API-13}}

Plan: {{PLAN}} (sección 3.4)
EOF

issue API-18 "$REPO_API" "$H2" "$L_API,tipo:pruebas" \
  "API-18 · Pruebas de integración de logística en PostgreSQL" <<'EOF'
Mismo esquema que `apps/orders-svc/tests/integration/order-flow-corrections.pg.test.ts`.

## Casos
- [ ] Importar el fixture: 115 guías y totales cuadrados.
- [ ] Reimportar la misma planilla o una guía suelta después de 24 h: rechazo.
- [ ] Dos confirmaciones simultáneas: una sola gana.
- [ ] Intento y cobro repetidos con el mismo identificador: un solo registro.
- [ ] Intento contra recorrido cerrado: 409.
- [ ] Cierre concurrente con un cobro: el cobro entra o se rechaza, nunca queda fuera del cálculo.
- [ ] Un repartidor no puede leer el recorrido de otro.
- [ ] Borrado de datos personales pasada la retención.
- [ ] Corte de jornada a medianoche de America/Asuncion.

Depende de: {{API-13}}, {{API-16}}

Plan: {{PLAN}} (sección 7)
EOF

issue API-19 "$REPO_API" "$H2" "$L_API,tipo:pruebas" \
  "API-19 · Pruebas de regresión de pedidos con logística" <<'EOF'
## Casos
- [ ] Suites existentes en verde y `pnpm contract:check`.
- [ ] Con guías cargadas no cambian: carga de repartidores (`countActiveAssignmentsByCourierIds`), resumen diario, lista de pedidos del repartidor ni barrido de ofertas.
- [ ] Con `LOGISTICS_ENABLED` apagado, las rutas nuevas devuelven 404.

Depende de: {{API-13}}

Plan: {{PLAN}} (sección 7)
EOF

echo "Issues de ${REPO_APP}…"

issue APP-01 "$REPO_APP" "$H3" "$L_APP" \
  "A-1 · Dominio y repositorio de logística" <<'EOF'
Módulo nuevo `lib/features/logistics/` con la misma separación en capas que `deliveries/`.

## Alcance
- [ ] Entidades: recorrido, parada, guía, intento, cobro, rendición, contrato.
- [ ] `LogisticsRepository` con versión API (Dio) y versión de prueba con datos del fixture.
- [ ] Reutiliza el cliente HTTP, el renovador de sesión y `lib/core/network/problem_details.dart`.
- [ ] Pruebas de lectura de respuestas del API.

Contrato de referencia: {{API-03}}, {{API-09}}

Plan: {{PLAN}} (sección 4)
EOF

issue APP-02 "$REPO_APP" "$H4" "$L_APP" \
  "A-2 · Envíos seguros con identificador de operación" <<'EOF'
## Alcance
- [ ] Cada acción genera `clientOperationId` e `Idempotency-Key` antes de enviar.
- [ ] Si falla la red, la acción queda "pendiente de envío" y se reintenta con los mismos datos.
- [ ] Pendientes guardadas en almacenamiento seguro, copiando el patrón de `y4pido_app/lib/features/orders/data/storage/order_attempt_store.dart`.
- [ ] Prueba: reintento con el mismo identificador después de un error de red.

Depende de: {{APP-01}}

Plan: {{PLAN}} (sección 4)
EOF

issue APP-03 "$REPO_APP" "$H3" "$L_APP" \
  "A-3 · Sección «Recorrido»" <<'EOF'
## Alcance
- [ ] Agregar `route('Recorrido')` a `_CourierSection` y su caso en `_pageFor` (`courier_shell_page.dart`); la pantalla de entregas actual no cambia.
- [ ] Resumen: pendientes, entregadas, no entregadas, cobrado contra esperado.
- [ ] Aviso para recibir bultos si falta.
- [ ] Paradas en orden con filtros (pendientes, hechas, todas) y búsqueda por guía o nombre.
- [ ] Estado vacío sin recorrido; sección oculta si la API responde 404 (interruptor apagado).
- [ ] Reutiliza `DeliveryStatusChip`, `AppToast`, formateador de moneda y tokens.
- [ ] Prueba de widget.

Depende de: {{APP-01}}

Plan: {{PLAN}} (sección 4)
EOF

issue APP-04 "$REPO_APP" "$H4" "$L_APP" \
  "A-4 · Recepción de bultos" <<'EOF'
## Alcance
- [ ] Guías agrupadas por remitente, con bultos.
- [ ] "Marcar todo recibido", marcar faltantes, confirmar.
- [ ] Prueba de widget.

Depende de: {{APP-03}}, {{API-10}}

Plan: {{PLAN}} (sección 4)
EOF

issue APP-05 "$REPO_APP" "$H4" "$L_APP" \
  "A-5 · Detalle de parada y apertura en Maps" <<'EOF'
## Alcance
- [ ] Dirección y referencias de la parada.
- [ ] `openSearch(query)` en `lib/core/location/external_map_launcher.dart`: ruta si hay coordenadas; búsqueda en Google Maps si hay plus code o texto.
- [ ] Por guía: "Entregado" (importe precargado, nota obligatoria si difiere) y "No entregado" (motivo y nota).
- [ ] Anular cobro con motivo, antes del cierre.
- [ ] Pruebas: URL de búsqueda y widget de acciones.

Depende de: {{APP-02}}, {{APP-03}}, {{API-11}}, {{API-12}}

Plan: {{PLAN}} (secciones 2 y 4)
EOF

issue APP-06 "$REPO_APP" "$H4" "$L_APP" \
  "A-6 · Cierre del recorrido" <<'EOF'
## Alcance
- [ ] Resumen, lista "a devolver", faltantes y diferencias antes de cerrar.
- [ ] Confirmación de cierre.
- [ ] Rendición en solo lectura después del cierre.
- [ ] Prueba de widget.

Depende de: {{API-13}}

Plan: {{PLAN}} (sección 4)
EOF

issue APP-07 "$REPO_APP" "$H4" "$L_APP" \
  "A-7 · Estado del recorrido: acciones optimistas y conciliación" <<'EOF'
## Alcance
- [ ] Viewmodel Riverpod del recorrido.
- [ ] Aplicación optimista de recepción, intentos y cobros, conciliada con la respuesta del servidor.
- [ ] Muestra las acciones pendientes de envío.
- [ ] Pruebas del viewmodel; pruebas actuales de entregas en verde.

Depende de: {{APP-02}}

Plan: {{PLAN}} (sección 4)
EOF

issue APP-08 "$REPO_APP" "" "$L_APP,opcional,bloqueado:cliente" \
  "A-8 · Modo sin conexión (opcional)" <<'EOF'
Solo si el cliente confirma que hace falta (supuesto S4: fase 1 funciona con conexión).

## Alcance
- [ ] Base local del recorrido.
- [ ] Cola persistente de acciones.
- [ ] Sincronización y resolución de conflictos.

Relacionado: {{API-00}}

Plan: {{PLAN}} (secciones 1 y 4)
EOF

echo "Issues de ${REPO_PORTAL}…"

issue POR-01 "$REPO_PORTAL" "$H3" "$L_POR" \
  "P-1 · Menú «Logística» y proxy de la API" <<'EOF'
## Alcance
- [ ] Ítem "Logística" solo para admin en `app/components/dashboard-shell.tsx`, detrás de una variable de entorno.
- [ ] Rutas proxy `app/api/logistics/...` con el mismo patrón de sesión que `app/api/products/import/route.ts`.

Depende de: {{API-05}}

Plan: {{PLAN}} (sección 5)
EOF

issue POR-02 "$REPO_PORTAL" "$H3" "$L_POR" \
  "P-2 · Plantilla y lector Excel/CSV de planillas" <<'EOF'
## Alcance
- [ ] Descarga de la plantilla `.xlsx` (como la de productos), con las columnas de la sección 5 del plan.
- [ ] Lector Excel/CSV con ExcelJS que produce el encabezado (planilla, fecha, totales) y filas en JSON.
- [ ] Hash SHA-256 del archivo.

Depende de: {{POR-01}}

Plan: {{PLAN}} (sección 5)
EOF

issue POR-03 "$REPO_PORTAL" "$H3" "$L_POR" \
  "P-3 · Revisión y confirmación de importación" <<'EOF'
## Alcance
- [ ] Resumen declarado contra leído (guías, bultos, importe, paradas).
- [ ] Tabla con errores y advertencias por fila; filtro "solo con problemas".
- [ ] Excluir o incluir filas.
- [ ] Selector de repartidor y fecha.
- [ ] Confirmar (con aceptación explícita si los totales no cuadran) o descartar.

Depende de: {{POR-02}}, {{API-07}}, {{API-08}}

Plan: {{PLAN}} (sección 5)
EOF

issue POR-04 "$REPO_PORTAL" "$H3" "$L_POR" \
  "P-4 · Lista de recorridos" <<'EOF'
## Alcance
- [ ] Recorridos por fecha y estado, con avance (entregadas, no entregadas, pendientes).

Depende de: {{API-09}}

Plan: {{PLAN}} (sección 5)
EOF

issue POR-05 "$REPO_PORTAL" "$H4" "$L_POR" \
  "P-5 · Seguimiento del recorrido" <<'EOF'
## Alcance
- [ ] Avance por parada y por guía.
- [ ] Intentos, cobros e historial de cada guía.
- [ ] Refresco cada 30 s.
- [ ] Cambiar repartidor antes de iniciar.

Depende de: {{POR-04}}, {{API-14}}

Plan: {{PLAN}} (sección 5)
EOF

issue POR-06 "$REPO_PORTAL" "$H4" "$L_POR,bloqueado:cliente" \
  "P-6 · Rendición y exportación" <<'EOF'
## Alcance
- [ ] Vista de la rendición del recorrido cerrado.
- [ ] Exportación `.xlsx` y CSV con tres hojas: resumen; entregadas con cobro; a devolver y faltantes.
- [ ] Ajustar el formato a lo que pida Fixy.

Depende de: {{API-13}}
Bloqueado por: {{API-00}} (formato de rendición)

Plan: {{PLAN}} (sección 5)
EOF

issue POR-07 "$REPO_PORTAL" "$H3" "$L_POR,opcional,bloqueado:cliente" \
  "P-7 · Adaptador PDF de Fixy (opcional)" <<'EOF'
Solo si se confirma que Fixy no puede exportar Excel o CSV.

## Alcance
- [ ] Leer el PDF de Fixy y producir el mismo JSON que el lector Excel.
- [ ] Unir celdas partidas entre líneas (por ejemplo remitos `TVF0E60F-` / `695`).
- [ ] Control de totales contra el encabezado.
- [ ] Datos de plantilla del encabezado (CUIT, domicilio) como advertencia.

Depende de: {{POR-02}}
Bloqueado por: {{API-00}}

Plan: {{PLAN}} (sección 5)
EOF

issue POR-08 "$REPO_PORTAL" "$H4" "$L_POR,tipo:pruebas" \
  "P-8 · Pruebas del lector de planillas y de la exportación" <<'EOF'
El portal no tiene pruebas hoy; estas son las piezas con lógica.

## Casos
- [ ] Lector: fixture completo, columnas faltantes, importes con formato local, filas vacías.
- [ ] Exportación: totales de la rendición coinciden con la suma de cobros y con la lista "a devolver".

Depende de: {{POR-02}}, {{POR-06}}

Plan: {{PLAN}} (sección 7)
EOF

echo "Issues de cierre en ${REPO_API}…"

issue API-20 "$REPO_API" "$H5" "$L_API" \
  "API-20 · Piloto con una planilla real" <<'EOF'
## Criterios de terminado de la fase
- [ ] El fixture se importa, se revisa y se confirma, con totales cuadrados.
- [ ] Una planilla real: un repartidor recibe, entrega, marca no entregadas, cobra y cierra.
- [ ] La rendición exportada coincide con la suma de cobros y con la lista "a devolver".
- [ ] Reintentar cualquier acción no duplica nada.
- [ ] Los pedidos de Y4pido funcionan igual con el módulo encendido y apagado.
- [ ] Sin intervención manual en la base.

Depende de: {{APP-06}}, {{APP-07}}, {{POR-05}}, {{POR-06}}, {{API-18}}, {{API-19}}

Plan: {{PLAN}} (secciones 6 y 8)
EOF

issue API-21 "$REPO_API" "$H5" "$L_API" \
  "API-21 · Despliegue con interruptor" <<'EOF'
## Pasos
- [ ] Migración aditiva en `orders-svc`.
- [ ] Desplegar `packages/shared` y los cuatro servicios para alinear permisos.
- [ ] App de repartidores y portal publicados con la sección oculta.
- [ ] Encender `LOGISTICS_ENABLED` en producción.
- [ ] Rollback documentado: apagar el interruptor.

Depende de: {{API-20}}

Plan: {{PLAN}} (sección 6)
EOF

# --- Tablero de proyecto --------------------------------------------------------------------------

echo "Tablero de proyecto…"
if [[ "$DRY_RUN" == "1" ]]; then
  echo "  [dry-run] crear o reutilizar el proyecto «${PROJECT_TITLE}» y agregar ${#URLS[@]} issues"
  exit 0
fi

if ! projects_json="$(gh project list --owner "$OWNER" --limit 100 --format json 2>/dev/null)"; then
  echo "No se pudo leer los proyectos. Falta el permiso: gh auth refresh -s project" >&2
  echo "Los issues ya están creados; volvé a ejecutar el script después de dar el permiso." >&2
  exit 1
fi

project_number="$(gh project list --owner "$OWNER" --limit 100 --format json \
  --jq ".projects[] | select(.title == \"${PROJECT_TITLE}\") | .number" | head -n1)"
if [[ -z "$project_number" ]]; then
  project_number="$(gh project create --owner "$OWNER" --title "$PROJECT_TITLE" \
    --format json --jq '.number')"
  echo "  + proyecto #${project_number}"
else
  echo "  = proyecto #${project_number} ya existe"
fi
unset projects_json

for url in "${URLS[@]}"; do
  gh project item-add "$project_number" --owner "$OWNER" --url "$url" >/dev/null
done
echo "  ${#URLS[@]} issues en el tablero"

for repo in "$REPO_API" "$REPO_APP" "$REPO_PORTAL"; do
  gh project link "$project_number" --owner "$OWNER" --repo "${OWNER}/${repo}" >/dev/null 2>&1 || true
done

echo "Listo: https://github.com/users/${OWNER}/projects/${project_number}"
