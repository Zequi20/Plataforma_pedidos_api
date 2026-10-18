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

`.railway/railway.ts` (Infrastructure as Code) selecciona el `Dockerfile`, ejecuta las migraciones
antes del arranque, inicia el workspace correspondiente y configura `/ready` como health check. Es
un partial llamado `api`: solo administra estos cuatro servicios y nunca modifica ni elimina
PostgreSQL, Redis, sus volumenes ni el panel de comercios. Las variables no se administran desde
ese archivo (`variables: { managed: false }`); se siguen definiendo en el dashboard.

Para cambiar la configuracion de build o deploy, editar `.railway/railway.ts` y aplicar con el CLI
(requiere Node 22 o superior y el proyecto vinculado con `railway link`):

```bash
railway config plan    # muestra el diff, no cambia nada
railway config apply   # aplica el diff revisado
```

No editar build, start, pre-deploy ni health check desde el dashboard: el siguiente `apply` los
vuelve a dejar como indica el archivo.

## Variables compartidas

Definir todas las variables sin comentar de cada `.env.example`: `dotenv-safe` detiene el proceso
al arrancar si falta alguna o esta vacia (la excepcion es `DIRECT_URL`, que el comando del
contenedor completa a partir de `DATABASE_URL`). Todos los servicios comparten:

```dotenv
NODE_ENV=production
REDIS_URL=${{yapido-redis.REDIS_URL}}
AUTH_SVC_API_KEY=<mismo-secreto-en-los-cuatro-servicios>
```

Referenciar la misma base de datos en los cuatro servicios:

```dotenv
DATABASE_URL=${{yapido-postgres.DATABASE_URL}}
DIRECT_URL=${{yapido-postgres.DATABASE_URL}}
```

El comando del contenedor agrega o reemplaza automaticamente el parametro `schema` con `auth`,
`products`, `orders` o `notify`, segun el servicio. Esto se aplica tanto a las migraciones como al
proceso HTTP y evita que dos servicios creen sus tablas en el schema `public`.

### Migraciones desde una maquina local

Para aplicar las migraciones mediante el proxy TCP publico de Railway, se puede indicar como
parametro la URL PostgreSQL publica completa. En ese caso el script la usa directamente y no pide
otra URL. Tambien se puede indicar solamente el endpoint:

```bash
./migrate-railway.sh hayabusa.proxy.rlwy.net:51086
```

Con solo el endpoint, el script usa `RAILWAY_DATABASE_URL` como URL base o solicita de forma oculta
el password y asume el usuario `postgres` y la base `railway`. Estos valores se pueden cambiar con
`RAILWAY_PGUSER` y `RAILWAY_PGDATABASE`.

El endpoint se obtiene en `Postgres` > `Settings` > `Public Networking`. Para una ejecucion no
interactiva se pueden definir `RAILWAY_PUBLIC_ENDPOINT`, `RAILWAY_DATABASE_URL` y usar `--yes`; ver
`./migrate-railway.sh --help`.

### Si una migracion anterior uso `public`

Un error `P3018` con `relation ... already exists` y un log que indique `schema "public"` significa
que mas de un servicio intento migrar el mismo schema. Desplegar esta configuracion nuevamente hace
que cada servicio use su propio schema y su propio historial de migraciones.

No marcar la migracion fallida de `public` como aplicada: pertenece al schema equivocado. Tampoco
eliminar tablas de `public` sin revisar antes si contienen datos que deban conservarse. Si la base es
descartable y solo contiene intentos de despliegue, recrearla es una limpieza opcional, no un
requisito para usar los schemas separados.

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
/package.json
/pnpm-lock.yaml
/pnpm-workspace.yaml
/tsconfig*.json
```

Esta configuracion es independiente de `render.yaml`. Render continua usando sus comandos Node y
no interpreta `.railway/railway.ts` ni el `Dockerfile`.
