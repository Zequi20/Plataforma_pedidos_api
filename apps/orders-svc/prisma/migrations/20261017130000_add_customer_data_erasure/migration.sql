-- AlterTable
ALTER TABLE "Order" ADD COLUMN "piiErasedAt" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "DeletedCustomer" (
    "userId" INTEGER NOT NULL,
    "deletedAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeletedCustomer_pkey" PRIMARY KEY ("userId")
);
