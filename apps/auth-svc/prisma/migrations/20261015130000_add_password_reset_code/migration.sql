-- AlterTable
ALTER TABLE "PasswordResetToken"
ADD COLUMN "codeHash" TEXT,
ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0;
