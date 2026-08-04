#!/usr/bin/env bash

set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ASSUME_YES=false

SERVICES=(
  "apps/auth-svc:auth"
  "apps/products-svc:products"
  "apps/orders-svc:orders"
)

usage() {
  cat <<'EOF'
Uso:
  ./seed-external.sh [--yes]

Por seguridad, la URL no se acepta como argumento. El script la solicita de forma oculta o lee:
  EXTERNAL_DATABASE_URL   URL PostgreSQL externa sin el parametro schema.
  SEED_ADMIN_EMAILS       Emails de administradores separados por coma (opcional).
  SEED_ADMIN_PASSWORD     Password del administrador (requerido en modo no interactivo).

Ejemplo no interactivo:
  EXTERNAL_DATABASE_URL='postgresql://...' \
  SEED_ADMIN_EMAILS='admin@example.com' \
  SEED_ADMIN_PASSWORD='password-seguro' \
  ./seed-external.sh --yes

El script ejecuta los seeds de auth, products y orders en sus respectivos schemas.
EOF
}

die() {
  echo "Error: $*" >&2
  exit 1
}

cleanup() {
  unset external_database_url base_database_url database_url
  unset admin_password admin_password_confirmation admin_emails
}

trap cleanup EXIT

while (($# > 0)); do
  case "$1" in
    --)
      ;;
    --yes|-y)
      ASSUME_YES=true
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      die "Argumento desconocido: $1. Usa --help para ver las opciones."
      ;;
  esac
  shift
done

command -v node >/dev/null 2>&1 || die "Node.js no esta instalado o no esta en PATH."
command -v pnpm >/dev/null 2>&1 || die "pnpm no esta instalado o no esta en PATH."

external_database_url="${EXTERNAL_DATABASE_URL:-}"
if [[ -z "$external_database_url" ]]; then
  [[ -t 0 ]] || die "Define EXTERNAL_DATABASE_URL cuando ejecutes el script sin una terminal interactiva."
  echo "Seeds remotos de Y4pido"
  echo "La URL no se mostrara ni se guardara en ningun archivo."
  read -r -s -p "External Database URL: " external_database_url
  echo
fi

[[ -n "$external_database_url" ]] || die "La URL no puede estar vacia."

# La URL viaja por stdin para no exponerla como argumento de otro proceso. Se conserva un
# sslmode explicito y se usa require como valor seguro para conexiones externas por defecto.
base_database_url="$({
  printf '%s' "$external_database_url" | node -e '
    let input = "";

    process.stdin.setEncoding("utf8");
    process.stdin.on("data", chunk => { input += chunk; });
    process.stdin.on("end", () => {
      try {
        const url = new URL(input.trim());
        if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
          throw new Error("protocolo no compatible");
        }
        if (!url.hostname || !url.pathname || url.pathname === "/") {
          throw new Error("faltan el host o el nombre de la base de datos");
        }
        if (!url.searchParams.has("sslmode")) {
          url.searchParams.set("sslmode", "require");
        }
        url.searchParams.delete("schema");
        process.stdout.write(url.toString());
      } catch {
        process.stderr.write("La URL debe ser una URL PostgreSQL valida.\n");
        process.exit(1);
      }
    });
  '
})" || die "No se pudo validar la URL ingresada."

unset external_database_url EXTERNAL_DATABASE_URL

admin_emails="${SEED_ADMIN_EMAILS:-${SEED_ADMIN_EMAIL:-admin@apipedidos.local}}"
admin_password="${SEED_ADMIN_PASSWORD:-}"

if [[ -z "$admin_password" ]]; then
  [[ -t 0 ]] || die "Define SEED_ADMIN_PASSWORD cuando ejecutes el script sin una terminal interactiva."
  read -r -s -p "Password para el administrador del seed: " admin_password
  echo
  read -r -s -p "Repite el password: " admin_password_confirmation
  echo
  [[ "$admin_password" == "$admin_password_confirmation" ]] || die "Los passwords no coinciden."
fi

((${#admin_password} >= 8)) || die "SEED_ADMIN_PASSWORD debe tener al menos 8 caracteres."

echo
echo "Se ejecutaran seeds en los schemas auth, products y orders."
echo "Admin seed: $admin_emails"
echo "El servicio notify no contiene datos iniciales y sera omitido."

if [[ "$ASSUME_YES" != true ]]; then
  [[ -t 0 ]] || die "Usa --yes para confirmar una ejecucion no interactiva."
  read -r -p "Esto modificara la base externa. Continuar? [s/N]: " confirmation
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
  seed_file="$SCRIPT_DIR/$service/prisma/seed.ts"

  [[ -f "$schema_file" ]] || die "No se encontro $service/prisma/schema.prisma."
  [[ -f "$seed_file" ]] || die "No se encontro $service/prisma/seed.ts."

  database_url="$(with_schema "$schema")"

  echo
  echo "Preparando cliente Prisma de $service (schema: $schema)..."
  (
    cd "$SCRIPT_DIR/$service"
    DATABASE_URL="$database_url" DIRECT_URL="$database_url" pnpm exec prisma generate
  )

  echo "Ejecutando seed de $service..."
  if [[ "$schema" == "auth" ]]; then
    (
      cd "$SCRIPT_DIR/$service"
      DATABASE_URL="$database_url" \
        DIRECT_URL="$database_url" \
        SEED_ADMIN_EMAILS="$admin_emails" \
        SEED_ADMIN_PASSWORD="$admin_password" \
        pnpm run db:seed
    )
  else
    (
      cd "$SCRIPT_DIR/$service"
      DATABASE_URL="$database_url" DIRECT_URL="$database_url" pnpm run db:seed
    )
  fi
done

echo
echo "Seeds externos ejecutados correctamente."
