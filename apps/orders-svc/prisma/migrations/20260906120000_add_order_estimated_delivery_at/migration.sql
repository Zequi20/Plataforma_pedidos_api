ALTER TABLE "Order" ADD COLUMN "estimatedDeliveryAt" TIMESTAMP(3);

-- Existing orders receive the same centralized 30-minute baseline used for
-- newly created orders. The application remains the source of future values.
UPDATE "Order"
SET "estimatedDeliveryAt" = "createdAt" + INTERVAL '30 minutes';

ALTER TABLE "Order" ALTER COLUMN "estimatedDeliveryAt" SET NOT NULL;
