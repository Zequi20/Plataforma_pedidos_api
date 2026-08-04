CREATE TYPE "ProductAvailabilityStatus" AS ENUM (
  'AVAILABLE',
  'PAUSED',
  'OUT_OF_STOCK',
  'INACTIVE'
);

ALTER TABLE "Product"
ADD COLUMN "availabilityStatus" "ProductAvailabilityStatus" NOT NULL DEFAULT 'AVAILABLE';

UPDATE "Product"
SET "availabilityStatus" = CASE
  WHEN "available" THEN 'AVAILABLE'::"ProductAvailabilityStatus"
  ELSE 'PAUSED'::"ProductAvailabilityStatus"
END;

CREATE INDEX "Product_availabilityStatus_idx" ON "Product"("availabilityStatus");
CREATE INDEX "Product_merchantId_availabilityStatus_idx"
ON "Product"("merchantId", "availabilityStatus");
