-- CreateEnum
CREATE TYPE "OrderFulfillmentType" AS ENUM ('DELIVERY', 'PICKUP');

-- AlterTable
ALTER TABLE "Order"
  ADD COLUMN "fulfillmentType" "OrderFulfillmentType" NOT NULL DEFAULT 'DELIVERY',
  ALTER COLUMN "address" DROP NOT NULL;
