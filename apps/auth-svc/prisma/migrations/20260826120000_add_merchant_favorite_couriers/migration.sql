-- Existing courier profiles become universal: they must not retain a merchant membership.
DELETE FROM "MerchantMember"
WHERE "userId" IN (SELECT "userId" FROM "Courier");

-- CreateTable
CREATE TABLE "MerchantFavoriteCourier" (
    "merchantId" INTEGER NOT NULL,
    "courierId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MerchantFavoriteCourier_pkey" PRIMARY KEY ("merchantId", "courierId")
);

-- Index the reverse foreign-key access path. The primary key already indexes merchantId first.
CREATE INDEX "MerchantFavoriteCourier_courierId_idx"
ON "MerchantFavoriteCourier"("courierId");

-- AddForeignKey
ALTER TABLE "MerchantFavoriteCourier"
ADD CONSTRAINT "MerchantFavoriteCourier_merchantId_fkey"
FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MerchantFavoriteCourier"
ADD CONSTRAINT "MerchantFavoriteCourier_courierId_fkey"
FOREIGN KEY ("courierId") REFERENCES "Courier"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
