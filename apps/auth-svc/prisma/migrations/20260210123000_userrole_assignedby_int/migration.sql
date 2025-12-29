-- Normalize legacy assignedBy values to avoid cast errors
UPDATE "UserRole"
SET "assignedBy" = NULL
WHERE "assignedBy" IS NOT NULL
  AND "assignedBy" !~ '^[0-9]+$';

-- Alter column type
ALTER TABLE "UserRole" ALTER COLUMN "assignedBy" TYPE INTEGER USING ("assignedBy"::integer);
