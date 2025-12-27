-- Fix Product id/merchantId types to match Prisma schema (dev recovery).
CREATE SEQUENCE IF NOT EXISTS "Product_id_seq";

ALTER TABLE "Product"
  ALTER COLUMN "id" TYPE INTEGER USING ("id"::integer),
  ALTER COLUMN "id" SET DEFAULT nextval('"Product_id_seq"'),
  ALTER COLUMN "merchantId" TYPE INTEGER USING ("merchantId"::integer);

SELECT setval('"Product_id_seq"', COALESCE((SELECT MAX("id") FROM "Product"), 0) + 1, false);
