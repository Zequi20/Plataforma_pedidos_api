CREATE TYPE "OperationalMessageType" AS ENUM (
  'ARRIVING',
  'ADDRESS_NOT_FOUND',
  'TRAFFIC_DELAY',
  'DELIVERY_ISSUE',
  'OTHER'
);

CREATE TABLE "OrderOperationalMessage" (
  "id" SERIAL NOT NULL,
  "orderId" INTEGER NOT NULL,
  "senderId" INTEGER NOT NULL,
  "courierId" INTEGER NOT NULL,
  "type" "OperationalMessageType" NOT NULL,
  "text" VARCHAR(300) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "OrderOperationalMessage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OrderOperationalMessage_orderId_createdAt_idx"
  ON "OrderOperationalMessage"("orderId", "createdAt");

CREATE INDEX "OrderOperationalMessage_senderId_idx"
  ON "OrderOperationalMessage"("senderId");

CREATE INDEX "OrderOperationalMessage_courierId_idx"
  ON "OrderOperationalMessage"("courierId");

ALTER TABLE "OrderOperationalMessage"
  ADD CONSTRAINT "OrderOperationalMessage_orderId_fkey"
  FOREIGN KEY ("orderId") REFERENCES "Order"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
