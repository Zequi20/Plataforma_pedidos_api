CREATE TABLE "OrderEstimatedDeliveryHistory" (
  "id" SERIAL NOT NULL,
  "orderId" INTEGER NOT NULL,
  "previousEstimatedDeliveryAt" TIMESTAMP(3) NOT NULL,
  "estimatedDeliveryAt" TIMESTAMP(3) NOT NULL,
  "changedBy" INTEGER NOT NULL,
  "changedByRole" TEXT NOT NULL,
  "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "OrderEstimatedDeliveryHistory_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OrderEstimatedDeliveryHistory_orderId_changedAt_idx"
  ON "OrderEstimatedDeliveryHistory"("orderId", "changedAt");

ALTER TABLE "OrderEstimatedDeliveryHistory"
  ADD CONSTRAINT "OrderEstimatedDeliveryHistory_orderId_fkey"
  FOREIGN KEY ("orderId") REFERENCES "Order"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
