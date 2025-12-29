-- Outbox is transient; reset and change id to integer
TRUNCATE "OutboxEvent";
ALTER TABLE "OutboxEvent" DROP CONSTRAINT "OutboxEvent_pkey";
ALTER TABLE "OutboxEvent" DROP COLUMN "id";
ALTER TABLE "OutboxEvent" ADD COLUMN "id" SERIAL NOT NULL;
ALTER TABLE "OutboxEvent" ADD CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id");
