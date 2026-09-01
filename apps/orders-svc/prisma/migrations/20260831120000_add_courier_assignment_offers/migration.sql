CREATE TYPE "CourierOfferStatus" AS ENUM (
  'PENDING',
  'ACCEPTED',
  'REJECTED',
  'EXPIRED',
  'CANCELLED'
);

ALTER TABLE "AutomaticAssignmentJob"
  ADD COLUMN "round" INTEGER NOT NULL DEFAULT 1;

CREATE TABLE "CourierOffer" (
  "id" SERIAL NOT NULL,
  "orderId" INTEGER NOT NULL,
  "courierId" INTEGER NOT NULL,
  "courierUserId" INTEGER NOT NULL,
  "round" INTEGER NOT NULL,
  "sequence" INTEGER NOT NULL,
  "merchantFavorite" BOOLEAN NOT NULL DEFAULT FALSE,
  "status" "CourierOfferStatus" NOT NULL DEFAULT 'PENDING',
  "offeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "respondedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "CourierOffer_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CourierOffer_valid_round_check" CHECK ("round" > 0),
  CONSTRAINT "CourierOffer_valid_sequence_check" CHECK ("sequence" > 0),
  CONSTRAINT "CourierOffer_valid_expiration_check" CHECK ("expiresAt" > "offeredAt")
);

CREATE UNIQUE INDEX "CourierOffer_orderId_round_courierId_key"
  ON "CourierOffer"("orderId", "round", "courierId");

CREATE INDEX "CourierOffer_orderId_status_expiresAt_idx"
  ON "CourierOffer"("orderId", "status", "expiresAt");

CREATE INDEX "CourierOffer_courierId_status_expiresAt_idx"
  ON "CourierOffer"("courierId", "status", "expiresAt");

CREATE UNIQUE INDEX "CourierOffer_one_pending_per_order_key"
  ON "CourierOffer"("orderId")
  WHERE "status" = 'PENDING';

CREATE UNIQUE INDEX "CourierOffer_one_pending_per_courier_key"
  ON "CourierOffer"("courierId")
  WHERE "status" = 'PENDING';

ALTER TABLE "CourierOffer"
  ADD CONSTRAINT "CourierOffer_orderId_fkey"
  FOREIGN KEY ("orderId") REFERENCES "Order"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
