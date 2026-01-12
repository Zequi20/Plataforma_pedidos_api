-- Add audit fields to tables missing them
ALTER TABLE "OrderStatusHistory" ADD COLUMN "createdAt" TIMESTAMP(3);
ALTER TABLE "OrderStatusHistory" ADD COLUMN "updatedAt" TIMESTAMP(3);
UPDATE "OrderStatusHistory" SET "createdAt" = "changedAt", "updatedAt" = "changedAt" WHERE "createdAt" IS NULL OR "updatedAt" IS NULL;
ALTER TABLE "OrderStatusHistory" ALTER COLUMN "createdAt" SET NOT NULL;
ALTER TABLE "OrderStatusHistory" ALTER COLUMN "createdAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "OrderStatusHistory" ALTER COLUMN "updatedAt" SET NOT NULL;

ALTER TABLE "OutboxEvent" ADD COLUMN "updatedAt" TIMESTAMP(3);
UPDATE "OutboxEvent" SET "updatedAt" = "createdAt" WHERE "updatedAt" IS NULL;
ALTER TABLE "OutboxEvent" ALTER COLUMN "updatedAt" SET NOT NULL;
