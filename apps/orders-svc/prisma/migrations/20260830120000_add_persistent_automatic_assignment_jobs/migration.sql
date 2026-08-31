ALTER TABLE "Order"
  ADD COLUMN "automaticConfirmationEnabled" BOOLEAN;

CREATE TABLE "AutomaticAssignmentJob" (
  "orderId" INTEGER NOT NULL,
  "changedBy" INTEGER NOT NULL,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lockedAt" TIMESTAMP(3),
  "lockToken" TEXT,
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "AutomaticAssignmentJob_pkey" PRIMARY KEY ("orderId")
);

CREATE INDEX "AutomaticAssignmentJob_nextAttemptAt_lockedAt_idx"
  ON "AutomaticAssignmentJob"("nextAttemptAt", "lockedAt");

ALTER TABLE "AutomaticAssignmentJob"
  ADD CONSTRAINT "AutomaticAssignmentJob_orderId_fkey"
  FOREIGN KEY ("orderId") REFERENCES "Order"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Custom deliveries have always used automatic confirmation and assignment.
UPDATE "Order"
SET "automaticConfirmationEnabled" = TRUE
WHERE "orderType" = 'CUSTOM';

-- Recover orders that were already left between confirmation and assignment.
INSERT INTO "AutomaticAssignmentJob" (
  "orderId",
  "changedBy",
  "nextAttemptAt",
  "updatedAt"
)
SELECT
  orders."id",
  COALESCE(history."changedBy", orders."customerId"),
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "Order" AS orders
LEFT JOIN LATERAL (
  SELECT status_history."changedBy"
  FROM "OrderStatusHistory" AS status_history
  WHERE status_history."orderId" = orders."id"
  ORDER BY status_history."changedAt" DESC, status_history."id" DESC
  LIMIT 1
) AS history ON TRUE
WHERE orders."fulfillmentType" = 'DELIVERY'
  AND orders."courierId" IS NULL
  AND (
    orders."status" = 'CONFIRMED'
    OR (orders."status" = 'PLACED' AND orders."orderType" = 'CUSTOM')
  )
ON CONFLICT ("orderId") DO NOTHING;
