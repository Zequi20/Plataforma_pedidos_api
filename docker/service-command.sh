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

command="${1:-}"
service_package="$(resolve_service_package)"

echo "Running '$command' for $service_package"

case "$command" in
  build)
    pnpm --filter "$service_package" prisma:generate
    exec pnpm --filter "$service_package" build
    ;;
  migrate)
    exec pnpm --filter "$service_package" migrate
    ;;
  start)
    exec pnpm --filter "$service_package" start
    ;;
  *)
    echo >&2 'Usage: service-command.sh build|migrate|start'
    exit 64
    ;;
esac
