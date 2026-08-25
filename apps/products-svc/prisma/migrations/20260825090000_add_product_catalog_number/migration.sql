-- Add a stable, merchant-scoped catalog number to every product.
ALTER TABLE "Product"
ADD COLUMN "catalogNumber" INTEGER;

WITH numbered_products AS (
  SELECT
    "id",
    ROW_NUMBER() OVER (
      PARTITION BY "merchantId"
      ORDER BY "createdAt" ASC, "id" ASC
    )::INTEGER AS "catalogNumber"
  FROM "Product"
)
UPDATE "Product" AS product
SET "catalogNumber" = numbered_products."catalogNumber"
FROM numbered_products
WHERE product."id" = numbered_products."id";

ALTER TABLE "Product"
ALTER COLUMN "catalogNumber" SET NOT NULL;

ALTER TABLE "Product"
ADD CONSTRAINT "Product_catalogNumber_positive" CHECK ("catalogNumber" > 0);

CREATE UNIQUE INDEX "Product_merchantId_catalogNumber_key"
ON "Product"("merchantId", "catalogNumber");

-- Atomic per-merchant counters ensure concurrent creates never reuse a number.
CREATE TABLE "MerchantCatalogCounter" (
  "merchantId" INTEGER NOT NULL,
  "lastNumber" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "MerchantCatalogCounter_pkey" PRIMARY KEY ("merchantId"),
  CONSTRAINT "MerchantCatalogCounter_lastNumber_nonnegative" CHECK ("lastNumber" >= 0)
);

INSERT INTO "MerchantCatalogCounter" (
  "merchantId",
  "lastNumber",
  "createdAt",
  "updatedAt"
)
SELECT
  "merchantId",
  MAX("catalogNumber"),
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "Product"
GROUP BY "merchantId";
