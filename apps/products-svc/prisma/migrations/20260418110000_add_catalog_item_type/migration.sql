-- Add catalog item type to support both products and services.
CREATE TYPE "CatalogItemType" AS ENUM ('PRODUCT', 'SERVICE');

ALTER TABLE "Product"
  ADD COLUMN "type" "CatalogItemType" NOT NULL DEFAULT 'PRODUCT';

CREATE INDEX "Product_type_idx" ON "Product"("type");
CREATE INDEX "Product_merchantId_type_idx" ON "Product"("merchantId", "type");
