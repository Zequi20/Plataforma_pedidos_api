ARG NODE_VERSION=20.11.1

# ---------- base ----------
FROM node:${NODE_VERSION}-bookworm-slim AS base
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

RUN corepack enable && corepack prepare pnpm@9.12.2 --activate

# ---------- deps (cacheable) ----------
FROM base AS deps

# Solo manifests primero para maximizar cache
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY tsconfig.base.json tsconfig.json tsconfig.eslint.json ./

# Si tus packages/apps tienen package.json propios, conviene copiarlos sin el código:
# (si no existen algunos, podés borrar estas líneas)
COPY apps/**/package.json ./apps/
COPY packages/**/package.json ./packages/

# Cache de pnpm (BuildKit)
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store \
 && pnpm install --frozen-lockfile

# ---------- build ----------
FROM deps AS build

# Ahora sí copiamos el código completo
COPY packages ./packages
COPY apps ./apps

# Build shared + servicio específico
ARG SERVICE_PACKAGE
ARG SERVICE_PATH

RUN pnpm --filter @apipedidos/shared build \
 && pnpm --filter ${SERVICE_PACKAGE} prisma:generate \
 && pnpm --filter ${SERVICE_PACKAGE} build

# ---------- runtime ----------
FROM base AS runtime

# Usuario no root opcional
# USER node

ARG SERVICE_PACKAGE
ENV SERVICE_PACKAGE=${SERVICE_PACKAGE}
ENV NODE_ENV=production

# Traer node_modules + código ya build
COPY --from=build /app /app

# Importante: NO copies .env acá; mejor manejarlo por compose
CMD ["sh", "-c", "pnpm --filter ${SERVICE_PACKAGE} start"]