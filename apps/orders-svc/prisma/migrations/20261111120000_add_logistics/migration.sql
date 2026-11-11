-- Logistics distribution (phase 1): external shipments, delivery routes, attempts, collections
-- and settlements. Only adds objects; existing order tables are untouched.

-- CreateEnum
CREATE TYPE "ShipmentImportStatus" AS ENUM ('DRAFT', 'CONFIRMED', 'DISCARDED');

-- CreateEnum
CREATE TYPE "DeliveryRouteStatus" AS ENUM ('ASSIGNED', 'IN_PROGRESS', 'CLOSED');

-- CreateEnum
CREATE TYPE "ShipmentStatus" AS ENUM ('PENDING_RECEIPT', 'RECEIVED', 'MISSING', 'DELIVERED', 'FAILED', 'RETURN_PENDING');

-- CreateEnum
CREATE TYPE "ShipmentCollectionStatus" AS ENUM ('NOT_REQUIRED', 'PENDING', 'PARTIAL', 'COLLECTED');

-- CreateEnum
CREATE TYPE "ShipmentLocationSource" AS ENUM ('COORDINATES', 'PLUS_CODE', 'ADDRESS_TEXT');

-- CreateEnum
CREATE TYPE "DeliveryAttemptResult" AS ENUM ('DELIVERED', 'FAILED');

-- CreateEnum
CREATE TYPE "DeliveryFailureReason" AS ENUM ('RECIPIENT_ABSENT', 'REJECTED', 'ADDRESS_NOT_FOUND', 'NO_MONEY', 'RESCHEDULED', 'OTHER');

-- CreateEnum
CREATE TYPE "CollectionMethod" AS ENUM ('CASH');

-- CreateEnum
CREATE TYPE "CollectionStatus" AS ENUM ('RECORDED', 'VOIDED');

-- CreateTable
CREATE TABLE "LogisticsCarrier" (
    "id" SERIAL NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'PYG',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "LogisticsCarrier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShipmentImport" (
    "id" SERIAL NOT NULL,
    "carrierId" INTEGER NOT NULL,
    "sheetNumber" VARCHAR(60) NOT NULL,
    "sheetDate" VARCHAR(10),
    "sourceFormat" VARCHAR(20) NOT NULL,
    "fileSha256" VARCHAR(64),
    "declaredTotals" JSONB,
    "status" "ShipmentImportStatus" NOT NULL DEFAULT 'DRAFT',
    "createdBy" INTEGER NOT NULL,
    "confirmedBy" INTEGER,
    "confirmedAt" TIMESTAMPTZ(3),
    "discardedBy" INTEGER,
    "discardedAt" TIMESTAMPTZ(3),
    "piiErasedAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ShipmentImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShipmentImportRow" (
    "id" SERIAL NOT NULL,
    "importId" INTEGER NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "sourceOrder" VARCHAR(20),
    "raw" JSONB NOT NULL,
    "normalized" JSONB,
    "errors" JSONB NOT NULL,
    "warnings" JSONB NOT NULL,
    "excluded" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ShipmentImportRow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryRoute" (
    "id" SERIAL NOT NULL,
    "importId" INTEGER NOT NULL,
    "carrierId" INTEGER NOT NULL,
    "courierId" INTEGER NOT NULL,
    "businessDate" VARCHAR(10) NOT NULL,
    "status" "DeliveryRouteStatus" NOT NULL DEFAULT 'ASSIGNED',
    "assignedBy" INTEGER NOT NULL,
    "receivedAt" TIMESTAMPTZ(3),
    "receivedBy" INTEGER,
    "closedAt" TIMESTAMPTZ(3),
    "closedBy" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "DeliveryRoute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RouteStop" (
    "id" SERIAL NOT NULL,
    "routeId" INTEGER NOT NULL,
    "sequence" INTEGER NOT NULL,
    "addressKey" VARCHAR(255) NOT NULL,
    "addressText" TEXT,
    "locality" VARCHAR(120),
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "plusCode" VARCHAR(40),

    CONSTRAINT "RouteStop_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Shipment" (
    "id" SERIAL NOT NULL,
    "carrierId" INTEGER NOT NULL,
    "importId" INTEGER NOT NULL,
    "importRowNumber" INTEGER NOT NULL,
    "trackingNumber" VARCHAR(60) NOT NULL,
    "sourceOrder" VARCHAR(20),
    "senderName" VARCHAR(160),
    "serviceName" VARCHAR(80),
    "remito" VARCHAR(80),
    "recipientName" VARCHAR(160),
    "recipientPhone" VARCHAR(30),
    "addressText" TEXT,
    "locality" VARCHAR(120),
    "plusCode" VARCHAR(40),
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "locationSource" "ShipmentLocationSource" NOT NULL,
    "notes" VARCHAR(500),
    "packages" INTEGER NOT NULL,
    "weightRaw" VARCHAR(30),
    "amountToCollect" DECIMAL(12,2) NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "status" "ShipmentStatus" NOT NULL DEFAULT 'PENDING_RECEIPT',
    "collectionStatus" "ShipmentCollectionStatus" NOT NULL,
    "routeId" INTEGER,
    "stopId" INTEGER,
    "deliveredAt" TIMESTAMPTZ(3),
    "piiErasedAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Shipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryAttempt" (
    "id" SERIAL NOT NULL,
    "shipmentId" INTEGER NOT NULL,
    "routeId" INTEGER NOT NULL,
    "result" "DeliveryAttemptResult" NOT NULL,
    "reason" "DeliveryFailureReason",
    "note" VARCHAR(300),
    "courierId" INTEGER NOT NULL,
    "actorUserId" INTEGER NOT NULL,
    "actorRole" VARCHAR(20) NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "recordedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "clientOperationId" VARCHAR(64) NOT NULL,
    "requestHash" VARCHAR(64) NOT NULL,

    CONSTRAINT "DeliveryAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Collection" (
    "id" SERIAL NOT NULL,
    "shipmentId" INTEGER NOT NULL,
    "routeId" INTEGER NOT NULL,
    "attemptId" INTEGER,
    "method" "CollectionMethod" NOT NULL DEFAULT 'CASH',
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "status" "CollectionStatus" NOT NULL DEFAULT 'RECORDED',
    "note" VARCHAR(300),
    "recordedBy" INTEGER NOT NULL,
    "actorRole" VARCHAR(20) NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "recordedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clientOperationId" VARCHAR(64) NOT NULL,
    "requestHash" VARCHAR(64) NOT NULL,
    "voidedBy" INTEGER,
    "voidedAt" TIMESTAMPTZ(3),
    "voidReason" VARCHAR(300),

    CONSTRAINT "Collection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RouteSettlement" (
    "id" SERIAL NOT NULL,
    "routeId" INTEGER NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "expectedAmount" DECIMAL(12,2) NOT NULL,
    "collectedAmount" DECIMAL(12,2) NOT NULL,
    "differenceAmount" DECIMAL(12,2) NOT NULL,
    "snapshot" JSONB NOT NULL,
    "generatedBy" INTEGER NOT NULL,
    "generatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RouteSettlement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LogisticsAuditLog" (
    "id" SERIAL NOT NULL,
    "entityType" VARCHAR(30) NOT NULL,
    "entityId" INTEGER NOT NULL,
    "routeId" INTEGER,
    "action" VARCHAR(40) NOT NULL,
    "fromStatus" VARCHAR(30),
    "toStatus" VARCHAR(30),
    "actorUserId" INTEGER NOT NULL,
    "actorRole" VARCHAR(20) NOT NULL,
    "data" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LogisticsAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LogisticsCarrier_code_key" ON "LogisticsCarrier"("code");

-- CreateIndex
CREATE INDEX "ShipmentImport_carrierId_sheetNumber_idx" ON "ShipmentImport"("carrierId", "sheetNumber");

-- CreateIndex
CREATE INDEX "ShipmentImport_status_createdAt_idx" ON "ShipmentImport"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ShipmentImportRow_importId_rowNumber_key" ON "ShipmentImportRow"("importId", "rowNumber");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryRoute_importId_key" ON "DeliveryRoute"("importId");

-- CreateIndex
CREATE INDEX "DeliveryRoute_courierId_status_idx" ON "DeliveryRoute"("courierId", "status");

-- CreateIndex
CREATE INDEX "DeliveryRoute_businessDate_status_idx" ON "DeliveryRoute"("businessDate", "status");

-- CreateIndex
CREATE INDEX "DeliveryRoute_status_closedAt_idx" ON "DeliveryRoute"("status", "closedAt");

-- CreateIndex
CREATE UNIQUE INDEX "RouteStop_routeId_sequence_key" ON "RouteStop"("routeId", "sequence");

-- CreateIndex
CREATE INDEX "Shipment_routeId_status_idx" ON "Shipment"("routeId", "status");

-- CreateIndex
CREATE INDEX "Shipment_stopId_idx" ON "Shipment"("stopId");

-- CreateIndex
CREATE INDEX "Shipment_importId_idx" ON "Shipment"("importId");

-- CreateIndex
CREATE UNIQUE INDEX "Shipment_carrierId_trackingNumber_key" ON "Shipment"("carrierId", "trackingNumber");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryAttempt_clientOperationId_key" ON "DeliveryAttempt"("clientOperationId");

-- CreateIndex
CREATE INDEX "DeliveryAttempt_shipmentId_recordedAt_idx" ON "DeliveryAttempt"("shipmentId", "recordedAt");

-- CreateIndex
CREATE INDEX "DeliveryAttempt_routeId_recordedAt_idx" ON "DeliveryAttempt"("routeId", "recordedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Collection_clientOperationId_key" ON "Collection"("clientOperationId");

-- CreateIndex
CREATE INDEX "Collection_routeId_status_idx" ON "Collection"("routeId", "status");

-- CreateIndex
CREATE INDEX "Collection_shipmentId_status_idx" ON "Collection"("shipmentId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "RouteSettlement_routeId_key" ON "RouteSettlement"("routeId");

-- CreateIndex
CREATE INDEX "LogisticsAuditLog_entityType_entityId_createdAt_idx" ON "LogisticsAuditLog"("entityType", "entityId", "createdAt");

-- CreateIndex
CREATE INDEX "LogisticsAuditLog_routeId_createdAt_idx" ON "LogisticsAuditLog"("routeId", "createdAt");

-- AddForeignKey
ALTER TABLE "ShipmentImport" ADD CONSTRAINT "ShipmentImport_carrierId_fkey" FOREIGN KEY ("carrierId") REFERENCES "LogisticsCarrier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShipmentImportRow" ADD CONSTRAINT "ShipmentImportRow_importId_fkey" FOREIGN KEY ("importId") REFERENCES "ShipmentImport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryRoute" ADD CONSTRAINT "DeliveryRoute_importId_fkey" FOREIGN KEY ("importId") REFERENCES "ShipmentImport"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryRoute" ADD CONSTRAINT "DeliveryRoute_carrierId_fkey" FOREIGN KEY ("carrierId") REFERENCES "LogisticsCarrier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RouteStop" ADD CONSTRAINT "RouteStop_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "DeliveryRoute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_carrierId_fkey" FOREIGN KEY ("carrierId") REFERENCES "LogisticsCarrier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_importId_fkey" FOREIGN KEY ("importId") REFERENCES "ShipmentImport"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "DeliveryRoute"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_stopId_fkey" FOREIGN KEY ("stopId") REFERENCES "RouteStop"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryAttempt" ADD CONSTRAINT "DeliveryAttempt_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryAttempt" ADD CONSTRAINT "DeliveryAttempt_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "DeliveryRoute"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Collection" ADD CONSTRAINT "Collection_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Collection" ADD CONSTRAINT "Collection_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "DeliveryRoute"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Collection" ADD CONSTRAINT "Collection_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "DeliveryAttempt"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RouteSettlement" ADD CONSTRAINT "RouteSettlement_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "DeliveryRoute"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- A carrier sheet number can only be active once; a discarded draft frees it for a new upload.
CREATE UNIQUE INDEX "ShipmentImport_carrierId_sheetNumber_active_key"
  ON "ShipmentImport"("carrierId", "sheetNumber")
  WHERE "status" <> 'DISCARDED';

-- Value guards the application also enforces.
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_packages_positive" CHECK ("packages" > 0);
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_amountToCollect_nonnegative" CHECK ("amountToCollect" >= 0);
ALTER TABLE "Collection" ADD CONSTRAINT "Collection_amount_positive" CHECK ("amount" > 0);

-- First carrier. Its sheets print amounts with "$" but they are guaraníes.
INSERT INTO "LogisticsCarrier" ("code", "name", "currency", "active", "createdAt", "updatedAt")
VALUES ('FIXY', 'Fixy Logística', 'PYG', true, NOW(), NOW())
ON CONFLICT ("code") DO NOTHING;
