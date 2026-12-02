-- This placeholder came from the original template, not the platform schema.
-- Refuse to remove real product data in a derivative that adopted the table.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "certdrill_exam_entitlements" LIMIT 1) THEN
    RAISE EXCEPTION 'The legacy certdrill_exam_entitlements table contains data. Move it to a product-owned migration lineage before applying this platform upgrade.';
  END IF;
END $$;
--> statement-breakpoint
DROP TABLE "certdrill_exam_entitlements";
