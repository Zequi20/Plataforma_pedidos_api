-- Add audit fields to tables missing them
ALTER TABLE "NotificationLog" ADD COLUMN "updatedAt" TIMESTAMP(3);
UPDATE "NotificationLog" SET "updatedAt" = "createdAt" WHERE "updatedAt" IS NULL;
ALTER TABLE "NotificationLog" ALTER COLUMN "updatedAt" SET NOT NULL;

ALTER TABLE "NotificationDedup" ADD COLUMN "updatedAt" TIMESTAMP(3);
UPDATE "NotificationDedup" SET "updatedAt" = "createdAt" WHERE "updatedAt" IS NULL;
ALTER TABLE "NotificationDedup" ALTER COLUMN "updatedAt" SET NOT NULL;

ALTER TABLE "OutboxEvent" ADD COLUMN "updatedAt" TIMESTAMP(3);
UPDATE "OutboxEvent" SET "updatedAt" = "createdAt" WHERE "updatedAt" IS NULL;
ALTER TABLE "OutboxEvent" ALTER COLUMN "updatedAt" SET NOT NULL;
