ARG NODE_VERSION=20.11.1

FROM node:${NODE_VERSION}-bookworm-slim

WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

RUN corepack enable && corepack prepare pnpm@9.12.2 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY tsconfig.base.json tsconfig.json tsconfig.eslint.json ./
COPY packages ./packages
COPY apps ./apps
COPY docker ./docker

RUN pnpm install --frozen-lockfile
RUN pnpm --filter @apipedidos/shared build

ARG SERVICE_PACKAGE
ARG RAILWAY_SERVICE_NAME

ENV SERVICE_PACKAGE=${SERVICE_PACKAGE}

RUN sh ./docker/service-command.sh build

CMD ["sh", "./docker/service-command.sh", "start"]
