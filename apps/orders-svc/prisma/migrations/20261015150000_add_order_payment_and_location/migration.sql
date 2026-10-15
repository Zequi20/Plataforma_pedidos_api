-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'TRANSFER');

-- AlterTable
ALTER TABLE "Order"
ADD COLUMN "addressReference" TEXT,
ADD COLUMN "deliveryLatitude" DOUBLE PRECISION,
ADD COLUMN "deliveryLongitude" DOUBLE PRECISION,
ADD COLUMN "contactPhone" TEXT,
ADD COLUMN "paymentMethod" "PaymentMethod",
ADD COLUMN "cashAmount" DECIMAL(12,2);
