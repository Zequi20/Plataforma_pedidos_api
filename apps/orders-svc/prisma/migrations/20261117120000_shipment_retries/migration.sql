-- The carrier sends a guide again on a later sheet when it was not delivered (it gives up after about
-- three tries). A guide number is no longer unique per carrier: each try is its own shipment, linked
-- to the previous one. Existing shipments stay as the first try; no data changes.
-- DropIndex
DROP INDEX "Shipment_carrierId_trackingNumber_key";

-- AlterTable
ALTER TABLE "Shipment" ADD COLUMN     "retryNumber" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "retryOfShipmentId" INTEGER;

-- CreateIndex
CREATE INDEX "Shipment_carrierId_trackingNumber_idx" ON "Shipment"("carrierId", "trackingNumber");

-- CreateIndex
CREATE INDEX "Shipment_retryOfShipmentId_idx" ON "Shipment"("retryOfShipmentId");

-- AddForeignKey
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_retryOfShipmentId_fkey" FOREIGN KEY ("retryOfShipmentId") REFERENCES "Shipment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

