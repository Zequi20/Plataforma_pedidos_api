CREATE EXTENSION IF NOT EXISTS "pgcrypto";

DROP TABLE IF EXISTS "Notification" CASCADE;
DROP TABLE IF EXISTS "OutboxEvent" CASCADE;

DROP TYPE IF EXISTS "NotificationChannel";
DROP TYPE IF EXISTS "NotificationStatus";
DROP TYPE IF EXISTS "OutboxStatus";
DROP TYPE IF EXISTS "DevicePlatform";

CREATE TYPE "DevicePlatform" AS ENUM ('android', 'ios', 'web');
CREATE TYPE "NotificationChannel" AS ENUM ('push', 'ws');
CREATE TYPE "NotificationStatus" AS ENUM ('SENT', 'FAILED');
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PROCESSING', 'PROCESSED', 'FAILED');

CREATE TABLE "DeviceToken" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId" TEXT NOT NULL,
  "platform" "DevicePlatform" NOT NULL,
  "fcmToken" TEXT NOT NULL,
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT now(),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT now(),
  CONSTRAINT "DeviceToken_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DeviceToken_fcmToken_key" UNIQUE ("fcmToken")
);

CREATE INDEX "DeviceToken_userId_idx" ON "DeviceToken" ("userId");

CREATE TABLE "NotificationLog" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId" TEXT NOT NULL,
  "channel" "NotificationChannel" NOT NULL,
  "template" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "status" "NotificationStatus" NOT NULL,
  "error" TEXT,
  "retryCount" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now(),
  CONSTRAINT "NotificationLog_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "NotificationDedup" (
  "eventId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now(),
  CONSTRAINT "NotificationDedup_pkey" PRIMARY KEY ("eventId", "userId")
);

CREATE TABLE "OutboxEvent" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "aggregateId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now(),
  "processedAt" TIMESTAMP(3),
  "retries" INTEGER NOT NULL DEFAULT 0,
  "error" TEXT,
  CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OutboxEvent_status_createdAt_idx" ON "OutboxEvent" ("status", "createdAt");
CREATE INDEX "OutboxEvent_type_idx" ON "OutboxEvent" ("type");
