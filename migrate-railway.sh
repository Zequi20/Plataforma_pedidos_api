#!/usr/bin/env bash

set -Eeuo pipefail

readonly SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

ASSUME_YES=false
connection_target=""
target_was_argument=false

SERVICES=(
  "apps/auth-svc:auth"
  "apps/products-svc:products"
  "apps/orders-svc:orders"
  "apps/notify-svc:notify"
)

usage() {
  cat <<'EOF'
Uso:
  ./migrate-railway.sh <url-postgresql-publica> [--yes]
  ./migrate-railway.sh <host-publico:puerto> [--yes]

Ejemplo:
  ./migrate-railway.sh hayabusa.proxy.rlwy.net:51086

Si se pasa una URL PostgreSQL completa, el script la usa directamente y no solicita otra URL. Ten
en cuenta que incluir credenciales en un argumento puede guardarlas en el historial del shell.

Si se pasa solo host:puerto, el script usa RAILWAY_DATABASE_URL como URL base. Si esa variable no
existe, solicita unicamente el password y usa estos valores configurables:
  RAILWAY_PGUSER       Usuario PostgreSQL (por defecto: postgres).
  RAILWAY_PGDATABASE   Base de datos (por defecto: railway).
  RAILWAY_PGPASSWORD   Password PostgreSQL (se solicita si no esta definido).

Para automatizacion se pueden usar variables de entorno:
  RAILWAY_PUBLIC_ENDPOINT='hayabusa.proxy.rlwy.net:51086' \
  RAILWAY_DATABASE_URL='postgresql://...' \
  ./migrate-railway.sh --yes

RAILWAY_DATABASE_URL puede ser DATABASE_URL o DATABASE_PUBLIC_URL copiada desde Railway.
EOF
}

die() {
  echo "Error: $*" >&2
  exit 1
}

cleanup() {
  unset railway_database_url base_database_url database_url normalized_output
  unset railway_password railway_user railway_database
  unset connection_target normalized_connection
  unset RAILWAY_DATABASE_URL RAILWAY_PGPASSWORD
}

trap cleanup EXIT

while (($# > 0)); do
  case "$1" in
    --endpoint)
      shift
      (($# > 0)) || die "Falta el valor de --endpoint."
      [[ "$1" != -* ]] || die "Falta el valor de --endpoint."
      [[ "$target_was_argument" == false ]] || die "La conexion se indico mas de una vez."
      connection_target="$1"
      target_was_argument=true
      ;;
    --yes|-y)
      ASSUME_YES=true
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    --)
      ;;
    -*)
      die "Opcion desconocida: $1. Usa --help para ver las opciones."
      ;;
    *)
      [[ "$target_was_argument" == false ]] || die "La conexion se indico mas de una vez."
      connection_target="$1"
      target_was_argument=true
      ;;
  esac
  shift
done

connection_target="${connection_target:-${RAILWAY_PUBLIC_ENDPOINT:-}}"
[[ -n "$connection_target" ]] || die "Indica la URL publica o el endpoint de Railway."

command -v node >/dev/null 2>&1 || die "Node.js no esta instalado o no esta en PATH."
command -v pnpm >/dev/null 2>&1 || die "pnpm no esta instalado o no esta en PATH."

railway_database_url="${RAILWAY_DATABASE_URL:-}"
railway_user="${RAILWAY_PGUSER:-${PGUSER:-postgres}}"
railway_database="${RAILWAY_PGDATABASE:-${PGDATABASE:-railway}}"
railway_password="${RAILWAY_PGPASSWORD:-${PGPASSWORD:-}}"

if [[ "$connection_target" != postgres://* && "$connection_target" != postgresql://* ]]; then
  if [[ -z "$railway_database_url" && -z "$railway_password" ]]; then
    [[ -t 0 ]] || die "Define RAILWAY_DATABASE_URL o RAILWAY_PGPASSWORD en modo no interactivo."
    echo "Migraciones remotas de Railway para Y4pido"
    echo "El password no se mostrara ni se guardara en ningun archivo."
    read -r -s -p "Password PostgreSQL de Railway: " railway_password
    echo
  fi
fi

if [[ -z "$railway_database_url" ]]; then
  [[ -n "$railway_user" ]] || die "El usuario PostgreSQL no puede estar vacio."
  [[ -n "$railway_database" ]] || die "El nombre de la base de datos no puede estar vacio."
  [[ -n "$railway_password" || "$connection_target" == postgres://* || "$connection_target" == postgresql://* ]] \
    || die "El password PostgreSQL no puede estar vacio."
fi

# La URL base viaja por stdin y los datos sensibles viajan por el entorno para no exponerlos como
# argumentos de procesos adicionales. Se conserva la configuracion SSL definida en la URL.
normalized_output="$({
  printf '%s' "$railway_database_url" | \
    RAILWAY_CONNECTION_TARGET="$connection_target" \
    RAILWAY_CONNECTION_USER="$railway_user" \
    RAILWAY_CONNECTION_PASSWORD="$railway_password" \
    RAILWAY_CONNECTION_DATABASE="$railway_database" \
    node -e '
    let input = "";

    process.stdin.setEncoding("utf8");
    process.stdin.on("data", chunk => { input += chunk; });
    process.stdin.on("end", () => {
      try {
        const targetValue = process.env.RAILWAY_CONNECTION_TARGET?.trim() ?? "";
        const isCompleteUrl = /^postgres(?:ql)?:\/\//i.test(targetValue);
        let url;
        let publicEndpoint;

        if (isCompleteUrl) {
          url = new URL(targetValue);
          publicEndpoint = url.host;
        } else {
          const endpoint = new URL(`http://${targetValue}`);
          if (
            !endpoint.hostname ||
            !endpoint.port ||
            endpoint.username ||
            endpoint.password ||
            endpoint.pathname !== "/" ||
            endpoint.search ||
            endpoint.hash
          ) {
            throw new Error("endpoint publico no valido");
          }

          publicEndpoint = endpoint.host;
          if (input.trim()) {
            url = new URL(input.trim());
          } else {
            const user = process.env.RAILWAY_CONNECTION_USER ?? "";
            const password = process.env.RAILWAY_CONNECTION_PASSWORD ?? "";
            const database = process.env.RAILWAY_CONNECTION_DATABASE ?? "";
            if (!user || !password || !database || /[/?#]/.test(database)) {
              throw new Error("faltan credenciales o base de datos");
            }

            url = new URL("postgresql://placeholder/railway");
            url.username = user;
            url.password = password;
            url.pathname = `/${database}`;
          }

          url.host = endpoint.host;
        }

        if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
          throw new Error("protocolo no compatible");
        }
        if (!url.hostname || !url.pathname || url.pathname === "/") {
          throw new Error("faltan el host o el nombre de la base de datos");
        }

        url.searchParams.delete("schema");
        process.stdout.write(`${url.toString()}\n${publicEndpoint}\n`);
      } catch {
        process.stderr.write(
          "La conexion debe ser una URL PostgreSQL o un endpoint con formato host:puerto.\n",
        );
        process.exit(1);
      }
    });
  '
})" || die "No se pudo validar la configuracion ingresada."

mapfile -t normalized_connection <<< "$normalized_output"
unset normalized_output

base_database_url="${normalized_connection[0]:-}"
public_endpoint="${normalized_connection[1]:-}"
[[ -n "$base_database_url" && -n "$public_endpoint" ]] \
  || die "No se pudo normalizar la conexion ingresada."

unset connection_target normalized_connection
unset railway_database_url railway_password railway_user railway_database
unset RAILWAY_DATABASE_URL RAILWAY_PGPASSWORD

echo
echo "Se aplicaran migraciones mediante el endpoint publico $public_endpoint."
if [[ "$ASSUME_YES" != true ]]; then
  [[ -t 0 ]] || die "Usa --yes para confirmar una ejecucion no interactiva."
  read -r -p "Esto modificara la base remota. Continuar? [s/N]: " confirmation
  [[ "$confirmation" =~ ^[sSyY]$ ]] || die "Operacion cancelada."
fi

with_schema() {
  local schema="$1"

  printf '%s' "$base_database_url" | SCHEMA="$schema" node -e '
    let input = "";

    process.stdin.setEncoding("utf8");
    process.stdin.on("data", chunk => { input += chunk; });
    process.stdin.on("end", () => {
      const url = new URL(input);
      url.searchParams.set("schema", process.env.SCHEMA);
      process.stdout.write(url.toString());
    });
  '
}

for service_config in "${SERVICES[@]}"; do
  IFS=: read -r service schema <<< "$service_config"
  schema_file="$SCRIPT_DIR/$service/prisma/schema.prisma"

  [[ -f "$schema_file" ]] || die "No se encontro $service/prisma/schema.prisma."

  database_url="$(with_schema "$schema")"

  echo
  echo "Aplicando migraciones de $service (schema: $schema)..."
  (
    cd "$SCRIPT_DIR/$service"
    DATABASE_URL="$database_url" \
      DIRECT_URL="$database_url" \
      pnpm exec prisma migrate deploy
  )
done

echo
echo "Migraciones de Railway aplicadas correctamente."
