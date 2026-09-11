-- Existing order timestamps were written by services operating in UTC, but
-- their PostgreSQL type did not retain that contract. Interpret the existing
-- wall-clock values as UTC while changing every temporal column to TIMESTAMPTZ.
ALTER TABLE "Order"
  ALTER COLUMN "estimatedDeliveryAt" TYPE TIMESTAMPTZ(3)
    USING "estimatedDeliveryAt" AT TIME ZONE 'UTC',
  ALTER COLUMN "createdAt" TYPE TIMESTAMPTZ(3)
    USING "createdAt" AT TIME ZONE 'UTC',
  ALTER COLUMN "updatedAt" TYPE TIMESTAMPTZ(3)
    USING "updatedAt" AT TIME ZONE 'UTC';

ALTER TABLE "AutomaticAssignmentJob"
  ALTER COLUMN "nextAttemptAt" TYPE TIMESTAMPTZ(3)
    USING "nextAttemptAt" AT TIME ZONE 'UTC',
  ALTER COLUMN "lockedAt" TYPE TIMESTAMPTZ(3)
    USING "lockedAt" AT TIME ZONE 'UTC',
  ALTER COLUMN "createdAt" TYPE TIMESTAMPTZ(3)
    USING "createdAt" AT TIME ZONE 'UTC',
  ALTER COLUMN "updatedAt" TYPE TIMESTAMPTZ(3)
    USING "updatedAt" AT TIME ZONE 'UTC';

ALTER TABLE "CourierOffer"
  ALTER COLUMN "offeredAt" TYPE TIMESTAMPTZ(3)
    USING "offeredAt" AT TIME ZONE 'UTC',
  ALTER COLUMN "expiresAt" TYPE TIMESTAMPTZ(3)
    USING "expiresAt" AT TIME ZONE 'UTC',
  ALTER COLUMN "respondedAt" TYPE TIMESTAMPTZ(3)
    USING "respondedAt" AT TIME ZONE 'UTC',
  ALTER COLUMN "createdAt" TYPE TIMESTAMPTZ(3)
    USING "createdAt" AT TIME ZONE 'UTC',
  ALTER COLUMN "updatedAt" TYPE TIMESTAMPTZ(3)
    USING "updatedAt" AT TIME ZONE 'UTC';

ALTER TABLE "OrderStatusHistory"
  ALTER COLUMN "changedAt" TYPE TIMESTAMPTZ(3)
    USING "changedAt" AT TIME ZONE 'UTC',
  ALTER COLUMN "createdAt" TYPE TIMESTAMPTZ(3)
    USING "createdAt" AT TIME ZONE 'UTC',
  ALTER COLUMN "updatedAt" TYPE TIMESTAMPTZ(3)
    USING "updatedAt" AT TIME ZONE 'UTC';

ALTER TABLE "OrderEstimatedDeliveryHistory"
  ALTER COLUMN "previousEstimatedDeliveryAt" TYPE TIMESTAMPTZ(3)
    USING "previousEstimatedDeliveryAt" AT TIME ZONE 'UTC',
  ALTER COLUMN "estimatedDeliveryAt" TYPE TIMESTAMPTZ(3)
    USING "estimatedDeliveryAt" AT TIME ZONE 'UTC',
  ALTER COLUMN "changedAt" TYPE TIMESTAMPTZ(3)
    USING "changedAt" AT TIME ZONE 'UTC';

ALTER TABLE "OutboxEvent"
  ALTER COLUMN "createdAt" TYPE TIMESTAMPTZ(3)
    USING "createdAt" AT TIME ZONE 'UTC',
  ALTER COLUMN "updatedAt" TYPE TIMESTAMPTZ(3)
    USING "updatedAt" AT TIME ZONE 'UTC',
  ALTER COLUMN "processedAt" TYPE TIMESTAMPTZ(3)
    USING "processedAt" AT TIME ZONE 'UTC';

ALTER TABLE "IdempotencyKey"
  ALTER COLUMN "createdAt" TYPE TIMESTAMPTZ(3)
    USING "createdAt" AT TIME ZONE 'UTC',
  ALTER COLUMN "updatedAt" TYPE TIMESTAMPTZ(3)
    USING "updatedAt" AT TIME ZONE 'UTC',
  ALTER COLUMN "expiresAt" TYPE TIMESTAMPTZ(3)
    USING "expiresAt" AT TIME ZONE 'UTC';
