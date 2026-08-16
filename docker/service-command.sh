#!/bin/sh

set -eu

resolve_service_package() {
  if [ -n "${SERVICE_PACKAGE:-}" ]; then
    candidate="$SERVICE_PACKAGE"
  else
    railway_service_name="$(
      printf '%s' "${RAILWAY_SERVICE_NAME:-}" | tr '[:upper:]_' '[:lower:]-'
    )"

    case "$railway_service_name" in
      *auth*) candidate='@apipedidos/auth-svc' ;;
      *product*) candidate='@apipedidos/products-svc' ;;
      *order*) candidate='@apipedidos/orders-svc' ;;
      *notif*) candidate='@apipedidos/notify-svc' ;;
      *)
        echo >&2 'Unable to determine which workspace service to run.'
        echo >&2 'Name the Railway service auth/products/orders/notify, or set SERVICE_PACKAGE explicitly.'
        exit 64
        ;;
    esac
  fi

  case "$candidate" in
    '@apipedidos/auth-svc' | \
    '@apipedidos/products-svc' | \
    '@apipedidos/orders-svc' | \
    '@apipedidos/notify-svc')
      printf '%s\n' "$candidate"
      ;;
    *)
      echo >&2 "Unsupported SERVICE_PACKAGE: $candidate"
      exit 64
      ;;
  esac
}

database_schema_for_package() {
  case "$1" in
    '@apipedidos/auth-svc') printf '%s\n' 'auth' ;;
    '@apipedidos/products-svc') printf '%s\n' 'products' ;;
    '@apipedidos/orders-svc') printf '%s\n' 'orders' ;;
    '@apipedidos/notify-svc') printf '%s\n' 'notify' ;;
    *)
      echo >&2 "Unable to determine the database schema for: $1"
      exit 64
      ;;
  esac
}

url_with_schema() {
  schema="$1"
  database_url="$2"

  printf '%s' "$database_url" | DATABASE_SCHEMA="$schema" node -e '
    let input = "";

    process.stdin.setEncoding("utf8");
    process.stdin.on("data", chunk => { input += chunk; });
    process.stdin.on("end", () => {
      try {
        const url = new URL(input.trim());
        if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
          throw new Error("unsupported protocol");
        }
        url.searchParams.set("schema", process.env.DATABASE_SCHEMA);
        process.stdout.write(url.toString());
      } catch {
        process.stderr.write("DATABASE_URL and DIRECT_URL must be valid PostgreSQL URLs.\n");
        process.exit(1);
      }
    });
  '
}

configure_database_urls() {
  schema="$(database_schema_for_package "$service_package")"

  if [ -z "${DATABASE_URL:-}" ]; then
    echo >&2 'DATABASE_URL is required for migrate and start commands.'
    exit 64
  fi

  DATABASE_URL="$(url_with_schema "$schema" "$DATABASE_URL")"

  if [ -n "${DIRECT_URL:-}" ]; then
    DIRECT_URL="$(url_with_schema "$schema" "$DIRECT_URL")"
  else
    DIRECT_URL="$DATABASE_URL"
  fi

  export DATABASE_URL DIRECT_URL
  echo "Using PostgreSQL schema '$schema'"
}

command="${1:-}"
service_package="$(resolve_service_package)"

echo "Running '$command' for $service_package"

case "$command" in
  build)
    pnpm --filter "$service_package" prisma:generate
    exec pnpm --filter "$service_package" build
    ;;
  migrate)
    configure_database_urls
    exec pnpm --filter "$service_package" migrate
    ;;
  start)
    configure_database_urls
    exec pnpm --filter "$service_package" start
    ;;
  *)
    echo >&2 'Usage: service-command.sh build|migrate|start'
    exit 64
    ;;
esac
