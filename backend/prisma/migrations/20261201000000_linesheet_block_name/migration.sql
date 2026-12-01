-- Linesheet blocks can have their own name (kept on each line of the block)
ALTER TABLE "linesheet_items" ADD COLUMN IF NOT EXISTS "block_name" VARCHAR(200);
