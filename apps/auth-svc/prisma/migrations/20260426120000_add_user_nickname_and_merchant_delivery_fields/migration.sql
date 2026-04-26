-- AlterTable
ALTER TABLE "User" ADD COLUMN "nickname" TEXT;

-- AlterTable
ALTER TABLE "Merchant"
ADD COLUMN "deliveryCost" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN "isOpen" BOOLEAN NOT NULL DEFAULT true;
