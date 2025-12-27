-- Alter userId columns to INTEGER
ALTER TABLE "DeviceToken"
  ALTER COLUMN "userId" TYPE INTEGER USING ("userId"::integer);

ALTER TABLE "NotificationLog"
  ALTER COLUMN "userId" TYPE INTEGER USING ("userId"::integer);

ALTER TABLE "NotificationDedup"
  DROP CONSTRAINT "NotificationDedup_pkey";

ALTER TABLE "NotificationDedup"
  ALTER COLUMN "userId" TYPE INTEGER USING ("userId"::integer);

ALTER TABLE "NotificationDedup"
  ADD CONSTRAINT "NotificationDedup_pkey" PRIMARY KEY ("eventId", "userId");
