-- Add audit fields to tables missing them
ALTER TABLE "UserRole" ADD COLUMN "createdAt" TIMESTAMP(3);
ALTER TABLE "UserRole" ADD COLUMN "updatedAt" TIMESTAMP(3);
UPDATE "UserRole" SET "createdAt" = "assignedAt", "updatedAt" = "assignedAt" WHERE "createdAt" IS NULL OR "updatedAt" IS NULL;
ALTER TABLE "UserRole" ALTER COLUMN "createdAt" SET NOT NULL;
ALTER TABLE "UserRole" ALTER COLUMN "createdAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "UserRole" ALTER COLUMN "updatedAt" SET NOT NULL;

ALTER TABLE "RefreshToken" ADD COLUMN "updatedAt" TIMESTAMP(3);
UPDATE "RefreshToken" SET "updatedAt" = "createdAt" WHERE "updatedAt" IS NULL;
ALTER TABLE "RefreshToken" ALTER COLUMN "updatedAt" SET NOT NULL;

ALTER TABLE "PasswordResetToken" ADD COLUMN "updatedAt" TIMESTAMP(3);
UPDATE "PasswordResetToken" SET "updatedAt" = "createdAt" WHERE "updatedAt" IS NULL;
ALTER TABLE "PasswordResetToken" ALTER COLUMN "updatedAt" SET NOT NULL;

ALTER TABLE "MerchantMember" ADD COLUMN "createdAt" TIMESTAMP(3);
ALTER TABLE "MerchantMember" ADD COLUMN "updatedAt" TIMESTAMP(3);
UPDATE "MerchantMember" SET "createdAt" = "joinedAt", "updatedAt" = "joinedAt" WHERE "createdAt" IS NULL OR "updatedAt" IS NULL;
ALTER TABLE "MerchantMember" ALTER COLUMN "createdAt" SET NOT NULL;
ALTER TABLE "MerchantMember" ALTER COLUMN "createdAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "MerchantMember" ALTER COLUMN "updatedAt" SET NOT NULL;

ALTER TABLE "OutboxEvent" ADD COLUMN "updatedAt" TIMESTAMP(3);
UPDATE "OutboxEvent" SET "updatedAt" = "createdAt" WHERE "updatedAt" IS NULL;
ALTER TABLE "OutboxEvent" ALTER COLUMN "updatedAt" SET NOT NULL;
