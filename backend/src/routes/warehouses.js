const express = require("express");
const prisma = require("../prismaClient");
const asyncHandler = require("../middleware/asyncHandler");

const { changeStock } = require("../services/stock");
const { availability, pairKey } = require("../services/aisles");

const router = express.Router();

// Street address used as the ship-from on BOLs (only fields that were sent)
function addressFields(body) {
  const out = {};
  for (const key of ["address", "city", "state", "zip", "phone"]) {
    if (body[key] !== undefined) out[key] = body[key] ? String(body[key]).trim() : null;
  }
  return out;
}

// GET /api/warehouses — list all warehouses
router.get(
  "/",
  asyncHandler(async (req, res) => {
    const warehouses = await prisma.warehouse.findMany({
      orderBy: { id: "asc" },
      include: { aisles: { orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, sortOrder: true } } },
    });
    res.json(warehouses);
  })
);

// POST /api/warehouses — add warehouse
router.post(
  "/",
  asyncHandler(async (req, res) => {
    const { name, location, email } = req.body;
    const address = addressFields(req.body);
    if (!name) {
      return res.status(400).json({ message: "name is required" });
    }

    try {
      const warehouse = await prisma.warehouse.create({
        data: { name, location, email: email || null, ...address, ...(typeof req.body.countInAts === "boolean" && { countInAts: req.body.countInAts }) },
      });
      res.status(201).json(warehouse);
    } catch (err) {
      if (err.code === "P2002") {
        return res.status(409).json({ message: `Warehouse name "${name}" already exists` });
      }
      throw err;
    }
  })
);

// PUT /api/warehouses/:id — update warehouse name/location
router.put(
  "/:id",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { name, location, email } = req.body;
    const address = addressFields(req.body);

    try {
      const warehouse = await prisma.warehouse.update({
        where: { id },
        data: {
          ...(name !== undefined && { name }),
          ...(location !== undefined && { location }),
          ...(email !== undefined && { email: email || null }),
          ...(typeof req.body.countInAts === "boolean" && { countInAts: req.body.countInAts }),
          ...address,
        },
      });
      res.json(warehouse);
    } catch (err) {
      if (err.code === "P2025") {
        return res.status(404).json({ message: "Warehouse not found" });
      }
      if (err.code === "P2002") {
        return res.status(409).json({ message: `Warehouse name "${name}" already exists` });
      }
      throw err;
    }
  })
);

// DELETE /api/warehouses/:id — delete a warehouse, blocked if it has order
// lines, restocks, or any non-zero on-hand stock (all real historical/current
// data that must not silently disappear).
router.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);

    const warehouse = await prisma.warehouse.findUnique({ where: { id } });
    if (!warehouse) {
      return res.status(404).json({ message: "Warehouse not found" });
    }

    const [orderLineCount, restockCount, nonZeroStockCount] = await Promise.all([
      prisma.orderLine.count({ where: { warehouseId: id } }),
      prisma.restock.count({ where: { warehouseId: id } }),
      prisma.warehouseStock.count({ where: { warehouseId: id, onHand: { gt: 0 } } }),
    ]);

    if (orderLineCount > 0 || restockCount > 0 || nonZeroStockCount > 0) {
      return res.status(409).json({
        message: `Cannot delete ${warehouse.name}: it has ${orderLineCount} order line(s), ${restockCount} restock(s), and ${nonZeroStockCount} product(s) with stock on hand. Clear those first.`,
      });
    }

    await prisma.$transaction([
      prisma.warehouseStock.deleteMany({ where: { warehouseId: id } }),
      prisma.warehouse.delete({ where: { id } }),
    ]);

    res.status(204).end();
  })
);

// POST /api/warehouses/transfer — move stock from one warehouse to another
router.post(
  "/transfer",
  asyncHandler(async (req, res) => {
    const { sku, fromWarehouseId, toWarehouseId, quantity } = req.body;

    if (!sku || !fromWarehouseId || !toWarehouseId || !quantity) {
      return res.status(400).json({ message: "sku, fromWarehouseId, toWarehouseId, and quantity are required" });
    }
    if (fromWarehouseId === toWarehouseId) {
      return res.status(400).json({ message: "Source and destination warehouses must be different" });
    }

    const product = await prisma.product.findUnique({ where: { sku } });
    if (!product) return res.status(404).json({ message: `Unknown SKU "${sku}"` });

    const fromStock = await prisma.warehouseStock.findUnique({
      where: { productId_warehouseId: { productId: product.id, warehouseId: fromWarehouseId } },
    });
    const available = fromStock?.onHand ?? 0;
    if (available < quantity) {
      return res.status(409).json({
        message: `Insufficient stock — only ${available} units available in source warehouse`,
      });
    }

    const [fromWh, toWh] = await Promise.all([
      prisma.warehouse.findUnique({ where: { id: fromWarehouseId } }),
      prisma.warehouse.findUnique({ where: { id: toWarehouseId } }),
    ]);
    await prisma.$transaction(async (tx) => {
      await changeStock(tx, {
        productId: product.id, warehouseId: fromWarehouseId, change: -quantity,
        reason: "TRANSFER_OUT", note: `Transferred to ${toWh?.name ?? "another warehouse"}`, by: req.userName,
      });
      await changeStock(tx, {
        productId: product.id, warehouseId: toWarehouseId, change: quantity,
        reason: "TRANSFER_IN", note: `Transferred from ${fromWh?.name ?? "another warehouse"}`, by: req.userName,
      });
    });

    res.json({ message: `Transferred ${quantity} units of ${sku} successfully` });
  })
);

// GET /api/warehouses/:id/contents — every aisle with the products in it, and
// what's Unassigned (on hand but not in an aisle). "picked" = units already
// picked for open orders.
router.get(
  "/:id/contents",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const warehouse = await prisma.warehouse.findUnique({
      where: { id },
      include: { aisles: { orderBy: [{ sortOrder: "asc" }, { name: "asc" }] } },
    });
    if (!warehouse) return res.status(404).json({ message: "Warehouse not found" });

    const [stock, inAisles] = await Promise.all([
      prisma.warehouseStock.findMany({ where: { warehouseId: id, onHand: { not: 0 } }, select: { productId: true } }),
      prisma.aisleStock.findMany({ where: { qty: { gt: 0 }, aisle: { warehouseId: id } }, select: { productId: true } }),
    ]);
    const productIds = [...new Set([...stock, ...inAisles].map((r) => r.productId))];
    const [products, avail] = await Promise.all([
      prisma.product.findMany({
        where: { id: { in: productIds } },
        select: { id: true, sku: true, name: true, brand: true, color: true, attributes: true, imageUrl: true, casePack: true },
      }),
      availability(prisma, productIds.map((productId) => ({ productId, warehouseId: id }))),
    ]);

    const view = (p, qty, free) => ({
      productId: p.id, sku: p.sku, name: p.name, brand: p.brand ?? null,
      color: p.color || p.attributes?.color || null, imageUrl: p.imageUrl ?? null, casePack: p.casePack ?? null,
      qty, picked: qty - free,
    });
    const aisles = new Map(warehouse.aisles.map((a) => [a.id, { id: a.id, name: a.name, items: [] }]));
    const unassigned = [];
    for (const p of products.sort((a, b) => a.sku.localeCompare(b.sku))) {
      const a = avail.get(pairKey(p.id, id));
      for (const x of a.aisles) if (x.qty > 0) aisles.get(x.id)?.items.push(view(p, x.qty, x.free));
      if (a.unassigned > 0) unassigned.push(view(p, a.unassigned, a.unassignedFree));
    }
    const units = (items) => items.reduce((s, i) => s + i.qty, 0);
    res.json({
      id: warehouse.id,
      name: warehouse.name,
      location: warehouse.location,
      aisles: [...aisles.values()].map((a) => ({ ...a, units: units(a.items) })),
      unassigned: { items: unassigned, units: units(unassigned) },
    });
  })
);

// Aisles: names are short labels like "A3" or "12", unique per warehouse
const aisleName = (v) => (v == null ? "" : String(v).trim().slice(0, 50));

// POST /api/warehouses/:id/aisles — { name } or { names: [...] } adds aisles
// (names that already exist are skipped)
router.post(
  "/:id/aisles",
  asyncHandler(async (req, res) => {
    const warehouseId = Number(req.params.id);
    const names = [...new Set((req.body.names ?? [req.body.name]).map(aisleName).filter(Boolean))];
    if (!names.length) return res.status(400).json({ message: "Enter an aisle name" });
    if (!(await prisma.warehouse.findUnique({ where: { id: warehouseId } }))) {
      return res.status(404).json({ message: "Warehouse not found" });
    }
    const last = await prisma.warehouseAisle.findFirst({ where: { warehouseId }, orderBy: { sortOrder: "desc" } });
    let order = (last?.sortOrder ?? -1) + 1;
    await prisma.warehouseAisle.createMany({
      data: names.map((name) => ({ warehouseId, name, sortOrder: order++ })),
      skipDuplicates: true,
    });
    res.status(201).json(await prisma.warehouseAisle.findMany({ where: { warehouseId }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] }));
  })
);

// PUT /api/warehouses/:id/aisles/:aisleId — { name } renames an aisle
router.put(
  "/:id/aisles/:aisleId",
  asyncHandler(async (req, res) => {
    const name = aisleName(req.body.name);
    if (!name) return res.status(400).json({ message: "Enter an aisle name" });
    try {
      const aisle = await prisma.warehouseAisle.update({ where: { id: Number(req.params.aisleId) }, data: { name } });
      res.json(aisle);
    } catch (err) {
      if (err.code === "P2002") return res.status(409).json({ message: `This warehouse already has an aisle "${name}"` });
      if (err.code === "P2025") return res.status(404).json({ message: "Aisle not found" });
      throw err;
    }
  })
);

// DELETE /api/warehouses/:id/aisles/:aisleId — units in it go back to Unassigned
router.delete(
  "/:id/aisles/:aisleId",
  asyncHandler(async (req, res) => {
    await prisma.warehouseAisle.deleteMany({ where: { id: Number(req.params.aisleId), warehouseId: Number(req.params.id) } });
    res.status(204).end();
  })
);

module.exports = router;
