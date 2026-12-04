const express = require("express");
const prisma = require("../prismaClient");
const asyncHandler = require("../middleware/asyncHandler");
const { checkShortfallBatch, projectInventoryBatch } = require("../services/projection");
const { ORDER_STATUSES } = require("../constants/orderStatuses");
const { adjustStockForShippedTransition, hasUnassignedLine } = require("../services/shippedStock");
const { assignShadowLines, describeShadowChanges } = require("../services/shadowSkus");
const { logOrderChanges } = require("../services/orderHistory");
const { RESERVING_STATUSES, availability, pairKey, picksForLines, savePicks, UNASSIGNED } = require("../services/aisles");

// Aisle picks for an order's lines, keyed by line id
function linePicks(order) {
  const open = RESERVING_STATUSES.includes(order.status);
  return order.lines.map((l) => ({ id: l.id, productId: l.productId, warehouseId: l.warehouseId, quantity: l.quantity, shipDate: l.shipDate, open }));
}

const router = express.Router();

// Color lives in the product's own field (set from UPC codes) or in its
// catalog details (Color, or Bag Color for training pads).
function productColor(product) {
  return product.color || product.attributes?.color || product.attributes?.bagColor || null;
}

function isoDate(date) {
  return date ? new Date(date).toISOString().slice(0, 10) : null;
}

function serializeShortfall(result) {
  if (result.ok) {
    return { ok: true, balance: result.balance };
  }
  return { ok: false, date: isoDate(result.date), deficit: result.deficit, balance: result.balance };
}

/**
 * Builds per-line projection results for an array of raw line inputs
 * ({ sku, warehouse_id, ship_date }), in 2 batched calls total regardless of
 * how many lines there are: a warehouse-level shortfall check (dip before
 * ship date) and a network-wide point-in-time balance at ship date.
 */
async function buildLineProjections(lines) {
  const shortfallRequests = lines.map((l) => ({
    sku: l.sku,
    warehouseId: l.warehouse_id ?? l.warehouseId ?? null,
    shipDate: new Date(l.ship_date ?? l.shipDate),
  }));
  const networkRequests = lines.map((l) => ({
    sku: l.sku,
    warehouseId: null,
    targetDate: new Date(l.ship_date ?? l.shipDate),
  }));

  const [shortfallResults, networkBalances] = await Promise.all([
    checkShortfallBatch(shortfallRequests),
    projectInventoryBatch(networkRequests),
  ]);

  return lines.map((line, i) => {
    const warehouseId = line.warehouse_id ?? line.warehouseId ?? null;
    return {
      sku: line.sku,
      warehouseId,
      warehouseUnassigned: warehouseId == null,
      quantity: line.quantity,
      shipDate: isoDate(line.ship_date ?? line.shipDate),
      warehouseProjection: serializeShortfall(shortfallResults[i]),
      networkProjectedBalance: networkBalances[i],
      networkShortage: networkBalances[i] < 0,
    };
  });
}

// Suggests the next sequential order number (SO-####) based on the highest
// existing numeric suffix among "SO-" prefixed orders.
async function generateNextOrderNumber() {
  const orders = await prisma.order.findMany({ select: { orderNumber: true } });
  let max = 1000;
  for (const { orderNumber } of orders) {
    const match = /^SO-(\d+)$/i.exec(orderNumber || "");
    if (match) {
      const n = parseInt(match[1], 10);
      if (n > max) max = n;
    }
  }
  return `SO-${max + 1}`;
}

// GET /api/orders/next-number — preview the next auto-generated order number,
// used by the New Order form to prefill the field (still overridable).
router.get(
  "/next-number",
  asyncHandler(async (req, res) => {
    res.json({ orderNumber: await generateNextOrderNumber() });
  })
);

// GET /api/orders — list orders with line items, sorted by earliest ship_date
router.get(
  "/",
  asyncHandler(async (req, res) => {
    const orders = await prisma.order.findMany({
      include: {
        lines: {
          include: { product: { include: { group: true, shadowParent: { select: { sku: true } } } }, warehouse: true },
        },
        documents: { select: { kind: true } },
      },
    });

    const allLines = orders.flatMap((o) => o.lines);
    const shortfallResults = await checkShortfallBatch(
      allLines.map((l) => ({ sku: l.product.sku, warehouseId: l.warehouseId, shipDate: l.shipDate }))
    );
    const resultByLineId = new Map(allLines.map((l, i) => [l.id, shortfallResults[i]]));
    const picksByLineId = await picksForLines(prisma, orders.flatMap(linePicks));

    const serialized = orders.map((order) => {
      const shipDates = order.lines.map((l) => l.shipDate.getTime());
      const earliestShipDate = shipDates.length ? isoDate(new Date(Math.min(...shipDates))) : null;
      const latestShipDate = shipDates.length ? isoDate(new Date(Math.max(...shipDates))) : null;
      const hasAlerts = order.lines.some((l) => !resultByLineId.get(l.id).ok);

      return {
        id: order.id,
        orderNumber: order.orderNumber,
        customer: order.customer,
        customerPo: order.customerPo,
        cancelDate: isoDate(order.cancelDate),
        orderDate: isoDate(order.orderDate),
        status: order.status,
        notes: order.notes,
        shipmentId: order.shipmentId,
        lineCount: order.lines.length,
        earliestShipDate,
        latestShipDate,
        shippedAt: order.shippedAt ? isoDate(order.shippedAt) : null,
        alertStatus: hasAlerts ? "Has alerts" : "OK",
        // Types of files kept on the order, e.g. ["PO", "SIGNED_BOL"]
        documentKinds: [...new Set(order.documents.map((d) => d.kind))],
        lines: order.lines.map((line) => ({
          id: line.id,
          productId: line.productId,
          sku: line.product.sku,
          productName: line.product.name,
          brand: line.product.brand ?? null,
          color: productColor(line.product),
          shadowOf: line.product.shadowParent?.sku ?? null,
          groupId: line.product.groupId ?? null,
          groupName: line.product.group?.name ?? null,
          category: line.product.category ?? null,
          warehouseId: line.warehouseId,
          warehouseName: line.warehouse ? line.warehouse.name : null,
          quantity: line.quantity,
          casePack: line.product.casePack,
          shipDate: isoDate(line.shipDate),
          containerNumber: line.containerNumber ?? null,
          cartonMarking: line.cartonMarking ?? null,
          projection: serializeShortfall(resultByLineId.get(line.id)),
          picks: picksByLineId.get(line.id)?.picks ?? [],
          picksSuggested: picksByLineId.get(line.id)?.suggested ?? false,
        })),
      };
    });

    serialized.sort((a, b) => {
      if (!a.earliestShipDate) return 1;
      if (!b.earliestShipDate) return -1;
      return a.earliestShipDate.localeCompare(b.earliestShipDate);
    });

    res.json(serialized);
  })
);

// POST /api/orders — create order with line items, return projection check per line.
// Pass { "dry_run": true } to validate and get projections without persisting anything —
// used by the new-order form's live per-line check as the user fills it in.
router.post(
  "/",
  asyncHandler(async (req, res) => {
    const { order_number, customer, customer_po, order_date, notes, lines, dry_run } = req.body;
    const status = req.body.status || "CONFIRMED";

    if (!Array.isArray(lines) || lines.length === 0) {
      return res.status(400).json({ message: "At least one line item is required" });
    }
    if (!ORDER_STATUSES.includes(status)) {
      return res.status(400).json({ message: `Invalid status "${status}"` });
    }

    const skus = [...new Set(lines.map((l) => l.sku))];
    const products = await prisma.product.findMany({ where: { sku: { in: skus } } });
    const productBySku = new Map(products.map((p) => [p.sku, p]));
    const unknownSkus = skus.filter((s) => !productBySku.has(s));
    if (unknownSkus.length > 0) {
      return res.status(400).json({ message: `Unknown SKUs: ${unknownSkus.join(", ")}` });
    }

    const warehouseIds = [...new Set(lines.map((l) => l.warehouse_id).filter((id) => id != null))];
    if (warehouseIds.length > 0) {
      const warehouses = await prisma.warehouse.findMany({ where: { id: { in: warehouseIds } } });
      if (warehouses.length !== warehouseIds.length) {
        return res.status(400).json({ message: "One or more warehouse_id values are invalid" });
      }
    }

    const lineProjections = await buildLineProjections(lines);

    if (dry_run) {
      return res.json({ dryRun: true, lines: lineProjections });
    }

    if (!customer || !order_date) {
      return res.status(400).json({ message: "customer and order_date are required" });
    }
    if (status === "SHIPPED" && hasUnassignedLine(lines.map((l) => ({ warehouseId: l.warehouse_id ?? null })))) {
      return res.status(400).json({ message: "Cannot create as Shipped: every line must have a warehouse assigned" });
    }

    const maxAttempts = order_number ? 1 : 5;
    let order = null;
    let lastError = null;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const orderNumberToUse = order_number || (await generateNextOrderNumber());
      try {
        // eslint-disable-next-line no-await-in-loop
        order = await prisma.$transaction(async (tx) => {
          const created = await tx.order.create({
            data: {
              orderNumber: orderNumberToUse,
              customer,
              customerPo: customer_po,
              orderDate: new Date(order_date),
              cancelDate: req.body.cancel_date ? new Date(req.body.cancel_date) : null,
              status,
              notes,
            },
          });

          const createdLines = lines.map((line) => ({
            orderId: created.id,
            productId: productBySku.get(line.sku).id,
            warehouseId: line.warehouse_id ?? null,
            quantity: line.quantity,
            shipDate: new Date(line.ship_date),
          }));

          await tx.orderLine.createMany({ data: createdLines });

          if (status === "SHIPPED") {
            await adjustStockForShippedTransition(tx, createdLines, -1, {
              orderId: created.id, note: `Order ${created.orderNumber} (created as shipped)`, by: req.userName,
            });
          }

          return created;
        });
        break;
      } catch (err) {
        if (err.code === "P2002") {
          if (order_number) {
            return res.status(409).json({ message: `Order number "${order_number}" already exists` });
          }
          lastError = err;
          continue; // auto-generated number collided with a concurrent insert — retry with a fresh one
        }
        throw err;
      }
    }

    if (!order) {
      throw lastError || new Error("Failed to generate a unique order number");
    }

    await logOrderChanges(prisma, req, {
      orderId: order.id,
      field: "Order created",
      note: `${lines.length} line${lines.length === 1 ? "" : "s"}, ${lines.reduce((s, l) => s + Number(l.quantity), 0)} units`,
    });
    res.status(201).json({ order: { ...order, orderDate: isoDate(order.orderDate) }, lines: lineProjections });
  })
);

// GET /api/orders/:id — single order with all line items and per-line projections
router.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const order = await prisma.order.findUnique({
      where: { id },
      include: {
        lines: { include: { product: { include: { shadowParent: { select: { sku: true } } } }, warehouse: true } },
        shipment: { select: { id: true, shipmentNumber: true, pickupDate: true, status: true } },
      },
    });
    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    const shortfallResults = await checkShortfallBatch(
      order.lines.map((l) => ({ sku: l.product.sku, warehouseId: l.warehouseId, shipDate: l.shipDate }))
    );
    const picksByLineId = await picksForLines(prisma, linePicks(order));

    res.json({
      id: order.id,
      orderNumber: order.orderNumber,
      customer: order.customer,
      customerPo: order.customerPo,
      cancelDate: isoDate(order.cancelDate),
      orderDate: isoDate(order.orderDate),
      status: order.status,
      notes: order.notes,
      shippedAt: isoDate(order.shippedAt),
      invoicedAt: order.invoicedAt ? order.invoicedAt.toISOString() : null,
      shipment: order.shipment
        ? { id: order.shipment.id, shipmentNumber: order.shipment.shipmentNumber, pickupDate: order.shipment.pickupDate.toISOString(), status: order.shipment.status }
        : null,
      lines: order.lines.map((line, i) => ({
        id: line.id,
        productId: line.productId,
        sku: line.product.sku,
        productName: line.product.name,
        brand: line.product.brand ?? null,
        color: productColor(line.product),
        shadowOf: line.product.shadowParent?.sku ?? null,
        warehouseId: line.warehouseId,
        warehouseName: line.warehouse ? line.warehouse.name : null,
        quantity: line.quantity,
        casePack: line.product.casePack,
        shipDate: isoDate(line.shipDate),
        containerNumber: line.containerNumber ?? null,
        cartonMarking: line.cartonMarking ?? null,
        projection: serializeShortfall(shortfallResults[i]),
        picks: picksByLineId.get(line.id)?.picks ?? [],
        picksSuggested: picksByLineId.get(line.id)?.suggested ?? false,
      })),
    });
  })
);

// POST /api/orders/assign-shadows — { orderIds }: before a packing slip, put
// each shadow-SKU line on the SKU whose boxes will actually ship (old stock
// first, then the shadow parent). Returns what changed.
router.post(
  "/assign-shadows",
  asyncHandler(async (req, res) => {
    const orderIds = (req.body.orderIds || []).map(Number).filter(Boolean);
    const changes = await prisma.$transaction((tx) => assignShadowLines(tx, orderIds, req));
    res.json({ changes, messages: describeShadowChanges(changes) });
  })
);

// POST /api/orders/:id/split — { lines: [{ lineId, quantity }], shipDate? }
// Moves those quantities into a new order (same customer, PO and dates; not on
// any shipment) so part of an order can ship later. A full line moves as-is;
// a partial one is split in two. shipDate, if given, applies to the moved lines.
router.post(
  "/:id/split",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const order = await prisma.order.findUnique({ where: { id }, include: { lines: { include: { product: true } } } });
    if (!order) return res.status(404).json({ message: "Order not found" });
    if (["SHIPPED", "CANCELLED"].includes(order.status)) {
      return res.status(400).json({ message: `A ${order.status.toLowerCase()} order can't be split` });
    }

    const lineById = new Map(order.lines.map((l) => [l.id, l]));
    const moves = (req.body.lines || [])
      .map((m) => ({ line: lineById.get(Number(m.lineId)), quantity: Number(m.quantity) }))
      .filter((m) => m.quantity > 0);
    if (moves.length === 0) return res.status(400).json({ message: "Enter a quantity to move for at least one line" });
    for (const m of moves) {
      if (!m.line) return res.status(400).json({ message: "A line doesn't belong to this order" });
      if (!Number.isInteger(m.quantity) || m.quantity > m.line.quantity) {
        return res.status(400).json({ message: `Can't move more than ${m.line.quantity} from a line` });
      }
    }
    const movedUnits = moves.reduce((sum, m) => sum + m.quantity, 0);
    const totalUnits = order.lines.reduce((sum, l) => sum + l.quantity, 0);
    if (movedUnits === totalUnits) {
      return res.status(400).json({ message: "Leave at least some quantity on the original order" });
    }
    const shipDate = req.body.shipDate ? new Date(req.body.shipDate) : null;

    // New order number: original + -B, -C, ... (first one not taken)
    let orderNumber;
    for (let i = 1; !orderNumber; i++) {
      const suffix = i <= 25 ? String.fromCharCode(65 + i) : String(i + 1);
      const candidate = `${order.orderNumber}-${suffix}`;
      // eslint-disable-next-line no-await-in-loop
      if (!(await prisma.order.findUnique({ where: { orderNumber: candidate } }))) orderNumber = candidate;
    }

    const created = await prisma.$transaction(async (tx) => {
      const newOrder = await tx.order.create({
        data: {
          orderNumber,
          customer: order.customer,
          customerPo: order.customerPo,
          cancelDate: order.cancelDate,
          orderDate: order.orderDate,
          notes: order.notes,
          // Not on a shipment, so not routed (yet)
          status: order.status === "DRAFT" ? "DRAFT" : "CONFIRMED",
        },
      });
      for (const { line, quantity } of moves) {
        if (quantity === line.quantity) {
          await tx.orderLine.update({
            where: { id: line.id },
            data: { orderId: newOrder.id, ...(shipDate && { shipDate }) },
          });
        } else {
          await tx.orderLine.update({ where: { id: line.id }, data: { quantity: line.quantity - quantity } });
          await tx.orderLine.create({
            data: {
              orderId: newOrder.id,
              productId: line.productId,
              warehouseId: line.warehouseId,
              quantity,
              shipDate: shipDate || line.shipDate,
              containerNumber: line.containerNumber,
              cartonMarking: line.cartonMarking,
            },
          });
        }
      }
      await logOrderChanges(tx, req, [
        ...moves.map(({ line, quantity }) => ({
          orderId: order.id,
          lineId: line.id,
          sku: line.product.sku,
          field: "Quantity",
          before: line.quantity,
          after: line.quantity - quantity,
          note: `Split: ${quantity} moved to ${orderNumber}`,
        })),
        {
          orderId: newOrder.id,
          field: "Order created",
          note: `Split from ${order.orderNumber}: ${moves.map((m) => `${m.line.product.sku} x${m.quantity}`).join(", ")}`,
        },
      ]);
      return newOrder;
    });

    res.status(201).json({ id: created.id, orderNumber: created.orderNumber });
  })
);

// PUT /api/orders/:id/status — transition status. Crossing into/out of
// Shipped moves real on-hand stock (see adjustStockForShippedTransition);
// any other transition (e.g. Confirmed <-> Routed, or into/out of Draft or
// Cancelled) is a label change only, since none of those states have ever
// touched real stock.
router.put(
  "/:id/status",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { status } = req.body;

    if (!ORDER_STATUSES.includes(status)) {
      return res.status(400).json({ message: `Invalid status "${status}"` });
    }

    let order = await prisma.order.findUnique({ where: { id }, include: { lines: true } });
    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    // Shipping: shadow-SKU lines go on whichever SKU's boxes actually ship
    let shadowMessages = [];
    if (order.status !== "SHIPPED" && status === "SHIPPED") {
      const changes = await prisma.$transaction((tx) => assignShadowLines(tx, [id], req));
      shadowMessages = describeShadowChanges(changes);
      if (changes.length) order = await prisma.order.findUnique({ where: { id }, include: { lines: true } });
    }

    const wasShipped = order.status === "SHIPPED";
    const willBeShipped = status === "SHIPPED";

    if (!wasShipped && willBeShipped && hasUnassignedLine(order.lines)) {
      return res.status(400).json({ message: "Cannot mark as Shipped: every line must have a warehouse assigned" });
    }

    const updated = await prisma.$transaction(async (tx) => {
      const stockNote = { orderId: order.id, by: req.userName };
      if (!wasShipped && willBeShipped) {
        await adjustStockForShippedTransition(tx, order.lines, -1, { ...stockNote, note: `Order ${order.orderNumber}` });
      } else if (wasShipped && !willBeShipped) {
        await adjustStockForShippedTransition(tx, order.lines, 1, { ...stockNote, note: `Order ${order.orderNumber} moved back to ${status}` });
      }
      const statusData = { status };
      if (!wasShipped && willBeShipped) statusData.shippedAt = new Date();
      if (wasShipped && !willBeShipped) statusData.shippedAt = null;
      await logOrderChanges(tx, req, { orderId: id, field: "Status", before: order.status, after: status });
      return tx.order.update({ where: { id }, data: statusData });
    });

    res.json({
      id: updated.id,
      status: updated.status,
      shippedAt: updated.shippedAt ? updated.shippedAt.toISOString().slice(0, 10) : null,
      shadowMessages,
    });
  })
);

// DELETE /api/orders/:id — delete order and all line items (cascade). If the
// order was Shipped, restores the stock it had decremented first.
router.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const order = await prisma.order.findUnique({ where: { id }, include: { lines: true } });
    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    await prisma.$transaction(async (tx) => {
      if (order.status === "SHIPPED") {
        await adjustStockForShippedTransition(tx, order.lines, 1, {
          reason: "ORDER_DELETED", orderId: order.id, note: `Shipped order ${order.orderNumber} deleted`, by: req.userName,
        });
      }
      await tx.order.delete({ where: { id } });
    });

    res.status(204).end();
  })
);

// POST /api/orders/:id/lines — add a new line to an existing order
router.post(
  "/:id/lines",
  asyncHandler(async (req, res) => {
    const orderId = Number(req.params.id);
    const { sku, warehouse_id, quantity, ship_date } = req.body;

    if (!sku || !quantity || !ship_date) {
      return res.status(400).json({ message: "sku, quantity, and ship_date are required" });
    }

    const order = await prisma.order.findUnique({ where: { id: orderId } });
    if (!order) return res.status(404).json({ message: "Order not found" });
    if (order.status === "SHIPPED" || order.status === "CANCELLED") {
      return res.status(409).json({ message: `Cannot add a line to a ${order.status.toLowerCase()} order` });
    }

    const product = await prisma.product.findUnique({ where: { sku } });
    if (!product) return res.status(400).json({ message: `Unknown SKU "${sku}"` });

    let warehouseId = warehouse_id ?? null;
    if (warehouseId) {
      const wh = await prisma.warehouse.findUnique({ where: { id: warehouseId } });
      if (!wh) return res.status(400).json({ message: "Unknown warehouse" });
    }

    const line = await prisma.orderLine.create({
      data: {
        orderId,
        productId: product.id,
        warehouseId,
        quantity,
        shipDate: new Date(ship_date),
      },
      include: { product: true, warehouse: true },
    });
    await logOrderChanges(prisma, req, {
      orderId,
      lineId: line.id,
      sku: line.product.sku,
      field: "Line added",
      after: `${line.quantity} units`,
    });

    res.status(201).json({
      id: line.id,
      sku: line.product.sku,
      productName: line.product.name,
      warehouseId: line.warehouseId,
      warehouseName: line.warehouse?.name ?? null,
      quantity: line.quantity,
      casePack: line.product.casePack,
      shipDate: line.shipDate.toISOString().slice(0, 10),
    });
  })
);

// PUT /api/orders/:id/lines/:lineId — update a single line item
router.put(
  "/:id/lines/:lineId",
  asyncHandler(async (req, res) => {
    const orderId = Number(req.params.id);
    const lineId = Number(req.params.lineId);
    const { sku, warehouse_id, quantity, ship_date } = req.body;

    const existing = await prisma.orderLine.findUnique({
      where: { id: lineId },
      include: { product: true, order: true, warehouse: true },
    });
    if (!existing || existing.orderId !== orderId) {
      return res.status(404).json({ message: "Order line not found" });
    }
    if (existing.order.status === "SHIPPED" || existing.order.status === "CANCELLED") {
      return res.status(409).json({
        message: `Cannot edit a line on a ${existing.order.status.toLowerCase()} order`,
      });
    }

    let productId;
    if (sku !== undefined) {
      const product = await prisma.product.findUnique({ where: { sku } });
      if (!product) {
        return res.status(400).json({ message: `Unknown SKU "${sku}"` });
      }
      productId = product.id;
    }

    const updated = await prisma.orderLine.update({
      where: { id: lineId },
      data: {
        ...(productId !== undefined && { productId }),
        ...(warehouse_id !== undefined && { warehouseId: warehouse_id }),
        ...(quantity !== undefined && { quantity }),
        ...(ship_date !== undefined && { shipDate: new Date(ship_date) }),
      },
      include: { product: true, warehouse: true },
    });

    const base = { orderId, lineId, sku: updated.product.sku };
    await logOrderChanges(prisma, req, [
      { ...base, sku: existing.product.sku, field: "SKU", before: existing.product.sku, after: updated.product.sku },
      { ...base, field: "Quantity", before: existing.quantity, after: updated.quantity },
      { ...base, field: "Warehouse", before: existing.warehouse?.name ?? "Unassigned", after: updated.warehouse?.name ?? "Unassigned" },
      { ...base, field: "Ship date", before: isoDate(existing.shipDate), after: isoDate(updated.shipDate) },
    ]);

    const [projection] = await checkShortfallBatch([
      { sku: updated.product.sku, warehouseId: updated.warehouseId, shipDate: updated.shipDate },
    ]);

    res.json({
      id: updated.id,
      sku: updated.product.sku,
      warehouseId: updated.warehouseId,
      warehouseName: updated.warehouse ? updated.warehouse.name : null,
      quantity: updated.quantity,
      casePack: updated.product.casePack,
      shipDate: isoDate(updated.shipDate),
      projection: serializeShortfall(projection),
    });
  })
);

// GET /api/orders/:id/lines/:lineId/pick-options — the line's warehouse aisles
// with units in each and how many are free (not picked for other open orders)
router.get(
  "/:id/lines/:lineId/pick-options",
  asyncHandler(async (req, res) => {
    const line = await prisma.orderLine.findUnique({ where: { id: Number(req.params.lineId) } });
    if (!line || line.orderId !== Number(req.params.id)) return res.status(404).json({ message: "Order line not found" });
    if (!line.warehouseId) return res.json({ aisles: [], unassigned: 0, unassignedFree: 0 });
    const a = (await availability(prisma, [{ productId: line.productId, warehouseId: line.warehouseId }], [line.id]))
      .get(pairKey(line.productId, line.warehouseId));
    res.json({
      aisles: a.aisles.map(({ id, name, qty, free }) => ({ id, name, qty, free })),
      unassigned: a.unassigned,
      unassignedFree: a.unassignedFree,
    });
  })
);

// PUT /api/orders/:id/lines/:lineId/picks — { picks: [{ aisleId, qty }] } sets
// which aisle(s) the line is picked from (aisleId null = Unassigned). Anything
// not given an aisle is picked from Unassigned. { picks: [] } goes back to the
// suggestion.
router.put(
  "/:id/lines/:lineId/picks",
  asyncHandler(async (req, res) => {
    const line = await prisma.orderLine.findUnique({
      where: { id: Number(req.params.lineId) },
      include: { order: true, product: true },
    });
    if (!line || line.orderId !== Number(req.params.id)) return res.status(404).json({ message: "Order line not found" });
    if (!RESERVING_STATUSES.includes(line.order.status)) {
      return res.status(409).json({ message: `Can't change picks on a ${line.order.status.toLowerCase()} order` });
    }
    if (!line.warehouseId) return res.status(400).json({ message: "Pick a warehouse for this line first" });

    const raw = Array.isArray(req.body.picks) ? req.body.picks : [];
    const byAisle = new Map();
    for (const p of raw) {
      const qty = Number(p.qty);
      if (!Number.isInteger(qty) || qty < 0) return res.status(400).json({ message: "Quantities must be whole numbers" });
      const aisleId = p.aisleId ? Number(p.aisleId) : null;
      byAisle.set(aisleId, (byAisle.get(aisleId) ?? 0) + qty);
    }
    const aisleIds = [...byAisle.keys()].filter(Boolean);
    const aisles = await prisma.warehouseAisle.findMany({ where: { id: { in: aisleIds } } });
    if (aisles.length !== aisleIds.length || aisles.some((a) => a.warehouseId !== line.warehouseId)) {
      return res.status(400).json({ message: "Those aisles aren't in this line's warehouse" });
    }
    const total = [...byAisle.values()].reduce((s, q) => s + q, 0);
    if (total > line.quantity) {
      return res.status(400).json({ message: `That's ${total} units, but the line is ${line.quantity}` });
    }

    const name = (aisleId) => (aisleId ? aisles.find((a) => a.id === aisleId).name : UNASSIGNED);
    await prisma.$transaction(async (tx) => {
      if (total === 0) {
        await tx.orderLinePick.deleteMany({ where: { orderLineId: line.id } });
      } else {
        if (total < line.quantity) byAisle.set(null, (byAisle.get(null) ?? 0) + line.quantity - total);
        await savePicks(tx, line, [...byAisle].map(([aisleId, qty]) => ({ aisleId, qty })));
      }
      const after = total === 0
        ? "Suggested"
        : [...byAisle].filter(([, q]) => q > 0).map(([aisleId, q]) => `${name(aisleId)} ${q}`).join(", ");
      await logOrderChanges(tx, req, { orderId: line.orderId, lineId: line.id, sku: line.product.sku, field: "Pick from", before: null, after });
    });
    res.json({ ok: true });
  })
);

// PATCH /api/orders/:id/warehouse — assign all lines to one warehouse
router.patch(
  "/:id/warehouse",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { warehouseId } = req.body;
    const before = await prisma.orderLine.findMany({ where: { orderId: id }, include: { warehouse: true } });
    await prisma.orderLine.updateMany({
      where: { orderId: id },
      data: { warehouseId: warehouseId ? Number(warehouseId) : null },
    });
    const wh = warehouseId ? await prisma.warehouse.findUnique({ where: { id: Number(warehouseId) } }) : null;
    const beforeNames = [...new Set(before.map((l) => l.warehouse?.name ?? "Unassigned"))].join(", ");
    await logOrderChanges(prisma, req, { orderId: id, field: "Warehouse (all lines)", before: beforeNames, after: wh?.name ?? "Unassigned" });
    res.json({ ok: true });
  })
);

// PATCH /api/orders/:id/shipped-at — manually set or clear the shipped date
router.patch(
  "/:id/shipped-at",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { shippedAt } = req.body;
    const prev = await prisma.order.findUnique({ where: { id } });
    const order = await prisma.order.update({
      where: { id },
      data: { shippedAt: shippedAt ? new Date(shippedAt) : null },
    });
    await logOrderChanges(prisma, req, { orderId: id, field: "Shipped date", before: isoDate(prev?.shippedAt), after: isoDate(order.shippedAt) });
    res.json({ shippedAt: order.shippedAt ? order.shippedAt.toISOString().slice(0, 10) : null });
  })
);

// PATCH /api/orders/:id/customer — update the customer name only
router.patch(
  "/:id/customer",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { customer } = req.body;
    if (!customer || !customer.trim()) return res.status(400).json({ message: "customer is required" });
    const prev = await prisma.order.findUnique({ where: { id } });
    const order = await prisma.order.update({
      where: { id },
      data: { customer: customer.trim() },
    });
    await logOrderChanges(prisma, req, { orderId: id, field: "Customer", before: prev?.customer, after: order.customer });
    res.json({ customer: order.customer });
  })
);

// PATCH /api/orders/:id/ship-date — { shipDate } sets every line on the order to one ship date
router.patch(
  "/:id/ship-date",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { shipDate } = req.body;
    if (!shipDate || Number.isNaN(new Date(shipDate).getTime())) {
      return res.status(400).json({ message: "shipDate is required" });
    }
    const order = await prisma.order.findUnique({ where: { id }, include: { lines: true } });
    if (!order) return res.status(404).json({ message: "Order not found" });
    if (order.status === "SHIPPED" || order.status === "CANCELLED") {
      return res.status(409).json({ message: `Cannot change ship date on a ${order.status.toLowerCase()} order` });
    }
    const before = [...new Set(order.lines.map((l) => isoDate(l.shipDate)))].sort().join(", ");
    await prisma.orderLine.updateMany({ where: { orderId: id }, data: { shipDate: new Date(shipDate) } });
    await logOrderChanges(prisma, req, { orderId: id, field: "Ship date (all lines)", before, after: shipDate });
    res.json({ shipDate });
  })
);

// PATCH /api/orders/:id/cancel-date — { cancelDate | null }
router.patch(
  "/:id/cancel-date",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { cancelDate } = req.body;
    const prev = await prisma.order.findUnique({ where: { id } });
    const order = await prisma.order.update({
      where: { id },
      data: { cancelDate: cancelDate ? new Date(cancelDate) : null },
    });
    await logOrderChanges(prisma, req, { orderId: id, field: "Cancel date", before: isoDate(prev?.cancelDate), after: isoDate(order.cancelDate) });
    res.json({ cancelDate: isoDate(order.cancelDate) });
  })
);

// PATCH /api/orders/:id/customer-po — update the customer PO# only
router.patch(
  "/:id/customer-po",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { customerPo } = req.body;
    const prev = await prisma.order.findUnique({ where: { id } });
    const order = await prisma.order.update({
      where: { id },
      data: { customerPo: customerPo || null },
    });
    await logOrderChanges(prisma, req, { orderId: id, field: "Customer PO #", before: prev?.customerPo, after: order.customerPo });
    res.json({ customerPo: order.customerPo });
  })
);

// PATCH /api/orders/:id/lines/:lineId/carton-marking — update carton marking on a line
router.patch(
  "/:id/lines/:lineId/carton-marking",
  asyncHandler(async (req, res) => {
    const lineId = Number(req.params.lineId);
    const { cartonMarking } = req.body;
    const prev = await prisma.orderLine.findUnique({ where: { id: lineId }, include: { product: true } });
    const line = await prisma.orderLine.update({
      where: { id: lineId },
      data: { cartonMarking: cartonMarking || null },
    });
    if (prev) {
      await logOrderChanges(prisma, req, {
        orderId: prev.orderId, lineId, sku: prev.product.sku, field: "Carton marking", before: prev.cartonMarking, after: line.cartonMarking,
      });
    }
    res.json({ cartonMarking: line.cartonMarking });
  })
);

// PATCH /api/orders/:id/lines/:lineId/container — update container number on a line
router.patch(
  "/:id/lines/:lineId/container",
  asyncHandler(async (req, res) => {
    const lineId = Number(req.params.lineId);
    const { containerNumber } = req.body;
    const prev = await prisma.orderLine.findUnique({ where: { id: lineId }, include: { product: true } });
    const line = await prisma.orderLine.update({
      where: { id: lineId },
      data: { containerNumber: containerNumber || null },
    });
    if (prev) {
      await logOrderChanges(prisma, req, {
        orderId: prev.orderId, lineId, sku: prev.product.sku, field: "Container #", before: prev.containerNumber, after: line.containerNumber,
      });
    }
    res.json({ containerNumber: line.containerNumber });
  })
);

// PATCH /api/orders/rename-customer — rename all orders for a customer
router.patch(
  "/rename-customer",
  asyncHandler(async (req, res) => {
    const { oldName, newName } = req.body;
    if (!oldName || !newName || !newName.trim()) {
      return res.status(400).json({ message: "oldName and newName are required" });
    }
    const result = await prisma.order.updateMany({
      where: { customer: oldName },
      data: { customer: newName.trim() },
    });
    res.json({ updated: result.count });
  })
);

// PATCH /api/orders/:id/notes — update the notes field only
router.patch(
  "/:id/notes",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { notes } = req.body;
    const order = await prisma.order.update({
      where: { id },
      data: { notes: notes ?? null },
    });
    res.json({ notes: order.notes });
  })
);

// DELETE /api/orders/:id/lines/:lineId — remove a single line item
router.delete(
  "/:id/lines/:lineId",
  asyncHandler(async (req, res) => {
    const orderId = Number(req.params.id);
    const lineId = Number(req.params.lineId);

    const line = await prisma.orderLine.findUnique({ where: { id: lineId }, include: { product: true } });
    if (!line || line.orderId !== orderId) {
      return res.status(404).json({ message: "Line not found" });
    }

    await prisma.orderLine.delete({ where: { id: lineId } });
    await logOrderChanges(prisma, req, { orderId, lineId, sku: line.product.sku, field: "Line removed", before: `${line.quantity} units` });
    res.json({ success: true });
  })
);

// GET /api/orders/:id/history — the order's change history, newest first
router.get(
  "/:id/history",
  asyncHandler(async (req, res) => {
    const changes = await prisma.orderChange.findMany({
      where: { orderId: Number(req.params.id) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    res.json(changes.map((c) => ({ ...c, createdAt: c.createdAt.toISOString() })));
  })
);

// PATCH /api/orders/:orderId/lines/:lineId/swap — swap a line item to a different SKU in the same group
router.patch(
  "/:orderId/lines/:lineId/swap",
  asyncHandler(async (req, res) => {
    const lineId = Number(req.params.lineId);
    const { productId } = req.body;
    if (!productId) return res.status(400).json({ message: "productId is required" });

    const line = await prisma.orderLine.findUnique({ where: { id: lineId }, include: { product: { include: { group: true } } } });
    if (!line) return res.status(404).json({ message: "Order line not found" });

    const newProduct = await prisma.product.findUnique({ where: { id: Number(productId) }, include: { group: true } });
    if (!newProduct) return res.status(404).json({ message: "Product not found" });

    const sameGroup = line.product.groupId && line.product.groupId === newProduct.groupId;
    // A shadow (old) SKU and its parent (new) SKU are the same product
    const shadowPair = line.product.shadowParentId === newProduct.id || newProduct.shadowParentId === line.product.id;
    if (!sameGroup && !shadowPair) {
      return res.status(400).json({ message: "Products are not in the same group" });
    }

    const updated = await prisma.orderLine.update({
      where: { id: lineId },
      data: { productId: Number(productId) },
      include: { product: true, warehouse: true },
    });
    await logOrderChanges(prisma, req, {
      orderId: line.orderId,
      lineId,
      sku: line.product.sku,
      field: "SKU",
      before: line.product.sku,
      after: updated.product.sku,
      note: shadowPair ? "Switched between old and new SKU" : "Swapped within SKU group",
    });

    res.json({
      id: updated.id,
      productId: updated.productId,
      sku: updated.product.sku,
      productName: updated.product.name,
    });
  })
);

module.exports = router;
