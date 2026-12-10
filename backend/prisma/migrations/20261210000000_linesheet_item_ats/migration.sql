-- Linesheet lines can carry per-SKU ATS (now and per incoming date)
ALTER TABLE "linesheet_items" ADD COLUMN IF NOT EXISTS "ats" JSONB;
