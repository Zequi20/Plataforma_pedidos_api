#!/usr/bin/env bash

set -e
EXTERNAL_DATABASE_URL="postgresql://apipedidos_0y1l_user:Y3bvXwBMFMlT1IoJzphMVvF456cbc39U@dpg-d7mdlm67r5hc7384siig-a.ohio-postgres.render.com/apipedidos_0y1l"
BASE_DATABASE_URL="${DATABASE_URL:-postgresql:$EXTERNAL_DATABASE_URL?sslmode=require}"
BASE_DIRECT_URL="${DIRECT_URL:-$BASE_DATABASE_URL}"

with_schema() {
  node -e '
    const url = new URL(process.argv[1]);
    url.searchParams.set("schema", process.argv[2]);
    console.log(url.toString());
  ' "$1" "$2"
}

echo "🌱 Ejecutando seeds en todos los servicios..."

SERVICES=(
  "apps/auth-svc auth"
  "apps/orders-svc orders"
  "apps/products-svc products"
  "apps/notify-svc notify"
)

for SERVICE_CONFIG in "${SERVICES[@]}"; do
  read -r SERVICE SCHEMA <<< "$SERVICE_CONFIG"
  export DATABASE_URL
  export DIRECT_URL
  DATABASE_URL="$(with_schema "$BASE_DATABASE_URL" "$SCHEMA")"
  DIRECT_URL="$(with_schema "$BASE_DIRECT_URL" "$SCHEMA")"

  echo "➡️ Migrando $SERVICE en schema '$SCHEMA'..."

  if [ -f "$SERVICE/prisma/schema.prisma" ]; then
    (cd "$SERVICE" && pnpm exec prisma migrate deploy)
  else
    echo "⚠️  No tiene schema.prisma, se salta migración"
  fi

  echo "➡️ Seeding $SERVICE..."

  if [ -f "$SERVICE/prisma/seed.ts" ] || [ -f "$SERVICE/prisma/seed.js" ]; then
    (cd "$SERVICE" && pnpm exec prisma db seed)
  else
    echo "⚠️  No tiene seed, se salta"
  fi

done

echo "✅ Seeds ejecutados en todos los servicios"
