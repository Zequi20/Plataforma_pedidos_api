# Despliegue en Railway

La aplicacion se despliega como cuatro servicios desde la raiz de este monorepo, junto con una
instancia PostgreSQL y una instancia Redis en el mismo proyecto de Railway.

## Servicios

Cada servicio debe usar este repositorio con `Root Directory` en `/`. El `Dockerfile` detecta el
workspace a partir de `RAILWAY_SERVICE_NAME`; por eso los nombres deben contener `auth`,
`products`, `orders` o `notify`. Si se usa otro nombre, definir `SERVICE_PACKAGE` explicitamente.

| Servicio sugerido | `SERVICE_PACKAGE` alternativo | `PORT` | Schema PostgreSQL |
| --- | --- | ---: | --- |
| `yapido-auth-svc` | `@apipedidos/auth-svc` | `3001` | `auth` |
| `yapido-products-svc` | `@apipedidos/products-svc` | `3004` | `products` |
| `yapido-orders-svc` | `@apipedidos/orders-svc` | `3002` | `orders` |
| `yapido-notify-svc` | `@apipedidos/notify-svc` | `3003` | `notify` |

`railway.json` selecciona el `Dockerfile`, ejecuta las migraciones antes del arranque, inicia el
workspace correspondiente y configura `/ready` como health check. No se debe configurar otro build
o start command en el dashboard.

## Variables compartidas

Definir las variables de cada `.env.example`. Como minimo, todos los servicios requieren:

```dotenv
NODE_ENV=production
REDIS_URL=${{Redis.REDIS_URL}}
AUTH_SVC_API_KEY=<mismo-secreto-en-los-cuatro-servicios>
```

Configurar la misma base de datos con un schema diferente para cada servicio:

```dotenv
# Ejemplo para auth; reemplazar auth por products, orders o notify segun el servicio.
DATABASE_URL=${{Postgres.DATABASE_URL}}?schema=auth
DIRECT_URL=${{Postgres.DATABASE_URL}}?schema=auth
```

El servicio de autenticacion tambien requiere secretos JWT aleatorios de al menos 32 caracteres:

```dotenv
JWT_ACCESS_SECRET=<secreto-aleatorio>
JWT_REFRESH_SECRET=<otro-secreto-aleatorio>
```

## Comunicacion interna

Usar puertos fijos para que las URLs privadas sean estables:

```dotenv
# products, orders y notify
AUTH_SVC_INTROSPECT_URL=http://${{yapido-auth-svc.RAILWAY_PRIVATE_DOMAIN}}:3001/api/v1/introspect

# orders
PRODUCTS_SVC_BASE_URL=http://${{yapido-products-svc.RAILWAY_PRIVATE_DOMAIN}}:3004/api/v1
```

Configurar `SOCKET_CORS_ORIGIN` con el origen publico del frontend. Para el primer despliegue de
notificaciones se puede usar `PUSH_PROVIDER=noop`; Firebase requiere ademas `FCM_PROJECT_ID`,
`FCM_CLIENT_EMAIL` y `FCM_PRIVATE_KEY`.

## Watch paths

Para evitar desplegar los cuatro servicios con cada cambio, configurar en cada servicio su carpeta
`apps/<servicio>/**` y tambien estas rutas compartidas:

```text
/packages/shared/**
/docker/**
/Dockerfile
/railway.json
/package.json
/pnpm-lock.yaml
/pnpm-workspace.yaml
/tsconfig*.json
```

Esta configuracion es independiente de `render.yaml`. Render continua usando sus comandos Node y
no interpreta `railway.json` ni el `Dockerfile`.
