-- Ensure UUID generator
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Outbox is transient; reset and change id to UUID
TRUNCATE "OutboxEvent";
ALTER TABLE "OutboxEvent" DROP CONSTRAINT "OutboxEvent_pkey";
ALTER TABLE "OutboxEvent" DROP COLUMN "id";
ALTER TABLE "OutboxEvent" ADD COLUMN "id" UUID NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE "OutboxEvent" ADD CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id");
