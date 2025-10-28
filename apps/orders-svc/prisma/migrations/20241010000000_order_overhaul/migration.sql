CREATE EXTENSION IF NOT EXISTS "pgcrypto";

DROP TABLE IF EXISTS "OrderAssignment" CASCADE;
DROP TABLE IF EXISTS "OrderItem" CASCADE;
DROP TABLE IF EXISTS "OrderStatusHistory" CASCADE;
DROP TABLE IF EXISTS "OutboxEvent" CASCADE;
DROP TABLE IF EXISTS "Order" CASCADE;
DROP TABLE IF EXISTS "IdempotencyKey" CASCADE;

DROP TYPE IF EXISTS "OrderStatus";
DROP TYPE IF EXISTS "OutboxStatus";

CREATE TYPE "OrderStatus" AS ENUM ('PLACED', 'CONFIRMED', 'ASSIGNED', 'PICKED_UP', 'DELIVERED', 'CANCELED');
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PROCESSING', 'PROCESSED', 'FAILED');

CREATE TABLE "Order" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "customerId" TEXT NOT NULL,
  "merchantId" TEXT NOT NULL,
  "courierId" TEXT,
  "status" "OrderStatus" NOT NULL DEFAULT 'PLACED',
  "items" JSONB NOT NULL,
  "total" NUMERIC(12,2) NOT NULL,
  "currency" VARCHAR(3) NOT NULL,
  "address" TEXT NOT NULL,
  "notes" TEXT,
  "version" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT now(),
  CONSTRAINT "Order_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Order_id_version_key" ON "Order" ("id", "version");
CREATE INDEX "Order_customerId_idx" ON "Order" ("customerId");
CREATE INDEX "Order_merchantId_idx" ON "Order" ("merchantId");
CREATE INDEX "Order_courierId_idx" ON "Order" ("courierId");
CREATE INDEX "Order_status_idx" ON "Order" ("status");

CREATE TABLE "OrderStatusHistory" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "orderId" UUID NOT NULL,
  "fromStatus" "OrderStatus",
  "toStatus" "OrderStatus" NOT NULL,
  "changedBy" TEXT NOT NULL,
  "changedAt" TIMESTAMP(3) NOT NULL DEFAULT now(),
  "metadata" JSONB,
  CONSTRAINT "OrderStatusHistory_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OrderStatusHistory_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "OrderStatusHistory_orderId_changedAt_idx" ON "OrderStatusHistory" ("orderId", "changedAt");

CREATE TABLE "OutboxEvent" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "aggregateId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now(),
  "processedAt" TIMESTAMP(3),
  "retries" INTEGER NOT NULL DEFAULT 0,
  "error" TEXT,
  CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OutboxEvent_status_createdAt_idx" ON "OutboxEvent" ("status", "createdAt");
CREATE INDEX "OutboxEvent_type_idx" ON "OutboxEvent" ("type");

CREATE TABLE "IdempotencyKey" (
  "key" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "responseBody" JSONB,
  "responseHeaders" JSONB,
  "isBase64Encoded" BOOLEAN NOT NULL DEFAULT FALSE,
  "statusCode" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT now(),
  "expiresAt" TIMESTAMP(3),
  CONSTRAINT "IdempotencyKey_pkey" PRIMARY KEY ("key")
);
