#!/usr/bin/env bash

set -Eeuo pipefail

readonly SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

SERVICES=(
  "apps/auth-svc:auth"
  "apps/products-svc:products"
  "apps/orders-svc:orders"
  "apps/notify-svc:notify"
)

die() {
  echo "Error: $*" >&2
  exit 1
}

command -v node >/dev/null 2>&1 || die "Node.js no esta instalado o no esta en PATH."
command -v pnpm >/dev/null 2>&1 || die "pnpm no esta instalado o no esta en PATH."

echo "Migraciones remotas de Y4pido"
echo "La URL no se mostrara ni se guardara en ningun archivo."
read -r -s -p "External Database URL de Render: " EXTERNAL_DATABASE_URL
echo

[[ -n "$EXTERNAL_DATABASE_URL" ]] || die "La URL no puede estar vacia."

# Se envia la URL por stdin para no exponerla como argumento de otro proceso.
BASE_DATABASE_URL="$({
  printf '%s' "$EXTERNAL_DATABASE_URL" | node -e '
    let input = "";

    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { input += chunk; });
    process.stdin.on("end", () => {
      try {
        const url = new URL(input.trim());
        if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
          throw new Error("protocolo no compatible");
        }
        if (!url.hostname || !url.pathname || url.pathname === "/") {
          throw new Error("faltan el host o el nombre de la base de datos");
        }
        url.searchParams.set("sslmode", "require");
        url.searchParams.delete("schema");
        process.stdout.write(url.toString());
      } catch {
        process.stderr.write("La URL debe ser una URL PostgreSQL valida.\n");
        process.exit(1);
      }
    });
  '
})" || die "No se pudo validar la URL ingresada."

unset EXTERNAL_DATABASE_URL

read -r -p "Se aplicaran migraciones en la base remota. Continuar? [s/N]: " CONFIRMATION
[[ "$CONFIRMATION" =~ ^[sSyY]$ ]] || die "Operacion cancelada."

with_schema() {
  local schema="$1"

  printf '%s' "$BASE_DATABASE_URL" | SCHEMA="$schema" node -e '
    let input = "";

    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { input += chunk; });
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

unset BASE_DATABASE_URL database_url

echo
echo "Migraciones remotas aplicadas correctamente."
