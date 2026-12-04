-- Aisles inside a warehouse, units per aisle, and which aisle each order line picks from
CREATE TABLE IF NOT EXISTS "warehouse_aisles" (
    "id" SERIAL NOT NULL,
    "warehouse_id" INTEGER NOT NULL REFERENCES "warehouses"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "name" VARCHAR(50) NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "warehouse_aisles_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "warehouse_aisles_warehouse_id_name_key" ON "warehouse_aisles"("warehouse_id", "name");
CREATE TABLE IF NOT EXISTS "aisle_stock" (
    "id" SERIAL NOT NULL,
    "product_id" INTEGER NOT NULL REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "aisle_id" INTEGER NOT NULL REFERENCES "warehouse_aisles"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "qty" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "aisle_stock_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "aisle_stock_product_id_aisle_id_key" ON "aisle_stock"("product_id", "aisle_id");
CREATE TABLE IF NOT EXISTS "order_line_picks" (
    "id" SERIAL NOT NULL,
    "order_line_id" INTEGER NOT NULL REFERENCES "order_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "product_id" INTEGER NOT NULL,
    "aisle_id" INTEGER REFERENCES "warehouse_aisles"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "qty" INTEGER NOT NULL,
    CONSTRAINT "order_line_picks_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "order_line_picks_order_line_id_idx" ON "order_line_picks"("order_line_id");
