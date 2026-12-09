const express = require("express");
const prisma = require("../prismaClient");
const asyncHandler = require("../middleware/asyncHandler");
const { buildSkuTimeline } = require("../services/timeline");
const { applyPendingRestocks } = require("../services/autoReceive");
const { PENDING_STATUSES } = require("../constants/orderStatuses");
const { NOT_INCOMING_RESTOCK_STATUSES } = require("../constants/restockStatuses");
const { changeStock } = require("../services/stock");
const { availability, pairKey, UNASSIGNED } = require("../services/aisles");
const { atsWarehouseFilters } = require("../services/atsWarehouses");
const { defaultCasePack } = require("../constants/categories");
const { systemUpcFor } = require("../services/upcProducts");

const router = express.Router();

function cleanCasePack(v) {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

// Category fields live in attributes; Color is also kept in the product's own
// color column so packing lists and UPC codes read the same value.
function attributeData(attributes) {
  if (!attributes || typeof attributes !== "object") return {};
  return {
    attributes,
    ...(attributes.color !== undefined && { color: attributes.color || null }),
  };
}

// GET /api/products — list all products with on_hand per warehouse
router.get(
  "/",
  asyncHandler(async (req, res) => {
    await applyPendingRestocks();
    // Past ship dates are ignored, per the projection scope business rule
    // (same convention as alerts.js): a line still counts as "pending" — not
    // yet shipped — through and including today.
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);

    // Warehouses switched off for ATS (e.g. POE) are left out of the totals,
    // along with the orders and restocks assigned to them
    const warehouses = await prisma.warehouse.findMany({ orderBy: { id: "asc" } });
    const atsWhere = atsWarehouseFilters(warehouses);

    const [products, pendingByProduct, incomingRestocks, onHoldByProduct] = await Promise.all([
      prisma.product.findMany({
        orderBy: { sku: "asc" },
        include: { stock: true },
      }),
      // Only Confirmed/Routed lines count as pending — Shipped is already
      // reflected directly in on-hand, Draft/Cancelled never counted.
      prisma.orderLine.groupBy({
        by: ["productId"],
        where: { order: { status: { in: PENDING_STATUSES } }, ...atsWhere.orderLine },
        _sum: { quantity: true },
      }),
      // Incoming = restocks in production or en route (each one, with its date)
      prisma.restock.findMany({
        where: { status: { notIn: NOT_INCOMING_RESTOCK_STATUSES }, ...atsWhere.restock },
        select: { productId: true, quantity: true, expectedDate: true, status: true },
        orderBy: { expectedDate: "asc" },
      }),
      // On hold = paused restocks. Not counted as incoming, but shown so the
      // user can see the stock exists.
      prisma.restock.groupBy({
        by: ["productId"],
        where: { status: "ON_HOLD", ...atsWhere.restock },
        _sum: { quantity: true },
      }),
    ]);

    const onHoldQtyByProductId = new Map(
      onHoldByProduct.map((row) => [row.productId, row._sum.quantity ?? 0])
    );
    const pendingQtyByProductId = new Map(
      pendingByProduct.map((row) => [row.productId, row._sum.quantity ?? 0])
    );
    const incomingByProductId = new Map();
    for (const r of incomingRestocks) {
      if (!incomingByProductId.has(r.productId)) incomingByProductId.set(r.productId, []);
      incomingByProductId.get(r.productId).push({
        quantity: r.quantity,
        expectedDate: r.expectedDate.toISOString().slice(0, 10),
        status: r.status,
      });
    }

    const result = products.map((product) => {
      const stockByWarehouse = {};
      let totalOnHand = 0;
      for (const warehouse of warehouses) {
        const row = product.stock.find((s) => s.warehouseId === warehouse.id);
        const onHand = row ? row.onHand : 0;
        stockByWarehouse[warehouse.id] = onHand;
        if (warehouse.countInAts !== false) totalOnHand += onHand;
      }
      const pendingQty = pendingQtyByProductId.get(product.id) ?? 0;
      const incoming = incomingByProductId.get(product.id) ?? [];
      const incomingQty = incoming.reduce((sum, r) => sum + r.quantity, 0);
      return {
        id: product.id,
        sku: product.sku,
        name: product.name,
        brand: product.brand,
        category: product.category,
        leadTimeDays: product.leadTimeDays,
        color: product.color,
        casePack: product.casePack,
        imageUrl: product.imageUrl,
        attributes: product.attributes ?? {},
        stockByWarehouse,
        totalOnHand,
        pendingQty,
        incomingQty,
        incoming,
        groupId: product.groupId,
        description: product.description,
        wholesalePrice: product.wholesalePrice != null ? Number(product.wholesalePrice) : null,
        onHoldQty: onHoldQtyByProductId.get(product.id) ?? 0,
        availableToSell: totalOnHand - pendingQty,
        shadowParentId: product.shadowParentId ?? null,
      };
    });

    // Shadow SKUs: tag each side, and give parents a total that includes their shadows
    const byId = new Map(result.map((p) => [p.id, p]));
    for (const p of result) {
      p.shadowParentSku = p.shadowParentId ? byId.get(p.shadowParentId)?.sku ?? null : null;
      p.shadows = [];
    }
    for (const p of result) {
      const parent = p.shadowParentId && byId.get(p.shadowParentId);
      if (parent) parent.shadows.push({ id: p.id, sku: p.sku, totalOnHand: p.totalOnHand });
    }
    for (const p of result) {
      p.totalWithShadows = p.shadows.length ? p.totalOnHand + p.shadows.reduce((s, x) => s + x.totalOnHand, 0) : null;
    }

    // Designers see product details only, no stock or order quantities.
    if (req.role === "designer") {
      return res.json(result.map((p) => ({
        id: p.id, sku: p.sku, name: p.name, brand: p.brand, category: p.category, leadTimeDays: p.leadTimeDays,
        casePack: p.casePack,
        imageUrl: p.imageUrl,
        attributes: p.attributes,
        shadowParentId: p.shadowParentId,
        shadowParentSku: p.shadowParentSku,
        shadows: p.shadows.map(({ id, sku }) => ({ id, sku })),
      })));
    }
    res.json(result);
  })
);

// POST /api/products — create product, with optional initial on-hand per warehouse
router.post(
  "/",
  asyncHandler(async (req, res) => {
    const { sku: rawSku, name, brand, category, leadTimeDays, attributes } = req.body;
    const casePack = cleanCasePack(req.body.casePack);
    // Designers can create products but not set stock.
    const initialStock = req.role === "designer" ? [] : req.body.initialStock;
    const sku = rawSku ? rawSku.trim().toUpperCase() : rawSku;
    if (!sku || !name) {
      return res.status(400).json({ message: "sku and name are required" });
    }

    const warehouses = await prisma.warehouse.findMany();
    const initialStockByWarehouse = new Map((initialStock || []).map((s) => [s.warehouseId, s.onHand]));

    try {
      const product = await prisma.$transaction(async (tx) => {
        const created = await tx.product.create({
          data: {
            sku,
            name,
            brand: brand ?? null,
            category: category ?? null,
            leadTimeDays: leadTimeDays ?? 45,
            casePack: casePack ?? defaultCasePack(category),
            ...attributeData(attributes),
          },
        });

        await tx.warehouseStock.createMany({
          data: warehouses.map((w) => ({
            productId: created.id,
            warehouseId: w.id,
            onHand: initialStockByWarehouse.get(w.id) ?? 0,
          })),
        });
        const opening = warehouses.filter((w) => (initialStockByWarehouse.get(w.id) ?? 0) !== 0);
        if (opening.length) {
          await tx.stockMovement.createMany({
            data: opening.map((w) => ({
              productId: created.id, warehouseId: w.id, change: initialStockByWarehouse.get(w.id),
              onHandAfter: initialStockByWarehouse.get(w.id), reason: "INITIAL", note: "Starting stock when the product was added", userName: req.userName ?? null,
            })),
          });
        }

        return created;
      });

      res.status(201).json(product);
    } catch (err) {
      if (err.code === "P2002") {
        return res.status(409).json({ message: `SKU "${sku}" already exists` });
      }
      throw err;
    }
  })
);

// GET /api/products/recent-activity?days=180 — ids of products with any
// activity: on an order or restock/container in the last `days` days (ordered,
// shipping, expected or received; cancelled orders don't count), or anything
// upcoming (an open order, or a restock/container not yet received)
router.get(
  "/recent-activity",
  asyncHandler(async (req, res) => {
    const days = Math.min(Math.max(Number(req.query.days) || 180, 1), 3650);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const [lines, restocks] = await Promise.all([
      prisma.orderLine.findMany({
        where: {
          OR: [
            { order: { status: { not: "CANCELLED" } }, shipDate: { gte: since } },
            { order: { status: { not: "CANCELLED" }, orderDate: { gte: since } } },
            { order: { status: { notIn: ["SHIPPED", "CANCELLED"] } } }, // open: still to ship
          ],
        },
        select: { productId: true },
        distinct: ["productId"],
      }),
      prisma.restock.findMany({
        where: {
          OR: [
            { expectedDate: { gte: since } },
            { receivedAt: { gte: since } },
            { status: { notIn: ["RECEIVED", "DRAFT"] } }, // still open (held ones count as activity)
          ],
        },
        select: { productId: true },
        distinct: ["productId"],
      }),
    ]);
    res.json({ days, productIds: [...new Set([...lines, ...restocks].map((r) => r.productId))] });
  })
);

// GET /api/products/details — every product's editable details, for the
// bulk-edit spreadsheet
router.get(
  "/details",
  asyncHandler(async (req, res) => {
    const products = await prisma.product.findMany({ orderBy: { sku: "asc" } });
    res.json(products.map((p) => ({
      id: p.id,
      sku: p.sku,
      name: p.name,
      brand: p.brand,
      category: p.category,
      casePack: p.casePack,
      leadTimeDays: p.leadTimeDays,
      wholesalePrice: p.wholesalePrice != null ? Number(p.wholesalePrice) : null,
      retailPrice: p.retailPrice != null ? Number(p.retailPrice) : null,
      description: p.description,
      imageUrl: p.imageUrl,
      color: p.color,
      attributes: p.attributes ?? {},
    })));
  })
);

// POST /api/products/bulk-update — { updates: [{ sku, name?, brand?, category?,
// casePack?, leadTimeDays?, wholesalePrice?, retailPrice?, description?,
// imageUrl?, attributes? }] }: applies only the fields given, all or nothing.
// Attributes are merged; Color also updates the color column. UPCs aren't touched.
router.post(
  "/bulk-update",
  asyncHandler(async (req, res) => {
    const updates = Array.isArray(req.body.updates) ? req.body.updates : [];
    if (updates.length === 0) return res.status(400).json({ message: "Nothing to update" });
    const skus = updates.map((u) => String(u.sku));
    const products = await prisma.product.findMany({ where: { sku: { in: skus } } });
    const bySku = new Map(products.map((p) => [p.sku, p]));
    const unknown = skus.filter((s) => !bySku.has(s));
    if (unknown.length) return res.status(400).json({ message: `Unknown SKUs: ${unknown.slice(0, 10).join(", ")}` });

    const num = (v, int) => {
      if (v === undefined) return undefined;
      if (v === null || v === "") return null;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || (int && !Number.isInteger(n))) throw Object.assign(new Error(`Invalid number "${v}"`), { status: 400 });
      return n;
    };

    try {
      await prisma.$transaction(async (tx) => {
        for (const u of updates) {
          const current = bySku.get(String(u.sku));
          const data = {};
          for (const key of ["name", "brand", "category", "description", "imageUrl"]) {
            if (u[key] !== undefined) data[key] = u[key] === "" ? null : u[key];
          }
          if (data.name === null) delete data.name; // a product always keeps a name
          if (u.casePack !== undefined) data.casePack = num(u.casePack, true) || null;
          if (u.leadTimeDays !== undefined) data.leadTimeDays = num(u.leadTimeDays, true) ?? current.leadTimeDays;
          if (u.wholesalePrice !== undefined) data.wholesalePrice = num(u.wholesalePrice);
          if (u.retailPrice !== undefined) data.retailPrice = num(u.retailPrice);
          if (u.attributes && typeof u.attributes === "object") {
            Object.assign(data, attributeData({ ...(current.attributes ?? {}), ...u.attributes }));
          }
          if (Object.keys(data).length) await tx.product.update({ where: { id: current.id }, data });
        }
      }, { timeout: 60000 });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ message: err.message });
      throw err;
    }
    res.json({ updated: updates.length });
  })
);

// POST /api/products/warehouse-stock — { skus: [...] }: for each SKU, stock in
// every warehouse (on hand, on open orders, available) plus incoming and
// on-hold restocks. Counted the same way as the product page: open orders are
// Confirmed/Routed/Allocated lines, incoming leaves out Draft, On Hold and
// Received restocks. One request covers a whole order's SKUs.
router.post(
  "/warehouse-stock",
  asyncHandler(async (req, res) => {
    if (req.role === "designer") return res.status(403).json({ message: "Not allowed" });
    const skus = [...new Set((Array.isArray(req.body.skus) ? req.body.skus : []).map(String))].slice(0, 1000);
    if (!skus.length) return res.json({});
    const [products, warehouses] = await Promise.all([
      prisma.product.findMany({ where: { sku: { in: skus } }, select: { id: true, sku: true, stock: true } }),
      prisma.warehouse.findMany({ orderBy: { id: "asc" } }),
    ]);
    const productIds = products.map((p) => p.id);
    const [committedRows, restocks] = await Promise.all([
      prisma.orderLine.groupBy({
        by: ["productId", "warehouseId"],
        where: { productId: { in: productIds }, order: { status: { in: PENDING_STATUSES } } },
        _sum: { quantity: true },
      }),
      prisma.restock.findMany({
        where: { productId: { in: productIds }, status: { notIn: ["DRAFT", "RECEIVED"] } },
        select: { productId: true, quantity: true, expectedDate: true, status: true, warehouse: { select: { name: true } } },
        orderBy: { expectedDate: "asc" },
      }),
    ]);
    const committed = new Map(committedRows.map((r) => [`${r.productId}:${r.warehouseId ?? "none"}`, r._sum.quantity ?? 0]));

    const out = {};
    for (const p of products) {
      const rows = warehouses.map((w) => {
        const onHand = p.stock.find((s) => s.warehouseId === w.id)?.onHand ?? 0;
        const onOrders = committed.get(`${p.id}:${w.id}`) ?? 0;
        return { id: w.id, name: w.name, onHand, committed: onOrders, available: onHand - onOrders };
      });
      const restockView = (r) => ({
        quantity: r.quantity,
        expectedDate: r.expectedDate.toISOString().slice(0, 10),
        status: r.status,
        warehouseName: r.warehouse?.name ?? null,
      });
      const mine = restocks.filter((r) => r.productId === p.id);
      out[p.sku] = {
        warehouses: rows,
        unassignedCommitted: committed.get(`${p.id}:none`) ?? 0,
        incoming: mine.filter((r) => !NOT_INCOMING_RESTOCK_STATUSES.includes(r.status)).map(restockView),
        onHold: mine.filter((r) => r.status === "ON_HOLD").map(restockView),
      };
    }
    res.json(out);
  })
);

// GET /api/products/by-sku/:sku — a product's page: its id plus open orders,
// recent shipments and restocks for that SKU (designers just get the id)
router.get(
  "/by-sku/:sku",
  asyncHandler(async (req, res) => {
    const product = await prisma.product.findUnique({ where: { sku: req.params.sku }, select: { id: true, sku: true } });
    if (!product) return res.status(404).json({ message: `No product with SKU ${req.params.sku}` });
    if (req.role === "designer") return res.json({ id: product.id, sku: product.sku });

    const lineView = (l) => ({
      orderId: l.order.id,
      orderNumber: l.order.orderNumber,
      customer: l.order.customer,
      customerPo: l.order.customerPo,
      status: l.order.status,
      quantity: l.quantity,
      shipDate: l.shipDate.toISOString().slice(0, 10),
      shippedAt: l.order.shippedAt ? l.order.shippedAt.toISOString().slice(0, 10) : null,
      warehouseName: l.warehouse?.name ?? null,
    });
    const [openLines, shippedLines, restocks, receivedRestocks, stockMovements] = await Promise.all([
      prisma.orderLine.findMany({
        where: { productId: product.id, order: { status: { notIn: ["SHIPPED", "CANCELLED"] } } },
        include: { order: true, warehouse: true },
        orderBy: { shipDate: "asc" },
      }),
      prisma.orderLine.findMany({
        where: { productId: product.id, order: { status: "SHIPPED" } },
        include: { order: true, warehouse: true },
        orderBy: { shipDate: "desc" },
        take: 25,
      }),
      prisma.restock.findMany({
        where: { productId: product.id, status: { not: "RECEIVED" } },
        include: { warehouse: true, container: { select: { containerNumber: true } } },
        orderBy: { expectedDate: "asc" },
      }),
      // Past restocks: where the stock on hand came from
      prisma.restock.findMany({
        where: { productId: product.id, status: "RECEIVED" },
        include: { warehouse: true, container: { select: { containerNumber: true, poNumber: true } } },
        orderBy: [{ receivedAt: { sort: "desc", nulls: "last" } }, { expectedDate: "desc" }],
      }),
      // Stock history: every change to on-hand, newest first
      prisma.stockMovement.findMany({
        where: { productId: product.id },
        include: { warehouse: { select: { name: true } } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 500,
      }),
    ]);
    res.json({
      id: product.id,
      sku: product.sku,
      openLines: openLines.map(lineView),
      shippedLines: shippedLines.map(lineView),
      restocks: restocks.map((r) => ({
        id: r.id,
        containerId: r.containerId,
        containerNumber: r.container?.containerNumber ?? null,
        quantity: r.quantity,
        expectedDate: r.expectedDate.toISOString().slice(0, 10),
        status: r.status,
        supplier: r.supplier,
        warehouseName: r.warehouse?.name ?? null,
      })),
      stockMovements: stockMovements.map((m) => ({
        id: m.id,
        at: m.createdAt.toISOString(),
        warehouseName: m.warehouse?.name ?? null,
        change: m.change,
        onHandAfter: m.onHandAfter,
        reason: m.reason,
        note: m.note,
        orderId: m.orderId,
        containerId: m.containerId,
        userName: m.userName,
      })),
      receivedRestocks: receivedRestocks.map((r) => ({
        id: r.id,
        containerId: r.containerId,
        containerNumber: r.container?.containerNumber ?? null,
        poNumber: r.container?.poNumber ?? null,
        quantity: r.quantity,
        receivedQuantity: r.receivedQuantity ?? r.quantity,
        receivedAt: (r.receivedAt ?? r.expectedDate).toISOString().slice(0, 10),
        supplier: r.supplier,
        warehouseName: r.warehouse?.name ?? null,
      })),
    });
  })
);

// GET /api/products/:id/full — everything about one product, for the product
// window shared by Products, Catalog and UPC Codes (no stock for designers)
router.get(
  "/:id/full",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const product = await prisma.product.findUnique({
      where: { id },
      include: {
        stock: true,
        shadowParent: { select: { id: true, sku: true } },
        shadows: { select: { id: true, sku: true } },
      },
    });
    if (!product) return res.status(404).json({ message: "Product not found" });
    const [assignment, systemUpc] = await Promise.all([
      prisma.upcAssignment.findUnique({ where: { sku: product.sku } }),
      systemUpcFor(prisma, product.sku),
    ]);
    const group = assignment?.groupId ? await prisma.upcGroup.findUnique({ where: { id: assignment.groupId } }) : null;
    const { stock, ...rest } = product;
    res.json({
      ...rest,
      wholesalePrice: product.wholesalePrice != null ? Number(product.wholesalePrice) : null,
      retailPrice: product.retailPrice != null ? Number(product.retailPrice) : null,
      upcLocked: Boolean(systemUpc),
      upc: systemUpc || product.upc,
      upcStatus: assignment ? { inUse: assignment.inUse, groupName: group?.name ?? null } : null,
      ...(req.role !== "designer" && {
        stockByWarehouse: Object.fromEntries(stock.map((s) => [s.warehouseId, s.onHand])),
      }),
    });
  })
);

// PUT /api/products/:id — update any of the product's details, including the
// catalog ones (description, prices, image, UPC). A UPC-system SKU always keeps
// its system UPC.
router.put(
  "/:id",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { name, brand, category, leadTimeDays, attributes, description, imageUrl } = req.body;
    const casePack = cleanCasePack(req.body.casePack);
    const money = (v) => (v === undefined ? undefined : v === null || v === "" ? null : Number(v));
    const wholesalePrice = money(req.body.wholesalePrice);
    const retailPrice = money(req.body.retailPrice);

    try {
      const current = await prisma.product.findUnique({ where: { id }, select: { sku: true, attributes: true } });
      if (!current) return res.status(404).json({ message: "Product not found" });
      const systemUpc = await systemUpcFor(prisma, current.sku);
      const upc = systemUpc ?? (req.body.upc !== undefined ? req.body.upc || null : undefined);
      const product = await prisma.product.update({
        where: { id },
        data: {
          ...(name !== undefined && { name }),
          ...(brand !== undefined && { brand }),
          ...(category !== undefined && { category }),
          ...(leadTimeDays !== undefined && { leadTimeDays }),
          ...(casePack !== undefined && { casePack }),
          ...(description !== undefined && { description: description || null }),
          ...(imageUrl !== undefined && { imageUrl: imageUrl || null }),
          ...(wholesalePrice !== undefined && { wholesalePrice }),
          ...(retailPrice !== undefined && { retailPrice }),
          ...(upc !== undefined && { upc }),
          // Merge so attributes this form didn't show are kept
          ...(attributes && attributeData({ ...(current.attributes ?? {}), ...attributes })),
        },
      });
      res.json(product);
    } catch (err) {
      if (err.code === "P2025") {
        return res.status(404).json({ message: "Product not found" });
      }
      throw err;
    }
  })
);

// Shadow links are one level deep: a shadow can't have shadows of its own, and
// a product with shadows can't become a shadow. Returns an error message or null.
async function shadowLinkProblem(shadowId, parentId) {
  if (shadowId === parentId) return "A SKU can't be its own shadow";
  const [shadow, parent] = await Promise.all([
    prisma.product.findUnique({ where: { id: shadowId }, include: { shadows: { select: { sku: true } } } }),
    prisma.product.findUnique({ where: { id: parentId } }),
  ]);
  if (!shadow || !parent) return "Product not found";
  if (parent.shadowParentId) return `${parent.sku} is itself a shadow, so it can't be a shadow parent`;
  if (shadow.shadows.length) return `${shadow.sku} has its own shadows (${shadow.shadows.map((s) => s.sku).join(", ")}), so it can't become a shadow`;
  return null;
}

// PUT /api/products/:id/shadow-parent — { parentId | null }: link this (old)
// SKU to the new SKU it moved to, or unlink it. Nothing else changes.
router.put(
  "/:id/shadow-parent",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const parentId = req.body.parentId ? Number(req.body.parentId) : null;
    if (parentId) {
      const problem = await shadowLinkProblem(id, parentId);
      if (problem) return res.status(400).json({ message: problem });
    }
    const updated = await prisma.product.update({ where: { id }, data: { shadowParentId: parentId } });
    res.json({ id: updated.id, shadowParentId: updated.shadowParentId });
  })
);

// PUT /api/products/:id/shadows — { shadowIds }: set which old SKUs are
// shadows of this (new) SKU. Ones left out are unlinked.
router.put(
  "/:id/shadows",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const shadowIds = [...new Set((req.body.shadowIds || []).map(Number))];
    for (const shadowId of shadowIds) {
      // eslint-disable-next-line no-await-in-loop
      const problem = await shadowLinkProblem(shadowId, id);
      if (problem) return res.status(400).json({ message: problem });
    }
    await prisma.$transaction([
      prisma.product.updateMany({ where: { shadowParentId: id, id: { notIn: shadowIds } }, data: { shadowParentId: null } }),
      prisma.product.updateMany({ where: { id: { in: shadowIds } }, data: { shadowParentId: id } }),
    ]);
    res.json({ id, shadowIds });
  })
);

// PUT /api/products/:id/stock — set on-hand quantity per warehouse, e.g. to
// correct a count or set up a product that was created without initial stock.
// This is a direct correction, distinct from logging a Restock (which records
// an incoming shipment with an expected date, not an immediate adjustment).
// POST /api/products/:id/adjust-stock — adjust one warehouse's on-hand with a reason
// Body: { warehouseId, change } (+/- units) or { warehouseId, setTo } (counted total), reason
router.post(
  "/:id/adjust-stock",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { warehouseId, change, setTo } = req.body;
    const reason = String(req.body.reason || "").trim();
    if (!reason) return res.status(400).json({ message: "Give a reason for the adjustment" });
    if ((change === undefined) === (setTo === undefined)) {
      return res.status(400).json({ message: "Send either change or setTo" });
    }
    if (change !== undefined && (!Number.isInteger(change) || change === 0)) {
      return res.status(400).json({ message: "Change must be a whole number, not 0" });
    }
    if (setTo !== undefined && (!Number.isInteger(setTo) || setTo < 0)) {
      return res.status(400).json({ message: "New on-hand must be a whole number, 0 or more" });
    }
    const [product, warehouse] = await Promise.all([
      prisma.product.findUnique({ where: { id } }),
      prisma.warehouse.findUnique({ where: { id: Number(warehouseId) || 0 } }),
    ]);
    if (!product) return res.status(404).json({ message: "Product not found" });
    if (!warehouse) return res.status(400).json({ message: "Pick a warehouse" });

    try {
      const onHand = await prisma.$transaction(async (tx) => {
        const after = await changeStock(tx, {
          productId: id, warehouseId: warehouse.id, change, setTo, reason: "ADJUSTMENT", note: reason, by: req.userName,
        });
        if (after < 0) throw Object.assign(new Error(`That would leave ${after} in ${warehouse.name}. Stock can't go below 0.`), { status: 400 });
        return after;
      });
      res.json({ productId: id, warehouseId: warehouse.id, onHand });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ message: err.message });
      throw err;
    }
  })
);

router.put(
  "/:id/stock",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { stock } = req.body;

    const product = await prisma.product.findUnique({ where: { id } });
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }
    if (!Array.isArray(stock) || stock.length === 0) {
      return res.status(400).json({ message: "stock must be a non-empty array of { warehouseId, onHand }" });
    }

    const warehouseIds = stock.map((s) => s.warehouseId);
    const warehouses = await prisma.warehouse.findMany({ where: { id: { in: warehouseIds } } });
    if (warehouses.length !== new Set(warehouseIds).size) {
      return res.status(400).json({ message: "One or more warehouseId values are invalid" });
    }
    if (stock.some((s) => !Number.isInteger(s.onHand) || s.onHand < 0)) {
      return res.status(400).json({ message: "onHand must be a non-negative integer" });
    }

    await prisma.$transaction(async (tx) => {
      for (const s of stock) {
        await changeStock(tx, { productId: id, warehouseId: s.warehouseId, setTo: s.onHand, reason: "MANUAL", note: "Edited on the product", by: req.userName });
      }
    });

    const updatedStock = await prisma.warehouseStock.findMany({ where: { productId: id } });
    res.json({ productId: id, stock: updatedStock });
  })
);

// DELETE /api/products/:id — delete a product, blocked if it has order lines or
// restocks (those are historical records tied to real orders/shipments and must
// not silently disappear). Its warehouse_stock rows are removed along with it.
router.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);

    const product = await prisma.product.findUnique({ where: { id } });
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }

    const [orderLineCount, restockCount] = await Promise.all([
      prisma.orderLine.count({ where: { productId: id } }),
      prisma.restock.count({ where: { productId: id } }),
    ]);

    if (orderLineCount > 0 || restockCount > 0) {
      return res.status(409).json({
        message: `Cannot delete ${product.sku}: it has ${orderLineCount} order line(s) and ${restockCount} restock(s) on record. Remove those first.`,
      });
    }

    await prisma.$transaction([
      prisma.warehouseStock.deleteMany({ where: { productId: id } }),
      prisma.product.delete({ where: { id } }),
    ]);

    res.status(204).end();
  })
);

// GET /api/products/:id/projection — full 12-month projection for one SKU, all warehouses
router.get(
  "/:id/projection",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const product = await prisma.product.findUnique({ where: { id } });
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }

    const timeline = await buildSkuTimeline(product.sku, "month");
    res.json(timeline);
  })
);

// POST /api/products/bulk-stock — update on-hand quantities for many SKUs at once
// Body: [{ sku, stock: [{ warehouseId, onHand }] }, ...]
router.post(
  "/bulk-stock",
  asyncHandler(async (req, res) => {
    const rows = req.body;
    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ message: "Body must be a non-empty array" });
    }

    const skus = rows.map((r) => String(r.sku).trim().toUpperCase());
    const products = await prisma.product.findMany({ where: { sku: { in: skus } } });
    const productBySku = Object.fromEntries(products.map((p) => [p.sku, p]));

    const unknown = skus.filter((s) => !productBySku[s]);
    if (unknown.length) {
      return res.status(400).json({ message: `Unknown SKUs: ${unknown.join(", ")}` });
    }

    await prisma.$transaction(async (tx) => {
      for (const row of rows) {
        const sku = String(row.sku).trim().toUpperCase();
        const product = productBySku[sku];
        for (const s of row.stock || []) {
          await changeStock(tx, {
            productId: product.id, warehouseId: s.warehouseId, setTo: s.onHand, reason: "STOCK_UPLOAD", note: "Update Stock upload", by: req.userName,
          });
        }
      }
    }, { timeout: 60000 });
    res.json({ updated: rows.length });
  })
);

// GET /api/products/:id/aisles — where this product sits in each warehouse
// that has aisles set up or has it on hand: units per aisle, Unassigned, and
// how much of each is already picked for open orders
router.get(
  "/:id/aisles",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const [warehouses, stock] = await Promise.all([
      prisma.warehouse.findMany({ orderBy: { id: "asc" }, include: { _count: { select: { aisles: true } } } }),
      prisma.warehouseStock.findMany({ where: { productId: id } }),
    ]);
    const onHandBy = new Map(stock.map((s) => [s.warehouseId, s.onHand]));
    const shown = warehouses.filter((w) => w._count.aisles > 0 || (onHandBy.get(w.id) ?? 0) !== 0);
    const avail = await availability(prisma, shown.map((w) => ({ productId: id, warehouseId: w.id })));
    res.json(shown.map((w) => {
      const a = avail.get(pairKey(id, w.id));
      return {
        warehouseId: w.id,
        warehouseName: w.name,
        onHand: onHandBy.get(w.id) ?? 0,
        aisles: a.aisles.map(({ id: aisleId, name, qty, free }) => ({ id: aisleId, name, qty, picked: qty - free })),
        unassigned: a.unassigned,
        unassignedPicked: a.unassigned - a.unassignedFree,
      };
    }));
  })
);

// POST /api/products/:id/aisles/move — { warehouseId, fromAisleId, toAisleId, qty }
// moves units between aisles (null = Unassigned). On-hand doesn't change.
router.post(
  "/:id/aisles/move",
  asyncHandler(async (req, res) => {
    const productId = Number(req.params.id);
    const warehouseId = Number(req.body.warehouseId);
    const fromAisleId = req.body.fromAisleId ? Number(req.body.fromAisleId) : null;
    const toAisleId = req.body.toAisleId ? Number(req.body.toAisleId) : null;
    const qty = Number(req.body.qty);
    if (!Number.isInteger(qty) || qty <= 0) return res.status(400).json({ message: "Quantity must be a whole number above 0" });
    if (fromAisleId === toAisleId) return res.status(400).json({ message: "Pick two different places" });

    const aisles = await prisma.warehouseAisle.findMany({ where: { id: { in: [fromAisleId, toAisleId].filter(Boolean) } } });
    if (aisles.length !== [fromAisleId, toAisleId].filter(Boolean).length || aisles.some((a) => a.warehouseId !== warehouseId)) {
      return res.status(400).json({ message: "Those aisles aren't in that warehouse" });
    }
    const nameOf = (aisleId) => (aisleId ? aisles.find((a) => a.id === aisleId).name : UNASSIGNED);

    try {
      await prisma.$transaction(async (tx) => {
        const a = (await availability(tx, [{ productId, warehouseId }])).get(pairKey(productId, warehouseId));
        const have = fromAisleId ? (a.aisles.find((x) => x.id === fromAisleId)?.qty ?? 0) : a.unassigned;
        if (have < qty) {
          throw Object.assign(new Error(`Only ${have} in ${nameOf(fromAisleId)}`), { status: 400 });
        }
        if (fromAisleId) {
          await tx.aisleStock.update({ where: { productId_aisleId: { productId, aisleId: fromAisleId } }, data: { qty: { decrement: qty } } });
        }
        if (toAisleId) {
          await tx.aisleStock.upsert({
            where: { productId_aisleId: { productId, aisleId: toAisleId } },
            update: { qty: { increment: qty } },
            create: { productId, aisleId: toAisleId, qty },
          });
        }
        const stock = await tx.warehouseStock.findUnique({ where: { productId_warehouseId: { productId, warehouseId } } });
        // In the stock history too (on-hand is unchanged)
        await tx.stockMovement.create({
          data: {
            productId, warehouseId, change: 0, onHandAfter: stock?.onHand ?? 0, reason: "AISLE_MOVE",
            note: `Moved ${qty} from ${nameOf(fromAisleId)} to ${nameOf(toAisleId)}`, userName: req.userName ?? null,
          },
        });
      });
      res.json({ ok: true });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ message: err.message });
      throw err;
    }
  })
);

module.exports = router;
