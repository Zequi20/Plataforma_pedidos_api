-- Keyset pagination of order lists (createdAt DESC, id DESC) per owner scope.
CREATE INDEX "Order_customerId_createdAt_id_idx" ON "Order"("customerId", "createdAt" DESC, "id" DESC);
CREATE INDEX "Order_merchantId_createdAt_id_idx" ON "Order"("merchantId", "createdAt" DESC, "id" DESC);
CREATE INDEX "Order_courierId_createdAt_id_idx" ON "Order"("courierId", "createdAt" DESC, "id" DESC);

-- Effective delivery date (DELIVERED transitions) for daily courier figures.
CREATE INDEX "OrderStatusHistory_toStatus_changedAt_idx" ON "OrderStatusHistory"("toStatus", "changedAt");
