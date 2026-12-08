-- Buyers shown on their own row (not folded under the retailer) on these category work lists
ALTER TABLE "crm_contacts" ADD COLUMN IF NOT EXISTS "own_row_categories" TEXT[] NOT NULL DEFAULT '{}';
