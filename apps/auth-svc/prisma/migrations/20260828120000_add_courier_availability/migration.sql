ALTER TABLE "Courier"
ADD COLUMN "available" BOOLEAN NOT NULL DEFAULT true;

CREATE INDEX "Courier_available_idx" ON "Courier"("available");
