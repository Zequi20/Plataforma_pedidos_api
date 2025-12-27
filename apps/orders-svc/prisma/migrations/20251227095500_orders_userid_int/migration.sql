-- Alter userId-related columns to INTEGER
ALTER TABLE "Order"
  ALTER COLUMN "customerId" TYPE INTEGER USING ("customerId"::integer);

ALTER TABLE "Order"
  ALTER COLUMN "courierId" TYPE INTEGER USING ("courierId"::integer);

ALTER TABLE "OrderStatusHistory"
  ALTER COLUMN "changedBy" TYPE INTEGER USING ("changedBy"::integer);
