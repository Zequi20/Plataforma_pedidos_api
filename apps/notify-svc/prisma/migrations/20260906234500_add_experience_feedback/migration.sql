-- CreateEnum
CREATE TYPE "FeedbackUserType" AS ENUM ('CUSTOMER', 'DRIVER');

-- CreateTable
CREATE TABLE "ExperienceFeedback" (
    "id" UUID NOT NULL,
    "userId" INTEGER NOT NULL,
    "userType" "FeedbackUserType" NOT NULL,
    "rating" INTEGER NOT NULL,
    "comment" VARCHAR(500),
    "idempotencyKey" VARCHAR(255),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ExperienceFeedback_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ExperienceFeedback_rating_check" CHECK ("rating" BETWEEN 1 AND 5)
);

-- CreateIndex
CREATE UNIQUE INDEX "ExperienceFeedback_idempotencyKey_key"
    ON "ExperienceFeedback"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ExperienceFeedback_userId_createdAt_idx"
    ON "ExperienceFeedback"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "ExperienceFeedback_userType_createdAt_idx"
    ON "ExperienceFeedback"("userType", "createdAt");
