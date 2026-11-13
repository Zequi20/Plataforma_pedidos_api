-- A carrier sheet can now be split among several couriers: one route per courier, so a sheet
-- (ShipmentImport) has many routes. Only the index changes; existing rows stay as they are.
DROP INDEX "DeliveryRoute_importId_key";

CREATE INDEX "DeliveryRoute_importId_idx" ON "DeliveryRoute"("importId");
